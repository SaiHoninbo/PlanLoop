import { timingSafeEqual } from "node:crypto";
import type { ReadStream, WriteStream } from "node:tty";
import { TextDecoder } from "node:util";
import { CloudDomainError } from "./errors.js";
import { validatePasswordInput } from "./passwordAuthService.js";
import type { NativeOwnerPasswordSecret } from "./nativeOwnerPasswordBootstrapService.js";

type Terminal = { input: ReadStream; output: WriteStream };
const INPUT_TIMEOUT_MS = 300_000;
function cancelled(): CloudDomainError {
  return new CloudDomainError("NATIVE_OWNER_PASSWORD_BOOTSTRAP_INPUT_CANCELLED", "secret input was cancelled or invalid", 400);
}

export function assertHumanPasswordTerminal(terminal: Terminal): void {
  if (!terminal.input.isTTY || !terminal.output.isTTY || typeof terminal.input.setRawMode !== "function" || terminal.input.listenerCount("data") !== 0) {
    throw new CloudDomainError("NATIVE_OWNER_PASSWORD_BOOTSTRAP_TTY_REQUIRED", "password bootstrap requires a human-controlled interactive terminal", 400);
  }
}

/** No pipe fallback, no masking characters, no retained line history. Caller must wipe the returned buffer. */
export async function readHiddenSecretBytes(terminal: Terminal, prompt: string, maxBytes = 512): Promise<Buffer> {
  assertHumanPasswordTerminal(terminal);
  const input = terminal.input;
  const wasRaw = input.isRaw;
  const wasFlowing = input.readableFlowing;
  const bytes = Buffer.alloc(maxBytes);
  let length = 0;
  return new Promise<Buffer>((resolve, reject) => {
    let done = false;
    const cleanup = (): void => {
      clearTimeout(timer);
      input.off("data", onData);
      input.off("error", onAbort);
      input.off("end", onAbort);
      input.off("close", onAbort);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.off(signal, onAbort);
      input.setRawMode(wasRaw);
      // A fresh stdin starts in null flow state; do not leave our resumed TTY keeping the process alive.
      if (wasFlowing !== true) input.pause();
    };
    const finish = (success: boolean): void => {
      if (done) return;
      done = true;
      try {
        cleanup();
        terminal.output.write("\n");
        if (success) resolve(Buffer.from(bytes.subarray(0, length)));
        else reject(cancelled());
      } catch {
        reject(cancelled());
      } finally { bytes.fill(0); }
    };
    const onAbort = (): void => finish(false);
    const onData = (data: Buffer | string): void => {
      const chunk = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      try {
        for (const byte of chunk) {
          if (byte === 3 || byte === 4) { finish(false); return; }
          // A CRLF can arrive in separate chunks across two prompts. Its trailing LF
          // must not submit an empty next secret; LF still submits a nonempty line.
          if (byte === 10 && length === 0) continue;
          if (byte === 13 || byte === 10) { finish(true); return; }
          if (byte === 127 || byte === 8) {
            if (length > 0) {
              let start = length - 1;
              while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start -= 1;
              bytes.fill(0, start, length);
              length = start;
            }
          } else if (byte === 21) { bytes.fill(0); length = 0; }
          else if (byte < 32 || length === maxBytes) { finish(false); return; }
          else { bytes[length++] = byte; }
        }
      } finally { chunk.fill(0); }
    };
    const timer = setTimeout(onAbort, INPUT_TIMEOUT_MS);
    try {
      // Node's TTY raw mode disables OS echo before displaying the prompt.
      input.setRawMode(true);
      input.on("data", onData);
      input.once("error", onAbort);
      input.once("end", onAbort);
      input.once("close", onAbort);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, onAbort);
      terminal.output.write(prompt);
      input.resume();
    } catch { finish(false); }
  });
}

export async function readFinalOwnerPassword(terminal: Terminal): Promise<NativeOwnerPasswordSecret> {
  let passwordBytes: Buffer | undefined;
  let confirmation: Buffer | undefined;
  let password = "";
  try {
    passwordBytes = await readHiddenSecretBytes(terminal, "Set your final PlanLoop password (hidden): ");
    confirmation = await readHiddenSecretBytes(terminal, "Confirm your final PlanLoop password (hidden): ");
    if (passwordBytes.length !== confirmation.length || !timingSafeEqual(passwordBytes, confirmation)) throw cancelled();
    password = new TextDecoder("utf-8", { fatal: true }).decode(passwordBytes);
    validatePasswordInput(password);
    return { value: password };
  } finally {
    passwordBytes?.fill(0);
    confirmation?.fill(0);
    password = "";
  }
}
