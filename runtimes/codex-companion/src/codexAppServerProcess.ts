import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";

export type JsonRpcId = number | string;
export type JsonRpcMessage = Record<string, unknown>;
export type JsonRpcNotificationHandler = (message: JsonRpcMessage) => void;

export interface CodexAppServerProcessOptions {
  binaryPath: string;
  cwd: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  spawnImpl?: typeof spawn;
}

export interface CodexAppServerTransport {
  start?(): Promise<void>;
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

  constructor(private readonly options: CodexAppServerProcessOptions) {
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async start(): Promise<void> {
    if (this.child) throw new Error("Codex app-server process already started.");
    this.child = this.spawnImpl(this.options.binaryPath, ["app-server", "--stdio"], { cwd: this.options.cwd, env: this.options.env, shell: false, stdio: ["pipe", "pipe", "pipe"] });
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
    await this.request("initialize", { clientInfo: { name: "planloop-codex-companion", version: "0.1.0" }, capabilities: {} });
    this.notify("initialized", {});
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
    if (this.child && !this.exited) this.child.kill("SIGTERM");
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
