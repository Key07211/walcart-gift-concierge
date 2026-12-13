// Step 23: the card is emailed from the shopper's own Gmail, after they connect it with Google's own sign-in and consent
// (OAuth). The app asks only to send mail (gmail.send) and to know which address it is (openid email); it never sees a
// password and cannot read mail. The refresh token is kept encrypted (AES-256-GCM, key from MAIL_TOKEN_KEY); access
// tokens live in memory. Tokens, codes and the client secret are never logged, returned or sent to the model, and the
// recipient's address is used for the one message only.
import crypto from "node:crypto";
import { artKey } from "./tools.mjs";

export const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.send", "openid", "email"];
export const FOOTER = "Sent with Gift Concierge, a student prototype. This message was not sent by Walmart. If you weren't expecting it, you can ignore it.";
const SUBJECT = { "birthday": "Happy birthday!", "christmas": "Merry Christmas!", "valentines": "Happy Valentine's Day", "mothers-day": "Happy Mother's Day", "fathers-day": "Happy Father's Day",
  "anniversary": "Happy anniversary", "wedding": "Congratulations!", "graduation": "Congratulations, graduate!", "thank-you": "Thank you", "just-because": "A little something for you" };
export const subjectFor = occasion => SUBJECT[artKey(occasion)] ?? SUBJECT["just-because"];

/** Configured only when the client id, the client secret and a 32-byte token key are all set. */
export function mailSettings(env = process.env) {
  let key = null;
  try { const raw = Buffer.from(String(env.MAIL_TOKEN_KEY ?? ""), "base64"); if (raw.length === 32) key = raw; } catch { key = null; }
  const clientId = String(env.GOOGLE_CLIENT_ID ?? "").trim(), clientSecret = String(env.GOOGLE_CLIENT_SECRET ?? "").trim();
  const positive = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    available: Boolean(clientId && clientSecret && key), clientId, clientSecret, key,
    publicUrl: String(env.PUBLIC_URL || "http://localhost:8790").replace(/\/+$/, ""),
    perAccount: positive(env.MAIL_DAILY_PER_ACCOUNT, 10), total: positive(env.MAIL_DAILY_TOTAL, 200),
    // Step 27: the prototype's own mailbox, used when the shopper has not connected theirs. The address is a plain setting;
    // its refresh token comes sealed (as in mail_accounts) from a secret, or, on a developer's machine, from the local
    // database's connected account with that address. Its own daily limits.
    defaultEmail: String(env.MAIL_DEFAULT_EMAIL ?? "").trim().toLowerCase() || null,
    defaultToken: String(env.MAIL_DEFAULT_TOKEN ?? "").trim() || null,
    defaultPerUser: positive(env.MAIL_DEFAULT_USER_DAILY, 50), defaultTotal: positive(env.MAIL_DEFAULT_SITE_DAILY, 200),
    // Step 37: the default recipient, used when the prototype's mailbox sends a card with no address typed (public demo).
    // A setting only: never stored, logged or written into the repository.
    defaultTo: /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(env.MAIL_DEFAULT_TO ?? "").trim()) ? String(env.MAIL_DEFAULT_TO).trim() : null
  };
}

// ---- the stored refresh token: AES-256-GCM, a fresh 12-byte IV each time, the tag kept with it
export function seal(key, text) {
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${body.toString("base64")}`;
}
export function unseal(key, sealed) {
  const [v, iv, tag, body] = String(sealed ?? "").split(".");
  if (v !== "v1" || !iv || !tag || !body) throw new Error("unreadable token");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
}

/**
 * Google's four endpoints: the consent page, the token exchange (and refresh), sending and revoking. Tests and the page
 * check pass their own fake in place of this one; nothing here logs a token, a code or the secret.
 */
export function createGoogle({ fetch: doFetch = globalThis.fetch, endpoints = {} } = {}) {
  const url = {
    auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token",
    revoke: "https://oauth2.googleapis.com/revoke", send: "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", ...endpoints
  };
  const form = async (target, fields) => {
    const r = await doFetch(target, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  };
  return {
    authUrl({ clientId, redirectUri, state }) {
      const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: GMAIL_SCOPES.join(" "),
        access_type: "offline", prompt: "consent", include_granted_scopes: "false", state });
      return `${url.auth}?${params}`;
    },
    /** Code for tokens. Returns { refreshToken, accessToken, expiresIn, email, scopes } or throws { code }. */
    async exchange({ clientId, clientSecret, redirectUri, code }) {
      const { status, data } = await form(url.token, { code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" });
      if (status !== 200 || !data.access_token) throw Object.assign(new Error("token exchange failed"), { code: "EXCHANGE" });
      // The ID token came straight from Google's token endpoint over TLS, so its claims can be read without a signature check.
      let email = null;
      try { email = JSON.parse(Buffer.from(String(data.id_token).split(".")[1], "base64url").toString("utf8")).email ?? null; } catch { email = null; }
      return { refreshToken: data.refresh_token ?? null, accessToken: data.access_token, expiresIn: Number(data.expires_in) || 3600, email, scopes: String(data.scope ?? "").split(/\s+/) };
    },
    /** A fresh access token; { code: "RECONNECT" } when Google no longer accepts the refresh token. */
    async refresh({ clientId, clientSecret, refreshToken }) {
      const { status, data } = await form(url.token, { refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token" });
      if (status === 400 && data.error === "invalid_grant") throw Object.assign(new Error("refresh token no longer valid"), { code: "RECONNECT" });
      if (status !== 200 || !data.access_token) throw Object.assign(new Error(`refresh failed (${status})`), { code: "FAILED" });
      return { accessToken: data.access_token, expiresIn: Number(data.expires_in) || 3600 };
    },
    async send({ accessToken, raw }) {
      const r = await doFetch(url.send, { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, body: JSON.stringify({ raw }) });
      if (r.status === 401) throw Object.assign(new Error("access token rejected"), { code: "UNAUTHORIZED" });
      if (r.status < 200 || r.status >= 300) throw Object.assign(new Error(`send failed (${r.status})`), { code: "FAILED" });
      return true;
    },
    async revoke({ token }) {
      try { await form(url.revoke, { token }); } catch { /* best effort: the local copy is deleted anyway */ }
    }
  };
}

// ---- the message itself
const encodeWord = text => (/^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`);
const escapeHtml = text => String(text).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const wrap76 = b64 => b64.replace(/.{1,76}/g, "$&\r\n").trimEnd();

/** "<name> via Gift Concierge": the From line's name (after "Love," and the like), else the shopper's; never "Walmart". */
export function displayName(signOff, shopperName) {
  // Letters, digits, spaces, apostrophes, dots and hyphens only: nothing that could end the header or read as an address.
  const clean = s => String(s ?? "").replace(/walmart/gi, "").replace(/[^\p{L}\p{N} .'-]/gu, " ").replace(/\s+/g, " ").trim().replace(/^[.\s'-]+|[.\s'-]+$/g, "");
  let from = String(signOff ?? "").trim();
  if (from.includes(",")) from = from.slice(from.lastIndexOf(",") + 1);
  from = from.replace(/^(with\s+)?(all\s+(my|our)\s+)?(love|lots of love|best wishes|best|cheers|warmly|hugs|xo+x*)\s*(from\s+)?/i, "").replace(/^from\s+/i, "");
  const name = clean(from).slice(0, 40) || clean(shopperName).slice(0, 40) || "A friend";
  return `${name} via Gift Concierge`;
}

/**
 * One MIME message: one recipient, no cc or bcc, a plain-text part and an HTML part with the card inline (cid), the
 * words and From line escaped, and the student-prototype footer in both. No remote images, no tracking.
 */
export function buildMessage({ fromEmail, fromName, to, subject, words, signOff, jpeg }) {
  const boundary = `gc-${crypto.randomBytes(9).toString("hex")}`, related = `gcr-${crypto.randomBytes(9).toString("hex")}`;
  const text = [String(words ?? "").trim(), signOff ? `\n${String(signOff).trim()}` : "", `\n\n--\n${FOOTER}`].join("");
  const html = `<!doctype html><html><body style="margin:0;padding:16px;font-family:Georgia,serif;color:#1b2536">
<p style="margin:0 0 16px"><img src="cid:card@giftconcierge" alt="Your greeting card" width="540" style="max-width:100%;height:auto;border-radius:12px"></p>
<p style="font-size:17px;line-height:1.5;margin:0 0 8px">${escapeHtml(String(words ?? "").trim()).replace(/\r?\n/g, "<br>")}</p>
${signOff ? `<p style="font-size:17px;font-style:italic;margin:0 0 24px">${escapeHtml(String(signOff).trim())}</p>` : ""}
<p style="font-family:Arial,sans-serif;font-size:12px;color:#5d6b82;margin:24px 0 0">${escapeHtml(FOOTER)}</p>
</body></html>`;
  const lines = [
    `From: ${/^[\x20-\x7e]*$/.test(fromName) ? `"${fromName.replace(/["\\]/g, "")}"` : encodeWord(fromName)} <${fromEmail}>`, `To: <${to}>`, `Subject: ${encodeWord(subject)}`, "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap76(Buffer.from(text, "utf8").toString("base64")), "",
    `--${boundary}`, `Content-Type: multipart/related; boundary="${related}"`, "",
    `--${related}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap76(Buffer.from(html, "utf8").toString("base64")), "",
    `--${related}`, "Content-Type: image/jpeg; name=\"card.jpg\"", "Content-Transfer-Encoding: base64", "Content-ID: <card@giftconcierge>", "Content-Disposition: inline; filename=\"card.jpg\"", "",
    wrap76(jpeg.toString("base64")), "", `--${related}--`, "", `--${boundary}--`, ""
  ];
  return lines.join("\r\n");
}

/** A page-drawn card as a data URL: really a JPEG (by its first bytes) and at most 2 MB. Returns the bytes or null. */
export function cardJpeg(dataUrl) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl ?? ""));
  if (!m) return null;
  const bytes = Buffer.from(m[1], "base64");
  if (bytes.length < 4 || bytes.length > 2 * 1024 * 1024) return null;
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? bytes : null;
}

/** One plain address, no lists, no display names, no line breaks. */
export const singleAddress = to => typeof to === "string" && to.length <= 254 && /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(to.trim());
