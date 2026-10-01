import { randomBytes } from "node:crypto";

const SCRIPT = String.raw`
(() => {
  const form = document.getElementById("start");
  const reset = document.getElementById("reset");
  const notice = document.getElementById("notice");
  const email = document.getElementById("email");
  const state = { transactionId: null, state: null };
  const message = (text, kind = "") => { notice.textContent = text; notice.className = kind; };
  async function request(url, body) {
    const response = await fetch(url, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "The request could not be completed.");
    return result;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    form.querySelector("button").disabled = true;
    try {
      const result = await request("/v1/account/password/recovery/start", { email: email.value });
      state.transactionId = result.transactionId;
      state.state = result.state;
      form.hidden = true;
      reset.hidden = false;
      message("If this email belongs to an active PlanLoop account, a verification code has been sent.", "success");
      document.getElementById("code").focus();
    } catch (error) {
      message(error.message, "error");
      form.querySelector("button").disabled = false;
    }
  });
  reset.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = reset.querySelector("button");
    button.disabled = true;
    const newPassword = document.getElementById("new-password").value;
    const confirmation = document.getElementById("confirm-password").value;
    if (newPassword !== confirmation) {
      message("The passwords do not match.", "error");
      button.disabled = false;
      return;
    }
    try {
      await request("/v1/account/password/recovery/complete", {
        transaction_id: state.transactionId,
        state: state.state,
        email: email.value,
        code: document.getElementById("code").value,
        new_password: newPassword,
      });
      reset.reset();
      state.transactionId = null;
      state.state = null;
      reset.hidden = true;
      form.hidden = false;
      form.querySelector("button").disabled = false;
      message("Password set. Return to Administration to sign in.", "success");
    } catch (error) {
      message(error.message, "error");
      button.disabled = false;
    }
  });
})();
`;

const STYLE = String.raw`
:root{color-scheme:light;--ink:#17312c;--muted:#64736e;--line:#dce6e1;--paper:#f5f8f6;--white:#fff;--green:#18785b;--red:#a53a34;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink)}header{background:#163b31;color:white;padding:22px max(24px,calc((100vw - 760px)/2))}.brand{font-size:18px;font-weight:700}.brand span{color:#8bd0b2;margin-right:8px}header p{margin:3px 0 0;color:#c4d8d0;font-size:13px}main{max-width:620px;margin:54px auto;padding:0 20px}.card{background:var(--white);border:1px solid var(--line);border-radius:14px;padding:28px;box-shadow:0 2px 9px #153a3010}h1{font-size:28px;line-height:1.2;margin:0 0 8px}p{color:var(--muted)}form{display:grid;gap:16px;margin-top:24px}label{display:grid;gap:6px;font-weight:650;font-size:13px}input{font:inherit;color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:11px 12px}button{font:inherit;font-weight:700;color:white;background:var(--green);border:0;border-radius:8px;padding:11px 14px;cursor:pointer}button:disabled{opacity:.6;cursor:wait}#notice{min-height:24px;margin-top:18px}#notice.error{color:var(--red)}#notice.success{color:var(--green)}a{color:var(--green)}.links{margin-top:22px;font-size:13px}small{color:var(--muted)}
`;

export function createCloudAccountPage(): { html: string; nonce: string } {
  const nonce = randomBytes(18).toString("base64url");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>PlanLoop · Account security</title><style nonce="${nonce}">${STYLE}</style></head><body><header><div class="brand"><span>●</span>PlanLoop</div><p>PlanLoop account security</p></header><main><section class="card"><h1>Set or reset your password</h1><p>Verify access to your PlanLoop email to establish or recover your native account password.</p><form id="start"><label>Email address<input id="email" name="email" type="email" required maxlength="320" autocomplete="email"></label><button type="submit">Send verification code</button><small>For privacy, the page shows the same response whether or not an account exists.</small></form><form id="reset" hidden><label>Verification code<input id="code" name="code" inputmode="numeric" pattern="[0-9]{6}" required maxlength="6" autocomplete="one-time-code"></label><label>New password<input id="new-password" name="new_password" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label><label>Confirm new password<input id="confirm-password" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label><button type="submit">Set password</button></form><div id="notice" role="status" aria-live="polite"></div><div class="links"><a href="/admin">Administration sign in</a></div></section></main><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
  return { html, nonce };
}
