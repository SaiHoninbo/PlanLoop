import { randomBytes } from "node:crypto";

const SCRIPT = String.raw`
(() => {
  const form = document.getElementById("accept-form");
  const notice = document.getElementById("notice");
  const submit = document.getElementById("accept-button");
  const setNotice = (message, kind = "") => { notice.textContent = message; notice.className = kind; };
  const params = new URLSearchParams(location.hash.slice(1));
  let invitationId = params.get("invitationId");
  let token = params.get("token");
  history.replaceState({}, "", "/invitation");
  if (!invitationId || !token || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(invitationId) || !/^[A-Za-z0-9_-]{43}$/u.test(token)) {
    invitationId = null;
    token = null;
    form.hidden = true;
    setNotice("This invitation link is missing or invalid. Ask the workspace administrator to send a new invitation.", "error");
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!invitationId || !token) return;
    submit.disabled = true;
    setNotice("Accepting invitation…");
    try {
      const response = await fetch("/v1/invitations/" + encodeURIComponent(invitationId) + "/accept", {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ email: document.getElementById("email").value, token }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Invitation could not be accepted.");
      token = null;
      invitationId = null;
      form.hidden = true;
      setNotice("Invitation accepted. Your workspace membership is active. Sign in with your PlanLoop email to continue.", "success");
    } catch (error) {
      setNotice(error.message || "Invitation could not be accepted.", "error");
      submit.disabled = false;
    }
  });
})();
`;

const STYLE = String.raw`
:root{color-scheme:light;--ink:#17312c;--muted:#64736e;--line:#dce6e1;--paper:#f5f8f6;--white:#fff;--green:#18785b;--red:#a53a34;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink)}header{background:#163b31;color:white;padding:22px max(24px,calc((100vw - 760px)/2))}.brand{font-size:18px;font-weight:700}.brand span{color:#8bd0b2;margin-right:8px}header p{margin:3px 0 0;color:#c4d8d0;font-size:13px}main{max-width:620px;margin:54px auto;padding:0 20px}.card{background:var(--white);border:1px solid var(--line);border-radius:14px;padding:28px;box-shadow:0 2px 9px #153a3010}h1{font-size:28px;line-height:1.2;margin:0 0 8px}p{color:var(--muted)}form{display:grid;gap:16px;margin-top:24px}label{display:grid;gap:6px;font-weight:650;font-size:13px}input{font:inherit;color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:11px 12px}button{font:inherit;font-weight:700;color:white;background:var(--green);border:0;border-radius:8px;padding:11px 14px;cursor:pointer}button:disabled{opacity:.6;cursor:wait}#notice{min-height:24px;margin-top:18px}#notice.error{color:var(--red)}#notice.success{color:var(--green)}a{color:var(--green)}.links{margin-top:22px;font-size:13px}small{color:var(--muted)}
`;

export function createCloudInvitationPage(): { html: string; nonce: string } {
  const nonce = randomBytes(18).toString("base64url");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>PlanLoop · Workspace invitation</title><style nonce="${nonce}">${STYLE}</style></head><body><header><div class="brand"><span>●</span>PlanLoop</div><p>Workspace invitation</p></header><main><section class="card"><h1>Join a PlanLoop workspace</h1><p>Confirm the email address that received this invitation. Your membership is created only after you accept.</p><form id="accept-form"><label>Email address<input id="email" name="email" type="email" required maxlength="320" autocomplete="email"></label><button id="accept-button" type="submit">Accept invitation</button></form><div id="notice" role="status" aria-live="polite"></div><div class="links"><a href="/account">PlanLoop account sign in</a></div></section></main><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
  return { html, nonce };
}
