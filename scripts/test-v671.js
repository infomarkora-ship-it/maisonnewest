/* v6.7.1 verification harness: THE INBOUND CONNECT FLOW, proven on TWO REAL PostgreSQL databases.
 *
 * What it proves, for EVERY campaign type that uses inbound (inbound, outbound_inbound):
 *   - the connect flow the wizard performs: create the InstantDM business with the InstantDM API
 *     key + Instagram account ID (HTTP 200, not the v6.7.0 400), get the webhook + calendar links,
 *     LINK it to the campaign, SYNC the campaign's settings into it, reload, edit, re-sync;
 *   - link a business you already have; relink after unlink; duplicates refused in plain words
 *     (same campaign = friendly no-op, another campaign's business = 409 with the owner's name);
 *   - blanks never wipe: a blank campaign field does not blank the business, and an edit that
 *     omits the key does not erase the stored key or the Instagram id;
 *   - the webhook secret is untouched by everything (the links already pasted into InstantDM
 *     keep working without changes);
 *   - "Send me a test" routing reaches THIS campaign's business (and only that one);
 *   - the bulk-connect sheet endpoint still links senders (key matched read-only, never stored);
 *   - the two databases stay separate: Maison's database has none of the vendored tables and
 *     InstantDM's database has none of Maison's.
 *
 * PART 1 runs always (SQLite, InstantDM off): the new link/unlink routes fail honestly when the
 * engine is down. PART 2 needs two PostgreSQL URLs:
 *
 *   DATABASE_URL=postgres://...           Maison's database
 *   INBOUND_DATABASE_URL=postgres://...   InstantDM's OWN, separate database
 *   node --disable-warning=ExperimentalWarning scripts/test-v671.js
 *
 * WARNING: writes throwaway rows (prefix v671_/Biz v671...) into BOTH databases. Point it at
 * THROWAWAY databases, never production.
 */
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const SRV = path.join(__dirname, "..");
let passed = 0, failed = 0;
const check = (name, ok, extra = "") => {
  if (ok) { passed++; console.log("  PASS  " + name); }
  else { failed++; console.log("  FAIL  " + name + (extra ? "  -- " + String(extra).slice(0, 300) : "")); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const jar = { cookie: "" };
async function call(port, method, p, body) {
  const data = body === undefined ? null : JSON.stringify(body);
  const res = await new Promise((res, rej) => {
    const { request } = require("node:http");
    const r = request(`http://127.0.0.1:${port}${p}`, { method, headers: { "content-type": "application/json", ...(data ? { "content-length": Buffer.byteLength(data) } : {}), ...(jar.cookie ? { cookie: jar.cookie } : {}) } }, (rs) => {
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

(async () => {
  /* ============================ PART 1: engine off - the routes still answer honestly ============================ */
  console.log("\n--- PART 1: no INBOUND_DATABASE_URL (InstantDM off) - the connect routes fail honestly ---");
  {
    const savedMaison = process.env.DATABASE_URL, savedInbound = process.env.INBOUND_DATABASE_URL;
    delete process.env.DATABASE_URL;                                   // Maison runs on its own SQLite file here
    delete process.env.INBOUND_DATABASE_URL;                           // ...and InstantDM has no database: the point of Part 1
    const dbFile = path.join(os.tmpdir(), "v671-part1.db");
    fs.rmSync(dbFile, { force: true });
    for (const s of ["", "-wal", "-shm"]) fs.rmSync(dbFile + s, { force: true });
    process.env.DB_PATH = dbFile;
    const { createApp } = require(path.join(SRV, "src/server.js"));
    const app = createApp({ adminPassword: process.env.ADMIN_PASSWORD || "testpw" });
    const port = await app.listen(0);
    for (let i = 0; i < 40 && !(await call(port, "GET", "/api/health").then(() => true).catch(() => false)); i++) await sleep(250);
    await call(port, "POST", "/api/login", { password: process.env.ADMIN_PASSWORD || "testpw" });
    const camp = await call(port, "POST", "/api/clients", { name: "v671 Part1 Inbound", type: "inbound", active: false });
    check("P1 campaign created with type=inbound", camp.status === 200 && camp.json.type === "inbound", JSON.stringify(camp.json).slice(0, 200));
    const link = await call(port, "POST", `/api/inbound/campaigns/${camp.json.id}/link`, { businessId: "00000000-0000-0000-0000-000000000000" });
    check("P1 link without the engine running = 503 with the fix in plain words", link.status === 503 && /not running/.test(link.json.error || ""), JSON.stringify(link.json));
    const unlink = await call(port, "POST", `/api/inbound/campaigns/${camp.json.id}/unlink`, { businessId: "00000000-0000-0000-0000-000000000000" });
    check("P1 unlink without the engine still answers (nothing to check on the engine side)", unlink.status === 200, JSON.stringify(unlink.json));
    const noBiz = await call(port, "POST", `/api/inbound/campaigns/${camp.json.id}/unlink`, {});
    check("P1 unlink without a businessId = 400 in plain words", noBiz.status === 400 && /which InstantDM business/.test(noBiz.json.error || ""), JSON.stringify(noBiz.json));
    const gone = await call(port, "POST", "/api/inbound/campaigns/999999/link", { businessId: "00000000-0000-0000-0000-000000000000" });
    check("P1 link on a missing campaign = 404", gone.status === 404, JSON.stringify(gone.json));
    await app.close();
    delete process.env.DB_PATH;
    process.env.DATABASE_URL = savedMaison;
    process.env.INBOUND_DATABASE_URL = savedInbound;
    await sleep(300);
  }

  /* ============================ PART 2 boot: TWO SEPARATE DATABASES ============================ */
  console.log("\n--- boot: two separate PostgreSQL databases ---");
  const maisonUrl = process.env.DATABASE_URL, inboundUrl = process.env.INBOUND_DATABASE_URL;
  if (!/^postgres(ql)?:\/\//.test(String(maisonUrl || "")) || !/^postgres(ql)?:\/\//.test(String(inboundUrl || ""))) {
    console.log("  SKIP  PART 2 (set DATABASE_URL and INBOUND_DATABASE_URL to two separate PostgreSQL databases to run it)");
    console.log(`\n=========================  ${passed} passed, ${failed} failed  =========================`);
    process.exit(failed ? 1 : 0);
  }
  if (String(maisonUrl).split("?")[0] === String(inboundUrl).split("?")[0]) {
    console.log("  SKIP  PART 2 (the two URLs point at the same database - they must be SEPARATE)");
    console.log(`\n=========================  ${passed} passed, ${failed} failed  =========================`);
    process.exit(failed ? 1 : 0);
  }
  const { Client } = require(path.join(SRV, "node_modules", "pg"));
  const d = new Client({ connectionString: inboundUrl });
  d.on("error", () => { /* a dropped inbound connection must not kill the harness */ });
  await d.connect();
  const m = new Client({ connectionString: maisonUrl });
  await m.connect();

  process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "testpw";
  process.env.INBOUND_PORT = process.env.INBOUND_PORT || "3211";
  process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "sk-test-dummy";
  delete require.cache[require.resolve(path.join(SRV, "src/server.js"))];
  const { createApp } = require(path.join(SRV, "src/server.js"));
  const app = createApp();
  const port = await app.listen(0);
  await app.ctx.instantdm.start();
  let st = null;
  for (let i = 0; i < 40; i++) { await sleep(1000); st = await app.ctx.instantdm.status(); if (st.state === "on") break; }
  check("B1 the InstantDM host is ON on its own database", st && st.state === "on", JSON.stringify({ state: st && st.state, reason: st && st.reason, lastError: st && st.lastError }));
  await call(port, "POST", "/api/login", { password: process.env.ADMIN_PASSWORD || "testpw" });

  /* ---------- separation, both directions ---------- */
  {
    const mTables = (await m.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rows.map((r) => r.table_name);
    check("B2 Maison's database has NO vendored tables", !["contacts", "conversations", "send_queue", "raw_events"].some((t) => mTables.includes(t)), mTables.filter((t) => ["contacts", "conversations", "send_queue", "raw_events"].includes(t)).join(","));
    const dTables = (await d.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rows.map((r) => r.table_name);
    check("B3 InstantDM's database has NONE of Maison's own tables", !["leads", "tasks", "accounts", "activity", "inbound_pending_sends"].some((t) => dTables.includes(t)), dTables.filter((t) => ["leads", "tasks", "accounts", "activity", "inbound_pending_sends"].includes(t)).join(","));
  }

  /* ---------- helpers: the exact payloads the wizard sends ---------- */
  let bizSeq = 0;
  const mkBusiness = async (name, key) => {
    bizSeq++;
    const k = key || "pk_v671_" + bizSeq + "_" + Date.now();
    const r = await call(port, "POST", "/inbound/api/clients", {
      name, timezone: "America/Toronto", platformApiKey: k,
      instagramAccountId: "17841400000000" + String(100 + bizSeq),
      settings: { tone: "friendly, short, casual", offer: "A free 20-minute strategy call", idealCustomer: "Homeowners in our service area", businessSummary: "We fix pools fast - family-run since 1998." },
      knowledge: "Prices: from $500\nService area: 50 miles around Tulsa",
    });
    return { ...r, key: k };
  };
  const bizRow = async (id) => (await d.query(
    `SELECT name, timezone, settings, knowledge, webhook_secret, platform_api_key, instagram_account_id FROM clients WHERE id = $1`, [id])).rows[0];
  const mkCampaign = async (name, type, patch = {}) => {
    const r = await call(port, "POST", "/api/clients", { name, type, active: false, tz: "America/Toronto",
      offer: "A free 20-minute strategy call", tone: "friendly, short, casual", target: "Homeowners in our service area",
      bizSummary: "We fix pools fast - family-run since 1998.", priceRange: "from $500", serviceArea: "50 miles around Tulsa", openingHours: "Mon-Sat 8am-6pm", ...patch });
    if (r.status !== 200) throw new Error("campaign create failed: " + JSON.stringify(r.json));
    return r.json;
  };
  const syncCamp = async (id) => call(port, "POST", `/api/inbound/campaigns/${id}/sync`, {});
  const reportRowFor = async (campaignId) => {
    const rep = await call(port, "GET", "/api/inbound/campaigns");
    return (rep.json.campaigns || []).find((x) => String(x.id) === String(campaignId));
  };

  /* ============================ THE OLD BUG, PROVEN FIXED ============================ */
  console.log("\n--- the v6.7.0 bug: create WITHOUT the key + Instagram id must fail; WITH them must work ---");
  {
    const bad = await call(port, "POST", "/inbound/api/clients", {
      name: "Biz v671 no key", timezone: "America/Toronto",
      settings: { tone: "friendly", offer: "offer", idealCustomer: "ideal", businessSummary: "summary" },
    });
    const issues = JSON.stringify(bad.json.issues || []);
    check("X1 creating WITHOUT platformApiKey/instagramAccountId is refused (the v6.7.0 400, exactly)", bad.status === 400 && /platformApiKey/.test(issues) && /instagramAccountId/.test(issues), `status ${bad.status} ${issues}`);
    const badSettings = await call(port, "POST", "/inbound/api/clients", {
      name: "Biz v671 no summary", platformApiKey: "pk_x", instagramAccountId: "ig_x", settings: { tone: "", offer: "", idealCustomer: "", businessSummary: "" },
    });
    check("X2 blank AI fields are refused too (the engine names the field)", badSettings.status === 400, `status ${badSettings.status}`);
    const good = await mkBusiness("Biz v671 Wizard Made");
    check("X3 creating WITH the key + Instagram id answers 200 (the 400 is gone)", good.status === 200 && good.json.ok === true, `status ${good.status} ${JSON.stringify(good.json).slice(0, 160)}`);
    check("X4 the response carries the webhook link", /^.*\/webhooks\/instantdm\//.test(good.json.webhookUrl || ""), JSON.stringify(good.json.webhookUrl));
    check("X5 the response carries the calendar link", /\/webhooks\/calendar\//.test(good.json.calendarWebhookUrl || ""), JSON.stringify(good.json.calendarWebhookUrl));
    check("X6 both links carry the secret token InstantDM generated", /token=[0-9a-f]{24,}/.test(good.json.webhookUrl || "") && /token=/.test(good.json.calendarWebhookUrl || ""), JSON.stringify(good.json));
    var firstBizId = good.json.id, firstSecret = (good.json.webhookUrl.match(/token=([^&]+)/) || [])[1];
  }

  /* ============================ the connect flow for EVERY inbound-capable type ============================ */
  for (const TYPE of ["inbound", "outbound_inbound"]) {
    console.log(`\n--- connect flow, campaign type: ${TYPE} ---`);
    const tag = TYPE.replace("_", "-");
    /* 1. create the campaign the wizard's step 1 does */
    const camp = await mkCampaign("v671 " + TYPE + " campaign", TYPE);
    check(`${tag} C1 campaign created with its saved type`, camp.type === TYPE, JSON.stringify({ type: camp.type }));
    check(`${tag} C2 the copier report lists it as unmatched (no business yet, no guessing)`, (await reportRowFor(camp.id)).status === "unmatched", JSON.stringify((await reportRowFor(camp.id)).businesses));

    /* 2. create the business the wizard's Connect step does, then LINK it */
    const made = await mkBusiness("Biz v671 " + tag);
    const bizId = made.json.id, secret = (made.json.webhookUrl.match(/token=([^&]+)/) || [])[1];
    const link = await call(port, "POST", `/api/inbound/campaigns/${camp.id}/link`, { businessId: bizId });
    check(`${tag} C3 the business links to the campaign`, link.status === 200 && link.json.ok === true, JSON.stringify(link.json).slice(0, 200));
    let row = (await reportRowFor(camp.id)).businesses.find((b) => b.id === bizId);
    check(`${tag} C4 the report shows the link as hand-linked, not copied yet`, row && row.source === "hand" && row.status === "pending", JSON.stringify(row));

    /* 3. duplicates: same campaign twice = friendly no-op; another campaign = refused with the owner's name */
    const again = await call(port, "POST", `/api/inbound/campaigns/${camp.id}/link`, { businessId: bizId });
    check(`${tag} C5 linking the same business twice is a friendly no-op (no duplicates)`, again.status === 200 && again.json.already === true, JSON.stringify(again.json).slice(0, 160));
    const other = await mkCampaign("v671 " + TYPE + " second", TYPE);
    const steal = await call(port, "POST", `/api/inbound/campaigns/${other.id}/link`, { businessId: bizId });
    check(`${tag} C6 another campaign taking the same business is refused in plain words`, steal.status === 409 && (steal.json.error || "").includes(camp.name), JSON.stringify(steal.json));
    const maps = app.ctx.db.all(`SELECT * FROM inbound_campaign_map WHERE inbound_client_id = ?`, bizId);
    check(`${tag} C7 the refused link wrote NOTHING (exactly one mapping row)`, maps.length === 1 && maps[0].campaign_id === camp.id, JSON.stringify(maps));

    /* 4. sync: the copier copies the campaign's settings into the business */
    const s1 = await syncCamp(camp.id);
    check(`${tag} C8 sync answers ok`, s1.status === 200 && s1.json.result && s1.json.result.ok === true, JSON.stringify(s1.json).slice(0, 220));
    let biz = await bizRow(bizId);
    check(`${tag} C9 the business name is copied`, biz.name === camp.name, biz.name);
    check(`${tag} C10 tone copied`, biz.settings.tone === "friendly, short, casual", JSON.stringify(biz.settings));
    check(`${tag} C11 offer copied`, biz.settings.offer === "A free 20-minute strategy call", JSON.stringify(biz.settings));
    check(`${tag} C12 idealCustomer copied`, /Homeowners/.test(biz.settings.idealCustomer || ""), JSON.stringify(biz.settings));
    check(`${tag} C13 businessSummary copied (the wizard's own what-it-does text wins)`, /family-run since 1998/.test(biz.settings.businessSummary || ""), JSON.stringify(biz.settings));
    check(`${tag} C14 prices travel into the facts file`, /Prices: from \$500/.test(biz.knowledge || ""), JSON.stringify(biz.knowledge));
    check(`${tag} C15 service area + opening hours too`, /Service area: 50 miles around Tulsa/.test(biz.knowledge || "") && /Mon-Sat 8am-6pm/.test(biz.knowledge || ""), JSON.stringify(biz.knowledge));
    check(`${tag} C16 the InstantDM API key is untouched by the copier`, biz.platform_api_key === made.key, biz.platform_api_key);
    check(`${tag} C17 the Instagram account id is untouched`, !!biz.instagram_account_id, String(biz.instagram_account_id));
    check(`${tag} C18 the WEBHOOK SECRET is untouched (already-pasted links keep working)`, biz.webhook_secret === secret, `${biz.webhook_secret} vs ${secret}`);

    /* 5. reload + edit + re-sync */
    row = (await reportRowFor(camp.id)).businesses.find((b) => b.id === bizId);
    check(`${tag} C19 reload shows connected + copied`, row && row.status === "synced" && row.source === "hand", JSON.stringify(row));
    const edit = await call(port, "PATCH", "/api/clients/" + camp.id, { tone: "direct and confident" });
    check(`${tag} C20 campaign edit answers 200`, edit.status === 200, JSON.stringify(edit.json).slice(0, 120));
    await syncCamp(camp.id);
    biz = await bizRow(bizId);
    check(`${tag} C21 the edit is copied into the SAME business (no duplicates)`, biz.settings.tone === "direct and confident", JSON.stringify(biz.settings));
    const count = (await d.query(`SELECT count(*)::int AS n FROM clients WHERE name = $1`, [camp.name])).rows[0].n;
    check(`${tag} C22 still exactly one business carries this campaign's name (no duplicates)`, count === 1, "count=" + count);

    /* 6. blanks never wipe */
    await call(port, "PATCH", "/api/clients/" + camp.id, { offer: "" });
    await syncCamp(camp.id);
    biz = await bizRow(bizId);
    check(`${tag} C23 a blank campaign offer does NOT blank the business offer`, biz.settings.offer === "A free 20-minute strategy call", JSON.stringify(biz.settings));

    /* 7. the campaign Settings edit path: a blank key box never wipes the saved key */
    const igBefore = biz.instagram_account_id;
    const patchBlank = await call(port, "PATCH", `/inbound/api/clients/${bizId}/settings`, { settings: { tone: biz.settings.tone } });
    check(`${tag} C24 a settings PATCH without the key/id leaves them alone`, patchBlank.status === 200, JSON.stringify(patchBlank.json));
    biz = await bizRow(bizId);
    check(`${tag} C25 the stored key survived`, biz.platform_api_key === made.key, String(biz.platform_api_key));
    check(`${tag} C26 the stored Instagram id survived`, biz.instagram_account_id === igBefore, `${biz.instagram_account_id} vs ${igBefore}`);
    check(`${tag} C27 the webhook secret survived the edit too`, biz.webhook_secret === secret, biz.webhook_secret);

    /* 8. unlink + relink (a fresh snapshot, everything copies again cleanly) */
    const un = await call(port, "POST", `/api/inbound/campaigns/${camp.id}/unlink`, { businessId: bizId });
    check(`${tag} C28 unlink answers ok`, un.status === 200 && un.json.ok === true, JSON.stringify(un.json).slice(0, 160));
    const rowAfter = (await reportRowFor(camp.id)).businesses.find((b) => b.id === bizId);
    check(`${tag} C29 the report no longer shows the unlinked business`, !rowAfter, JSON.stringify((await reportRowFor(camp.id)).businesses));
    biz = await bizRow(bizId);
    check(`${tag} C30 the business itself is untouched by an unlink`, !!biz && biz.webhook_secret === secret && !!biz.platform_api_key, JSON.stringify({ secret: biz && biz.webhook_secret, key: biz && biz.platform_api_key }));
    const relink = await call(port, "POST", `/api/inbound/campaigns/${camp.id}/link`, { businessId: bizId });
    check(`${tag} C31 relinking after an unlink works`, relink.status === 200 && relink.json.ok === true && !relink.json.already, JSON.stringify(relink.json).slice(0, 160));
    await syncCamp(camp.id);
    row = (await reportRowFor(camp.id)).businesses.find((b) => b.id === bizId);
    check(`${tag} C32 and the settings copy again`, row && row.status === "synced", JSON.stringify(row));

    /* 9. "Send me a test" routing: THIS campaign's business runs the chain; a business this
          campaign does not own is refused by the engine (400 unknown id / 404), never 200 */
    const tGood = await call(port, "POST", `/inbound/api/clients/${bizId}/test-chat`, { message: "Hi, quick question - how much is it?", history: [] });
    check(`${tag} C33 the test runs against THIS campaign's business (the engine runs the chain)`, tGood.status === 200, `status ${tGood.status} ${JSON.stringify(tGood.json).slice(0, 120)}`);
    const tBogus = await call(port, "POST", `/inbound/api/clients/00000000-0000-0000-0000-00000000000${TYPE === "inbound" ? 1 : 2}/test-chat`, { message: "x", history: [] });
    check(`${tag} C34 a business this campaign does not own is refused (the old first-on-the-list behaviour cannot come back)`, tBogus.status !== 200, `status ${tBogus.status}`);

    /* 10. the copier report's honest strings (the Settings card reads them) */
    const rep = await call(port, "GET", "/api/inbound/campaigns");
    const mine = rep.json.campaigns.find((x) => String(x.id) === String(camp.id));
    check(`${tag} C35 the report row carries the linked business (renamed to the campaign, as the copier does) + a plain note`, mine.businesses[0].name === camp.name && typeof mine.businesses[0].note === "string" && mine.businesses[0].note.length > 0, JSON.stringify(mine.businesses[0]));
  }

  /* ============================ link a business you ALREADY have (pre-seeded) ============================ */
  console.log("\n--- link a business that already exists on the InstantDM side (pre-seeded, like a real install) ---");
  {
    const seed = (await d.query(
      `INSERT INTO clients (name, webhook_secret, platform_api_key, instagram_account_id, settings, knowledge)
       VALUES ('Biz v671 Preseeded', $1, $2, '17841400000009999', $3, 'pasted facts from before the upgrade') RETURNING id`,
      ["whsec_v671_preseeded", "pk_v671_preseeded", JSON.stringify({ tone: "kept tone", offer: "kept offer", idealCustomer: "kept ideal", businessSummary: "kept summary", disqualifiers: [], qualificationQuestions: [], forbiddenClaims: [] })],
    )).rows[0].id;
    const camp = await mkCampaign("v671 Preseeded campaign", "inbound");
    const link = await call(port, "POST", `/api/inbound/campaigns/${camp.id}/link`, { businessId: seed });
    check("D1 the existing business links (200, named)", link.status === 200 && link.json.name === "Biz v671 Preseeded", JSON.stringify(link.json).slice(0, 200));
    await syncCamp(camp.id);
    const biz = await bizRow(seed);
    check("D2 its name is copied from the campaign", biz.name === camp.name, biz.name);
    /* v6.7.1: a fresh link to a business that already has facts ADDS Maison's facts on top -
       the file that was already there is never replaced on first contact */
    check("D3 Maison's facts were ADDED and the pasted facts file was KEPT (nothing replaced)", /Prices: from \$500/.test(biz.knowledge || "") && /pasted facts from before the upgrade/.test(biz.knowledge || ""), JSON.stringify(biz.knowledge));
    check("D4 its webhook secret is untouched (already pasted into InstantDM keeps working)", biz.webhook_secret === "whsec_v671_preseeded", biz.webhook_secret);
    check("D5 its API key is untouched", biz.platform_api_key === "pk_v671_preseeded", biz.platform_api_key);
    check("D6 its Instagram id is untouched", biz.instagram_account_id === "17841400000009999", biz.instagram_account_id);
    const full = await call(port, "GET", `/inbound/api/clients/${seed}/settings`);
    check("D7 the engine's own settings read still hands out the SAME webhook links", (full.json.webhookUrl || "").endsWith("token=whsec_v671_preseeded"), JSON.stringify(full.json.webhookUrl));
    const wrong = await call(port, "POST", "/api/inbound/campaigns/999999/link", { businessId: seed });
    check("D8 linking on a missing campaign stays a 404", wrong.status === 404, JSON.stringify(wrong.json));
    const unknown = await call(port, "POST", `/api/inbound/campaigns/${camp.id}/link`, { businessId: "11111111-1111-1111-1111-111111111111" });
    check("D9 linking a business the engine does not know = 404 in plain words", unknown.status === 404 && /no business with that id/.test(unknown.json.error || ""), JSON.stringify(unknown.json));
  }

  /* ============================ sender linking still works (the bulk-connect sheet) ============================ */
  console.log("\n--- sender linking: the bulk-connect endpoint (Senders > Add & tools) ---");
  {
    const biz2 = await mkBusiness("Biz v671 Sender Side");
    const camp = await mkCampaign("v671 Sender campaign", "inbound");
    const r = await call(port, "POST", "/api/accounts/bulk-connect", { rows: [{ name: "v671 connect sender", key: "pk_v671_" + (bizSeq) + "_" + 0 /* not a real key */ }], clientId: camp.id });
    check("E1 a key no business owns fails that row in plain words", r.status === 200 && r.json.results[0].status === "failed" && /No InstantDM business has this key/.test(r.json.results[0].error || ""), JSON.stringify(r.json).slice(0, 220));
    /* fetch the real key of the business we just made */
    const keyRow = await bizRow(biz2.json.id);
    const r2 = await call(port, "POST", "/api/accounts/bulk-connect", { rows: [{ name: "v671 connect sender", key: keyRow.platform_api_key, igUserId: "17841400000007777" }], clientId: camp.id });
    const row2 = r2.json.results[0];
    check("E2 the row links by key (created+linked)", row2 && ["created+linked", "linked"].includes(row2.status) && row2.clientId === biz2.json.id, JSON.stringify(r2.json).slice(0, 240));
    const acc = app.ctx.db.get(`SELECT * FROM accounts WHERE kind = 'sender' AND lower(label) = lower(?)`, "v671 connect sender");
    check("E3 the sender's link is saved on the account (never the key itself)", acc && acc.instantdm_client_id === biz2.json.id, JSON.stringify(acc && { linked: acc.instantdm_client_id }));
    await syncCamp(camp.id);
    const biz = await bizRow(biz2.json.id);
    check("E4 the copier copies the campaign into the sender-linked business", biz.name === camp.name, biz.name);
    const rep = await reportRowFor(camp.id);
    const row = rep.businesses.find((b) => b.id === biz2.json.id);
    check("E5 the report shows that link as sender-sourced and synced", row && row.source === "sender" && row.status === "synced", JSON.stringify(row));
    const maps = app.ctx.db.all(`SELECT * FROM inbound_campaign_map WHERE campaign_id = ? AND inbound_client_id = ?`, camp.id, biz2.json.id);
    check("E6 sender links and hand links are one table - the copier never duplicates", maps.length <= 1, JSON.stringify(maps));
  }

  /* ============================ the secret survived EVERYTHING ============================ */
  {
    const biz = await bizRow(firstBizId);
    check("F1 the FIRST business created in this run still has its original webhook secret", biz && biz.webhook_secret === firstSecret, `${biz && biz.webhook_secret} vs ${firstSecret}`);
    const list = await call(port, "GET", "/inbound/api/clients");
    check("F2 the businesses list (the link dropdown's source) answers", list.status === 200 && Array.isArray(list.json) && list.json.length > 0, String(list.json && list.json.length));
    check("F3 the old InstantDM Campaigns page's other reads still answer (overview/all + modes)", (await call(port, "GET", "/inbound/api/overview/all")).status === 200 && (await call(port, "GET", "/inbound/api/modes")).status === 200, "");
  }

  console.log(`\n=========================  ${passed} passed, ${failed} failed  =========================`);
  await d.end(); await m.end();
  await app.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error("HARNESS ERROR:", e);
  process.exit(2);
});
