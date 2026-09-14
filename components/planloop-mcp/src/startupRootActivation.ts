import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { AppConfig, RootConfig } from "./config.js";
import {
  buildRootLabelFromAlias,
  isDangerousRootCandidate,
} from "./config.js";
import type { DeviceRepoMappingRecord } from "./deviceRepoMappings.js";
import {
  loadDeviceRepoMappings,
  normalizeCanonicalRepositoryAlias,
} from "./deviceRepoMappings.js";
import type { LocalRootApproval, LocalRootApprovalStatus } from "./localRootApprovals.js";
import {
  computeMappingFingerprint,
  loadLocalRootApprovals,
} from "./localRootApprovals.js";

export type StartupRootProposalState =
  | "NOT_ELIGIBLE"
  | "ELIGIBLE"
  | "PROPOSED"
  | "BLOCKED"
  | "SUPERSEDED";

export type StartupRootActivationState =
  | "NOT_ACTIVATED"
  | "ACTIVATION_PENDING"
  | "ACTIVE_ROOT"
  | "ACTIVATION_REJECTED"
  | "ACTIVATION_FAILED"
  | "DEACTIVATED"
  | "STALE";

export type StartupRootFailureState =
  | "APPROVAL_MISSING"
  | "APPROVAL_REJECTED"
  | "APPROVAL_EXPIRED"
  | "APPROVAL_STALE"
  | "MAPPING_PATH_MISSING"
  | "MAPPING_PERMISSION_DENIED"
  | "MAPPING_INVALID"
  | "ALIAS_CONFLICT"
  | "DUPLICATE_LOGICAL_REPO"
  | "CANONICAL_VALIDATION_FAILED"
  | "POLICY_MATERIALIZATION_FAILED"
  | "EXPLICIT_ROOT_CONFLICT"
  | "INSUFFICIENT_EVIDENCE";

export interface StartupRootActivationProposal {
  alias: string;
  logicalRepoId: string;
  deviceId: string;
  workspaceId: string;
  proposalState: StartupRootProposalState;
  approvalState: LocalRootApprovalStatus;
  activationState: StartupRootActivationState;
  failureState?: StartupRootFailureState;
}

export interface StartupRootActivationResult {
  config: AppConfig;
  proposals: StartupRootActivationProposal[];
}

type StartupRootCandidateEvaluation =
  | {
      kind: "rejected";
      proposal: StartupRootActivationProposal;
    }
  | {
      kind: "eligible";
      mapping: DeviceRepoMappingRecord;
      candidate: RootConfig;
      canonicalPath: string;
    };

function approvalKey(input: {
  deviceId: string;
  workspaceId: string;
  logicalRepoId: string;
  alias: string;
}): string {
  return `${input.deviceId}\u0000${input.workspaceId}\u0000${input.logicalRepoId}\u0000${input.alias}`;
}

function findApproval(
  approvals: LocalRootApproval[],
  mapping: DeviceRepoMappingRecord,
): LocalRootApproval | undefined {
  const key = approvalKey(mapping);
  return approvals.find(approval => approvalKey(approval) === key);
}

function rejectedProposal(
  mapping: DeviceRepoMappingRecord,
  approvalState: LocalRootApprovalStatus,
  failureState: StartupRootFailureState,
  activationState: StartupRootActivationState = "ACTIVATION_REJECTED",
): StartupRootActivationProposal {
  return {
    alias: mapping.alias,
    logicalRepoId: mapping.logicalRepoId,
    deviceId: mapping.deviceId,
    workspaceId: mapping.workspaceId,
    proposalState: failureState.startsWith("MAPPING_") ? "NOT_ELIGIBLE" : "BLOCKED",
    approvalState,
    activationState,
    failureState,
  };
}

function isApprovalExpired(approval: LocalRootApproval, now: Date): boolean {
  return approval.expiresAt !== undefined && Date.parse(approval.expiresAt) <= now.getTime();
}

function isApprovalFresh(
  mapping: DeviceRepoMappingRecord,
  approval: LocalRootApproval,
): boolean {
  return (
    approval.mappingUpdatedAt === new Date(mapping.updatedAt).toISOString() &&
    approval.mappingFingerprint === computeMappingFingerprint(mapping)
  );
}

async function candidateFromMapping(mapping: DeviceRepoMappingRecord, requireAuthorityProvenance: boolean): Promise<RootConfig | null> {
  if (!path.isAbsolute(mapping.absolutePath) || isDangerousRootCandidate(mapping.absolutePath)) {
    return null;
  }

  try {
    const stat = await fs.stat(mapping.absolutePath, { bigint: true });
    if (!stat.isDirectory()) {
      return null;
    }
    if (requireAuthorityProvenance) {
      if (
        mapping.canonicalRepoPathHash === undefined ||
        mapping.locationRevision === undefined ||
        mapping.registryRevision === undefined ||
        mapping.filesystemDeviceId === undefined ||
        mapping.filesystemInode === undefined
      ) {
        return null;
      }
      const canonicalPath = await fs.realpath(mapping.absolutePath);
      const digest = crypto.createHash("sha256").update(canonicalPath).digest("hex");
      if (digest !== mapping.canonicalRepoPathHash) {
        return null;
      }
      if (stat.dev.toString() !== mapping.filesystemDeviceId || stat.ino.toString() !== mapping.filesystemInode) {
        return null;
      }
    }
    const canonicalPath = await fs.realpath(mapping.absolutePath);
    const alias = normalizeCanonicalRepositoryAlias(mapping.alias);
    return {
      alias,
      path: canonicalPath,
      rootLabel: buildRootLabelFromAlias(alias),
    };
  } catch {
    return null;
  }
}

function withActivatedRoots(config: AppConfig, activatedRoots: RootConfig[]): AppConfig {
  const baseRoots = config.explicitConfiguredRoots;
  if (
    config.controlledMode &&
    activatedRoots.length === 0 &&
    !(baseRoots.length === 1 && baseRoots[0]?.rootLabel === "BOUND_REPOSITORY")
  ) {
    throw new Error("CONTROLLED_REPOSITORY_BINDING_REQUIRED");
  }
  const roots =
    baseRoots.length > 0
      ? [...baseRoots, ...activatedRoots]
      : activatedRoots.length > 0
        ? activatedRoots
        : [config.fallbackRoot];
  return {
    ...config,
    root: roots[0]?.path ?? config.root,
    rootLabel: roots.length > 1 ? "MULTI_ROOT" : roots[0]?.rootLabel ?? config.rootLabel,
    roots,
    activeStartupRoots: roots,
  };
}

function throwMappingsLoadFailure(
  mappings: Exclude<Awaited<ReturnType<typeof loadDeviceRepoMappings>>, { ok: true }>,
): never {
  throw new Error(`Device repo mappings load failed (${mappings.errorCode}): ${mappings.safeMessage}`);
}

function throwApprovalsLoadFailure(
  approvals: Exclude<Awaited<ReturnType<typeof loadLocalRootApprovals>>, { ok: true }>,
): never {
  throw new Error(`Local root approvals load failed (${approvals.errorCode}): ${approvals.safeMessage}`);
}

function countBy<T>(items: T[], toKey: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = toKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return counts;
}

function approvalFailureState(status: LocalRootApprovalStatus): StartupRootFailureState {
  switch (status) {
    case "REJECTED":
      return "APPROVAL_REJECTED";
    case "EXPIRED":
      return "APPROVAL_EXPIRED";
    case "STALE":
      return "APPROVAL_STALE";
    case "NOT_REQUESTED":
    case "PENDING_LOCAL_APPROVAL":
    case "APPROVED":
      return "APPROVAL_MISSING";
  }
}

export async function buildStartupRootActivation(
  config: AppConfig,
  now = new Date(),
): Promise<StartupRootActivationResult> {
  if (config.controlledMode && (!config.deviceRepoMappingsFile || !config.localRootApprovalsFile)) {
    throw new Error("CONTROLLED_REPOSITORY_BINDING_REQUIRED");
  }
  if (!config.deviceRepoMappingsFile || !config.localRootApprovalsFile) {
    if (config.deviceRepoMappingsFile) {
      const mappings = await loadDeviceRepoMappings(config.deviceRepoMappingsFile);
      if (!mappings.ok) {
        throwMappingsLoadFailure(mappings);
      }
    }
    return {
      config,
      proposals: [],
    };
  }

  const mappings = await loadDeviceRepoMappings(config.deviceRepoMappingsFile);
  if (!mappings.ok) {
    throwMappingsLoadFailure(mappings);
  }

  const approvals = await loadLocalRootApprovals(config.localRootApprovalsFile);
  if (!approvals.ok) {
    throwApprovalsLoadFailure(approvals);
  }

  const activatedRoots: RootConfig[] = [];
  const proposals: StartupRootActivationProposal[] = [];
  const aliases = new Set(config.explicitConfiguredRoots.map(root => root.alias));
  const rootRealPaths = new Map<string, string>();
  for (const root of config.explicitConfiguredRoots) {
    try {
      rootRealPaths.set(await fs.realpath(root.path), root.alias);
    } catch {
      rootRealPaths.set(path.resolve(root.path), root.alias);
    }
  }
  const evaluations: StartupRootCandidateEvaluation[] = [];

  for (let index = 0; index < mappings.mappings.length; index += 1) {
    const mapping = mappings.mappings[index] as DeviceRepoMappingRecord;
    const summary = mappings.summaries[index];
    const approval = findApproval(approvals.approvals, mapping);

    if (!approval) {
      evaluations.push({
        kind: "rejected",
        proposal: rejectedProposal(mapping, "NOT_REQUESTED", "APPROVAL_MISSING"),
      });
      continue;
    }

    if (approval.approvalStatus !== "APPROVED") {
      evaluations.push({
        kind: "rejected",
        proposal: rejectedProposal(
          mapping,
          approval.approvalStatus,
          approvalFailureState(approval.approvalStatus),
        ),
      });
      continue;
    }

    if (isApprovalExpired(approval, now)) {
      evaluations.push({
        kind: "rejected",
        proposal: rejectedProposal(mapping, "EXPIRED", "APPROVAL_EXPIRED"),
      });
      continue;
    }

    if (!isApprovalFresh(mapping, approval)) {
      evaluations.push({
        kind: "rejected",
        proposal: rejectedProposal(mapping, "STALE", "APPROVAL_STALE", "STALE"),
      });
      continue;
    }

    if (summary?.status === "PATH_MISSING") {
      evaluations.push({
        kind: "rejected",
        proposal: rejectedProposal(mapping, "APPROVED", "MAPPING_PATH_MISSING"),
      });
      continue;
    }

    if (summary?.status === "PERMISSION_DENIED") {
      evaluations.push({
        kind: "rejected",
        proposal: rejectedProposal(mapping, "APPROVED", "MAPPING_PERMISSION_DENIED"),
      });
      continue;
    }

    if (summary?.status !== "ACTIVE") {
      evaluations.push({
        kind: "rejected",
        proposal: rejectedProposal(mapping, "APPROVED", "MAPPING_INVALID"),
      });
      continue;
    }

    const candidate = await candidateFromMapping(
      mapping,
      config.accessExchangeMode || (config.controlledMode && process.env.MCP_REQUIRE_REPO_PROVENANCE === "true"),
    );
    if (!candidate) {
      evaluations.push({
        kind: "rejected",
        proposal: rejectedProposal(mapping, "APPROVED", "CANONICAL_VALIDATION_FAILED"),
      });
      continue;
    }

    let candidateRealPath: string;
    try {
      candidateRealPath = await fs.realpath(candidate.path);
    } catch {
      candidateRealPath = path.resolve(candidate.path);
    }

    evaluations.push({
      kind: "eligible",
      mapping,
      candidate,
      canonicalPath: candidateRealPath,
    });
  }

  const eligibleEvaluations = evaluations.filter(
    (evaluation): evaluation is Extract<StartupRootCandidateEvaluation, { kind: "eligible" }> =>
      evaluation.kind === "eligible",
  );
  const logicalRepoCounts = countBy(
    eligibleEvaluations,
    evaluation => evaluation.mapping.logicalRepoId,
  );
  const canonicalPathCounts = countBy(
    eligibleEvaluations,
    evaluation => evaluation.canonicalPath,
  );

  for (const evaluation of evaluations) {
    if (evaluation.kind === "rejected") {
      proposals.push(evaluation.proposal);
      continue;
    }

    const { mapping, candidate, canonicalPath } = evaluation;

    if ((logicalRepoCounts.get(mapping.logicalRepoId) ?? 0) > 1) {
      proposals.push(rejectedProposal(mapping, "APPROVED", "DUPLICATE_LOGICAL_REPO"));
      continue;
    }

    if ((canonicalPathCounts.get(canonicalPath) ?? 0) > 1) {
      proposals.push(rejectedProposal(mapping, "APPROVED", "EXPLICIT_ROOT_CONFLICT"));
      continue;
    }

    if (aliases.has(candidate.alias)) {
      proposals.push(rejectedProposal(mapping, "APPROVED", "ALIAS_CONFLICT"));
      continue;
    }

    const existingAliasForPath = rootRealPaths.get(canonicalPath);
    if (existingAliasForPath && existingAliasForPath !== candidate.alias) {
      proposals.push(rejectedProposal(mapping, "APPROVED", "EXPLICIT_ROOT_CONFLICT"));
      continue;
    }

    rootRealPaths.set(canonicalPath, candidate.alias);
    aliases.add(candidate.alias);
    activatedRoots.push(candidate);
    proposals.push({
      alias: mapping.alias,
      logicalRepoId: mapping.logicalRepoId,
      deviceId: mapping.deviceId,
      workspaceId: mapping.workspaceId,
      proposalState: "PROPOSED",
      approvalState: "APPROVED",
      activationState: "ACTIVE_ROOT",
    });
  }

  return { config: withActivatedRoots(config, activatedRoots), proposals };
}

export async function activateApprovedStartupRoots(config: AppConfig): Promise<AppConfig> {
  if (config.accessExchangeMode || config.pluginMcpOAuth) {
    let validation: StartupRootActivationResult;
    try {
      validation = await buildStartupRootActivation(
        { ...config, explicitConfiguredRoots: [] },
      );
    } catch {
      throw new Error("MANAGED_REPOSITORY_AUTHORITY_INVALID");
    }
    const planloopProposals = validation.proposals.filter(proposal => proposal.alias === "planloop");
    const validatedPlanloopRoots = validation.config.activeStartupRoots.filter(
      root => root.alias === "planloop" && root.rootLabel === "PLANLOOP",
    );
    const bootstrapRoots = config.explicitConfiguredRoots;
    if (
      planloopProposals.length !== 1 ||
      planloopProposals[0]?.activationState !== "ACTIVE_ROOT" ||
      validatedPlanloopRoots.length !== 1 ||
      bootstrapRoots.length !== 1
    ) {
      throw new Error("MANAGED_REPOSITORY_AUTHORITY_INVALID");
    }
    const validatedPlanloopRoot = validatedPlanloopRoots[0] as RootConfig;
    const bootstrapRoot = bootstrapRoots[0] as RootConfig;
    let bootstrapRealPath: string;
    try {
      bootstrapRealPath = await fs.realpath(bootstrapRoot.path);
    } catch {
      throw new Error("MANAGED_REPOSITORY_AUTHORITY_INVALID");
    }
    if (
      bootstrapRoot.alias !== "planloop" ||
      bootstrapRoot.rootLabel !== "PLANLOOP" ||
      !path.isAbsolute(bootstrapRoot.path) ||
      bootstrapRoot.path !== validatedPlanloopRoot.path ||
      bootstrapRealPath !== validatedPlanloopRoot.path
    ) {
      throw new Error("MANAGED_REPOSITORY_AUTHORITY_INVALID");
    }
    // Public managed routing keeps one non-authoritative bootstrap root in the
    // process profile. Every filesystem request is rebound from the validated
    // mapping file after Cloud capability introspection; declared repos are
    // never promoted into ambient/global startup roots.
    return {
      ...config,
      root: validatedPlanloopRoot.path,
      rootLabel: "PLANLOOP",
      roots: [validatedPlanloopRoot],
      explicitConfiguredRoots: [validatedPlanloopRoot],
      fallbackRoot: validatedPlanloopRoot,
      activeStartupRoots: [validatedPlanloopRoot],
      explicitRootMappingsConfigured: true,
    };
  }
  return (await buildStartupRootActivation(config)).config;
}
