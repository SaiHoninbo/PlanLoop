import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { createInterface, type Interface } from "node:readline";
import { validateExecutorProcessIdentityV1, type ExecutorProcessIdentityV1 } from "./orphanDispositionEvidence.js";
import {
  readLocalExecutorProcessIdentityV1,
  hasExactLocalExecutorProcessIdentityV1,
  signalLocalExecutorProcessGroupV1,
  verifyLocalExecutorProcessGroupStoppedV1,
  type LocalExecutorProcessIdentityV1,
} from "./localProcessRecoverySafety.js";

export type JsonRpcId = number | string;
export type JsonRpcMessage = Record<string, unknown>;
export type JsonRpcNotificationHandler = (message: JsonRpcMessage) => void;

export interface CodexAppServerProcessOptions {
  binaryPath: string;
  cwd: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  spawnImpl?: typeof spawn;
  /** Trusted OS/Supervisor adapter; absent means process identity is NOT_PROVEN. */
  executorProcessIdentityReader?: (input: { pid: number; cwd: string; spawnedAt: string }) => Promise<ExecutorProcessIdentityV1 | null>;
}

export interface CodexAppServerTransport {
  /** Called after spawn but before initialize, so recovery identity is durable before App Server work begins. */
  start?(afterSpawn?: () => Promise<void>): Promise<void>;
  readExecutorProcessIdentity?(): Promise<ExecutorProcessIdentityV1 | null>;
  readLocalExecutorProcessIdentity?(): Promise<LocalExecutorProcessIdentityV1 | null>;
  shutdown?(): Promise<void>;
  request(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<JsonRpcMessage>;
  notify(method: string, params: Record<string, unknown>): void;
  onNotification(handler: JsonRpcNotificationHandler): () => void;
  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void;
  close(): void;
}

export class CodexAppServerExitError extends Error {
  constructor(public readonly code: number | null, public readonly signal: NodeJS.Signals | null) {
    super(`Codex app-server exited before the execution turn became terminal (code=${code ?? "null"}, signal=${signal ?? "null"}).`);
    this.name = "CodexAppServerExitError";
  }
}

function safeStderr(value: string): string {
  return value.replace(/(authorization|bearer|token|secret|password)\s*[:=]\s*[^\s]+/giu, "$1=[REDACTED]").slice(0, 8_192);
}

function resultOf(message: JsonRpcMessage): JsonRpcMessage {
  if (message.error && typeof message.error === "object") throw new Error(`Codex app-server RPC error: ${JSON.stringify(message.error)}`);
  const result = message.result;
  return result && typeof result === "object" ? result as JsonRpcMessage : {};
}

export class CodexAppServerProcess implements CodexAppServerTransport {
  private readonly spawnImpl: typeof spawn;
  private readonly timeoutMs: number;
  private child?: ChildProcessWithoutNullStreams;
  private lines?: Interface;
  private nextId = 0;
  private readonly pending = new Map<JsonRpcId, { resolve: (message: JsonRpcMessage) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private readonly notificationHandlers = new Set<JsonRpcNotificationHandler>();
  private readonly exitHandlers = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();
  private exited = false;
  private exitNotified = false;
  private stderr = "";
  private spawnedAt?: string;
  private localProcessIdentity?: LocalExecutorProcessIdentityV1;

  constructor(private readonly options: CodexAppServerProcessOptions) {
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async start(afterSpawn?: () => Promise<void>): Promise<void> {
    if (this.child) throw new Error("Codex app-server process already started.");
    this.spawnedAt = new Date().toISOString();
    this.child = this.spawnImpl(this.options.binaryPath, ["app-server", "--stdio"], {
      cwd: this.options.cwd,
      env: this.options.env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => { this.stderr = safeStderr(`${this.stderr}${chunk}`); });
    this.child.on("error", error => {
      this.exited = true;
      this.failPending(error instanceof Error ? error : new Error(String(error)));
      this.notifyExit(null, null);
    });
    this.child.on("exit", (code, signal) => {
      this.exited = true;
      const error = new CodexAppServerExitError(code, signal);
      this.failPending(error);
      this.notifyExit(code, signal);
    });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on("line", line => this.receive(line));
    try {
      await afterSpawn?.();
      await this.request("initialize", { clientInfo: { name: "planloop-codex-companion", version: "0.1.0" }, capabilities: {} });
      this.notify("initialized", {});
    } catch (error) {
      try {
        await this.shutdown();
      } catch (shutdownError) {
        throw new AggregateError([error, shutdownError], `CODEX_APP_SERVER_START_FAILED_AND_SHUTDOWN_NOT_PROVEN: ${error instanceof Error ? error.message : String(error)}`);
      }
      throw error;
    }
  }

  async readExecutorProcessIdentity(): Promise<ExecutorProcessIdentityV1 | null> {
    const pid = this.child?.pid;
    if (!pid || !this.spawnedAt || !this.options.executorProcessIdentityReader) return null;
    const identity = await this.options.executorProcessIdentityReader({ pid, cwd: this.options.cwd, spawnedAt: this.spawnedAt });
    if (identity === null) return null;
    validateExecutorProcessIdentityV1(identity);
    if (identity.pid !== pid) throw new Error("EXECUTOR_PROCESS_IDENTITY_PID_MISMATCH");
    if (Date.parse(identity.observedAt) < Date.parse(this.spawnedAt)) throw new Error("EXECUTOR_PROCESS_IDENTITY_PRECEDES_SPAWN");
    return identity;
  }

  async readLocalExecutorProcessIdentity(): Promise<LocalExecutorProcessIdentityV1 | null> {
    const pid = this.child?.pid;
    if (!pid || !this.spawnedAt) return null;
    this.localProcessIdentity = await readLocalExecutorProcessIdentityV1({ pid, processGroupId: pid, workspacePath: this.options.cwd });
    return this.localProcessIdentity;
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = this.timeoutMs): Promise<JsonRpcMessage> {
    if (!this.child || this.exited) return Promise.reject(new CodexAppServerExitError(null, null));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex app-server RPC timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    if (!this.child || this.exited) throw new CodexAppServerExitError(null, null);
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  onNotification(handler: JsonRpcNotificationHandler): () => void {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  onExit(handler: (code: number | null, signal: NodeJS.Signals | null) => void): () => void {
    this.exitHandlers.add(handler);
    return () => this.exitHandlers.delete(handler);
  }

  getSafeStderr(): string { return this.stderr; }

  close(): void {
    this.lines?.close();
    if (!this.child || this.exited) return;
    const pid = this.child.pid;
    if (pid && process.platform !== "win32") {
      try { process.kill(-pid, "SIGTERM"); } catch { this.child.kill("SIGTERM"); }
    } else {
      this.child.kill("SIGTERM");
    }
  }

  async shutdown(): Promise<void> {
    const child = this.child;
    if (!child) return;
    const identity = this.localProcessIdentity;
    const exactIdentity = identity && hasExactLocalExecutorProcessIdentityV1(identity) ? identity : null;
    const waitForExit = async (milliseconds: number): Promise<void> => {
      if (this.exited || child.exitCode !== null) return;
      await Promise.race([
        once(child, "exit").then(() => undefined),
        new Promise<void>(resolve => setTimeout(resolve, milliseconds)),
      ]);
    };
    if (!this.exited) {
      if (exactIdentity) {
        const result = await signalLocalExecutorProcessGroupV1(exactIdentity, "SIGTERM");
        if (result === "NOT_PROVEN") child.kill("SIGTERM");
      } else {
        // We own this direct child handle but cannot safely claim its process
        // group. Stop the child; recovery remains fail-closed without proof.
        child.kill("SIGTERM");
      }
    }
    await waitForExit(1_500);
    if (exactIdentity) {
      let state = await verifyLocalExecutorProcessGroupStoppedV1(exactIdentity);
      if (state !== "SAFE_TO_RESUME" && !this.exited) {
        const result = await signalLocalExecutorProcessGroupV1(exactIdentity, "SIGKILL");
        if (result === "NOT_PROVEN") child.kill("SIGKILL");
        await waitForExit(1_500);
        state = await verifyLocalExecutorProcessGroupStoppedV1(exactIdentity);
      }
      if (state !== "SAFE_TO_RESUME") throw new Error("CODEX_PROCESS_GROUP_TERMINATION_NOT_PROVEN");
      return;
    }
    if (!this.exited && child.exitCode === null) {
      child.kill("SIGKILL");
      await waitForExit(1_500);
    }
    if (!this.exited && child.exitCode === null) throw new Error("CODEX_PROCESS_GROUP_TERMINATION_NOT_PROVEN");
    if (process.platform !== "win32") throw new Error("CODEX_PROCESS_GROUP_IDENTITY_NOT_PROVEN");
  }

  private receive(line: string): void {
    if (!line.trim()) return;
    let message: JsonRpcMessage;
    try { message = JSON.parse(line) as JsonRpcMessage; } catch { return; }
    if (message.id !== undefined && this.pending.has(message.id as JsonRpcId)) {
      const item = this.pending.get(message.id as JsonRpcId)!;
      this.pending.delete(message.id as JsonRpcId);
      clearTimeout(item.timer);
      try { item.resolve(resultOf(message)); } catch (error) { item.reject(error instanceof Error ? error : new Error(String(error))); }
      return;
    }
    for (const handler of this.notificationHandlers) handler(message);
  }

  private failPending(error: Error): void {
    for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(error); }
    this.pending.clear();
  }

  private notifyExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitNotified) return;
    this.exitNotified = true;
    for (const handler of this.exitHandlers) handler(code, signal);
  }
}
