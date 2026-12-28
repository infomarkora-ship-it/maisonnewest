/* v6.5 verification harness (portable). Boots the REAL server (createApp) and checks every v6.5
 * promise against TWO SEPARATE PostgreSQL databases that YOU provide:
 *
 *     DATABASE_URL=postgres://...           Maison's own database
 *     INBOUND_DATABASE_URL=postgres://...    InstantDM's OWN, separate database
 *     ADMIN_PASSWORD=testpw node scripts/test-v65.js
 *
 * WARNING: it writes throwaway rows (prefix e2e_/fu_/copier...) into BOTH databases, and when
 * PGCTL + PGDATA_INBOUND + PGPORT_INBOUND are set it STOPS and RESTARTS InstantDM's PostgreSQL
 * to prove Maison survives the outage. Point it at THROWAWAY databases, never production.
 *
 * Boots the REAL server (createApp) and checks every v6.5 promise:
 *
 *  PART A  no INBOUND_DATABASE_URL  -> InstantDM off with a clear reason; Maison fully works
 *  PART B  two separate databases    -> host ON; Maison's database has NONE of the vendored tables
 *  PART C  the copier                -> auto copy on create/edit; same business updated (no dupes);
 *                                       keys/secrets/IG id untouched; blanks never overwrite;
 *                                       conflict + unmatched reported, never guessed
 *  PART D  campaign types            -> outbound+inbound bridges with the outreach note and the AI
 *                                       answers; OUTBOUND ONLY parks the thread under InstantDM's own
 *                                       human takeover and Maison keeps the reply; INBOUND campaigns
 *                                       never bridge; who-started labels are right for all kinds
 *  PART E  follow-ups filter         -> only leads rated >90 or replied-then-quiet are listed
 *  PART F  InstantDM database down   -> Maison /health stays 200, every page answers, clear messages
 *  PART G  the boot-time auto_reply flip is now once-only (Outbound campaigns survive restarts)
 *
 * Usage: node scripts/test-v65.js   (boots its own throwaway Postgres instances via embedded-postgres)
 */
const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");

const SRV = path.join(__dirname, "..");
let passed = 0, failed = 0;
const check = (name, ok, extra = "") => {
  if (ok) { passed++; console.log("  PASS  " + name); }
  else { failed++; console.log("  FAIL  " + name + (extra ? "  -- " + extra : "")); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* fetch helper with cookies */
const jar = { cookie: "" };
async function call(port, method, p, body, headers = {}) {
  const data = body === undefined ? null : JSON.stringify(body);
  const res = await new Promise((res, rej) => {
    const r = http.request(`http://127.0.0.1:${port}${p}`, { method, headers: { "content-type": "application/json", ...(data ? { "content-length": Buffer.byteLength(data) } : {}), ...(jar.cookie ? { cookie: jar.cookie } : {}), ...headers } }, (rs) => {
      let b = ""; rs.on("data", (c) => (b += c)); rs.on("end", () => {
        let j = null; try { j = JSON.parse(b || "{}"); } catch { j = b; }
        res({ status: rs.statusCode, json: j, headers: rs.headers });
      });
    });
    r.on("error", rej);
    if (data) r.write(data);
    r.end();
  });
  const sc = (res.headers["set-cookie"] || []);
  if (sc.length) jar.cookie = sc[0].split(";")[0];
  return res;
}

/* ---------- the two SEPARATE databases you provide ---------- */
async function bootPg() {
  const maisonUrl = process.env.DATABASE_URL, inboundUrl = process.env.INBOUND_DATABASE_URL;
  if (!/^postgres(ql)?:\/\//.test(String(maisonUrl || ""))) throw new Error("Set DATABASE_URL to Maison's PostgreSQL for this test.");
  if (!/^postgres(ql)?:\/\//.test(String(inboundUrl || ""))) throw new Error("Set INBOUND_DATABASE_URL to InstantDM's OWN PostgreSQL (a different database).");
  if (String(maisonUrl).split("?")[0] === String(inboundUrl).split("?")[0]) throw new Error("The two URLs point at the same database - the whole point of v6.5 is that they are SEPARATE.");
  return { maisonUrl, inboundUrl };
}
async function stopPg() { /* nothing to stop here: you own the databases */ }

(async () => {
  const { Client } = require(path.join(SRV, "node_modules", "pg"));

  /* ============================ PART A: no INBOUND_DATABASE_URL ============================ */
  console.log("\n--- PART A: no INBOUND_DATABASE_URL (Maison on its own) ---");
  {
    const savedMaison = process.env.DATABASE_URL, savedInbound = process.env.INBOUND_DATABASE_URL;
    process.env.DATABASE_URL = "postgres://postgres:postgres@127.0.0.1:1/none";   // unreachable on purpose
    delete process.env.INBOUND_DATABASE_URL;
    const dbFile = path.join(os.tmpdir(), "v65-partA.db");
    fs.rmSync(dbFile, { force: true });
    const { createApp: createAppA } = require(path.join(SRV, "src/server.js"));
    const app = createAppA({ dbPath: dbFile, adminPassword: process.env.ADMIN_PASSWORD || "testpw", anthropicKey: process.env.ANTHROPIC_API_KEY || "sk-test-dummy" });
    const port = await app.listen(0);
    await app.ctx.instantdm.start();
    const st = await app.ctx.instantdm.status();
    check("A1 InstantDM reports OFF (no INBOUND_DATABASE_URL)", st.state === "off" || st.state === "error", JSON.stringify(st));
    check("A2 the reason names INBOUND_DATABASE_URL", /INBOUND_DATABASE_URL/.test(st.reason || ""), st.reason);
    const health = await call(port, "GET", "/health");
    check("A3 Maison /health is 200 while InstantDM is off", health.status === 200 && health.json.ok === true, JSON.stringify(health.json));
    const login = await call(port, "POST", "/api/login", { password: process.env.ADMIN_PASSWORD || "testpw" });
    check("A4 sign-in works", login.status === 200);
    const fu = await call(port, "GET", "/api/followups");
    check("A5 the Follow-ups page answers while InstantDM is off", fu.status === 200 && Array.isArray(fu.json.followups));
    const rep = await call(port, "GET", "/api/inbound/campaigns");
    check("A6 the copier report answers (ok:false, no crash)", rep.status === 200 && rep.json.ok === false);
    const proxied = await call(port, "GET", "/inbound/api/clients");
    check("A7 the vendored API through the proxy fails cleanly (502 JSON, not a hang)", proxied.status === 502 || (proxied.status === 500), `status ${proxied.status}`);
    await app.close();
    process.env.DATABASE_URL = savedMaison;
    process.env.INBOUND_DATABASE_URL = savedInbound;
    await sleep(300);
  }

  /* ============================ boot: TWO SEPARATE DATABASES ============================ */
  console.log("\n--- boot: two separate PostgreSQL databases ---");
  const { maisonUrl, inboundUrl } = await bootPg();
  const dClient = new Client({ connectionString: inboundUrl });
  dClient.on("error", () => { /* the inbound DB going down must not kill the harness either */ dClient.ended = true; });
  await dClient.connect();

  process.env.DATABASE_URL = maisonUrl;
  process.env.INBOUND_DATABASE_URL = inboundUrl;
  process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "testpw";
  process.env.INBOUND_PORT = process.env.INBOUND_PORT || "3210";
  process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "sk-test-dummy";
  delete require.cache[require.resolve(path.join(SRV, "src/server.js"))];
  const { createApp } = require(path.join(SRV, "src/server.js"));
  const app = createApp();
  const port = await app.listen(0);
  await app.ctx.instantdm.start();
  let st = null;
  for (let i = 0; i < 40; i++) { await sleep(1000); st = await app.ctx.instantdm.status(); if (st.state === "on") break; }

  await call(port, "POST", "/api/login", { password: process.env.ADMIN_PASSWORD || "testpw" });

  /* ============================ PART B: strict separation ============================ */
  console.log("\n--- PART B: the two databases stay separate ---");
  check("B1 the InstantDM host reaches state=on on its own database", st.state === "on", JSON.stringify({ state: st.state, reason: st.reason, lastError: st.lastError }));
  {
    const m = new Client({ connectionString: maisonUrl });
    await m.connect();
    const tables = (await m.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rows.map((r) => r.table_name);
    check("B2 Maison's database has NO vendored tables (no contacts/conversations/send_queue)", !["contacts", "conversations", "send_queue", "raw_events"].some((t) => tables.includes(t)), tables.filter((t) => ["contacts", "conversations", "send_queue", "raw_events"].includes(t)).join(","));
    await m.end();
    const vend = (await dClient.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rows.map((r) => r.table_name);
    check("B3 InstantDM's database has the vendored tables", ["clients", "contacts", "conversations", "messages"].every((t) => vend.includes(t)), vend.join(","));
  }
  {
    const health = await call(port, "GET", "/health");
    check("B4 /health shows db:true + inbound:on", health.json.ok === true && health.json.inbound === "on", JSON.stringify(health.json));
    const dash = await call(port, "GET", "/inbound/dashboard");
    check("B5 the vendored engine's own page is still served through the proxy (its markup, no skin)", dash.status === 200 && typeof dash.json === "string" && dash.json.includes("shell") && !dash.json.includes("mo-skin"), `status ${dash.status} type ${typeof dash.json}`);
  }

  /* seed: one InstantDM business + one Maison campaign with a linked sender */
  const bizId = (await dClient.query(
    `INSERT INTO clients (name, webhook_secret, platform_api_key, instagram_account_id, settings, knowledge)
     VALUES ('Biz Alpha', $1, $2, 'ig_alpha', $3, 'seed knowledge') RETURNING id`,
    ["whsec_alpha", "pk_alpha", JSON.stringify({ tone: "original tone", offer: "original offer", idealCustomer: "orig ideal", businessSummary: "orig summary", disqualifiers: [], qualificationQuestions: [], forbiddenClaims: [] })],
  )).rows[0].id;

  const mkCampaign = async (name, patch = {}) => {
    const r = await call(port, "POST", "/api/clients", { name, tz: "America/Toronto", offer: "A free strategy call", tone: "friendly", target: "local roofers", bookingLink: "https://cal.com/x/y", ...patch });
    if (r.status !== 200) throw new Error("campaign create failed: " + JSON.stringify(r.json));
    return r.json;
  };
  const mkSender = async (label, campaignId) => {
    const a = await call(port, "POST", "/api/accounts", { kind: "sender", label, igUsername: label.replace(/[^a-z0-9._]/gi, "").toLowerCase(), clientId: campaignId });
    if (a.status !== 200) throw new Error("sender create failed: " + JSON.stringify(a.json));
    return a.json.account;
  };
  const linkSender = async (accountId, clientId) => app.ctx.db.run("UPDATE accounts SET instantdm_client_id = ?, ig_user_id = ? WHERE id = ?", clientId, "ig_user_" + accountId, accountId);
  const bizSettings = async () => (await dClient.query("SELECT name, timezone, settings, knowledge, webhook_secret, platform_api_key, instagram_account_id FROM clients WHERE id = $1", [bizId])).rows[0];

  console.log("\n--- PART C: the copier ---");
  /* C1: a campaign with a linked sender is copied automatically on create */
  const camp = await mkCampaign("Copier Campaign One", { autoReply: true });
  const sender1 = await mkSender("copier sender one", camp.id);
  await linkSender(sender1.id, bizId);
  await sleep(1600);                                     // the copier ran at campaign create (before the sender existed -> unmatched), link now, then edit to re-trigger
  const edit1 = await call(port, "PATCH", "/api/clients/" + camp.id, { offer: "A free 20-minute strategy call", tone: "warm, casual", target: "roofers in Texas", bookingLink: "https://cal.com/x/new" });
  check("C1 campaign edit returns 200", edit1.status === 200, JSON.stringify(edit1.json));
  await sleep(1800);                                     // fire-and-forget sync
  let biz = await bizSettings();
  check("C2 name copied", biz.name === "Copier Campaign One", biz.name);
  check("C3 tone copied", biz.settings.tone === "warm, casual", JSON.stringify(biz.settings));
  check("C4 offer copied", biz.settings.offer === "A free 20-minute strategy call", JSON.stringify(biz.settings));
  check("C5 ideal customer copied", biz.settings.idealCustomer === "roofers in Texas", JSON.stringify(biz.settings));
  check("C6 booking link copied", biz.settings.bookingLink === "https://cal.com/x/new", JSON.stringify(biz.settings));
  check("C7 Maison has no facts yet, so InstantDM's facts file is KEPT (never blanked)", biz.knowledge === "seed knowledge", JSON.stringify(biz.knowledge));
  app.ctx.db.setSetting("company_kb", { overview: "We fix roofs fast.", faqs: "Turnaround is 48 hours.", pricing: "", objections: "", policies: "", proof: "", script: "", extra: "" });
  await call(port, "PATCH", "/api/clients/" + camp.id, { tone: "warm, casual" });   // any edit re-syncs, now WITH knowledge
  await sleep(1600);
  biz = await bizSettings();
  check("C7b once Maison has facts they ARE copied into the facts file", /We fix roofs fast\./.test(biz.knowledge || ""), JSON.stringify(biz.knowledge));
  check("C8 the InstantDM key is untouched by the copier", biz.platform_api_key === "pk_alpha", biz.platform_api_key);
  check("C9 the webhook secret is untouched", biz.webhook_secret === "whsec_alpha", biz.webhook_secret);
  check("C10 the Instagram account id is untouched", biz.instagram_account_id === "ig_alpha", biz.instagram_account_id);

  /* C11: a second edit updates the SAME business - no duplicates */
  await call(port, "PATCH", "/api/clients/" + camp.id, { tone: "direct and confident" });
  await sleep(1500);
  biz = await bizSettings();
  const count = (await dClient.query("SELECT count(*)::int AS n FROM clients")).rows[0].n;
  check("C11 the same business is updated (tone now 'direct and confident')", biz.settings.tone === "direct and confident", JSON.stringify(biz.settings));
  check("C12 no duplicate businesses were created", count === 1, "count=" + count);
  const maps = app.ctx.db.all("SELECT * FROM inbound_campaign_map");
  check("C13 exactly one mapping row", maps.length === 1 && maps[0].status === "synced", JSON.stringify(maps));

  /* C14: blanks never overwrite */
  await call(port, "PATCH", "/api/clients/" + camp.id, { offer: "" });
  await sleep(1500);
  biz = await bizSettings();
  check("C14 a blank Maison offer does NOT blank the InstantDM offer", biz.settings.offer === "A free 20-minute strategy call", JSON.stringify(biz.settings));

  /* C15: a hand-edit on the InstantDM side is left alone and reported */
  await dClient.query("UPDATE clients SET settings = jsonb_set(settings, '{tone}', '\"hand edited\"') WHERE id = $1", [bizId]);
  await call(port, "PATCH", "/api/clients/" + camp.id, { tone: "new maison tone" });
  await sleep(1500);
  biz = await bizSettings();
  check("C15 a field edited on the InstantDM side is NOT overwritten", biz.settings.tone === "hand edited", JSON.stringify(biz.settings));
  const rep1 = await call(port, "GET", "/api/inbound/campaigns");
  const repRow = (rep1.json.campaigns || []).find((c) => c.id === camp.id);
  check("C16 the report explains what was skipped", (repRow && repRow.businesses[0] && /left alone/.test(repRow.businesses[0].note || "")), repRow && repRow.businesses[0] && repRow.businesses[0].note);
  /* force overwrites it */
  await call(port, "POST", `/api/inbound/campaigns/${camp.id}/sync`, { force: true });
  await sleep(1200);
  biz = await bizSettings();
  check("C17 force copies over the hand-edited field", biz.settings.tone === "new maison tone", JSON.stringify(biz.settings));

  /* C18: two campaigns sharing one sender -> conflict, no write */
  const camp2 = await mkCampaign("Second Sharer", { autoReply: true });
  const sender2 = await mkSender("sharer sender", camp2.id);
  await linkSender(sender2.id, bizId);                   // same InstantDM business
  await call(port, "PATCH", "/api/clients/" + camp2.id, { tone: "should never be written" });
  await sleep(1600);
  biz = await bizSettings();
  const rep2 = await call(port, "GET", "/api/inbound/campaigns");
  const row2 = (rep2.json.campaigns || []).find((c) => c.id === camp2.id);
  check("C18 the sharing campaign is reported as a conflict", row2 && row2.status === "conflict", JSON.stringify(row2 && row2.businesses));
  check("C19 the conflict wrote nothing to the business name", biz.name === "Copier Campaign One", biz.name);

  /* C20: a campaign whose sender is not linked -> unmatched, no guessing */
  const camp3 = await mkCampaign("Unlinked Campaign", { autoReply: true });
  await mkSender("unlinked sender", camp3.id);
  await sleep(1400);
  const rep3 = await call(port, "GET", "/api/inbound/campaigns");
  const row3 = (rep3.json.campaigns || []).find((c) => c.id === camp3.id);
  check("C20 the unlinked campaign is reported unmatched (never guessed)", row3 && row3.status === "unmatched", JSON.stringify(row3 && row3.businesses));
  const fill = rep3.json.fillInYourself || [];
  check("C21 the report lists what you still type in yourself", fill.length >= 5, String(fill.length));

  /* ============================ PART D: campaign types ============================ */
  console.log("\n--- PART D: campaign types (who started it, who answers) ---");
  const mkLead = async (campaignId, username, score) => {
    app.ctx.db.run(`INSERT INTO leads(client_id, username, review, stage, score, created_at, updated_at, found_at, sender_account_id, instagram_user_id)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      campaignId, username, "approved", "contacted", score == null ? null : score, Date.now(), Date.now(), Date.now(), null, "ig_" + username);
    const row = app.ctx.db.get("SELECT * FROM leads WHERE username = ?", username);
    app.ctx.db.run("INSERT INTO messages(lead_id, direction, text, ts) VALUES(?,?,?,?)", row.id, "out", "Hey! first message to " + username, Math.floor(Date.now() / 1000) - 3600);
    return row;
  };

  /* D1: OUTBOUND + INBOUND - we messaged first; the AI continues; labelled as ours */
  const campOI = await mkCampaign("Type Outbound+Inbound", { autoReply: true });
  const senderOI = await mkSender("oi sender", campOI.id);
  await linkSender(senderOI.id, bizId);
  await call(port, "PATCH", "/api/clients/" + campOI.id, { tone: "friendly" });   // re-run copier (also resolves nothing: same business as camp -> conflict is EXPECTED here; the bridge still works)
  const leadOI = await mkLead(campOI.id, "oi_lead", 80);
  app.ctx.db.run("UPDATE leads SET sender_account_id = ? WHERE id = ?", senderOI.id, leadOI.id);
  await app.ctx.instantdm.noteOutboundSend(app.ctx.db.get("SELECT * FROM leads WHERE id = ?", leadOI.id), "Hey! first message to oi_lead", "igmsg_oi_1", Date.now(), app.ctx.db.get("SELECT * FROM accounts WHERE id = ?", senderOI.id));
  await sleep(700);
  {
    const conv = (await dClient.query("SELECT c.*, ct.username FROM conversations c JOIN contacts ct ON ct.id = c.contact_id WHERE ct.username = 'oi_lead'")).rows[0];
    check("D1 the send is bridged: conversation exists for the outbound+inbound lead", !!conv);
    check("D2 the thread carries the honest 'Reply to our outreach' note", (conv.lead_notes || "").startsWith("Reply to our outreach"), conv.lead_notes);
    check("D3 the AI is NOT parked (it continues the chat)", conv.human_takeover === false);
    /* the lead replies on InstantDM */
    await dClient.query(`INSERT INTO messages (client_id, conversation_id, direction, body, platform_message_id, created_at) VALUES ($1,$2,'in','sure, tell me more','in_oi_1', now())`, [bizId, conv.id]);
    await app.ctx.instantdm.tick();
    await sleep(400);
    const after = app.ctx.db.get("SELECT * FROM leads WHERE id = ?", leadOI.id);
    check("D4 the reply hands the lead to the InstantDM AI (stage replied)", after.stage === "replied", after.stage);
    check("D5 the hand-off activity is recorded", !!app.ctx.db.get("SELECT 1 AS x FROM activity WHERE lead_id = ? AND kind = 'inbound_reply'", leadOI.id));
    const who = await app.ctx.instantdm.whoStarted([conv.id]);
    check("D6 who-started says WE started it (AI continues)", who[conv.id] && who[conv.id].kind === "ours_ai", JSON.stringify(who[conv.id]));
    const ws = await call(port, "GET", "/api/inbound/whostarted?ids=" + conv.id);
    check("D7 the who-started endpoint answers through the API", ws.status === 200 && ws.json.who[conv.id].kind === "ours_ai", JSON.stringify(ws.json));
  }

  /* D8: OUTBOUND ONLY - InstantDM must not be involved */
  const campOO = await mkCampaign("Type Outbound Only", { autoReply: false });
  const senderOO = await mkSender("oo sender", campOO.id);
  await linkSender(senderOO.id, bizId);
  const leadOO = await mkLead(campOO.id, "oo_lead", 70);
  app.ctx.db.run("UPDATE leads SET sender_account_id = ? WHERE id = ?", senderOO.id, leadOO.id);
  await app.ctx.instantdm.noteOutboundSend(app.ctx.db.get("SELECT * FROM leads WHERE id = ?", leadOO.id), "Hey! first message to oo_lead", "igmsg_oo_1", Date.now(), app.ctx.db.get("SELECT * FROM accounts WHERE id = ?", senderOO.id));
  await sleep(700);
  {
    const conv = (await dClient.query("SELECT c.*, ct.username FROM conversations c JOIN contacts ct ON ct.id = c.contact_id WHERE ct.username = 'oo_lead'")).rows[0];
    check("D8 the outbound-only thread exists (so the transcript stays honest)", !!conv);
    check("D9 the thread is parked under InstantDM's OWN human takeover", conv.human_takeover === true, "human_takeover=" + conv.human_takeover);
    check("D10 the thread carries the outreach-only note", (conv.lead_notes || "").startsWith("Outreach only"), conv.lead_notes);
    await dClient.query(`INSERT INTO messages (client_id, conversation_id, direction, body, platform_message_id, created_at) VALUES ($1,$2,'in','hi, who is this?','in_oo_1', now())`, [bizId, conv.id]);
    await app.ctx.instantdm.tick();
    await sleep(400);
    const after = app.ctx.db.get("SELECT * FROM leads WHERE id = ?", leadOO.id);
    check("D11 the reply stays with MAISON: needs_human is set for you", after.needs_human === 1, "needs_human=" + after.needs_human);
    check("D12 no 'AI answers from here' activity was written for this lead", !app.ctx.db.get("SELECT 1 AS x FROM activity WHERE lead_id = ? AND text LIKE '%InstantDM AI answers from here%'", leadOO.id));
    check("D13 the 'answer them yourself' activity IS written", !!app.ctx.db.get("SELECT 1 AS x FROM activity WHERE lead_id = ? AND text LIKE '%yourself from Instagram%'", leadOO.id));
    const conv2 = (await dClient.query("SELECT human_takeover FROM conversations WHERE id = $1", [conv.id])).rows[0];
    check("D14 the thread is still parked after their reply (AI stays out)", conv2.human_takeover === true);
    const who = await app.ctx.instantdm.whoStarted([conv.id]);
    check("D15 who-started says WE started it - and that you answer by hand", who[conv.id] && who[conv.id].kind === "ours_human", JSON.stringify(who[conv.id]));
  }

  /* D16: INBOUND campaign - no cold outreach is ever bridged */
  const campIN = await mkCampaign("Type Inbound", { mode: "client" });
  const senderIN = await mkSender("in sender", campIN.id);
  await linkSender(senderIN.id, bizId);
  const leadIN = await mkLead(campIN.id, "in_lead", 60);
  app.ctx.db.run("UPDATE leads SET sender_account_id = ? WHERE id = ?", senderIN.id, leadIN.id);
  await app.ctx.instantdm.noteOutboundSend(app.ctx.db.get("SELECT * FROM leads WHERE id = ?", leadIN.id), "Hey! first message to in_lead", "igmsg_in_1", Date.now(), app.ctx.db.get("SELECT * FROM accounts WHERE id = ?", senderIN.id));
  await sleep(700);
  {
    const conv = (await dClient.query("SELECT c.* FROM conversations c JOIN contacts ct ON ct.id = c.contact_id WHERE ct.username = 'in_lead'")).rows[0];
    check("D16 an INBOUND campaign's send is never bridged to InstantDM", !conv, conv ? "unexpected conversation" : "");
  }

  /* D17: a lead THEY started (organic inbound DM) is labelled as theirs - never mixed up */
  {
    const ct = (await dClient.query(`INSERT INTO contacts (client_id, platform_user_id, username) VALUES ($1,'ig_theirs_lead','theirs_lead') RETURNING *`, [bizId])).rows[0];
    const conv = (await dClient.query(`INSERT INTO conversations (client_id, contact_id, source) VALUES ($1,$2,'inbound_dm') RETURNING *`, [bizId, ct.id])).rows[0];
    await dClient.query(`INSERT INTO messages (client_id, conversation_id, direction, body, created_at) VALUES ($1,$2,'in','hi I saw your ad', now())`, [bizId, conv.id]);
    const who = await app.ctx.instantdm.whoStarted([conv.id]);
    check("D17 an organic inbound DM is labelled 'They contacted us'", who[conv.id] && who[conv.id].kind === "theirs", JSON.stringify(who[conv.id]));
    const ids = [conv.id, "not-a-uuid", ""];
    const ws = await call(port, "GET", "/api/inbound/whostarted?ids=" + encodeURIComponent(ids.join(",")));
    check("D18 bad ids in the who-started query are dropped safely", ws.status === 200 && Object.keys(ws.json.who).length === 1, JSON.stringify(ws.json));
  }

  /* ============================ PART E: the follow-ups filter ============================ */
  console.log("\n--- PART E: follow-ups (only >90 or replied-then-quiet) ---");
  {
    const t = Date.now(), mk = (u, score, msgs) => {
      app.ctx.db.run(`INSERT INTO leads(client_id, username, review, stage, score, next_follow_at, follow_step, created_at, updated_at, found_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
        camp.id, u, "approved", "contacted", score, t + 60_000, 1, t, t, t);
      const l = app.ctx.db.get("SELECT * FROM leads WHERE username = ?", u);
      let i = 0;
      for (const [dir, text, ago] of msgs) app.ctx.db.run("INSERT INTO messages(lead_id, direction, text, ts) VALUES(?,?,?,?)", l.id, dir, text, Math.floor((t - ago) / 1000) + (i++));
      app.ctx.db.run("UPDATE clients SET followups = ? WHERE id = ?", JSON.stringify([{ afterDays: 1, text: "bump" }]), camp.id);
      return l;
    };
    mk("fu_high_rated", 95, [["out", "hello", 7200_000]]);                 // over 90 -> listed
    mk("fu_low_quiet", 40, [["out", "hello", 7200_000]]);                  // low score, never replied -> NOT listed
    mk("fu_replied_quiet", 50, [["out", "hello", 7200_000], ["in", "hi!", 6600_000], ["out", "great, when?", 6000_000]]);  // replied then quiet -> listed
    mk("fu_waiting_on_them", 50, [["out", "hello", 7200_000], ["in", "hi!", 1000_000]]);                                    // their reply is the last word -> not listed
    const fu = await call(port, "GET", "/api/followups");
    const names = (fu.json.followups || []).map((r) => r.username);
    check("E1 only the >90 lead and the replied-then-quiet lead are listed", names.includes("fu_high_rated") && names.includes("fu_replied_quiet") && !names.includes("fu_low_quiet") && !names.includes("fu_waiting_on_them"), names.join(","));
    const hi = (fu.json.followups || []).find((r) => r.username === "fu_high_rated");
    const rq = (fu.json.followups || []).find((r) => r.username === "fu_replied_quiet");
    check("E2 the >90 lead shows 'Rated over 90'", hi && hi.why === "Rated over 90", hi && hi.why);
    check("E3 the replied-then-quiet lead shows why it is listed", rq && /replied/i.test(rq.why), rq && rq.why);
    check("E4 canInstant is false once the 24h window closed", hi && hi.canInstant === false, JSON.stringify(hi && { lastInAt: hi.lastInAt, canInstant: hi.canInstant }));
  }

  /* ============================ PART F: InstantDM's database goes down ============================ */
  console.log("\n--- PART F: InstantDM's database down, Maison keeps running ---");
  {
    const { execSync } = require("node:child_process");
    const ctl = process.env.PGCTL, dataDir = process.env.PGDATA_INBOUND, pgPort = process.env.PGPORT_INBOUND || "5432";
    if (!ctl || !dataDir) {
      console.log("  SKIP  (to run the kill/restart test locally: PGCTL=<pg_ctl path> PGDATA_INBOUND=<InstantDM data dir> PGPORT_INBOUND=<its port>)");
    } else {
    execSync(`${ctl} -D ${dataDir} -m immediate stop`, { stdio: "ignore" });
    await sleep(2500);                                    // the host notices, the poller errors out
    const health = await call(port, "GET", "/health");
    check("F1 Maison /health still answers 200 while InstantDM's database is down", health.status === 200 && health.json.ok === true, JSON.stringify(health.json));
    const fu = await call(port, "GET", "/api/followups");
    check("F2 the Follow-ups page still answers", fu.status === 200);
    const leadsPage = await call(port, "GET", "/api/leads?limit=1");
    check("F3 Maison's own leads API still answers", leadsPage.status === 200);
    const stx = await call(port, "GET", "/api/inbound/status");
    check("F4 the InstantDM status reports the problem in plain words", stx.status === 200 && (stx.json.state === "error" || stx.json.state === "starting" || stx.json.lastError), JSON.stringify({ state: stx.json.state, lastError: stx.json.lastError }));
    const rep = await call(port, "GET", "/api/inbound/campaigns");
    check("F5 the copier report degrades to ok:false without crashing the page", rep.status === 200 && rep.json.ok === false);
    /* restart the database: the host should come back by itself. pg_ctl needs the port passed
       through when postgresql.conf does not set it, and a log file so the start detaches. */
    execSync(`${ctl} -D ${dataDir} -l ${os.tmpdir()}/idm-recovery.log -o "-p ${pgPort}" start`, { stdio: "ignore" });
    let back = false, lastSeen = "";
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      const s2 = await call(port, "GET", "/api/inbound/status");
      lastSeen = JSON.stringify({ state: s2.json.state, reason: (s2.json.reason || "").slice(0, 90), err: (s2.json.lastError || "").slice(0, 60) });
      if (s2.json.state === "on") { back = true; break; }
      if (i % 10 === 9) console.log("      waiting for recovery...", lastSeen);
    }
    check("F6 after the database comes back, the InstantDM host recovers by itself", back, lastSeen);
    }
  }

  /* ============================ PART G: the once-only auto_reply flip ============================ */
  console.log("\n--- PART G: Outbound campaigns survive restarts ---");
  {
    const before = app.ctx.db.get("SELECT auto_reply FROM clients WHERE id = ?", campOO.id).auto_reply;
    check("G1 the outbound-only campaign is stored with auto_reply=0", before === 0, "auto_reply=" + before);
    await app.close();
    await sleep(500);
    const { createApp: boot2 } = require(path.join(SRV, "src/server.js"));
    const app2 = boot2();                                  // same databases, fresh process state
    await app2.listen(0);
    await app2.ctx.instantdm.start().catch(() => {});
    const after = app2.db.get("SELECT auto_reply FROM clients WHERE id = ?", campOO.id).auto_reply;
    check("G2 after a restart the outbound-only campaign STAYS outbound-only", after === 0, "auto_reply=" + after);
    const flag = app2.db.get("SELECT value FROM settings WHERE key = 'v38_autoreply_flip'");
    check("G3 the v3.8 flip ran exactly once (flag set)", flag && flag.value === "1");
    await app2.close();
  }

  console.log(`\n=========================  ${passed} passed, ${failed} failed  =========================`);
  await dClient.end();
  await stopPg();
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.error("HARNESS ERROR:", e);
  try { await stopPg(); } catch { /* already down */ }
  process.exit(2);
});
