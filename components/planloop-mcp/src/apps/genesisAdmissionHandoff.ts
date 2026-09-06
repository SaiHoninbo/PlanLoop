import type { Request, Response } from "express";

export const GENESIS_ADMISSION_HANDOFF_PATH = "/genesis/handoff" as const;

/**
 * Stateless HTTPS carrier page.  It never persists or forwards credentials;
 * the only value it carries is the typed, non-authoritative intent.  The
 * Desktop receiver is the security boundary and performs the authoritative
 * evidence re-check before any Genesis call.
 */
export const GENESIS_ADMISSION_HANDOFF_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <title>Open PlanLoop Desktop</title>
  <style>
    :root { color-scheme: light; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #f7f7f5; color: #252422; }
    body { margin: 0; padding: 32px 18px; }
    main { max-width: 620px; margin: 0 auto; display: grid; gap: 16px; }
    section { display: grid; gap: 10px; padding: 22px; border: 1px solid #ded9cf; border-radius: 14px; background: #fff; }
    h1 { margin: 0; font-size: 1.35rem; }
    p { margin: 0; line-height: 1.5; }
    .muted { color: #5f5d58; font-size: .9rem; }
    .notice { padding: 10px 12px; border-radius: 9px; background: #f7f5f0; font-size: .88rem; }
    button { width: fit-content; border: 1px solid #bdb7ad; border-radius: 8px; padding: 8px 12px; background: #252422; color: #fff; font: inherit; cursor: pointer; }
    button:disabled { cursor: default; opacity: .55; }
    code { overflow-wrap: anywhere; }
  </style>
</head>
<body>
  <main>
    <section>
      <h1>Open PlanLoop Desktop</h1>
      <p class="muted">This handoff carries only a non-authoritative Goal intent. PlanLoop Desktop will re-check the local repository and Cloud session before showing a final confirmation.</p>
      <div class="notice" id="status" role="status">Checking the bounded intent…</div>
      <button id="open" type="button" disabled>Open PlanLoop Desktop</button>
    </section>
  </main>
  <script>
    (() => {
      "use strict";
      const status = document.getElementById("status");
      const button = document.getElementById("open");
      // Fragments stay client-side. The Goal contract is never part of the
      // request URL seen by this server or an intermediate proxy.
      const encoded = new URLSearchParams(window.location.hash.slice(1)).get("intent");
      const safeStatus = value => { if (status) status.textContent = value; };
      const validEncoding = value => typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value) && value.length <= 24576;
      if (!validEncoding(encoded)) {
        safeStatus("The Genesis intent is missing or outside the bounded carrier format.");
        return;
      }
      try {
        const padding = "=".repeat((4 - encoded.length % 4) % 4);
        const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/") + padding);
        const json = decodeURIComponent(Array.from(binary, byte => "%" + byte.charCodeAt(0).toString(16).padStart(2, "0")).join(""));
        const parsed = JSON.parse(json);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.kind !== "planloop.genesis-admission-intent" || parsed.version !== 1) throw new Error("invalid intent");
        safeStatus("Intent is ready. Desktop will validate expiry, replay, repository claims, and Cloud authority again.");
        if (button) {
          button.disabled = false;
          button.addEventListener("click", () => {
            const deepLink = "planloop://genesis/admit?intent=" + encodeURIComponent(encoded);
            window.location.assign(deepLink);
            safeStatus("Opening PlanLoop Desktop…");
          }, { once: true });
        }
      } catch {
        safeStatus("The Genesis intent is malformed and was not forwarded.");
      }
    })();
  </script>
</body>
</html>`;

export function registerGenesisAdmissionHandoff(app: { get: (path: string, handler: (request: Request, response: Response) => void) => unknown }): void {
  app.get(GENESIS_ADMISSION_HANDOFF_PATH, (_request, response) => {
    response.type("html").set("Cache-Control", "no-store").send(GENESIS_ADMISSION_HANDOFF_HTML);
  });
}
