import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertHumanPasswordTerminal, readFinalOwnerPassword, readHiddenSecretBytes } from "../src/nativeOwnerPasswordBootstrapInput.js";

class FakeInput extends EventEmitter {
  isTTY = true;
  isRaw = false;
  readableFlowing: boolean | null = null;
  paused = true;
  modes: boolean[] = [];
  setRawMode(raw: boolean) { this.isRaw = raw; this.modes.push(raw); return this; }
  isPaused() { return this.paused; }
  resume() { this.paused = false; this.readableFlowing = true; return this; }
  pause() { this.paused = true; this.readableFlowing = false; return this; }
}
function terminal(responses: Buffer[] = []) {
  const input = new FakeInput();
  let outputText = "";
  const output = {
    isTTY: true,
    write(text: string) {
      outputText += text;
      if (text.endsWith(": ")) {
        const response = responses.shift();
        if (response) queueMicrotask(() => input.emit("data", response));
      }
      return true;
    },
  };
  return { input, output, tty: { input, output } as any, text: () => outputText };
}

describe("human-only first password terminal input", () => {
  it("disables echo before input, handles UTF-8 backspace, wipes input chunks and restores the terminal", async () => {
    const term = terminal();
    const reading = readHiddenSecretBytes(term.tty, "Hidden: ");
    expect(term.input.isRaw).toBe(true);
    const chunk = Buffer.from("owner-password-界\x7f好\r", "utf8");
    term.input.emit("data", chunk);
    const secret = await reading;
    expect(secret.toString("utf8")).toBe("owner-password-好");
    expect(chunk.every(byte => byte === 0)).toBe(true);
    expect(term.text()).toBe("Hidden: \n");
    expect(term.input.isRaw).toBe(false);
    expect(term.input.isPaused()).toBe(true);
    expect(term.input.listenerCount("data")).toBe(0);
    secret.fill(0);
  });

  it("takes a confirmed final password without exposing it in the prompt or terminal output", async () => {
    const first = Buffer.from("confirmed final password\r");
    const second = Buffer.from("confirmed final password\r");
    const term = terminal([first, second]);
    const secret = await readFinalOwnerPassword(term.tty);
    expect(secret.value).toBe("confirmed final password");
    expect(term.text()).not.toContain(secret.value);
    expect(term.input.modes).toEqual([true, false, true, false]);
    expect(first.every(byte => byte === 0)).toBe(true);
    expect(second.every(byte => byte === 0)).toBe(true);
    secret.value = "";
  });

  it("rejects mismatched confirmation and clears both inputs", async () => {
    const first = Buffer.from("confirmed final password\r");
    const second = Buffer.from("different final password\r");
    const term = terminal([first, second]);
    await expect(readFinalOwnerPassword(term.tty)).rejects.toMatchObject({ code: "NATIVE_OWNER_PASSWORD_BOOTSTRAP_INPUT_CANCELLED" });
    expect(first.every(byte => byte === 0)).toBe(true);
    expect(second.every(byte => byte === 0)).toBe(true);
    expect(term.input.isRaw).toBe(false);
  });

  it.each(["controlC", "controlD", "signal", "end", "oversized", "escape"])("cancels %s safely and restores raw mode", async (kind) => {
    const term = terminal();
    const reading = readHiddenSecretBytes(term.tty, "Hidden: ");
    const rejected = expect(reading).rejects.toMatchObject({ code: "NATIVE_OWNER_PASSWORD_BOOTSTRAP_INPUT_CANCELLED" });
    if (kind === "signal") process.emit("SIGINT");
    else if (kind === "end") term.input.emit("end");
    else term.input.emit("data", Buffer.from(kind === "controlC" ? "partial\x03" : kind === "controlD" ? "partial\x04" : kind === "oversized" ? "X".repeat(513) : "partial\x1b[A"));
    await rejected;
    expect(term.input.isRaw).toBe(false);
    expect(term.input.listenerCount("data")).toBe(0);
    expect(term.text()).not.toContain("partial");
  });

  it("refuses redirected stdin or competing input readers before touching terminal state", async () => {
    const term = terminal();
    term.input.isTTY = false;
    expect(() => assertHumanPasswordTerminal(term.tty)).toThrow("human-controlled interactive terminal");
    await expect(readHiddenSecretBytes(term.tty, "Hidden: ")).rejects.toMatchObject({ code: "NATIVE_OWNER_PASSWORD_BOOTSTRAP_TTY_REQUIRED" });
    expect(term.input.modes).toEqual([]);
    expect(term.text()).toBe("");
    term.input.isTTY = true;
    term.input.on("data", () => undefined);
    expect(() => assertHumanPasswordTerminal(term.tty)).toThrow();
  });

  it("the real command rejects secret argv and piped input with redacted errors", async () => {
    const path = fileURLToPath(new URL("../src/nativeOwnerPasswordBootstrapCommand.ts", import.meta.url));
    for (const args of [["bootstrap", "argv-secret-final-password"], ["bootstrap"]]) {
      try {
        await promisify(execFile)(process.execPath, ["--import", "tsx", path, ...args], { env: { PATH: process.env.PATH }, timeout: 15_000 });
        throw new Error("the command unexpectedly succeeded");
      } catch (error: any) {
        expect(error.code).toBe(1);
        expect(error.stdout).toBe("");
        expect(error.stderr).toMatch(/^NATIVE_OWNER_PASSWORD_BOOTSTRAP_(FAILED|TTY_REQUIRED)\n$/u);
        expect(error.stderr).not.toContain("argv-secret-final-password");
      }
    }
  });
});
