/* v6.7 backend smoke test: boots the real server on SQLite, signs in, creates one campaign of
   each type, and exercises every endpoint this build added or fixed. Run:
     node --disable-warning=ExperimentalWarning scripts/smoke-v67.js
   Exits non-zero on the first failure. No Instagram, no AI keys, no inbound host needed. */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const PORT = 3991;
const DB = "/tmp/msdata/smoke-v67.db";
const PW = "testpass123";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cookie = "";
const api = async (method, p, body) => {
  const r = await fetch(`http://localhost:${PORT}${p}`, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const sc = String(r.headers.get("set-cookie") || "");
  if (sc.includes("me_session=")) cookie = sc.split(";")[0];
  let j = null; try { j = await r.json(); } catch { j = null; }
  return { status: r.status, body: j };
};

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok  " + name); }
  else { fail++; console.log("FAIL  " + name + (extra ? "  -> " + extra : "")); }
};

(async () => {
  fs.rmSync(DB, { force: true });
  ["", "-wal", "-shm"].forEach((s) => fs.rmSync(DB + s, { force: true }));
  const env = { ...process.env, ADMIN_PASSWORD: PW, DB_PATH: DB, INBOUND_ENABLED: "0", PORT: String(PORT), DEFAULT_TZ: "America/Toronto" };
  delete env.DATABASE_URL; delete env.INBOUND_DATABASE_URL;
  const server = spawn("node", ["--disable-warning=ExperimentalWarning", "src/server.js"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", () => {});
  server.stderr.on("data", (d) => process.stderr.write(d));
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) { await sleep(250); try { const r = await fetch(`http://localhost:${PORT}/api/health`); up = r.status > 0; } catch { /* booting */ } }
    ok("server boots", up);

    /* login */
    let r = await api("POST", "/api/login", { password: PW });
    ok("sign in", r.status === 200 || r.status === 204, JSON.stringify(r.body));

    /* ---- campaign type system ---- */
    r = await api("POST", "/api/clients", { name: "Type Test Outbound", type: "outbound", offer: "Pool installs", target: "Phoenix homeowners" });
    ok("create outbound campaign", r.status === 200 && r.body.type === "outbound", JSON.stringify(r.body));
    const outb = r.body.id;
    r = await api("POST", "/api/clients", { name: "Type Test Inbound", type: "inbound", offer: "Consults" });
    ok("create inbound campaign", r.status === 200 && r.body.type === "inbound", JSON.stringify(r.body));
    const inb = r.body.id;
    r = await api("POST", "/api/clients", { name: "Type Test Both", type: "outbound_inbound" });
    ok("create outbound_inbound campaign", r.status === 200 && r.body.type === "outbound_inbound", JSON.stringify(r.body));
    const both = r.body.id;

    /* legacy mode/auto_reply stay in sync for the engine gates */
    ok("inbound campaign got client mode + auto-reply", inb && (await api("GET", "/api/clients")).body.clients.find((c) => c.id === inb).autoReply === true);
    ok("outbound campaign got auto-reply off", outb && (await api("GET", "/api/clients")).body.clients.find((c) => c.id === outb).autoReply === false);

    /* type change never deletes settings */
    r = await api("PATCH", `/api/clients/${outb}`, { type: "inbound", offer: "Pool installs v2", dailyCap: 12 });
    ok("change type via PATCH", r.status === 200 && r.body.type === "inbound" && r.body.offer === "Pool installs v2" && r.body.dailyCap === 12, JSON.stringify(r.body));
    r = await api("PATCH", `/api/clients/${outb}`, { type: "outbound" });
    ok("change type back, settings kept", r.status === 200 && r.body.type === "outbound" && r.body.offer === "Pool installs v2" && r.body.dailyCap === 12, JSON.stringify(r.body));

    /* ---- the previously-dead endpoints ---- */
    r = await api("POST", "/api/accounts/bulk", { usernames: "sender_one, sender_two", clientId: outb, igAge: "young" });
    ok("bulk add senders", r.status === 200 && r.body.added === 2, JSON.stringify(r.body));
    // sender ids come from the accounts list below
    r = await api("GET", "/api/accounts");
    const accIds = r.body.accounts.map((a) => a.id);
    ok("list senders", r.status === 200 && accIds.length === 2, JSON.stringify(r.body.accounts?.map((a) => a.label)));
    ok("never-connected sender says Not connected", r.body.accounts[0].never === true && r.body.accounts[0].health.score === null, JSON.stringify(r.body.accounts[0].health));

    r = await api("POST", "/api/accounts/pause-all", {});
    ok("pause everything", r.status === 200 && r.body.paused >= 2, JSON.stringify(r.body));
    r = await api("POST", "/api/accounts/bulk-action", { ids: accIds, action: "resume" });
    ok("bulk resume", r.status === 200 && r.body.done.length === 2, JSON.stringify(r.body));
    r = await api("POST", "/api/accounts/bulk-action", { ids: accIds, action: "pause" });
    ok("bulk pause", r.status === 200 && r.body.done.length === 2, JSON.stringify(r.body));
    r = await api("POST", "/api/accounts/bulk-action", { ids: accIds, action: "resume" });
    ok("bulk resume again", r.status === 200, JSON.stringify(r.body));
    r = await api("POST", "/api/accounts/recall-queued", { ids: accIds });
    ok("recall queued", r.status === 200 && typeof r.body.recalled === "number", JSON.stringify(r.body));
    /* resume the paused campaign from the pause-all test */
    r = await api("PATCH", `/api/clients/${outb}`, { pausedOutbound: false });
    ok("resume campaign after kill switch", r.status === 200, JSON.stringify(r.body));

    r = await api("PUT", "/api/webhooks", { url: "https://example.com/hook", events: ["lead.created", "message.sent"] });
    ok("save webhook", r.status === 200 && r.body.webhook.url === "https://example.com/hook", JSON.stringify(r.body));
    r = await api("GET", "/api/webhooks");
    ok("read webhook back", r.status === 200 && r.body.webhook.url === "https://example.com/hook", JSON.stringify(r.body));
    r = await api("PUT", "/api/webhooks", { url: "not-a-url" });
    ok("bad webhook url rejected", r.status === 400, JSON.stringify(r.body));

    r = await api("GET", "/api/replies");
    ok("GET /api/replies (handoff queue shape)", r.status === 200 && Array.isArray(r.body.needsHuman) && Array.isArray(r.body.replies), JSON.stringify(r.body));
    r = await api("GET", "/api/inbound/engine");
    ok("GET /api/inbound/engine", r.status === 200 && typeof r.body.last24 === "string" && typeof r.body.inboundToday === "number", JSON.stringify(r.body));
    r = await api("GET", "/api/reply-quality?days=7");
    ok("GET /api/reply-quality", r.status === 200 && typeof r.body.sent === "number" && Array.isArray(r.body.samples), JSON.stringify(r.body));
    r = await api("GET", "/api/analytics/insta?days=7");
    ok("GET /api/analytics/insta", r.status === 200 && typeof r.body.sent === "number" && Array.isArray(r.body.series), JSON.stringify(r.body));
    r = await api("GET", `/api/campaigns/${outb}/analytics?days=7`);
    ok("GET /api/campaigns/:id/analytics", r.status === 200 && typeof r.body.started === "number" && r.body.series.length === 7, JSON.stringify(r.body));
    r = await api("GET", "/api/campaigns/999999/analytics");
    ok("campaign analytics 404 on missing campaign", r.status === 404);

    r = await api("POST", "/api/deliverability/ab/promote", { clientId: outb, index: 0 });
    ok("promote winner answers (no data yet = clean 400)", r.status === 400 && /no sends yet/i.test(r.body.error || ""), JSON.stringify(r.body));

    r = await api("GET", "/api/deliverability/checklist");
    ok("sending readiness checklist", r.status === 200 && Array.isArray(r.body.items), JSON.stringify(r.body));
    r = await api("GET", "/api/campaign/stops");
    ok("stop rules read", r.status === 200 && Array.isArray(r.body.enforced), JSON.stringify(r.body));

    /* tasks approve/discard on a synthetic draft */
    const acc = (await api("GET", "/api/accounts")).body.accounts[0];
    const { DatabaseSync } = require("node:sqlite");
    const ins = new DatabaseSync(DB);
    ins.exec(`INSERT INTO tasks(account_id, client_id, lead_id, type, text, status, created_at) VALUES(${acc.id}, ${outb}, NULL, 'dm', 'draft text', 'draft', 0)`);
    const taskId = ins.prepare("SELECT last_insert_rowid() AS i").get().i;
    ins.close();
    r = await api("POST", `/api/tasks/${taskId}/discard`, {});
    ok("discard a draft task", r.status === 200, JSON.stringify(r.body));
    r = await api("POST", `/api/tasks/${taskId}/discard`, {});
    ok("discarding twice is idempotent", r.status === 200, JSON.stringify(r.body));

    /* sequence endpoint still fine (Editor) */
    r = await api("GET", `/api/clients/${outb}/sequence`);
    ok("sequence read", r.status === 200 && r.body.sequence.business.steps.length >= 1, JSON.stringify(r.body.sequence && r.body.sequence.business));
    r = await api("PUT", `/api/clients/${outb}/sequence`, { sequence: { business: { steps: [{ waitDays: 0, variants: [{ text: "Hi {first_name}, pool question?", on: true }] }] } } });
    ok("sequence write", r.status === 200, JSON.stringify(r.body.sequence && r.body.sequence.business));
  } finally {
    server.kill("SIGTERM");
    await sleep(300);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
