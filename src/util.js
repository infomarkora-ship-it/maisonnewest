const crypto = require("node:crypto");
const now = () => Date.now();
const DAY = 86_400_000, HOUR = 3_600_000, MIN = 60_000;
const j = (v, d) => { try { const x = JSON.parse(v); return x === null || x === undefined ? d : x; } catch { return d; } };
const lc = (s) => String(s == null ? "" : s).trim().toLowerCase();
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const rand = (a, b) => Math.floor(a + Math.random() * (b - a));
const uid = (n = 16) => crypto.randomBytes(n).toString("base64url");
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const firstName = (name) => {
  const n = String(name || "").trim().split(/\s+/)[0] || "";
  return /^[\p{L}'’-]{2,20}$/u.test(n) ? n : "there";
};
/* v6.6: variables can carry their own fallback, exactly like {first_name | there}: the value wins;
   an empty or missing value falls back to the text after the pipe; if that is empty too the whole
   token is removed. Either way a message can never go out with a raw {variable} still in it, and
   unknown variables are stripped rather than left behind. The plain {name} form still works. */
const VAR_TOKEN = /\{\s*([a-zA-Z0-9_]+)\s*(?:\|\s*([^{}]*?))?\s*\}/g;
const fill = (tpl, vars) => String(tpl || "").replace(VAR_TOKEN, (_, k, fb) => {
  const v = vars == null ? undefined : vars[k];
  const val = v == null || String(v).trim() === "" ? "" : String(v).trim();
  if (val) return val;
  const alt = fb == null ? "" : String(fb).trim();
  return alt;
});
const str = (v, max = 500) => String(v == null ? "" : v).replace(/\u0000/g, "").slice(0, max);
const num = (v, d = null) => { if (v === null || v === undefined || v === "") return d; const n = Number(v); return Number.isFinite(n) ? n : d; };
/* One formatting rule with no exceptions: em and en dashes never leave the building.
   A spaced one reads like a pause, so it becomes a comma; a glued one becomes a plain hyphen. */
const noEmDash = (s) => String(s == null ? "" : s)
  .replace(/\s*[—–]\s*/g, (m) => (m.length > 1 ? ", " : "-"))
  .replace(/\s*,\s*,\s*/g, ", ")
  .replace(/^[,\s]+/, "")
  .replace(/\s+([.!?])/g, "$1");
module.exports = { now, DAY, HOUR, MIN, j, lc, clamp, rand, uid, sha256, HttpError, firstName, fill, str, num, noEmDash };
