import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { createServer as createHttpsServer, request as httpsRequest, type Server as HttpsServer } from "node:https";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import type { AuthoritySnapshotRequest } from "@planloop/shared-contracts";
import { canonicalAuthoritySnapshotRequestBytes } from "@planloop/shared-contracts";
import {
  bindRepository,
  createControlSession,
  InMemoryControlPlaneStore,
  issueReadonlyCapability,
  setActiveGoal,
  type ControlSessionRecord,
} from "../../src/controlPlaneService.js";
import { InMemoryDeviceStore, type DeviceRecord } from "../../src/deviceService.js";
import { InMemoryAuthoritySnapshotStore } from "../../src/authoritySnapshotService.js";
import { buildCloudApp } from "../../src/app.js";
import { InMemoryProviderCandidateStore } from "../../src/providerBinding.js";

export const CROSS_LANE_FIXTURE = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  membershipId: "00000000-0000-4000-8000-000000000003",
  deviceId: "00000000-0000-4000-8000-000000000004",
  repositoryId: "00000000-0000-4000-8000-000000000005",
  activeGoalRef: "PL_CONTROL_PLANE_G1",
  projectRef: "project_ref-01",
  privateKeyB64URL: "ABEiM0RVZneImaq7zN3u_wARIjNEVWZ3iJmqu8zd7v8",
} as const;

const PRIVATE_KEY_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const HTTPS_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDKli1uFzhbwbVc
odNUibX6v41w4tKGzVRiGkwNwNzEQJDfeToz3kSL/FstVOvLOxl4TqAVUEQ0RAid
X5ZTyekSTTmnaT7Nr5/w7SW1teHLmUOJ80drgjXJU6qOBLEBaPDLSHwk5B0dpO0k
QdmE/1w521uzdOmlkWctsZnnG6oL5UrrOXDsAXALVmO5aLja/YWGRnrb/fDN1NOi
tNuq7Po5U0gDZYUNwZx5+eLcDutoR8yra1NTXXxKHFriRux6Evji+gUypORf/2ek
6J4fEjEhArn+mRX9JTDVi/dsYNJCPrpp8muPDGzGdPBm14IhsB2y5v9CSjduwKHl
6OEOkTKdAgMBAAECggEACZ51VEGafbLWIWqWnfA2+YuwU9CVRezIaasNeuayJMhb
CJ1ZL97JGut1ydJ7Kqho9m8nRzPLNT8YuJ4yBVL0M9gCWYpT/tCss7QS4wyahsAF
dq6cMMTbOG62Ta132RUKP+C2ckr5fe+Xie3tfdThJGcftMbjlCayAzeoUtKbsZpR
IjcXQZKdercupiWW7deKWYP8YhICjJ6wPa5ABA1ePbei2f/GkxeJJlSu/o29wshI
DYL3Axj6kXTJZ7BuZMzc1X5s95DGRNLaq/DrPkpkx+N9xBR8lenuN7kp+JHDsSy1
G2x+7Fe5yzGQvLKUIKI1AGlRs23LISPNSsrkUvgUyQKBgQDnBrWPkCLlEK/J8C1T
acZZZN9FyTBpid2hTijFKkDlXANaLnAFBzGg+PdmzBTB43rZREd7fogMhuG1lQ83
ABp/CwOGeIonUS7LM1hPwTA1fmKP9A2rqV5TdyC73GrwP+3xbWPVZIbhg6wCYsj+
mih+PtgLzNYwSWq6TEf3X9BTOQKBgQDgfHJ7mXVGkOGELxoxzbq0V6xHw7CKEpBv
COwe3oJjYhAk+2N8yXK8jweZhAS/vVtfJqPKK2wjsJttAtwtkePGOLCMlwm+ON1c
+DBtXWX/eonQxg46zfxeqYT8xaRfww8hyPIFYuJU/Zu/0iJ6dl6plU9L6yOlf4yJ
akSJMVemhQKBgQCD5za+cwMZWf+kAnc+isPuwkMgKxBzEX3y3Rc2CzvmODTJxn26
wTK6v6sxjA/F68V2Sx+tCL9Qt6oi7Ko1Mt/t7THkEup+LEHVTsl7L8gAotpPan5r
plXuvbN4zw5XgYivMU+wxKamF3GcIx6zDv1Tpzne8uLPyvsexvLH8HKXMQKBgQC0
E6BSffuRq878FjzRDtNir6HHv7byS4oJSAMBkETQLG3+/JoGFCMyFxplj32vwdp2
LazeFI8e4iEMBWtSMuGgtQELBm4OZddNKNrQIEgd9NJw4y+vBGYaGapQissc9oBA
/c0HfRdKTlaOPabizemJ5/hAUlO6AuNdqB1qYGaLcQKBgQDW7BBPAN8MiOnJlTWG
jlSpWWRDI5MgEmmnXpiJ8dIyHjDLXSBnmBBoGYMcTnD+ZO+BvIQa7W55nX+3TgdD
LSwjGnXbiLLuNvKqICGVfRJ3+akHiY3g7zLAzkup/A3V3q6WB9TFy/UiIZJuokVU
JLUB+BywKKs+QTIEvn3yAWs1fQ==
-----END PRIVATE KEY-----`;
const HTTPS_CERT = `-----BEGIN CERTIFICATE-----
MIIDKTCCAhGgAwIBAgIURfL44ZcZh9gsJ7womIQSoKHbowswDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIwNTEwMTIyM1oXDTI4MTIw
NDEwMTIyM1owFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAypYtbhc4W8G1XKHTVIm1+r+NcOLShs1UYhpMDcDcxECQ
33k6M95Ei/xbLVTryzsZeE6gFVBENEQInV+WU8npEk05p2k+za+f8O0ltbXhy5lD
ifNHa4I1yVOqjgSxAWjwy0h8JOQdHaTtJEHZhP9cOdtbs3TppZFnLbGZ5xuqC+VK
6zlw7AFwC1ZjuWi42v2FhkZ62/3wzdTTorTbquz6OVNIA2WFDcGcefni3A7raEfM
q2tTU118Shxa4kbsehL44voFMqTkX/9npOieHxIxIQK5/pkV/SUw1Yv3bGDSQj66
afJrjwxsxnTwZteCIbAdsub/Qko3bsCh5ejhDpEynQIDAQABo3MwcTAdBgNVHQ4E
FgQUSc6bmfdQS5hD8q+2TcFProWiuX8wGgYDVR0RBBMwEYIJbG9jYWxob3N0hwR/
AAABMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgKkMBMGA1UdJQQMMAoG
CCsGAQUFBwMBMA0GCSqGSIb3DQEBCwUAA4IBAQC1NBrB6HShtTrsqQ8uwmja42jn
7X/WMLdefPiSjQsZr6N/KyrJLvNY0wvnRFFlaYJifZ4CfG0jsW47GAOqSzgkKefp
R5wZKfkQag9/impx9dQNpGROsbHQwB5j4M6E8EKQdLbpv6PHGZNGBxEfRkWq1hPp
tsSZLG+hVEVzbGlXSHZFLTKz3BOMHP1TlL3HofN9fCaeUjA93ydnOHuyHm8QtLTm
km8RUnvr8mX/AehiKm/FS2YDyrkFT4lDA4XOoeQX4OCWmzc/uRbaYjC7k0JvEsEZ
dTmzrc52Xlsp5pSILTUEFS5Uf+kTrz9m4xDmoBapWMZ8zE5gl6B4dFwMAYrc
-----END CERTIFICATE-----`;

export class DeviceAwareControlPlaneStore extends InMemoryControlPlaneStore {
  constructor(private readonly devices: InMemoryDeviceStore) {
    super();
  }

  override async isDeviceActive(deviceId: string, workspaceId: string): Promise<boolean> {
    const device = await this.devices.getDevice(deviceId);
    return device?.workspaceId === workspaceId && device.status === "ACTIVE";
  }
}

export interface CrossLaneCloudFixture {
  cloud: Awaited<ReturnType<typeof buildCloudApp>>;
  httpsServer: HttpsServer;
  cloudURL: string;
  device: DeviceRecord;
  session: ControlSessionRecord;
  authorityRevision: number;
  capabilityId: string;
  capabilityToken: string;
  repositoryRoot: string;
  testCaCertificatePath: string;
  canonicalRepoPathHash: string;
  privateKey: ReturnType<typeof createPrivateKey>;
  devices: InMemoryDeviceStore;
  controlPlane: DeviceAwareControlPlaneStore;
}

function fixturePrivateKey() {
  return createPrivateKey({ key: Buffer.concat([PRIVATE_KEY_PREFIX, Buffer.from(CROSS_LANE_FIXTURE.privateKeyB64URL, "base64url")]), format: "der", type: "pkcs8" });
}

function fixturePublicKeyPem(): string {
  return createPublicKey(fixturePrivateKey()).export({ type: "spki", format: "pem" }).toString();
}

export async function createCrossLaneCloudFixture(): Promise<CrossLaneCloudFixture> {
  const repositoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "planloop-cross-lane-authority-"));
  const testCaCertificatePath = path.join(repositoryRoot, "cross-lane-test-ca.pem");
  await fs.writeFile(testCaCertificatePath, HTTPS_CERT, { encoding: "utf8", mode: 0o644 });
  await fs.writeFile(path.join(repositoryRoot, "README.md"), "cross-lane-bound\n", "utf8");
  const canonicalRepoPathHash = createHash("sha256").update(await fs.realpath(repositoryRoot)).digest("hex");
  const devices = new InMemoryDeviceStore();
  const device: DeviceRecord = {
    id: CROSS_LANE_FIXTURE.deviceId,
    organizationId: CROSS_LANE_FIXTURE.organizationId,
    workspaceId: CROSS_LANE_FIXTURE.workspaceId,
    membershipId: CROSS_LANE_FIXTURE.membershipId,
    publicKeyPem: fixturePublicKeyPem(),
    status: "ACTIVE",
    lastHeartbeatAt: null,
  };
  await devices.saveDevice(device);

  const controlPlane = new DeviceAwareControlPlaneStore(devices);
  controlPlane.addMembership(CROSS_LANE_FIXTURE.membershipId);
  controlPlane.addRepository({
    id: CROSS_LANE_FIXTURE.repositoryId,
    organizationId: CROSS_LANE_FIXTURE.organizationId,
    workspaceId: CROSS_LANE_FIXTURE.workspaceId,
    logicalKey: "planloop",
    displayName: "PlanLoop",
    normalizedRemoteIdentity: "github.com/SaiHoninbo/PlanLoop",
    status: "ACTIVE",
  });
  controlPlane.addMembershipRepositoryAssignment(CROSS_LANE_FIXTURE.membershipId, CROSS_LANE_FIXTURE.repositoryId);
  controlPlane.addDeviceRepositoryDeclaration(
    CROSS_LANE_FIXTURE.membershipId,
    CROSS_LANE_FIXTURE.repositoryId,
    CROSS_LANE_FIXTURE.workspaceId,
    CROSS_LANE_FIXTURE.deviceId,
    {
      canonicalAlias: "bound",
      canonicalRepoPathHash,
      locationRevision: 1,
      registryRevision: 1,
    },
  );
  const human = {
    subject: "cross-lane-human",
    normalizedIssuer: "https://idp.example",
    organizationId: CROSS_LANE_FIXTURE.organizationId,
    membershipId: CROSS_LANE_FIXTURE.membershipId,
    membershipActive: true,
    providerBindingId: "cross-lane-binding",
    tenantClaimValue: null,
    claims: {},
    userId: "cross-lane-human",
  };
  const now = Date.now();
  let session = await createControlSession(human, {
    workspaceId: CROSS_LANE_FIXTURE.workspaceId,
    deviceId: CROSS_LANE_FIXTURE.deviceId,
    membershipId: CROSS_LANE_FIXTURE.membershipId,
    projectRef: CROSS_LANE_FIXTURE.projectRef,
  }, controlPlane, devices, now);
  session = await bindRepository(session.id, CROSS_LANE_FIXTURE.repositoryId, controlPlane, now);
  session = await setActiveGoal(session.id, CROSS_LANE_FIXTURE.activeGoalRef, controlPlane, now);
  const issued = await issueReadonlyCapability(session.id, { ttlSeconds: 120 }, controlPlane, now);
  const cloud = buildCloudApp({
    providerStore: new InMemoryProviderCandidateStore([]),
    deviceStore: devices,
    controlPlaneStore: controlPlane,
    authoritySnapshotStore: new InMemoryAuthoritySnapshotStore(controlPlane, devices),
    resolveMembership: async () => ({ membershipActive: true, role: "workspace_owner", membershipId: CROSS_LANE_FIXTURE.membershipId, userId: "cross-lane-human" }),
  });
  await cloud.ready();
  const httpsServer = createHttpsServer({ key: HTTPS_KEY, cert: HTTPS_CERT }, (request, response) => {
    cloud.server.emit("request", request, response);
  });
  await new Promise<void>((resolve, reject) => {
    httpsServer.once("error", reject);
    httpsServer.listen(0, "127.0.0.1", () => resolve());
  });
  const address = httpsServer.address() as AddressInfo;
  return {
    cloud,
    httpsServer,
    cloudURL: `https://127.0.0.1:${address.port}`,
    device,
    session,
    authorityRevision: session.authorityRevision,
    capabilityId: issued.capabilityId,
    capabilityToken: issued.token,
    repositoryRoot,
    testCaCertificatePath,
    canonicalRepoPathHash,
    privateKey: fixturePrivateKey(),
    devices,
    controlPlane,
  };
}

export async function closeCrossLaneCloudFixture(fixture: CrossLaneCloudFixture): Promise<void> {
  await new Promise<void>(resolve => fixture.httpsServer.close(() => resolve()));
  await fixture.cloud.close();
  await fs.rm(fixture.repositoryRoot, { recursive: true, force: true });
}

export function fixtureEnvironment(fixture: CrossLaneCloudFixture): Record<string, string> {
  return {
    NODE_EXTRA_CA_CERTS: fixture.testCaCertificatePath,
    PLANLOOP_CROSS_LANE_TEST_CA_CERTIFICATE: fixture.testCaCertificatePath,
    PLANLOOP_CROSS_LANE_CLOUD_URL: fixture.cloudURL,
    PLANLOOP_CROSS_LANE_CAPABILITY: fixture.capabilityToken,
    PLANLOOP_CROSS_LANE_DEVICE_ID: fixture.device.id,
    PLANLOOP_CROSS_LANE_SESSION_ID: fixture.session.id,
    PLANLOOP_CROSS_LANE_AUTHORITY_REVISION: String(fixture.authorityRevision),
    PLANLOOP_CROSS_LANE_WORKSPACE_ID: fixture.device.workspaceId,
    PLANLOOP_CROSS_LANE_REPOSITORY_ID: CROSS_LANE_FIXTURE.repositoryId,
    PLANLOOP_CROSS_LANE_ACTIVE_GOAL_REF: CROSS_LANE_FIXTURE.activeGoalRef,
    PLANLOOP_CROSS_LANE_REPOSITORY_ROOT: fixture.repositoryRoot,
    PLANLOOP_CROSS_LANE_CANONICAL_REPO_PATH_HASH: fixture.canonicalRepoPathHash,
    PLANLOOP_CROSS_LANE_LOCATION_REVISION: "1",
    PLANLOOP_CROSS_LANE_REGISTRY_REVISION: "1",
    FIXTURE_PRIVATE_KEY_B64URL: CROSS_LANE_FIXTURE.privateKeyB64URL,
  };
}

export function signAuthoritySnapshotRequest(
  fixture: CrossLaneCloudFixture,
  overrides: Partial<Omit<AuthoritySnapshotRequest, "deviceKeySignature">> = {},
): AuthoritySnapshotRequest {
  const request: Omit<AuthoritySnapshotRequest, "deviceKeySignature"> = {
    snapshotRequestVersion: 1,
    deviceId: fixture.device.id,
    sessionId: fixture.session.id,
    requestId: `cross-lane-${Date.now()}`,
    runId: "cross-lane-run",
    purpose: "HANDOFF_COMPILE",
    expectedAuthorityRevision: fixture.authorityRevision,
    issuedAt: new Date().toISOString(),
    nonce: `cross-lane-${Date.now()}-nonce`,
    httpMethod: "POST",
    requestPath: `/v1/control-sessions/${fixture.session.id}/authority-snapshot`,
    ...overrides,
  };
  return { ...request, deviceKeySignature: sign(null, Buffer.from(canonicalAuthoritySnapshotRequestBytes(request)), fixture.privateKey).toString("base64url") };
}

export async function httpsJson(
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const parsed = new URL(url);
  return await new Promise((resolve, reject) => {
    const request = httpsRequest({ hostname: parsed.hostname, port: parsed.port, path: `${parsed.pathname}${parsed.search}`, method, ca: HTTPS_CERT, rejectUnauthorized: true, headers: { "content-type": "application/json", ...headers } }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      response.on("end", () => {
        try {
          resolve({ statusCode: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> });
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}

export interface ChildRunOptions {
  label: string;
  readyFile: string;
  startupTimeoutMs?: number;
  executionTimeoutMs?: number;
}

export interface ChildResult {
  label: string;
  pid: number | null;
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  startedAt: string;
  readyAt: string | null;
  endedAt: string;
  startupTimedOut: boolean;
  executionTimedOut: boolean;
  termination: {
    requested: boolean;
    signal: NodeJS.Signals | null;
    forced: boolean;
    processGroupAliveAfter: boolean | null;
  };
}

interface ChildCloseResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function watchReadyFile(filePath: string, timeoutMs: number): { promise: Promise<number>; cancel: () => void } {
  let timer: NodeJS.Timeout | undefined;
  let cancelled = false;
  const startedAt = Date.now();
  let resolveReady!: (value: number) => void;
  let rejectReady!: (error: Error) => void;
  const promise = new Promise<number>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const poll = async (): Promise<void> => {
    if (cancelled) return;
    try {
      await fs.access(filePath);
      if (!cancelled) {
        cancelled = true;
        if (timer) clearTimeout(timer);
        resolveReady(Date.now());
      }
      return;
    } catch {
      if (Date.now() - startedAt >= timeoutMs) {
        cancelled = true;
        rejectReady(new Error(`readiness timeout after ${timeoutMs}ms: ${filePath}`));
        return;
      }
    }
    timer = setTimeout(() => void poll(), 50);
  };

  void poll();
  return {
    promise,
    cancel: () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    },
  };
}

function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): boolean {
  const pid = child.pid;
  if (pid === undefined || pid === null) return child.kill(signal);
  if (process.platform === "win32") return child.kill(signal);
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

function processGroupAlive(pid: number | null): boolean | null {
  if (pid === null || process.platform === "win32") return null;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ESRCH" ? false : null;
  }
}

async function terminateChild(
  child: ChildProcess,
  closePromise: Promise<ChildCloseResult>,
): Promise<{ close: ChildCloseResult; requested: boolean; signal: NodeJS.Signals; forced: boolean; processGroupAliveAfter: boolean | null }> {
  const requested = signalProcessGroup(child, "SIGTERM");
  let close = await Promise.race([
    closePromise,
    delay(2_000).then(() => undefined),
  ]);
  let forced = false;
  if (!close) {
    forced = true;
    signalProcessGroup(child, "SIGKILL");
    close = await Promise.race([
      closePromise,
      delay(2_000).then(() => ({ code: null, signal: "SIGKILL" as NodeJS.Signals })),
    ]);
  }
  await delay(100);
  return {
    close,
    requested,
    signal: forced ? "SIGKILL" : "SIGTERM",
    forced,
    processGroupAliveAfter: processGroupAlive(child.pid ?? null),
  };
}

export async function runChild(
  command: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
  options: ChildRunOptions,
): Promise<ChildResult> {
  const startupTimeoutMs = options.startupTimeoutMs ?? 30_000;
  const executionTimeoutMs = options.executionTimeoutMs ?? 120_000;
  await fs.rm(options.readyFile, { force: true });
  const startedAt = new Date().toISOString();
  const child: ChildProcess = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env, PLANLOOP_CROSS_LANE_READY_FILE: options.readyFile },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout?.on("data", chunk => stdout.push(Buffer.from(chunk)));
  child.stderr?.on("data", chunk => stderr.push(Buffer.from(chunk)));
  const closePromise = new Promise<ChildCloseResult>(resolve => {
    child.once("error", error => {
      stderr.push(Buffer.from(`spawn error: ${error instanceof Error ? error.message : String(error)}\n`));
      resolve({ code: null, signal: null });
    });
    child.once("close", (code, signal) => resolve({ code, signal }));
  });

  const readiness = watchReadyFile(options.readyFile, startupTimeoutMs);
  const readinessOutcome = readiness.promise
    .then(readyAt => ({ kind: "ready" as const, readyAt }))
    .catch(error => ({ kind: "timeout" as const, error: error instanceof Error ? error.message : String(error) }));
  const startup = await Promise.race([
    readinessOutcome,
    closePromise.then(close => ({ kind: "closed" as const, close })),
  ]);
  readiness.cancel();

  let readyAt: string | null = null;
  let close: ChildCloseResult;
  let startupTimedOut = false;
  let executionTimedOut = false;
  let termination: ChildResult["termination"] = {
    requested: false,
    signal: null,
    forced: false,
    processGroupAliveAfter: null,
  };

  if (startup.kind === "ready") {
    readyAt = new Date(startup.readyAt).toISOString();
    const execution = await Promise.race([
      closePromise.then(closeResult => ({ kind: "closed" as const, close: closeResult })),
      delay(executionTimeoutMs).then(() => ({ kind: "timeout" as const })),
    ]);
    if (execution.kind === "timeout") {
      executionTimedOut = true;
      const stopped = await terminateChild(child, closePromise);
      close = stopped.close;
      termination = {
        requested: stopped.requested,
        signal: stopped.signal,
        forced: stopped.forced,
        processGroupAliveAfter: stopped.processGroupAliveAfter,
      };
    } else {
      close = execution.close;
    }
  } else if (startup.kind === "timeout") {
    startupTimedOut = true;
    const stopped = await terminateChild(child, closePromise);
    close = stopped.close;
    termination = {
      requested: stopped.requested,
      signal: stopped.signal,
      forced: stopped.forced,
      processGroupAliveAfter: stopped.processGroupAliveAfter,
    };
  } else {
    close = startup.close;
  }

  return {
    label: options.label,
    pid: child.pid ?? null,
    code: close.code,
    signal: close.signal,
    stdout: Buffer.concat(stdout).toString("utf8"),
    stderr: Buffer.concat(stderr).toString("utf8"),
    startedAt,
    readyAt,
    endedAt: new Date().toISOString(),
    startupTimedOut,
    executionTimedOut,
    termination,
  };
}
