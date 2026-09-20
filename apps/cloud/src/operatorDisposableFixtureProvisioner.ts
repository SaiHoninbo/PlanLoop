import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { PrismaClient } from "@prisma/client";
import {
  canonicalDeviceProofBytes,
  canonicalProviderGoalBindingAttestationRequestBytes,
  digestProviderGoalReadback,
  PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
  type ProviderGoalReadback,
} from "@planloop/shared-contracts";
import { CloudDomainError } from "./errors.js";
import {
  approveEnrollmentRequest,
  requestDeviceEnrollment,
} from "./deviceService.js";
import { PrismaDeviceStore } from "./stores/prismaDeviceStore.js";
import { PrismaDesktopConcurrencyStore } from "./stores/prismaDesktopConcurrencyStore.js";
import { PrismaControlPlaneStore } from "./stores/prismaControlPlaneStore.js";
import { bindRepository, closeControlSession, createControlSession, issueReadonlyCapability, revokeReadonlyCapability } from "./controlPlaneService.js";
import { declareRepositoryForDevice } from "./repoLocalAuthorityService.js";
import { admitGenesis, canonicalGenesisDeviceProofBytes, type GenesisAdmissionRequest } from "./genesisService.js";
import { adoptGenericProviderGoal, type GenericProviderGoalAdoptionRequest } from "./lifecycleResolverService.js";
import type { ValidatedCloudIdentity } from "./providerBinding.js";
import {
  createBoundOperatorFixtureRuntimeAdapter,
  type DisposableFixtureDeviceResource,
  type DisposableFixtureGoalBindingResource,
  type DisposableFixtureRepositoryResource,
  type DisposableFixtureSessionResource,
  type DisposableFixtureWorktreeResource,
  type DisposableFixtureWorkspaceResource,
  type ExistingCloudFixtureProvisioningDelegates,
  type OperatorFixtureRuntimeAdapter,
} from "./operatorDisposableFixtureRuntimeAdapter.js";
import type {
  AuthenticatedOperatorPrincipal,
  DisposableFixtureManifest,
  FixtureAuthoritativeReadback,
  FixtureProvisionRequest,
} from "./operatorDisposableFixtureService.js";

type FixtureIdentity = ValidatedCloudIdentity & {
  userId: string;
  membershipId: string;
  membershipActive: true;
  role: string;
};

export interface ProviderFixtureReadbackContext {
  principal: AuthenticatedOperatorPrincipal;
  identity: FixtureIdentity;
  workspace: DisposableFixtureWorkspaceResource;
  device: DisposableFixtureDeviceResource;
  worktree: DisposableFixtureWorktreeResource;
  repository: DisposableFixtureRepositoryResource;
  session: DisposableFixtureSessionResource;
  goalBinding: DisposableFixtureGoalBindingResource;
}

/**
 * Inputs are intentionally explicit. Authentication, provider readback, and
 * the filesystem root remain operator-owned seams; this module never turns an
 * env var, alias, or path into authority and never creates credentials.
 */
export interface PrismaOperatorDisposableFixtureProvisionerInput {
  prisma: PrismaClient;
  authenticateOperator: () => Promise<AuthenticatedOperatorPrincipal>;
  resolveValidatedIdentity: (input: {
    principal: AuthenticatedOperatorPrincipal;
    workspaceId: string;
    membershipId: string;
  }) => Promise<FixtureIdentity>;
  /** Operator-owned signer custody. The returned signer must be durable for
   * the handoff from `fixture create` to the later signed V2 run. */
  createDeviceSigner: (input: {
    namespace: string;
    expiresAt: string;
    principal: AuthenticatedOperatorPrincipal;
    workspace: DisposableFixtureWorkspaceResource;
    deviceId: string;
  }) => Promise<OperatorDeviceSigner>;
  /** Secret-channel handoff for the short-lived readonly bearer. The value is
   * never returned in a fixture manifest or log. */
  retainReadonlyCapabilityToken: (input: {
    capabilityId: string;
    token: string;
    expiresAt: string;
    namespace: string;
  }) => Promise<void> | void;
  readProviderGoal: (context: Omit<ProviderFixtureReadbackContext, "goalBinding">) => Promise<ProviderGoalReadback>;
  worktreeRoot: string;
  now?: () => number;
}

export interface OperatorDeviceSigner {
  publicKeyPem: string;
  reference: string;
  sign(bytes: Uint8Array): Promise<string> | string;
}

interface DeviceKeyMaterial {
  signer: OperatorDeviceSigner;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DIGEST = /^[a-f0-9]{64}$/iu;
const ALIAS = /^[a-z0-9][a-z0-9._-]{1,63}$/u;

function fail(code: string, message: string, status = 409): never {
  throw new CloudDomainError(code, message, status);
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function assertNamespace(namespace: string): void {
  if (!/^((fixture|e2e|test|disposable)-)[a-z0-9][a-z0-9._-]{1,55}$/u.test(namespace)) {
    fail("INVALID_FIXTURE_NAMESPACE", "a bounded disposable namespace is required", 400);
  }
}

function assertFixtureRoot(root: string): string {
  if (!isAbsolute(root) || root.includes("\u0000")) fail("FIXTURE_WORKTREE_ROOT_INVALID", "an absolute worktree root is required", 400);
  return root;
}

function identityFor(
  input: PrismaOperatorDisposableFixtureProvisionerInput,
  principal: AuthenticatedOperatorPrincipal,
  workspace: DisposableFixtureWorkspaceResource,
): Promise<FixtureIdentity> {
  return input.resolveValidatedIdentity({ principal, workspaceId: workspace.workspaceId, membershipId: workspace.membershipId }).then(identity => {
    if (!identity.membershipActive || !["workspace_owner", "workspace_admin"].includes(identity.role) || identity.organizationId !== principal.organizationId || identity.userId !== principal.userId || identity.membershipId !== workspace.membershipId) {
      fail("MEMBERSHIP_NOT_AUTHORIZED", "the validated identity is not the disposable workspace administrator", 403);
    }
    return identity;
  });
}

function objectiveContract(namespace: string): Record<string, unknown> {
  return {
    objective: `PLANLOOP_DISPOSABLE_FIXTURE_${namespace}`,
    acceptanceCriteria: [{
      criterionId: "fixture-provisioned",
      description: "The disposable fixture authority chain is coherent.",
      required: true,
      verification: {
        verifierId: "planloop-operator-fixture",
        verifierVersion: "1",
        verifierPolicyVersion: "1",
        typedParameters: {},
        expectedResult: { status: "PASS" },
        freeFormCommand: false,
      },
    }],
    constraints: ["disposable", "readonly capability only"],
    nonGoals: ["production customer data", "execution authorization"],
    stopConditions: ["authority mismatch", "missing provider readback"],
    verificationPolicy: { independentVerifier: true },
  };
}

function assertProviderReadback(readback: ProviderGoalReadback): ProviderGoalReadback {
  if (!readback || readback.observedState !== "ACTIVE" || !readback.providerGoalId || !readback.providerThreadId || !readback.objective || !readback.observedAt || !readback.providerEvidenceDigest) {
    fail("PROVIDER_BINDING_ATTESTATION_REQUIRED", "a fresh authoritative provider ACTIVE readback is required", 503);
  }
  if (digestProviderGoalReadback(readback) !== readback.providerEvidenceDigest) {
    fail("PROVIDER_OBSERVATION_INVALID", "provider readback digest does not match its canonical contents", 409);
  }
  if (!Number.isFinite(Date.parse(readback.observedAt))) fail("PROVIDER_OBSERVATION_INVALID", "provider readback timestamp is invalid", 409);
  return readback;
}

async function signGenesis(request: GenesisAdmissionRequest, signer: OperatorDeviceSigner): Promise<GenesisAdmissionRequest> {
  const unsigned = { ...request, deviceProofDigest: "", deviceKeySignature: "" };
  const bytes = canonicalGenesisDeviceProofBytes(unsigned);
  const deviceKeySignature = await signer.sign(bytes);
  if (typeof deviceKeySignature !== "string" || !/^[A-Za-z0-9_-]{80,128}$/u.test(deviceKeySignature)) fail("DEVICE_SIGNING_CAPABILITY_INVALID", "operator device signer returned an invalid signature", 503);
  return {
    ...request,
    deviceProofDigest: sha256(bytes),
    deviceKeySignature,
  };
}

async function signProviderRequest(request: Omit<import("@planloop/shared-contracts").ProviderGoalBindingAttestationRequest, "deviceKeySignature">, signer: OperatorDeviceSigner) {
  const deviceKeySignature = await signer.sign(canonicalProviderGoalBindingAttestationRequestBytes(request));
  if (typeof deviceKeySignature !== "string" || !/^[A-Za-z0-9_-]{80,128}$/u.test(deviceKeySignature)) fail("DEVICE_SIGNING_CAPABILITY_INVALID", "operator device signer returned an invalid signature", 503);
  return {
    ...request,
    deviceKeySignature,
  };
}

/**
 * Compose the bounded operator runtime over existing Prisma-backed services.
 * The provider readback and validated human identity are mandatory so a local
 * fixture can never be promoted to a formally bound Goal by synthetic data.
 */
export function createPrismaOperatorFixtureRuntime(input: PrismaOperatorDisposableFixtureProvisionerInput): OperatorFixtureRuntimeAdapter {
  if (!input || !input.prisma || typeof input.authenticateOperator !== "function" || typeof input.resolveValidatedIdentity !== "function" || typeof input.createDeviceSigner !== "function" || typeof input.retainReadonlyCapabilityToken !== "function" || typeof input.readProviderGoal !== "function") {
    throw new CloudDomainError("SAFE_DISPOSABLE_WORKSPACE_PROVISIONER_MISSING", "authenticated identity, durable device signer, readonly secret channel, Prisma, and provider readback seams are required", 503);
  }
  const root = assertFixtureRoot(input.worktreeRoot);
  const now = input.now ?? (() => Date.now());
  const keys = new Map<string, DeviceKeyMaterial>();
  const devices = new PrismaDeviceStore(input.prisma);
  const controlPlane = new PrismaControlPlaneStore(input.prisma);
  const concurrency = new PrismaDesktopConcurrencyStore(input.prisma);

  const delegates: ExistingCloudFixtureProvisioningDelegates = {
    provisionWorkspace: async (request) => provisionWorkspace(input.prisma, request),
    provisionDevice: async ({ namespace, expiresAt, principal, workspace }) => {
      const identity = await identityFor(input, principal, workspace);
      const deviceId = randomUUID();
      const signer = await input.createDeviceSigner({ namespace, expiresAt, principal, workspace, deviceId });
      if (!signer || typeof signer.publicKeyPem !== "string" || typeof signer.reference !== "string" || typeof signer.sign !== "function") fail("DEVICE_SIGNING_CAPABILITY_MISSING", "operator device signing capability is unavailable", 503);
      const challenge = await devices.createOrReturnEnrollmentChallenge({ deviceId, organizationId: workspace.organizationId, workspaceId: workspace.workspaceId, createdByUserId: identity.userId, now: now() });
      const issuedAt = new Date(now()).toISOString();
      const deviceProof = { organizationId: workspace.organizationId, workspaceId: workspace.workspaceId, deviceId, challengeId: challenge.challengeId, nonce: challenge.nonce, issuedAt };
      const enrollment = await requestDeviceEnrollment(identity, {
        deviceId,
        organizationId: workspace.organizationId,
        workspaceId: workspace.workspaceId,
        membershipId: workspace.membershipId,
        idempotencyKey: `${namespace}:device-enrollment`,
        challengeId: challenge.challengeId,
        nonce: challenge.nonce,
        issuedAt,
        publicKeyPem: signer.publicKeyPem,
        deviceKeySignature: await signer.sign(canonicalDeviceProofBytes(deviceProof)),
      }, devices, now());
      const enrolled = await approveEnrollmentRequest(identity, { requestId: enrollment.request.id, organizationId: workspace.organizationId, workspaceId: workspace.workspaceId }, devices, now());
      await concurrency.acquireLease({ organizationId: workspace.organizationId, workspaceId: workspace.workspaceId, membershipId: workspace.membershipId, deviceId, now: now() });
      keys.set(deviceId, { signer });
      return { deviceId: enrolled.id, deviceSigningCapability: "AVAILABLE", deviceSigningReference: signer.reference };
    },
    provisionWorktree: async ({ namespace }) => provisionBoundedDisposableWorktree(root, namespace),
    provisionRepository: async ({ namespace, principal, workspace, device, worktree }) => {
      const alias = namespace.toLowerCase();
      if (!ALIAS.test(alias)) fail("INVALID_REPOSITORY_ALIAS", "fixture repository alias is invalid", 400);
      const remote = `https://fixture.invalid/${alias}`;
      const declared = await declareRepositoryForDevice(input.prisma, {
        organizationId: workspace.organizationId,
        workspaceId: workspace.workspaceId,
        membershipId: workspace.membershipId,
        deviceId: device.deviceId,
        actorUserId: principal.userId,
        logicalKey: alias,
        displayName: `Disposable fixture ${namespace}`,
        canonicalAlias: alias,
        normalizedRemoteIdentity: remote,
        defaultBranch: "main",
        canonicalRepoPathHash: worktree.pathDigest,
        observedAt: new Date(now()),
      });
      await input.prisma.membershipRepositoryAssignment.upsert({
        where: { membershipId_repositoryId: { membershipId: workspace.membershipId, repositoryId: declared.logicalRepositoryId } },
        update: { organizationId: workspace.organizationId, workspaceId: workspace.workspaceId },
        create: { id: randomUUID(), organizationId: workspace.organizationId, workspaceId: workspace.workspaceId, membershipId: workspace.membershipId, repositoryId: declared.logicalRepositoryId },
      });
      return { repositoryId: declared.logicalRepositoryId, repositoryAlias: declared.canonicalAlias };
    },
    provisionSession: async ({ namespace, principal, workspace, device, repository }) => {
      const identity = await identityFor(input, principal, workspace);
      const session = await createControlSession(identity, { workspaceId: workspace.workspaceId, deviceId: device.deviceId, membershipId: workspace.membershipId, projectRef: `fixture_${namespace}` }, controlPlane, devices, now());
      const bound = await bindRepository(session.id, repository.repositoryId, controlPlane, now(), principal.userId);
      if (bound.repositoryId !== repository.repositoryId) fail("REPOSITORY_BINDING_MISMATCH", "fixture repository was not bound to the session", 409);
      return { sessionId: bound.id };
    },
    provisionGoalBinding: async ({ namespace, principal, workspace, device, worktree, repository, session }) => {
      const identity = await identityFor(input, principal, workspace);
      const key = keys.get(device.deviceId);
      if (!key) fail("DEVICE_SIGNING_CAPABILITY_MISSING", "operator device signing capability is unavailable for this runtime", 503);
      const location = await input.prisma.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: device.deviceId, repositoryId: repository.repositoryId } } });
      const currentSession = await controlPlane.getSession(session.sessionId);
      if (!location || !currentSession) fail("REPOSITORY_AUTHORITY_INVALID", "repository location/session authority is missing", 409);
      const inheritedHead = "0000000000000000000000000000000000000000";
      const inheritedStatusDigest = sha256(`fixture-status:${namespace}`);
      const proofIssuedAt = new Date(now()).toISOString();
      const unsignedGenesis: GenesisAdmissionRequest = {
        operationId: randomUUID(), organizationId: workspace.organizationId, workspaceId: workspace.workspaceId,
        repositoryId: repository.repositoryId, sessionId: session.sessionId, deviceId: device.deviceId, membershipId: workspace.membershipId,
        goalRef: `fixture-${namespace}`, goalContractPayload: objectiveContract(namespace), goalContractSchemaVersion: 1,
        expectedAuthorityRevision: currentSession.authorityRevision, canonicalRemoteIdentity: `https://fixture.invalid/${repository.repositoryAlias}`,
        branch: "main", inheritedHead, inheritedStatusDigest, deviceRepositoryLocationId: location.id,
        deviceRepositoryLocationRevision: location.locationRevision, deviceRepositoryPathDigest: worktree.pathDigest,
        deviceRepositoryObservedAt: location.observedAt.toISOString(), proofRequestId: randomUUID(), proofNonce: `genesis-${randomUUID()}`,
        proofIssuedAt, deviceProofDigest: "", deviceKeySignature: "",
      };
      const genesis = await admitGenesis(input.prisma, identity.userId, await signGenesis(unsignedGenesis, key.signer));
      const provider = assertProviderReadback(await input.readProviderGoal({ principal, identity, workspace, device, worktree, repository, session }));
      const predecessor = await input.prisma.goalRepoBinding.findUnique({ where: { id: genesis.goalRepoBindingId } });
      const goalVersion = await input.prisma.goalVersion.findUnique({ where: { id: genesis.goalVersionId } });
      if (!predecessor || !goalVersion) fail("GOAL_BINDING_INCOMPLETE", "Genesis Goal binding readback is incomplete", 409);
      const unsignedAttestation = {
        attestationRequestVersion: 1 as const,
        workspaceId: workspace.workspaceId,
        sessionId: session.sessionId,
        deviceId: device.deviceId,
        requestId: randomUUID(),
        issuedAt: new Date(now()).toISOString(),
        nonce: `provider-${randomUUID()}`,
        httpMethod: "POST" as const,
        requestPath: PROVIDER_GOAL_BINDING_ATTESTATION_PATH,
        providerReadback: provider,
      };
      const adoption: GenericProviderGoalAdoptionRequest = {
        organizationId: workspace.organizationId, workspaceId: workspace.workspaceId, goalId: genesis.goalId,
        goalVersionId: genesis.goalVersionId, goalVersion: genesis.goalVersion, goalRepoBindingId: genesis.goalRepoBindingId,
        providerGoalId: provider.providerGoalId, providerThreadId: provider.providerThreadId, sessionId: session.sessionId,
        deviceId: device.deviceId, membershipId: workspace.membershipId, repositoryId: repository.repositoryId,
        expectedAuthorityRevision: genesis.authorityRevision, canonicalRemoteIdentity: unsignedGenesis.canonicalRemoteIdentity,
        branch: "main", inheritedHead, inheritedStatusDigest, goalContractDigest: goalVersion.contractDigest,
        providerAttestationRequest: await signProviderRequest(unsignedAttestation, key.signer),
      };
      const adopted = await adoptGenericProviderGoal(input.prisma, identity.userId, adoption);
      return { intentId: null, goalId: adopted.goalId, goalVersionId: adopted.goalVersionId, goalRepoBindingId: adopted.goalRepoBindingId, authorityRevision: adopted.authorityRevision };
    },
    provisionReadonlyCapability: async ({ namespace, expiresAt, session }) => {
      const ttlSeconds = Math.max(60, Math.min(900, Math.floor((Date.parse(expiresAt) - now()) / 1000)));
      const issued = await issueReadonlyCapability(session.sessionId, { ttlSeconds }, controlPlane, now());
      // Keep the token in process memory only; it is intentionally absent from
      // the manifest and delegate result.
      try {
        await input.retainReadonlyCapabilityToken({ capabilityId: issued.capabilityId, token: issued.token, expiresAt: issued.expiresAt, namespace });
      } catch {
        await revokeReadonlyCapability(issued.capabilityId, controlPlane, now()).catch(() => undefined);
        fail("READONLY_CAPABILITY_SECRET_CHANNEL_MISSING", "readonly capability token could not be handed to the operator secret channel", 503);
      }
      return { readonlyCapabilityId: issued.capabilityId, readonlyCapability: "AVAILABLE" };
    },
    inspect: async ({ manifest, principal }) => inspectFixture(input.prisma, root, manifest, principal, now()),
    revokeReadonlyCapability: async ({ capabilityId }) => revokeReadonlyCapability(capabilityId, controlPlane, now()),
    revokeDevice: async ({ deviceId, organizationId, workspaceId, principal }) => { await devices.revokeDeviceAtomically({ deviceId, organizationId, workspaceId, actorUserId: principal.userId, reason: "DISPOSABLE_FIXTURE_RETIRE", now: now() }); },
    closeSession: async ({ sessionId, principal }) => { await closeControlSession(sessionId, controlPlane, now(), principal.userId); },
  };
  return createBoundOperatorFixtureRuntimeAdapter({ authenticateOperator: input.authenticateOperator, provisioningDelegates: delegates });
}

async function provisionWorkspace(prisma: PrismaClient, request: FixtureProvisionRequest): Promise<DisposableFixtureWorkspaceResource> {
  assertNamespace(request.namespace);
  const organization = await prisma.organization.findUnique({ where: { id: request.principal.organizationId } });
  const user = await prisma.user.findUnique({ where: { id: request.principal.userId } });
  if (!organization?.active || !user) fail("WORKSPACE_AUTHORITY_INVALID", "an active operator organization and user are required", 403);
  const existing = await prisma.workspace.findUnique({ where: { organizationId_slug: { organizationId: organization.id, slug: request.namespace } } });
  if (existing) fail("FIXTURE_NAMESPACE_COLLISION", "the disposable namespace is already assigned", 409);
  const workspaceId = randomUUID();
  const membershipId = randomUUID();
  const createdAt = new Date();
  await prisma.$transaction(async tx => {
    const workspace = await tx.workspace.create({ data: { id: workspaceId, organizationId: organization.id, slug: request.namespace, displayName: `Disposable fixture ${request.namespace}`, active: true } });
    await tx.membership.create({ data: { id: membershipId, userId: user.id, workspaceId: workspace.id, role: "workspace_admin", status: "ACTIVE", desktopConcurrentLimit: 1 } });
    await tx.auditEvent.create({ data: { organizationId: organization.id, actorUserId: user.id, action: "DISPOSABLE_FIXTURE_WORKSPACE_CREATED", resourceType: "WORKSPACE", resourceId: workspace.id, metadata: { namespace: request.namespace, expiresAt: request.expiresAt, disposable: true } } });
  });
  return { organizationId: organization.id, workspaceId, membershipId, createdAt: createdAt.toISOString() };
}

/** Create only a bounded filesystem observation; no PlanLoop signing identity
 * is accepted here, so stat.dev can never be confused with an enrolled device. */
export async function provisionBoundedDisposableWorktree(root: string, namespace: string): Promise<DisposableFixtureWorktreeResource> {
  const boundedRoot = await realpath(root).catch(() => root);
  const path = join(boundedRoot, namespace);
  const rel = relative(boundedRoot, path);
  if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || rel.includes(sep + ".." + sep)) fail("FIXTURE_WORKTREE_OUT_OF_SCOPE", "worktree path escaped the operator root", 403);
  await mkdir(path, { recursive: true, mode: 0o700 });
  const resolved = await realpath(path);
  if (resolved !== path) fail("FIXTURE_WORKTREE_OUT_OF_SCOPE", "worktree path resolution changed unexpectedly", 403);
  const details = await stat(resolved);
  const pathDigest = sha256(resolved);
  return { worktreeReference: `disposable-worktree/${namespace}`, pathDigest, device: String(details.dev), inode: String(details.ino), locationRevision: 1 };
}

async function inspectFixture(prisma: PrismaClient, root: string, manifest: DisposableFixtureManifest, principal: AuthenticatedOperatorPrincipal, now: number): Promise<FixtureAuthoritativeReadback> {
  if (manifest.organizationId !== principal.organizationId) fail("FIXTURE_ORGANIZATION_MISMATCH", "fixture is outside operator organization", 403);
  const [workspace, membership, device, session, repository, goal, version, binding, capability] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: manifest.workspaceId } }),
    prisma.membership.findFirst({ where: { workspaceId: manifest.workspaceId, userId: principal.userId } }),
    prisma.device.findUnique({ where: { id: manifest.deviceId } }),
    prisma.controlSession.findUnique({ where: { id: manifest.sessionId } }),
    prisma.logicalRepository.findUnique({ where: { id: manifest.repositoryId } }),
    prisma.goal.findUnique({ where: { id: manifest.goalId } }),
    prisma.goalVersion.findUnique({ where: { id: manifest.goalVersionId } }),
    prisma.goalRepoBinding.findUnique({ where: { id: manifest.goalRepoBindingId } }),
    prisma.readonlyCapability.findUnique({ where: { id: manifest.readonlyCapabilityId } }),
  ]);
  const capabilityShouldBeRevoked = manifest.retirementProgress.readonlyCapabilityRevoked;
  const deviceShouldBeRevoked = manifest.retirementProgress.deviceRevoked;
  const sessionShouldBeClosed = manifest.retirementProgress.sessionClosed;
  if (
    !workspace || workspace.organizationId !== manifest.organizationId || !workspace.active ||
    !membership || membership.workspaceId !== manifest.workspaceId || membership.userId !== principal.userId || membership.status !== "ACTIVE" ||
    !device || device.organizationId !== manifest.organizationId || device.workspaceId !== manifest.workspaceId || device.membershipId !== membership.id || (deviceShouldBeRevoked ? device.status !== "REVOKED" : device.status !== "ACTIVE") ||
    !session || session.organizationId !== manifest.organizationId || session.workspaceId !== manifest.workspaceId || session.deviceId !== device.id || session.membershipId !== membership.id || (sessionShouldBeClosed ? session.status !== "CLOSED" : session.status !== "ACTIVE") ||
    !repository || repository.organizationId !== manifest.organizationId || repository.workspaceId !== manifest.workspaceId || repository.status !== "ACTIVE" ||
    !goal || goal.organizationId !== manifest.organizationId || goal.workspaceId !== manifest.workspaceId || goal.status !== "ACTIVE" ||
    !version || version.organizationId !== manifest.organizationId || version.workspaceId !== manifest.workspaceId || version.goalId !== goal.id || version.status !== "ACTIVE" ||
    !binding || binding.organizationId !== manifest.organizationId || binding.workspaceId !== manifest.workspaceId || binding.sessionId !== session.id || binding.goalId !== goal.id || binding.goalVersionId !== version.id || binding.repositoryId !== repository.id ||
    !capability || capability.sessionId !== session.id || capability.workspaceId !== manifest.workspaceId || capability.deviceId !== device.id || capability.repositoryId !== repository.id || capability.scope.length !== 1 || capability.scope[0] !== "readonly_filesystem" || (capabilityShouldBeRevoked ? capability.revokedAt === null : capability.revokedAt !== null)
  ) {
    fail("FIXTURE_AUTHORITATIVE_READBACK_MISSING", "fixture authority rows are incomplete or outside the requested scope", 409);
  }
  const worktreePath = join(await realpath(root).catch(() => root), manifest.namespace);
  const worktreeStat = await stat(worktreePath).catch(() => null);
  if (!worktreeStat) fail("FIXTURE_WORKTREE_NOT_FOUND", "the bounded disposable worktree is not present", 409);
  const location = await prisma.deviceRepositoryLocation.findUnique({ where: { deviceId_repositoryId: { deviceId: device.id, repositoryId: repository.id } } });
  if (!location || location.organizationId !== manifest.organizationId || location.workspaceId !== manifest.workspaceId || location.membershipId !== membership.id || location.canonicalRepoPathHash !== sha256(worktreePath)) {
    fail("FIXTURE_AUTHORITATIVE_READBACK_MISSING", "fixture repository location authority is incomplete", 409);
  }
  const fixtureState = manifest.fixtureState;
  return {
    organizationId: manifest.organizationId,
    workspaceId: manifest.workspaceId,
    sessionId: manifest.sessionId,
    deviceId: manifest.deviceId,
    repositoryId: manifest.repositoryId,
    intentId: manifest.intentId,
    goalId: manifest.goalId,
    goalVersionId: manifest.goalVersionId,
    goalRepoBindingId: manifest.goalRepoBindingId,
    repositoryAlias: manifest.repositoryAlias,
    worktreeReference: manifest.worktreeReference,
    authorityRevision: manifest.authorityRevision,
    createdAt: manifest.createdAt,
    expiresAt: manifest.expiresAt,
    readonlyCapabilityId: manifest.readonlyCapabilityId,
    readonlyCapability: manifest.readonlyCapability,
    deviceSigningCapability: manifest.deviceSigningCapability,
    deviceSigningReference: manifest.deviceSigningReference,
    executionAuthority: false,
    automaticContinuation: false,
    fixtureState,
    identityLinks: {
      organizationWorkspace: { organizationId: manifest.organizationId, workspaceOrganizationId: workspace.organizationId },
      workspaceSession: { workspaceId: manifest.workspaceId, sessionWorkspaceId: session.workspaceId },
      sessionDevice: { sessionDeviceId: session.deviceId, deviceId: device.id },
      sessionRepository: { sessionRepositoryId: session.repositoryId ?? "", repositoryId: repository.id },
      deviceSigning: { deviceId: device.id, signingDeviceId: device.id, signingReference: manifest.deviceSigningReference ?? "operator-memory" },
      goalVersion: { goalId: goal.id, versionGoalId: version.goalId, goalVersionId: version.id },
      goalRepoBinding: { goalId: goal.id, bindingGoalId: binding.goalId, goalVersionId: version.id, bindingGoalVersionId: binding.goalVersionId, repositoryId: repository.id, bindingRepositoryId: binding.repositoryId },
      sessionAuthority: { sessionAuthorityRevision: session.authorityRevision, bindingAuthorityRevision: binding.authorityRevision },
      bindingIdentity: { bindingId: binding.id },
    },
  };
}
