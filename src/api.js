/* Dashboard API (cookie session). Everything returns JSON except the report. */
const { now, DAY, HOUR, j, lc, str, num, clamp, uid, HttpError, fill } = require("./util");
const tzlib = require("./tz");
const { validTz } = tzlib;
const { DEFAULT_OPENER, DEFAULT_AGENCY_OPENER } = require("./leads");
const { abStats } = require("./deliverability");
const rules = require("./rules");

const DEFAULT_FOLLOWUPS = [
  { afterDays: 2, text: "Hey {first_name}, just bumping this in case it got buried. No pressure at all!" },
  { afterDays: 5, text: "Last one from me, {first_name}. If now isn't the right time, no worries. Wishing you a great week!" }
];

function registerApi(router, ctx) {
  const { db, cfg, accounts, leads, stats, haiku, jobs, bus, crm, growth, live, lab, warmup, builder, brain } = ctx;
  const base = (req) => cfg.publicUrl || `${req.socket.encrypted || String(req.headers["x-forwarded-proto"] || "").startsWith("https") ? "https" : "http"}://${req.headers.host}`;
  let webhookForwarderAttached = false;   // the global event-webhook forwarder subscribes once

  /* ---------- campaigns (the clients table) ---------- */
  const clientOut = (r) => ({ id: r.id, name: r.name, tz: r.tz, offer: r.offer, target: r.target, tone: r.tone, bookingLink: r.booking_link,
    type: r.campaign_type || (r.mode === "client" ? "inbound" : r.auto_reply ? "outbound_inbound" : "outbound"),
    offerResult: r.offer_result || "", priceRange: r.price_range || "", bizSummary: r.biz_summary || "", serviceArea: r.service_area || "", openingHours: r.opening_hours || "",
    openerTemplate: r.opener_template || DEFAULT_OPENER, agencyOpenerTemplate: r.agency_opener_template || DEFAULT_AGENCY_OPENER, followups: j(r.followups, []),
    allowAgencies: !!r.allow_agencies, preDmTouch: !!r.pre_dm_touch, minFollowers: r.min_followers, maxFollowers: r.max_followers, activeWithinDays: r.active_within_days,
    allowCreatorLabels: !!r.allow_creator_labels, requireContact: !!r.require_contact, excludeWords: j(r.exclude_words, []),
    supervision: r.supervision || "supervised", followPool: j(r.follow_pool, []), monthlyCost: r.monthly_cost ?? 0,
    mode: r.mode || "personal", dmGap: j(r.dm_gap, {}), openerVariants: j(r.opener_variants, []), followupVariants: j(r.followup_variants, []),
    agencyFollowups: j(r.agency_followups, []), sequence: j(r.sequence, null) || null,
    leadBrief: r.lead_brief || "", autoBook: r.auto_book === undefined ? true : !!r.auto_book, followLeads: !!r.follow_leads,
    discoveredPool: j(r.follow_discovered, []).length,
    onboarding: (() => { const o = db.get("SELECT completed, step FROM onboarding WHERE client_id = ?", r.id); return o ? { completed: !!o.completed, step: o.step } : { completed: false, step: 0 }; })(),
    autoReply: !!r.auto_reply, autoApprovePass: !!r.auto_approve_pass, autoRejectNo: !!r.auto_reject_no, dailyCap: r.daily_cap, sendStart: r.send_start, sendEnd: r.send_end, active: !!r.active,
    /* v5 outbound controls (additive) */
    pausedOutbound: !!r.paused_outbound, pauseReason: r.pause_reason || "", pausedAt: r.paused_at || null, replyRateFloor: r.reply_rate_floor ?? 0.08,
    waterfall: j(r.waterfall, {}), emailFallback: !!r.email_fallback, tokenBudget: r.token_budget || 0, replyQuietHours: j(r.reply_quiet_hours, {}),
    openerMode: r.opener_mode || "dm", openerFatigueCap: r.opener_fatigue_cap ?? 30, notifWebhook: j(r.notif_webhook, {}), telegram: j(r.telegram, {}),
    pricingPolicy: r.pricing_policy || "", reimportCooldownDays: r.reimport_cooldown_days ?? 60, dupGuardDays: r.dup_guard_days ?? 30,
    hourlyIpBurst: r.hourly_ip_burst ?? 12, aiToneAdapt: !!r.ai_tone_adapt, slaMinutes: r.sla_minutes ?? 60,
    pending: db.get("SELECT COUNT(*) AS n FROM leads WHERE client_id = ? AND review = 'pending' AND gate != ''", r.id).n,
    pendingAgencies: db.get("SELECT COUNT(*) AS n FROM leads WHERE client_id = ? AND review = 'pending' AND entity_classification = 'AGENCY'", r.id).n,
    accounts: db.get("SELECT COUNT(*) AS n FROM accounts WHERE client_id = ? AND state != 'killed'", r.id).n,
    /* v6.2.1: the Campaigns list shows a Created column (the approved screenshots have one). */
    createdAt: r.created_at || null });
  function parseClient(b, partial) {
    const o = {}, has = (k) => b[k] !== undefined;
    if (!partial || has("name")) { o.name = str(b.name, 80).trim(); if (!o.name) throw new HttpError(400, "Give the campaign a name."); }
    if (has("tz")) { if (!validTz(b.tz)) throw new HttpError(400, "That time zone is not recognised. Use a name like America/Toronto."); o.tz = b.tz; }
    if (has("offer")) o.offer = str(b.offer, 800).trim();
    /* v6.7: the plain-words fields the type wizards collect */
    if (has("offerResult")) o.offer_result = str(b.offerResult, 400).trim();
    if (has("priceRange")) o.price_range = str(b.priceRange, 200).trim();
    if (has("bizSummary")) o.biz_summary = str(b.bizSummary, 1200).trim();
    if (has("serviceArea")) o.service_area = str(b.serviceArea, 300).trim();
    if (has("openingHours")) o.opening_hours = str(b.openingHours, 300).trim();
    if (has("target")) o.target = str(b.target, 600).trim();
    if (has("tone")) o.tone = str(b.tone, 200).trim() || "friendly, short, casual";
    if (has("bookingLink")) {
      const v = str(b.bookingLink, 300).trim();
      if (v) { let u; try { u = new URL(v); } catch { throw new HttpError(400, "The booking link must be a full web address."); } if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, "The booking link must start with http or https."); }
      o.booking_link = v;
    }
    if (has("openerTemplate")) o.opener_template = str(b.openerTemplate, 400).trim();
    if (has("agencyOpenerTemplate")) o.agency_opener_template = str(b.agencyOpenerTemplate, 400).trim();
    if (has("followups")) {
      if (!Array.isArray(b.followups) || b.followups.length > 6) throw new HttpError(400, "Use up to 6 follow-ups.");
      o.followups = JSON.stringify(b.followups.map((f) => ({ afterDays: clamp(num(f.afterDays, 3), 0.25, 30), text: str(f.text, 500).trim() })));
    }
    /* v6.6: the agency leads' own follow-up sequence (the Editor's Agency version). Same shape,
     same limits as the business followups. Empty list = agencies ride the business sequence. */
    if (has("agencyFollowups")) {
      if (!Array.isArray(b.agencyFollowups) || b.agencyFollowups.length > 6) throw new HttpError(400, "Use up to 6 agency follow-ups.");
      o.agency_followups = JSON.stringify(b.agencyFollowups.map((f) => ({ afterDays: clamp(num(f.afterDays, 3), 0.25, 30), text: str(f.text, 500).trim() })));
    }
    for (const [k, col] of [["autoReply", "auto_reply"], ["autoApprovePass", "auto_approve_pass"], ["autoRejectNo", "auto_reject_no"], ["active", "active"], ["allowAgencies", "allow_agencies"],
      ["preDmTouch", "pre_dm_touch"], ["allowCreatorLabels", "allow_creator_labels"], ["requireContact", "require_contact"], ["autoBook", "auto_book"], ["followLeads", "follow_leads"]]) if (has(k)) o[col] = b[k] ? 1 : 0;
    if (has("leadBrief")) o.lead_brief = str(b.leadBrief, 6000).trim();
    if (has("supervision")) { if (!["watch", "supervised", "autopilot"].includes(b.supervision)) throw new HttpError(400, "Supervision must be watch, supervised or autopilot."); o.supervision = b.supervision; }
    if (has("followPool")) { const list = rules.splitWords(b.followPool).map((x) => x.replace(/^@/, "")); const bad = list.find((x) => !/^[a-z0-9._]{1,30}$/.test(x)); if (bad) throw new HttpError(400, `"${bad}" is not a valid Instagram username.`); o.follow_pool = JSON.stringify(list.slice(0, 200)); }
    if (has("excludeWords")) o.exclude_words = JSON.stringify(rules.splitWords(b.excludeWords).slice(0, 80));
    if (has("minFollowers")) o.min_followers = clamp(Math.round(num(b.minFollowers, 150)), 0, 1e9);
    if (has("maxFollowers")) o.max_followers = clamp(Math.round(num(b.maxFollowers, 100000)), 0, 1e9);
    if (o.min_followers && o.max_followers && o.min_followers > o.max_followers) throw new HttpError(400, "Fewest followers can't be more than most followers.");
    if (has("activeWithinDays")) o.active_within_days = clamp(Math.round(num(b.activeWithinDays, 30)), 0, 3650);
    if (has("dailyCap")) o.daily_cap = clamp(Math.round(num(b.dailyCap, 20)), 1, 40);
    if (has("sendStart")) o.send_start = clamp(Math.round(num(b.sendStart, 9)), 0, 23);
    if (has("sendEnd")) o.send_end = clamp(Math.round(num(b.sendEnd, 20)), 1, 24);
    if (has("monthlyCost")) o.monthly_cost = Math.max(0, num(b.monthlyCost, 0));
    /* Maison One: workspace mode (personal = full machine, client = inbound-only) */
    if (has("mode")) { if (!["personal", "client"].includes(b.mode)) throw new HttpError(400, "Mode must be personal or client."); o.mode = b.mode; }
    /* v6.7: the campaign's REAL type. Saved once and never guessed again: outbound = we message
       first (cold outreach), inbound = they message us first (no cold outreach, no cold follow-ups,
       no lead import), outbound_inbound = both sides on one campaign. The two legacy switches
       (mode, auto_reply) are kept in sync so every existing engine gate keeps working unchanged.
       Changing the type NEVER deletes or resets any other setting - hidden settings are only hidden. */
    if (has("type") || has("campaignType")) {
      const t = String(b.type ?? b.campaignType ?? "").trim();
      if (!["outbound", "outbound_inbound", "inbound"].includes(t)) throw new HttpError(400, "Type must be outbound, inbound or outbound_inbound.");
      o.campaign_type = t;
      o.mode = t === "inbound" ? "client" : "personal";          // a client workspace never sends cold outreach
      o.auto_reply = t === "outbound" ? 0 : 1;                     // Outbound only = a human answers replies
    }
    /* v5 inbound controls (additive): notification channels, pricing policy, SLA, quiet hours, tone adapt */
    if (has("notifWebhook")) {
      const v = b.notifWebhook && typeof b.notifWebhook === "object" && !Array.isArray(b.notifWebhook) ? b.notifWebhook : {};
      o.notif_webhook = JSON.stringify({ url: str(v.url, 300).trim(), secret: str(v.secret, 200), minPriority: ["info", "warn", "good", "bad", "high"].includes(v.minPriority) ? v.minPriority : "info" });
    }
    if (has("telegram")) {
      const v = b.telegram && typeof b.telegram === "object" && !Array.isArray(b.telegram) ? b.telegram : {};
      o.telegram = JSON.stringify({ chatId: str(v.chatId, 80).trim(), botToken: str(v.botToken, 200).trim(), minPriority: ["info", "warn", "good", "bad", "high"].includes(v.minPriority) ? v.minPriority : "info" });
    }
    if (has("pricingPolicy")) o.pricing_policy = str(b.pricingPolicy, 2000).trim();
    if (has("slaMinutes")) o.sla_minutes = clamp(Math.round(num(b.slaMinutes, 60)), 1, 10080);
    if (has("aiToneAdapt")) o.ai_tone_adapt = b.aiToneAdapt ? 1 : 0;
    if (has("replyQuietHours")) {
      const v = b.replyQuietHours && typeof b.replyQuietHours === "object" && !Array.isArray(b.replyQuietHours) ? b.replyQuietHours : {};
      o.reply_quiet_hours = JSON.stringify({ enabled: !!v.enabled, start: clamp(Math.round(num(v.start, 22)), 0, 23), end: clamp(Math.round(num(v.end, 8)), 0, 24),
        exceptIntents: (Array.isArray(v.exceptIntents) ? v.exceptIntents : ["interested", "booked", "question"]).map((x) => str(x, 30)).filter(Boolean).slice(0, 12) });
    }
    /* v5.1: the outbound feature controls join the same PATCH. They existed as columns and the engine
       read them, but nothing could set them from the dashboard; now the settings page can. */
    if (has("tokenBudget")) o.token_budget = clamp(Math.round(num(b.tokenBudget, 0)), 0, 100_000_000);
    if (has("dupGuardDays")) o.dup_guard_days = clamp(Math.round(num(b.dupGuardDays, 30)), 0, 365);
    if (has("reimportCooldownDays")) o.reimport_cooldown_days = clamp(Math.round(num(b.reimportCooldownDays, 60)), 0, 3650);
    if (has("replyRateFloor")) o.reply_rate_floor = Math.max(0, Math.min(1, num(b.replyRateFloor, 0.08)));
    if (has("hourlyIpBurst")) o.hourly_ip_burst = clamp(Math.round(num(b.hourlyIpBurst, 12)), 1, 500);
    if (has("openerFatigueCap")) o.opener_fatigue_cap = clamp(Math.round(num(b.openerFatigueCap, 30)), 1, 1000);
    if (has("openerMode")) { if (!["dm", "story_first"].includes(b.openerMode)) throw new HttpError(400, "Opener mode must be dm or story_first."); o.opener_mode = b.openerMode; }
    if (has("emailFallback")) o.email_fallback = b.emailFallback ? 1 : 0;
    if (has("waterfall")) {
      const v = b.waterfall && typeof b.waterfall === "object" && !Array.isArray(b.waterfall) ? b.waterfall : {};
      o.waterfall = JSON.stringify({ skipIfSeen: v.skipIfSeen === undefined ? true : !!v.skipIfSeen, seenWaitH: clamp(Math.round(num(v.seenWaitH, 48)), 1, 720),
        angleChange: v.angleChange === undefined ? true : !!v.angleChange, linkAttribution: !!v.linkAttribution });
    }
    return o;
  }
  const insert = (table, o) => { const k = Object.keys(o); return db.run(`INSERT INTO ${table}(${k.join(",")}) VALUES(${k.map(() => "?").join(",")})`, ...k.map((x) => o[x])); };
  const patch = (table, id, o) => { const k = Object.keys(o); if (k.length) db.run(`UPDATE ${table} SET ${k.map((x) => x + " = ?").join(", ")} WHERE id = ?`, ...k.map((x) => o[x]), id); };
  const wakeCampaign = (id) => { for (const a of db.all("SELECT id FROM accounts WHERE client_id = ?", id)) bus.bump(a.id); bus.publish({ t: "campaign", id: +id }); };

  router.get("/api/clients", () => ({ clients: db.all("SELECT * FROM clients ORDER BY name").map(clientOut) }));
  router.post("/api/clients", ({ body }) => {
    const o = parseClient(body, false);
    /* v6.7: a campaign created without a type gets one the same way the dashboard used to guess
       it, so old API callers keep landing in the same place they always did. */
    if (!o.campaign_type) o.campaign_type = o.mode === "client" ? "inbound" : (o.auto_reply === undefined || o.auto_reply ? "outbound_inbound" : "outbound");
    const c = { tz: cfg.defaultTz, followups: JSON.stringify(DEFAULT_FOLLOWUPS), opener_template: DEFAULT_OPENER, ...o, created_at: now() };
    const made = db.get("SELECT * FROM clients WHERE id = ?", insert("clients", c).id);
    /* v6.5 THE COPIER: a campaign created in Maison is copied into the InstantDM business its
       senders are linked to. Fire-and-forget: a copier hiccup never blocks the save. */
    ctx.inboundsync?.syncCampaign(made.id).catch(() => {});
    return clientOut(made);
  });
  router.patch("/api/clients/:id", ({ params, body }) => {
    if (!db.get("SELECT id FROM clients WHERE id = ?", params.id)) throw new HttpError(404, "Campaign not found.");
    const o = parseClient(body, true), cur = db.get("SELECT * FROM clients WHERE id = ?", params.id);
    if ((o.send_end ?? cur.send_end) <= (o.send_start ?? cur.send_start)) throw new HttpError(400, "Sending must end after it starts.");
    patch("clients", params.id, o);
    /* v5: hand pause/resume of the whole outbound engine for this campaign (the auto-pause flag too). */
    if (body.pausedOutbound !== undefined) {
      if (body.pausedOutbound) {
        db.run("UPDATE clients SET paused_outbound = 1, pause_reason = ?, paused_at = ? WHERE id = ?", "Paused by hand from the dashboard.", now(), params.id);
        db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,NULL,'warn','campaign_issue',?)", now(), `Outbound paused by hand for ${cur.name}.`);
      } else if (cur.paused_outbound) {
        db.run("UPDATE clients SET paused_outbound = 0, pause_reason = '', paused_at = NULL WHERE id = ?", params.id);
        db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,NULL,'info','campaign_issue',?)", now(), "outbound resumed by hand");
      }
    }
    wakeCampaign(params.id);
    /* v6.5 THE COPIER: every campaign edit lands on the InstantDM side automatically. */
    ctx.inboundsync?.syncCampaign(+params.id).catch(() => {});
    return clientOut(db.get("SELECT * FROM clients WHERE id = ?", params.id));
  });
  router.del("/api/clients/:id", ({ params }) => {
    if (db.get("SELECT 1 AS x FROM leads WHERE client_id = ?", params.id) || db.get("SELECT 1 AS x FROM accounts WHERE client_id = ?", params.id)) throw new HttpError(409, "This campaign has leads or accounts. Switch it off instead of deleting.");
    db.run("DELETE FROM clients WHERE id = ?", params.id);
    /* v6.5: nothing on the InstantDM side is destroyed when a Maison campaign is deleted - the
       copier only marks the pair so the report can tell you what happened. */
    ctx.inboundsync?.markDeleted?.(+params.id);
    return { ok: true };
  });

  /* ---------- accounts (senders) ---------- */
  const visible = () => db.all("SELECT * FROM accounts WHERE kind = 'sender' AND (state != 'killed' OR replaced_by IS NULL) ORDER BY id").map(accounts.summary);
  router.get("/api/accounts", () => ({ accounts: visible() }));
  router.post("/api/accounts", ({ req, body }) => {
    const made = accounts.create({ kind: body.kind || "sender", label: body.label, igUsername: body.igUsername, clientId: num(body.clientId), igAge: body.igAge });
    return { account: accounts.summary(accounts.byId(made.account.id)), pairingCode: accounts.pairingCode(made.account, made.token, base(req)) };
  });
  router.patch("/api/accounts/:id", ({ params, body }) => {
    const a = accounts.byId(params.id); if (!a) throw new HttpError(404, "Account not found.");
    if (body.action) accounts.act(a.id, body.action);
    const o = {};
    if (body.label !== undefined) o.label = str(body.label, 80);
    if (body.dailyCapOverride !== undefined) o.daily_cap_override = body.dailyCapOverride === null || body.dailyCapOverride === "" ? null : clamp(Math.round(num(body.dailyCapOverride, 20)), 0, 40);
    if (body.driver !== undefined) { if (!["extension", "runner"].includes(body.driver)) throw new HttpError(400, "Driver must be extension or runner."); o.driver = body.driver; }
    if (body.dolphinProfileId !== undefined) { const v = str(body.dolphinProfileId, 60).trim(); if (v && !/^[A-Za-z0-9_-]+$/.test(v)) throw new HttpError(400, "The Dolphin profile ID can only contain letters, numbers, dashes and underscores."); o.dolphin_profile_id = v; }
    if ((o.driver || a.driver) === "runner" && !(o.dolphin_profile_id ?? a.dolphin_profile_id)) throw new HttpError(400, "Enter the Dolphin profile ID before switching this account to the runner.");
    if (body.igAge !== undefined) { if (!accounts.WARM_DAYS[body.igAge]) throw new HttpError(400, "Account age must be new, young or established."); o.ig_age = body.igAge; }
    /* v6.6: the simple warm-up switch also rides the plain account PATCH (the drawer's Sending box). */
    if (body.warmDisabled !== undefined) {
      o.warm_disabled = body.warmDisabled ? 1 : 0;
      if (body.warmDisabled) db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE account_id = ? AND type = 'warm' AND status = 'pending'", now(), a.id);
    }
    patch("accounts", a.id, o); bus.bump(a.id); bus.publish({ t: "account", id: a.id });
    return accounts.summary(accounts.byId(a.id));
  });
  router.post("/api/accounts/:id/rotate", ({ req, params }) => {
    if (!accounts.byId(params.id)) throw new HttpError(404, "Account not found.");
    const r = accounts.rotateToken(params.id);
    return { pairingCode: accounts.pairingCode(r.account, r.token, base(req)) };
  });
  /* Pause a sender for 48 hours and hand its unsent first messages to healthy senders. The extension calls the same thing at /ext/quarantine. */
  router.post("/api/accounts/:id/quarantine", ({ params, body }) => {
    const a = accounts.byId(params.id); if (!a) throw new HttpError(404, "Account not found.");
    const r = accounts.quarantine(a, { reason: str(body.reason, 160) || "Quarantined from the dashboard.", trigger: "dashboard", needsReset: !!body.needsReset, hours: clamp(num(body.hours, 48), 1, 168) });
    return { account: accounts.summary(r.account), moved: r.moved, released: r.released };
  });
  router.post("/api/accounts/:id/release", ({ params }) => ({ account: accounts.summary(accounts.release(+params.id)) }));
  router.get("/api/accounts/:id/events", ({ params }) => ({ events: db.all("SELECT kind, detail, at FROM events WHERE account_id = ? ORDER BY at DESC LIMIT 40", params.id) }));

  /* ---------- v6.7: the Senders page's bulk buttons, now backed by real routes ----------
     These three were only ever answered by the demo mock, so "Pause everything", the bulk
     pause/resume and "Recall queued" toasted "Not found" on a real deployment. They reuse the
     same primitives the per-row buttons use (accounts.act / quarantine), so nothing new runs. */
  router.post("/api/accounts/pause-all", () => {
    const accs = db.all("SELECT * FROM accounts WHERE kind = 'sender' AND state NOT IN ('killed','paused') ORDER BY id");
    let paused = 0;
    for (const a of accs) { try { accounts.act(a.id, "pause"); paused++; } catch { /* keep the loop going */ } }
    const camps = db.all("SELECT id, name FROM clients WHERE active = 1 AND paused_outbound = 0");
    for (const c of camps) db.run("UPDATE clients SET paused_outbound = 1, pause_reason = ?, paused_at = ? WHERE id = ?", "Paused by the Pause everything switch.", now(), c.id);
    db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,NULL,'warn','campaign_issue',?)", now(),
      `Pause everything: ${paused} sender${paused === 1 ? "" : "s"} and ${camps.length} campaign${camps.length === 1 ? "" : "s"} paused. Queued messages wait; nothing is lost.`);
    bus.bumpAll(db.all("SELECT id FROM accounts").map((a) => a.id));
    return { ok: true, paused, campaigns: camps.length,
      note: "Every sender and every active campaign is paused. Resume senders on the Senders page and campaigns on the Campaigns page." };
  });
  router.post("/api/accounts/bulk-action", ({ body }) => {
    const ids = (Array.isArray(body.ids) ? body.ids : []).map((x) => num(x)).filter(Boolean).slice(0, 500);
    const action = String(body.action || "");
    if (!ids.length) throw new HttpError(400, "Select at least one sender first.");
    if (!["pause", "resume", "quarantine"].includes(action)) throw new HttpError(400, "Action must be pause, resume or quarantine.");
    const done = [], failed = [];
    for (const id of ids) {
      try {
        const a = accounts.byId(id);
        if (!a) throw new HttpError(404, "Account not found.");
        if (action === "quarantine") accounts.quarantine(a, { reason: "Quarantined from the dashboard.", trigger: "dashboard" });
        else accounts.act(id, action);
        done.push(id);
      } catch (e) { failed.push({ id, error: e.message }); }
    }
    return { ok: !failed.length, done, failed, note: `${done.length} sender${done.length === 1 ? "" : "s"} ${action === "pause" ? "paused" : action === "resume" ? "resumed" : "quarantined"}.` };
  });
  router.post("/api/accounts/recall-queued", ({ body }) => {
    const ids = (Array.isArray(body.ids) ? body.ids : []).map((x) => num(x)).filter(Boolean).slice(0, 500);
    if (!ids.length) throw new HttpError(400, "Select at least one sender first.");
    const ph = ids.map(() => "?").join(",");
    const r = db.run(`UPDATE tasks SET status = 'skipped', result_code = 'recalled', done_at = ? WHERE account_id IN (${ph}) AND type IN ('dm','followup','touch') AND status = 'pending'`, now(), ...ids);
    for (const id of ids) bus.bump(id);
    db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,NULL,'warn','recall',?)", now(),
      `${r.changes} queued message${r.changes === 1 ? "" : "s"} recalled for ${ids.length} sender${ids.length === 1 ? "" : "s"}. Nothing of theirs goes out until requeued.`);
    return { ok: true, recalled: r.changes };
  });

  /* ---------- v6.6: the sender drawer, fed by REAL data ----------
     One endpoint serves the drawer's Sending tab (the "How many DMs today" box, the warm-up switch,
     the safety limits and plain-words reasons), the Warmup tab (the Instantly-style program detail)
     and the progress numbers: daily and weekly DMs sent, replies, reply rate, follow-ups done, calls
     booked, failures, plus the progress bars. Before this, the drawer called endpoints that only
     the demo mock answered, so a real deployment silently showed placeholder numbers. */
  const leadCount = (sql, ...p) => db.get(sql, ...p).n;
  router.get("/api/accounts/:id/detail", ({ params }) => {
    const a = accounts.byId(params.id);
    if (!a) throw new HttpError(404, "Account not found.");
    const sum = accounts.summary(a);
    const rules = accounts.rulesFor(a);
    const program = warmup && !a.warm_disabled ? warmup.program(a) : null;
    const tz = rules.tz, dayStart = tzlib.startOfDay(now(), tz), weekStart = now() - 7 * DAY;
    const cw = " AND client_id = " + Number(a.client_id);
    const t = now();
    const stat = (from, to) => ({
      dmSent: db.get(`SELECT COUNT(*) AS n FROM tasks WHERE account_id = ? AND type = 'dm' AND status = 'done' AND result_code = 'sent' AND done_at >= ? AND done_at < ?`, a.id, from, to).n,
      followupsDone: db.get(`SELECT COUNT(*) AS n FROM manual_sends WHERE account_id = ? AND at >= ? AND at < ?`, a.id, from, to).n
        + db.get(`SELECT COUNT(*) AS n FROM tasks WHERE account_id = ? AND type = 'followup' AND status = 'done' AND result_code = 'sent' AND done_at >= ? AND done_at < ?`, a.id, from, to).n,
      replies: leadCount(`SELECT COUNT(DISTINCT m.lead_id) AS n FROM messages m JOIN leads l ON l.id = m.lead_id WHERE m.direction = 'in' AND m.ts * 1000 >= ? AND m.ts * 1000 < ? AND l.client_id = ? AND l.source_type != 'live_chat_test'`, from, to, a.client_id),
      callsBooked: leadCount(`SELECT COUNT(*) AS n FROM leads WHERE client_id = ? AND booked_at >= ? AND booked_at < ?`, a.client_id, from, to),
      failures: db.get(`SELECT COUNT(*) AS n FROM tasks WHERE account_id = ? AND status = 'failed' AND done_at >= ? AND done_at < ?`, a.id, from, to).n
    });
    const today = stat(dayStart, dayStart + DAY), week = stat(weekStart, t + 1);
    const replyRate = (s) => s.dmSent + s.followupsDone ? Math.round((s.replies / (s.dmSent + s.followupsDone)) * 100) : 0;
    /* plain-words reasons, exactly what the Sending tab shows under "why sending is paused or behind" */
    const why = [];
    const st = accounts.effectiveState(a);
    if (st.state !== "active") why.push(st.reason || `This sender is ${st.state}.`);
    else {
      if (!a.warm_disabled && program && !program.active) why.push(`Warm-up day ${program.day} of ${program.total}: today's phase allows ${program.dmsAllowed} DM${program.dmsAllowed === 1 ? "" : "s"}. The cap rises as the program advances.`);
      const h = accounts.health(a);
      if (h.level === "risky") why.push(`Health score ${h.score} of 100 is risky: sending is cut to zero until it recovers. Check its Instagram warnings.`);
      if (h.level === "caution") why.push(`Health score ${h.score} of 100 is caution: today's cap is halved to ${sum.capToday}.`);
      const c = accounts.clientFor(a);
      if (c && c.paused_outbound) why.push(`The campaign ${c.name} is paused.`);
      if (c && !c.active) why.push(`The campaign ${c.name} is switched off.`);
      const hr = tzlib.localHour(t, tz);
      if (hr < rules.send_start || hr >= rules.send_end) why.push(`Outside the sending window (${rules.send_start}:00 to ${rules.send_end}:00 ${tz}).`);
      if (!sum.queued) why.push(`No first messages waiting in the queue: approve more leads to keep this sender working.`);
      const minExt = str(db.setting("min_ext_version", ""), 20);
      if (minExt && (!a.last_version || a.last_version < minExt)) why.push(`The extension reports ${a.last_version || "no version"}; the server requires ${minExt}+. Outbound is held until the extension updates.`);
    }
    if (!sum.online && sum.lastSeenAt) why.push(`The browser last checked in ${Math.round((t - sum.lastSeenAt) / 60000)} minutes ago. Open Chrome with the extension running.`);
    if (!sum.lastSeenAt) why.push("This sender has never connected. Pair the extension with its pairing code.");
    return {
      account: sum,
      warmup: {
        enabled: !a.warm_disabled,
        ...(program ? { program } : { planName: "Off", phaseLabel: "Warm-up switched off" }),
        days: (program?.history || []).slice(-14).map((d) => ({ label: d.day, status: d.status }))
      },
      settings: { ...(j(a.account_settings, {})), dailyCampaignLimit: a.daily_cap_override ?? rules.daily_cap, senderName: sum.label, window: { start: rules.send_start, end: rules.send_end, tz } },
      campaigns: db.all("SELECT c.id, c.name, c.mode, c.paused_outbound AS paused, c.auto_reply FROM clients c WHERE c.id = ?", a.client_id).map((c) => ({ id: c.id, name: c.name, mode: c.mode, paused: !!c.paused, autoReply: !!c.auto_reply,
        queued: db.get("SELECT COUNT(*) AS n FROM tasks WHERE client_id = ? AND type = 'dm' AND status = 'pending'", c.id).n,
        sentToday: db.get("SELECT COUNT(*) AS n FROM tasks WHERE account_id = ? AND type IN ('dm','followup') AND status = 'done' AND result_code = 'sent' AND done_at >= ?", a.id, dayStart).n })),
      progress: {
        today: { ...today, replyRate: replyRate(today), target: sum.capToday },
        week: { ...week, replyRate: replyRate(week), target: (sum.capToday || 0) * 7 }
      },
      why
    };
  });
  /* the warm-up switch itself: { enabled: true/false } */
  router.put("/api/accounts/:id/warmup", ({ params, body }) => {
    const a = accounts.byId(params.id);
    if (!a) throw new HttpError(404, "Account not found.");
    const enabled = !!body.enabled;
    db.run("UPDATE accounts SET warm_disabled = ? WHERE id = ?", enabled ? 0 : 1, a.id);
    if (!enabled) { db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE account_id = ? AND type = 'warm' AND status = 'pending'", now(), a.id); }
    accounts.note(accounts.byId(a.id), enabled ? "good" : "warn", `${a.label}: warm-up switched ${enabled ? "on - practice threads resume with today's phase" : "off - no more practice threads, and the program no longer gates cold DMs"}.`, "warmup");
    bus.publish({ t: "account", id: a.id }); bus.bump(a.id);
    return { account: accounts.summary(accounts.byId(a.id)), warmup: { enabled } };
  });
  /* the Settings tab's save: the real fields are applied, the rest persist per-account. */
  router.put("/api/accounts/:id/settings", ({ params, body }) => {
    const a = accounts.byId(params.id);
    if (!a) throw new HttpError(404, "Account not found.");
    const cur = j(a.account_settings, {});
    const pick = (v, max = 120) => (v === undefined ? undefined : str(v, max).trim());
    const next = { ...cur };
    for (const k of ["senderName", "signature", "alertEmail", "linkDomain"]) { const v = pick(body[k]); if (v !== undefined) next[k] = v; }
    for (const k of ["minWait", "placementTests", "readEmulation", "slowRamp", "weekdaysOnly"]) if (body[k] !== undefined) next[k] = num(body[k], 0);
    db.run("UPDATE accounts SET account_settings = ? WHERE id = ?", JSON.stringify(next), a.id);
    if (body.dailyCampaignLimit !== undefined) {
      const cap = body.dailyCampaignLimit === null || body.dailyCampaignLimit === "" ? null : clamp(Math.round(num(body.dailyCampaignLimit, 20)), 0, 40);
      db.run("UPDATE accounts SET daily_cap_override = ? WHERE id = ?", cap, a.id);
    }
    bus.publish({ t: "account", id: a.id }); bus.bump(a.id);
    return { account: accounts.summary(accounts.byId(a.id)), settings: next };
  });

  /* ---------- sender test bench: one account, one real action, right now ----------
     Queues a type='test' task pinned to the chosen account. It jumps the whole queue (no sending
     window, no caps, no warm-up gating) and runs the moment that browser checks in - the long poll
     wakes it within a second. Quarantined / restricted / switched-off accounts refuse to test. */
  const testUser = (u) => String(u || "").toLowerCase().replace(/^@/, "").replace(/\/+$/, "").trim();
  const TEST_WHAT = (p) => p.kind === "follow" ? `follow @${p.username}` : p.kind === "like" ? (p.postUrl ? `like ${p.postUrl}` : `like @${p.username}'s latest post`) : `message @${p.username}`;
  router.post("/api/test/run", ({ body }) => {
    const a = accounts.byId(num(body.accountId));
    if (!a || a.kind !== "sender") throw new HttpError(404, "Pick a sender account to run the test on.");
    /* v3.9.1: one waiting test at a time, but a ZOMBIE must never wedge the bench. If the pending
       test belongs to a browser that has not checked in for over two minutes (worker killed mid-run,
       laptop asleep), it can never report a result - expire it here so this click just works. */
    const zombie = db.get("SELECT * FROM tasks WHERE account_id = ? AND type = 'test' AND status = 'pending'", a.id);
    if (zombie && (!a.last_seen_at || now() - a.last_seen_at > 120_000)) {
      db.run("UPDATE tasks SET status = 'failed', result_code = 'expired', done_at = ? WHERE id = ?", now(), zombie.id);
      accounts.note(a, "warn", "A queued test never ran (the browser did not pick it up) - it expired so the new test can go out.", "test");
      bus.publish({ t: "task", accountId: a.id });
    } else if (zombie) throw new HttpError(409, `${a.label} already has a test waiting. It runs within a few seconds - wait for it or cancel it.`);
    const st = accounts.effectiveState(a);
    if (["quarantined", "cooldown", "restricted", "killed"].includes(st.state)) throw new HttpError(409, `${a.label} is ${st.state} right now, so testing is off. Fix that first: ${st.reason || accounts.summary(a).reason}`);
    const kind = ["follow", "like", "dm"].includes(body.kind) ? body.kind : null;
    if (!kind) throw new HttpError(400, "The test must be follow, like or dm.");
    const payload = { kind };
    let text = "";
    if (kind === "follow") {
      payload.username = testUser(body.username);
      if (!/^[a-z0-9._]{1,30}$/.test(payload.username)) throw new HttpError(400, "Enter the Instagram username to follow.");
    } else if (kind === "like") {
      const url = String(body.postUrl || "").trim();
      if (url) {
        let u2; try { u2 = new URL(url); } catch { throw new HttpError(400, "The post link must be a full web address."); }
        if (!/(^|\.)instagram\.com$/i.test(u2.hostname) || !/^\/(p|reel|tv)\/[\w-]+/.test(u2.pathname)) throw new HttpError(400, "That is not an Instagram post or reel link. It should look like https://www.instagram.com/p/…");
        payload.postUrl = `https://www.instagram.com${u2.pathname.split("/").slice(0, 3).join("/")}/`;
      } else {
        payload.username = testUser(body.username);
        if (!/^[a-z0-9._]{1,30}$/.test(payload.username)) throw new HttpError(400, "Give a post link, or a username whose latest post should be liked.");
      }
    } else {
      payload.username = testUser(body.username);
      if (!/^[a-z0-9._]{1,30}$/.test(payload.username)) throw new HttpError(400, "Enter the Instagram username to message.");
      text = str(body.text, 1000).trim();
      if (!text) throw new HttpError(400, "Write the test message to send.");
    }
    const id = db.run("INSERT INTO tasks(account_id, client_id, type, text, payload, status, not_before, created_at) VALUES(?,?,?,?,?,?,?,?)",
      a.id, a.client_id, "test", text, JSON.stringify(payload), "pending", now(), now()).id;
    accounts.note(a, "info", `Test queued on ${a.label}: ${TEST_WHAT(payload)}. It runs the moment the browser checks in - usually within seconds.`, "test");
    bus.bump(a.id); bus.publish({ t: "task", accountId: a.id }); bus.publish({ t: "account", id: a.id });
    return { ok: true, task: db.get("SELECT * FROM tasks WHERE id = ?", id), account: accounts.summary(accounts.byId(a.id)) };
  });
  router.get("/api/test/tasks", ({ query }) => {
    const id = num(query.get("accountId"));
    const rows = db.all(`SELECT t.*, ac.label AS account_label FROM tasks t JOIN accounts ac ON ac.id = t.account_id WHERE t.type = 'test' ${id ? "AND t.account_id = ?" : ""} ORDER BY t.id DESC LIMIT 25`, ...(id ? [id] : []));
    return { tasks: rows.map((r) => { const p = j(r.payload, {}); return { id: r.id, accountId: r.account_id, account: r.account_label, kind: p.kind || "?", username: p.username || "", postUrl: p.postUrl || "", status: r.status, code: r.result_code, text: r.text || "", createdAt: r.created_at, doneAt: r.done_at, tries: r.tries }; }) };
  });
  router.post("/api/test/cancel/:id", ({ params }) => {
    const t = db.get("SELECT * FROM tasks WHERE id = ? AND type = 'test' AND status = 'pending'", params.id);
    if (!t) throw new HttpError(404, "That test is not waiting any more.");
    db.run("UPDATE tasks SET status = 'skipped', result_code = 'cancelled', done_at = ? WHERE id = ?", now(), t.id);
    const a = accounts.byId(t.account_id);
    if (a) accounts.note(a, "info", `A queued test was cancelled from the dashboard before it ran.`, "test");
    bus.publish({ t: "task", accountId: t.account_id });
    return { ok: true };
  });

  /* ---------- competitor comment harvest (v3.9): send a sender to read a competitor's post ----------
     Everyone who commented is a person already proven to engage with this kind of content. The
     browser scrolls the comments read-only and brings the handles back; the scheduler pushes them
     through the same checks and pipeline as an imported lead. */
  const POST_URL_RE = /instagram\.com\/(p|reel|tv)\/([\w-]+)/;
  router.post("/api/harvest/run", ({ body }) => {
    const clientId = num(body.clientId);
    const client = db.get("SELECT * FROM clients WHERE id = ?", clientId);
    if (!client) throw new HttpError(400, "Choose which campaign these leads are for.");
    const urls = (Array.isArray(body.urls) ? body.urls : []).map((u) => String(u || "").trim()).filter(Boolean);
    if (!urls.length) throw new HttpError(400, "Paste at least one Instagram post link.");
    if (urls.length > 20) throw new HttpError(400, "Up to 20 posts per run. Send the rest in another run.");
    for (const url of urls) if (!POST_URL_RE.test(url)) throw new HttpError(400, `"${url.slice(0, 80)}" is not an Instagram post link - it needs to look like instagram.com/p/... or /reel/...`);
    const account = body.accountId
      ? db.get("SELECT * FROM accounts WHERE id = ? AND client_id = ? AND kind = 'sender'", num(body.accountId), clientId)
      : db.get("SELECT * FROM accounts WHERE client_id = ? AND kind = 'sender' AND state = 'active' ORDER BY id LIMIT 1", clientId);
    if (!account) throw new HttpError(400, body.accountId ? "That sender account is not on this campaign." : "This campaign has no active sender account to scout with.");
    const t = now();
    const pending = db.get("SELECT COUNT(*) AS n FROM tasks WHERE type = 'harvest' AND status = 'pending' AND account_id = ?", account.id).n;
    if (pending + urls.length > 30) throw new HttpError(400, `@${account.ig_username} already has ${pending} scouting job${pending === 1 ? "" : "s"} waiting. Let it catch up first.`);
    const ids = urls.map((url) => db.run("INSERT INTO tasks(account_id, client_id, type, status, payload, not_before, created_at) VALUES(?,?,?,?,?,?,?)",
      account.id, clientId, "harvest", "pending", JSON.stringify({ url, rounds: 10 }), t, t).id);
    accounts.note(account, "info", `${account.label} was sent to scout the comments on ${urls.length} competitor post${urls.length === 1 ? "" : "s"} - the commenters will be checked and queued as leads.`, "harvest");
    bus.bump(account.id); bus.publish({ t: "task", accountId: account.id }); bus.publish({ t: "account", id: account.id });
    return { queued: ids.length, account: { id: account.id, label: account.label } };
  });
  router.get("/api/harvest/tasks", () => ({
    tasks: db.all(`SELECT t.*, a.label AS account_label FROM tasks t JOIN accounts a ON a.id = t.account_id WHERE t.type = 'harvest' ORDER BY t.id DESC LIMIT 30`)
      .map((r) => ({ id: r.id, accountId: r.account_id, account: r.account_label, url: j(r.payload, {}).url || "", status: r.status, code: r.result_code, createdAt: r.created_at, doneAt: r.done_at, tries: r.tries }))
  }));
  router.post("/api/harvest/cancel/:id", ({ params }) => {
    const t = db.get("SELECT * FROM tasks WHERE id = ? AND type = 'harvest' AND status = 'pending'", params.id);
    if (!t) throw new HttpError(404, "That scouting job is not waiting any more.");
    db.run("UPDATE tasks SET status = 'skipped', result_code = 'cancelled', done_at = ? WHERE id = ?", now(), t.id);
    const a = accounts.byId(t.account_id);
    if (a) accounts.note(a, "info", `A queued scouting job was cancelled from the dashboard before it ran.`, "harvest");
    bus.publish({ t: "task", accountId: t.account_id });
    return { ok: true };
  });

  /* ---------- live chat test (Sender test page): a whole real conversation, test timing ---------- */
  router.get("/api/livechat/status", () => (ctx.livechat ? ctx.livechat.status() : { test: null, cap: 10 }));
  router.post("/api/livechat/start", async ({ body }) => {
    if (!ctx.livechat) throw new HttpError(503, "The live chat test module is not available.");
    return ctx.livechat.start({ accountId: num(body.accountId), username: body.username, instruction: body.instruction, owned: !!body.owned });
  });
  router.post("/api/livechat/stop", ({ body }) => {
    if (!ctx.livechat) throw new HttpError(503, "The live chat test module is not available.");
    return ctx.livechat.stop(body.id);
  });

  /* ---------- Senders Live: what every sender's browser is doing right now ---------- */
  router.get("/api/live", () => ({
    accounts: visible().map((a) => ({ ...a, live: live.get(a.id), log: live.logOf(a.id), diary: live.diaryOf(a.id, 40), liveFresh: live.fresh(a.id) })),
    stats: live.stats(), runnerSeenAt: db.setting("runner_seen_at", 0)
  }));

  /* ---------- Day diary: everything each sender did, narrated step by step ----------
     today  = the in-memory narration ring (this browser session, exact micro-steps)
     history = the durable activity table for that account (survives restarts, last 14 days) */
  router.get("/api/diary", ({ query }) => {
    const id = num(query.get("accountId"));
    const accs = id ? db.all("SELECT id, label, ig_username FROM accounts WHERE id = ?", id) : db.all("SELECT id, label, ig_username FROM accounts WHERE kind = 'sender' AND state != 'killed' ORDER BY id");
    const since = num(query.get("since"), 0), limit = Math.min(300, num(query.get("limit"), 200));
    return {
      accounts: accs.map((a) => ({ id: a.id, label: a.label, igUsername: a.ig_username, live: !!live.fresh(a.id),
        today: live.diaryOf(a.id, 120).filter((x) => x.at >= since),
        history: db.all("SELECT at, level, kind, text FROM activity WHERE account_id = ? ORDER BY at DESC LIMIT ?", a.id, limit) })),
      stats: live.stats()
    };
  });

  /* ---------- AI Lab: test the bot without touching real leads ---------- */
  router.post("/api/lab/draft", ({ body }) => lab.draft(body));
  router.post("/api/lab/verdict", ({ body }) => lab.verdict(body));
  router.get("/api/lab/history", ({ query }) => lab.history({ limit: query.get("limit") }));

  /* ---------- AI builder: describe what you want, the AI fills the real fields ---------- */
  router.post("/api/ai/build", ({ body }) => builder.build(body));
  /* The lead brief, translated into concrete pre-filter settings: a proposal you review, nothing saves by itself. */
  router.post("/api/ai/brief-rules", ({ body }) => builder.briefRules(body));
  /* The onboarding interview: a fixed set of 8 questions, asked one at a time; after the last answer it
     returns the company brain and a draft ICP for approval. */
  router.post("/api/ai/interview", ({ body }) => builder.interview(body));
  /* Approve (or overwrite) the brain + ICP; apply=true also syncs the campaign row. */
  router.post("/api/ai/brain", ({ body }) => builder.approveBrain(body));
  /* The chat builder: talk it out, get a proposed patch back, apply what you like in the dashboard. */
  router.post("/api/ai/chat", ({ body }) => builder.chat(body));

  /* ---------- knowledge base: global company knowledge, layered under each campaign's own ---------- */
  router.get("/api/kb", ({ query }) => ({ global: brain.getGlobal(), campaign: query.get("clientId") ? brain.campaignKB(num(query.get("clientId"))) : null, fields: brain.KB_FIELDS }));
  router.put("/api/kb", ({ body }) => ({ global: brain.saveGlobal(body.kb && typeof body.kb === "object" ? body.kb : body) }));

  /* ---------- Warm-up plans: presets plus your own ---------- */
  router.get("/api/warmup/plans", () => warmup.listPlans());
  router.post("/api/warmup/plans", ({ body }) => {
    const saved = warmup.savePlan(body.plan || body, { allowUnsafe: !!body.allowUnsafe || !!body.plan?.allowUnsafe });
    for (const a of db.all("SELECT id FROM accounts WHERE warm_plan = ?", saved.id)) bus.bump(a.id);
    return { plan: saved, plans: warmup.listPlans() };
  });
  router.del("/api/warmup/plans/:id", ({ params }) => { const r = warmup.deletePlan(params.id); bus.bumpAll(db.all("SELECT id FROM accounts").map((a) => a.id)); return r; });
  router.post("/api/warmup/assign", ({ body }) => {
    const a = accounts.byId(num(body.accountId)); if (!a) throw new HttpError(404, "Account not found.");
    const r = warmup.assignPlan(a.id, String(body.planId || ""));
    bus.bump(a.id); bus.publish({ t: "account", id: a.id });
    return { ...r, program: accounts.summary(accounts.byId(a.id)).program };
  });
  /* Warm-up programs: one row per sender, with the full program object and its calendar grid. */
  router.get("/api/warmup", () => ({ accounts: db.all("SELECT * FROM accounts WHERE kind = 'sender' AND state != 'killed' ORDER BY id")
    .map((a) => { const s = accounts.summary(a); return { id: s.id, label: s.label, igUsername: s.igUsername, igAge: s.igAge, clientId: s.clientId,
      state: s.state, badge: s.badge, online: s.online, health: s.health, sentToday: s.sentToday, capToday: s.capToday,
      program: ctx.warmup ? ctx.warmup.program(a) : null }; }) }));

  /* ---------- leads ---------- */
  router.get("/api/leads", ({ query }) => leads.list({ clientId: query.get("clientId") || undefined, review: query.get("review") || undefined, stage: query.get("stage") || undefined, bucket: query.get("bucket") || undefined,
    batch: query.get("batch") || undefined, pipeline: query.get("pipeline") || undefined, intent: query.get("intent") || undefined, minScore: query.get("minScore") || undefined, needsHuman: query.get("needsHuman") || undefined,
    tag: query.get("tag") || undefined, q: query.get("q") || undefined, limit: num(query.get("limit"), 100), offset: num(query.get("offset"), 0) }));
  /* ---------- v5: AI takeover lock (I2): a human clears the stand-down by hand ---------- */
  router.post("/api/leads/:id/ai-resume", ({ params }) => {
    const l = leads.must(params.id);
    leads.touch(l.id, { ai_paused: 0, ai_paused_at: null, ai_paused_reason: "" });
    db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", now(), l.id, "info", "takeover", `AI resumed on @${l.username}: the takeover was cleared by hand.`);
    bus.publish({ t: "lead", id: l.id });
    return { ok: true, lead: leads.leadOut(leads.get(l.id)) };
  });

  /* ---------- v5: competitor watch list (I13), one list per campaign ---------- */
  router.get("/api/competitors", ({ query }) => {
    const clientId = num(query.get("clientId"));
    if (!clientId) throw new HttpError(400, "Say which campaign to read.");
    return { names: db.setting(`competitors_${clientId}`, []) };
  });
  router.put("/api/competitors", ({ body }) => {
    const clientId = num(body.clientId);
    if (!clientId || !db.get("SELECT id FROM clients WHERE id = ?", clientId)) throw new HttpError(400, "Say which campaign this list belongs to.");
    const names = [...new Set((Array.isArray(body.names) ? body.names : []).map((n) => str(n, 40).trim()).filter(Boolean))].slice(0, 50);
    db.setSetting(`competitors_${clientId}`, names);
    bus.publish({ t: "campaign", id: clientId });
    return { names };
  });

  /* ---------- v5: inbox-zero digest rows (I19) ---------- */
  router.get("/api/ignores", ({ query }) => {
    const w = ["stage = 'cold'", "no_followup = 1", "(notes LIKE 'Spam:%' OR notes LIKE 'Vendor pitch:%')"], p = [];
    if (query.get("clientId")) { w.push("client_id = ?"); p.push(num(query.get("clientId"))); }
    return { ignores: db.all(`SELECT id, client_id, username, name, notes, stage, updated_at FROM leads WHERE ${w.join(" AND ")} ORDER BY updated_at DESC LIMIT 100`, ...p) };
  });

  /* ---------- v5: duplicate groups + merge (I18). Registered BEFORE /api/leads/:id so "dupes"
     is never eaten as an id. ---------- */
  router.get("/api/leads/dupes", ({ query }) => {
    const clientId = num(query.get("clientId"));
    if (!clientId) throw new HttpError(400, "Say which campaign to scan.");
    const rows = db.all("SELECT * FROM leads WHERE client_id = ? AND merged_into IS NULL", clientId);
    const groups = new Map();
    const add = (k, l) => { if (!k) return; if (!groups.has(k)) groups.set(k, new Map()); groups.get(k).set(l.id, l); };
    for (const l of rows) add("u:" + lc(l.username), l);
    for (const l of rows) if (l.instagram_user_id) add("i:" + l.instagram_user_id, l);
    for (const l of rows) if (l.thread_ig) add("t:" + l.thread_ig, l);
    const seen = new Set(), out = [];
    for (const list of groups.values()) {
      const leads_ = [...list.values()];
      const ids = leads_.map((l) => l.id).sort((a, b) => a - b);
      if (ids.length < 2 || seen.has(ids.join(","))) continue;
      seen.add(ids.join(","));
      out.push({ ids, username: leads_[0].username, names: [...new Set(leads_.map((l) => l.name).filter(Boolean))], stages: [...new Set(leads_.map((l) => l.stage))] });
    }
    return { groups: out };
  });
  router.post("/api/leads/merge", ({ body }) => {
    const keepId = num(body.keepId), dupId = num(body.dupId);
    if (!keepId || !dupId) throw new HttpError(400, "Say which lead to keep and which to merge away.");
    if (keepId === dupId) throw new HttpError(400, "Those are the same lead.");
    const keep = leads.must(keepId), dup = leads.must(dupId);
    db.tx(() => {
      /* the dup's pending work is skipped first, so nothing sends to a merged-away row */
      db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE lead_id = ? AND status IN ('pending','draft')", now(), dupId);
      for (const m of db.all("SELECT id, direction, ts, text FROM messages WHERE lead_id = ?", dupId)) {
        /* an identical message already on the keeper is dropped instead of fighting the unique index */
        if (db.get("SELECT 1 AS x FROM messages WHERE lead_id = ? AND direction = ? AND ts = ? AND text = ?", keepId, m.direction, m.ts, m.text)) db.run("DELETE FROM messages WHERE id = ?", m.id);
        else db.run("UPDATE messages SET lead_id = ? WHERE id = ?", keepId, m.id);
      }
      db.run("UPDATE tasks SET lead_id = ? WHERE lead_id = ?", keepId, dupId);
      db.run("UPDATE appointments SET lead_id = ? WHERE lead_id = ?", keepId, dupId);
      db.run("UPDATE opportunities SET lead_id = ? WHERE lead_id = ?", keepId, dupId);
      db.run("UPDATE lead_tasks SET lead_id = ? WHERE lead_id = ?", keepId, dupId);
      const kf = {};
      if (!keep.thread_ig && dup.thread_ig) kf.thread_ig = dup.thread_ig;
      if (!keep.instagram_user_id && dup.instagram_user_id) kf.instagram_user_id = dup.instagram_user_id;
      if (Object.keys(kf).length) db.run(`UPDATE leads SET ${Object.keys(kf).map((k) => k + " = ?").join(", ")} WHERE id = ?`, ...Object.values(kf), keepId);
      db.run("UPDATE leads SET merged_into = ?, review = 'rejected', stage = 'cold', no_followup = 1, notes = ? WHERE id = ?",
        keepId, str((dup.notes ? dup.notes + "\n" : "") + `Merged into lead #${keepId}.`, 1000), dupId);
      /* the claim only moves aside when the keeper really replaces the dup (same client, different handle) */
      if (keep.client_id === dup.client_id && keep.username !== dup.username) db.run("DELETE FROM claims WHERE username = ? AND client_id = ?", dup.username, dup.client_id);
    });
    db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,?,?,?,?)", now(), keepId, "info", "merge", `@${dup.username} (lead #${dupId}) was merged into @${keep.username} (lead #${keepId}).`);
    growth?.notify?.({ kind: "lead_merged", priority: "info", title: `Leads merged: @${dup.username} into @${keep.username}`, body: `Their messages, tasks and appointments now live on lead #${keepId}.`, leadId: keepId, clientId: keep.client_id });
    bus.publish({ t: "lead", id: keepId }); bus.publish({ t: "lead", id: dupId });
    return { lead: leads.leadOut(leads.get(keepId)), merged: leads.leadOut(leads.get(dupId)) };
  });

  router.get("/api/leads/:id", ({ params }) => { const l = leads.must(params.id);
    return { lead: leads.leadOut(l), messages: leads.messagesFor(l.id), appointments: db.all("SELECT * FROM appointments WHERE lead_id = ? ORDER BY scheduled_at DESC", l.id).map(crm.apptOut),
      opportunity: db.get("SELECT * FROM opportunities WHERE lead_id = ? ORDER BY updated_at DESC LIMIT 1", l.id) || null, tasks: crm.listLeadTasks({ leadId: l.id, limit: 50 }),
      activity: db.all("SELECT at, level, kind, text FROM activity WHERE lead_id = ? ORDER BY at DESC LIMIT 60", l.id) }; });
  router.post("/api/leads/:id/approve", ({ params, body }) => ({ lead: leads.leadOut(leads.approve(+params.id, { clientId: body.clientId, opener: body.opener })) }));
  router.post("/api/leads/:id/reject", ({ params, body }) => ({ lead: leads.leadOut(leads.reject(+params.id, body.reason)) }));
  router.patch("/api/leads/:id", ({ params, body }) => {
    if (body.pipeline !== undefined) { crm.setPipeline(+params.id, body.pipeline); delete body.pipeline; }
    return { lead: leads.leadOut(leads.update(+params.id, body)) };
  });
  router.post("/api/leads/rescore", ({ body }) => leads.rescoreAll({ clientId: body.clientId ? num(body.clientId) : undefined }));
  router.post("/api/leads/:id/score", ({ params }) => ({ score: leads.scoreLead(+params.id, {}) }));
  router.post("/api/leads/:id/opener", ({ params }) => { const l = leads.must(params.id); leads.touch(l.id, { opener_edited: 0 }); jobs.add(() => leads.makeOpener(l.id), "opener"); return { ok: true, queued: haiku.enabled() }; });
  router.post("/api/leads/:id/requalify", ({ params }) => { const l = leads.must(params.id); leads.touch(l.id, { gate: "", haiku_status: "queued", review: "pending", review_reason: "", entity_classification: "" }); jobs.add(() => leads.processLead(l.id), "qualify"); return { ok: true }; });
  router.post("/api/leads/bulk", ({ body }) => {
    const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 200), done = [], failed = [];
    for (const id of ids) {
      try { if (body.action === "approve") leads.approve(+id, { clientId: body.clientId }); else if (body.action === "reject") leads.reject(+id, body.reason); else throw new HttpError(400, "Unknown action."); done.push(id); }
      catch (e) { failed.push({ id, error: e.message }); }
    }
    return { done, failed };
  });

  /* Apify exports and Meta Ad Library records. Records: { ig_username, page_name, ad_copy, ad_landing_url, niche } or a full Apify profile.
     Duplicates (same username in the campaign) are dropped; everything else is queued for the pre-filter and the bouncer. */
  const importHandler = (forced) => ({ body }) => {
    const records = Array.isArray(body) ? body : body.records || body.items || body.leads;
    return leads.importBatch({ clientId: num(body.clientId ?? body.campaignId), records, sourceType: forced || body.sourceType || body.source_type, via: "dashboard" });
  };
  router.post("/api/leads/import", importHandler());
  router.post("/api/leads/import-ads", importHandler("meta_ad_library"));
  router.get("/api/imports", () => ({ batches: db.all(`SELECT import_batch AS id, MIN(found_at) AS at, client_id AS clientId, source_type AS sourceType, COUNT(*) AS total,
      SUM(CASE WHEN gate = '' THEN 1 ELSE 0 END) AS processing, SUM(CASE WHEN entity_classification = 'REAL_BUSINESS' THEN 1 ELSE 0 END) AS real, SUM(CASE WHEN entity_classification = 'AGENCY' THEN 1 ELSE 0 END) AS agency, SUM(CASE WHEN entity_classification = 'REJECT' THEN 1 ELSE 0 END) AS rejected
    FROM leads WHERE import_batch != '' GROUP BY import_batch, client_id, source_type ORDER BY at DESC LIMIT 15`) }));

  /* ---------- v6.7: the inbox-driven reply reads the dashboard still expects ----------
     v6 moved DRAFTING to the InstantDM engine, and the old /api/replies was deleted with it - so
     the Inbox, Engine tab, Handoffs and Intents quietly degraded to empty states. These reads
     are back, computed from what really exists now: the human-handoff queue (leads the engine
     handed to a person) and draft tasks (rare on a v6+ database, but honest when they exist). */
  router.get("/api/replies", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    const cw = clientId ? " AND l.client_id = " + clientId : "";
    const needsHuman = db.all(`SELECT l.id AS leadId, l.username, l.last_inbound_ts, l.inbound_triage FROM leads l WHERE l.needs_human = 1 AND l.merged_into IS NULL ${cw} ORDER BY l.last_inbound_ts DESC LIMIT 100`)
      .map((r) => { const t = j(r.inbound_triage, null); return { leadId: r.leadId, username: r.username, waiting: r.last_inbound_ts || null, reason: (t && typeof t === "object" && (t.reason || t.why)) || "Crossed a rule that requires a human." }; });
    const drafts = db.all(`SELECT t.id, t.lead_id AS leadId, l.username FROM tasks t JOIN leads l ON l.id = t.lead_id WHERE t.status = 'draft' ${clientId ? " AND t.client_id = " + clientId : ""} ORDER BY t.created_at DESC LIMIT 50`);
    return { replies: drafts, needsHuman, note: "AI replies are drafted and sent by the InstantDM engine. This is the human-handoff queue." };
  });
  router.post("/api/tasks/:id/approve", ({ params }) => {
    const t = db.get("SELECT * FROM tasks WHERE id = ?", params.id);
    if (!t) throw new HttpError(404, "That task is gone.");
    if (!["draft", "pending", "held"].includes(t.status)) throw new HttpError(409, `That task is already ${t.status}.`);
    db.run("UPDATE tasks SET status = 'pending', done_at = NULL WHERE id = ?", t.id);
    if (t.account_id) bus.bump(t.account_id);
    bus.publish({ t: "task", id: t.id });
    return { ok: true, task: db.get("SELECT id, status FROM tasks WHERE id = ?", t.id) };
  });
  router.post("/api/tasks/:id/discard", ({ params }) => {
    const t = db.get("SELECT * FROM tasks WHERE id = ?", params.id);
    if (!t) throw new HttpError(404, "That task is gone.");
    if (t.status === "done") throw new HttpError(409, "That task already went out.");
    db.run("UPDATE tasks SET status = 'skipped', result_code = 'discarded', done_at = ? WHERE id = ?", now(), t.id);
    if (t.account_id) bus.bump(t.account_id);
    bus.publish({ t: "task", id: t.id });
    return { ok: true, task: db.get("SELECT id, status FROM tasks WHERE id = ?", t.id) };
  });
  /* the Inbox Engine tab's own digest: what the machine did in the last 24 hours, real numbers */
  router.get("/api/inbound/engine", async ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    const cw = clientId ? " AND l.client_id = " + clientId : "";
    const since = now() - DAY;
    const read = db.get(`SELECT COUNT(*) AS n FROM messages m JOIN leads l ON l.id = m.lead_id WHERE m.direction = 'in' AND m.ts * 1000 >= ? ${cw}`, since).n;
    const answered = db.get(`SELECT COUNT(*) AS n FROM messages m JOIN leads l ON l.id = m.lead_id WHERE m.direction = 'out' AND m.ts * 1000 >= ? ${cw}`, since).n;
    const handoffs = db.get(`SELECT COUNT(*) AS n FROM leads l WHERE l.needs_human = 1 AND l.merged_into IS NULL ${cw}`).n;
    const waitingDrafts = db.get(`SELECT COUNT(*) AS n FROM tasks WHERE status = 'draft' ${clientId ? " AND client_id = " + clientId : ""}`).n;
    let bridge = null;
    try { bridge = ctx.instantdm?.status ? await ctx.instantdm.status() : null; } catch { bridge = null; }
    return { last24: `${read} messages read · ${answered} replied to · ${handoffs} handed to a human`,
      inboundToday: read, replied: answered, waitingDrafts, handoffs, bridge: bridge ? bridge.state : null };
  });

  /* ---------- v6: the InstantDM inbound bridge (status for the pages + session seed) ---------- */
  router.get("/api/inbound/status", async () => ctx.instantdm.status());
  router.get("/api/inbound/session", () => {
    if (!ctx.instantdm.adminToken()) throw new HttpError(503, "Set ADMIN_PASSWORD so the InstantDM pages can be unlocked.");
    return { ok: true, token: ctx.instantdm.adminToken(), state: ctx.instantdm.state.state };
  });
  /* ---------- v6.5: who started each chat (labels for the native InstantDM pages) ----------
     Reads the vendored conversations' own lead_notes marker + source through the bridge. The ids
     are validated as uuids first: ANY($1::uuid[]) rejects anything else. */
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  router.get("/api/inbound/whostarted", async ({ query }) => {
    const ids = String(query.get("ids") || "").split(",").map((x) => x.trim()).filter((x) => UUID_RE.test(x)).slice(0, 300);
    try { return { who: await ctx.instantdm.whoStarted(ids) }; }
    catch (e) { return { who: {}, error: e.message }; }
  });
  /* ---------- v6.5 THE COPIER: report + sync endpoints for the native Campaigns page ---------- */
  router.get("/api/inbound/campaigns", async () => ctx.inboundsync.report());
  router.post("/api/inbound/campaigns/sync", async ({ body }) => ({ sync: await ctx.inboundsync.syncAll({ force: !!body?.force }), report: await ctx.inboundsync.report() }));
  router.post("/api/inbound/campaigns/:id/sync", async ({ params, body }) => {
    const out = await ctx.inboundsync.syncCampaign(num(params.id), { force: !!body?.force });
    return { result: out, report: await ctx.inboundsync.report() };
  });
  /* ---------- v6.7.1: link THIS campaign to an InstantDM business you already have (or just created)
     The link is a row in inbound_campaign_map - the same table the copier already drives - so the
     copier, the campaign pages and the wizard all see exactly one source of truth. No duplicates:
     a business already claimed by another campaign is refused in plain words, and linking the same
     business twice to this campaign is a friendly no-op. The vendored engine is untouched. */
  router.post("/api/inbound/campaigns/:id/link", async ({ params, body }) => {
    const campaignId = num(params.id);
    const c = db.get("SELECT * FROM clients WHERE id = ?", campaignId);
    if (!c) throw new HttpError(404, "That campaign is gone.");
    const businessId = str((body || {}).businessId, 60).trim();
    if (!businessId) throw new HttpError(400, "Say which InstantDM business to link - pick one from the list.");
    const bridge = ctx.instantdm;
    if (!bridge || bridge.state.state !== "on") throw new HttpError(503, "The InstantDM engine is not running right now, so the business cannot be checked. Start it (its own database must answer) and try again.");
    if (!(await bridge.resolveClientId(businessId))) throw new HttpError(404, "InstantDM has no business with that id any more. It may have been deleted there - refresh the list and pick another.");
    const mine = db.get(`SELECT * FROM inbound_campaign_map WHERE campaign_id = ? AND inbound_client_id = ?`, campaignId, businessId);
    if (mine && !["maison_deleted", "removed"].includes(mine.status)) return { ok: true, already: true, note: `This campaign is already linked to that InstantDM business${mine.status === "synced" ? " (settings were copied)" : ""}. Press Sync to copy the campaign's settings over now.`, report: await ctx.inboundsync.report() };
    const bizName = (await bridge.q(`SELECT name FROM clients WHERE id = $1`, [businessId]))[0]?.name || "that business";
    const taken = db.all(`SELECT m.campaign_id, m.status, c2.name FROM inbound_campaign_map m JOIN clients c2 ON c2.id = m.campaign_id WHERE m.inbound_client_id = ? AND m.campaign_id != ? AND m.status NOT IN ('maison_deleted','removed')`, businessId, campaignId);
    if (taken.length) {
      const other = taken[0];
      throw new HttpError(409, `"${bizName}" already belongs to the campaign "${other.name}". One InstantDM business carries one campaign's brain - give this campaign its own business (or remove the link on "${other.name}" first).`);
    }
    /* upsert (the map table's key is campaign_id + inbound_client_id): a re-link after an unlink
       revives the same row with a FRESH snapshot, so every field copies again cleanly */
    const note = "Linked by hand from Maison - press Sync to copy the campaign's settings over now.";
    if (mine) db.run(`UPDATE inbound_campaign_map SET status = 'pending', note = ?, last_payload = '{}', last_sync_at = NULL WHERE campaign_id = ? AND inbound_client_id = ?`, note, campaignId, businessId);
    else db.run(`INSERT INTO inbound_campaign_map(campaign_id, inbound_client_id, status, note, last_payload, last_sync_at, created_at) VALUES(?,?,?,?,?,?,?)`,
      campaignId, businessId, "pending", note, "{}", null, now());
    bus.publish({ t: "campaign", id: campaignId });
    return { ok: true, linked: businessId, name: bizName, note: `Linked. "${bizName}" now answers for ${c.name}. Press Sync to copy the campaign's settings over.`, report: await ctx.inboundsync.report() };
  });
  /* the reverse: remove THIS campaign's hand link (the InstantDM business itself is never touched) */
  router.post("/api/inbound/campaigns/:id/unlink", async ({ params, body }) => {
    const campaignId = num(params.id);
    if (!db.get("SELECT id FROM clients WHERE id = ?", campaignId)) throw new HttpError(404, "That campaign is gone.");
    const businessId = str((body || {}).businessId, 60).trim();
    if (!businessId) throw new HttpError(400, "Say which InstantDM business to unlink.");
    const mine = db.get(`SELECT * FROM inbound_campaign_map WHERE campaign_id = ? AND inbound_client_id = ?`, campaignId, businessId);
    if (!mine || ["maison_deleted", "removed"].includes(mine.status)) return { ok: true, already: true, note: "This campaign was not linked to that business." };
    db.run(`UPDATE inbound_campaign_map SET status = 'removed', note = ?, last_sync_at = ? WHERE campaign_id = ? AND inbound_client_id = ?`,
      "Link removed from Maison. The InstantDM business and everything already pasted there are untouched.", now(), campaignId, businessId);
    bus.publish({ t: "campaign", id: campaignId });
    return { ok: true, note: "Link removed. The InstantDM business, its key and its webhook links are untouched - paste them into another campaign any time.", report: await ctx.inboundsync.report() };
  });

  /* ---------- v5: email waterfall drafts (never auto-sent; a person copies them out) ---------- */
  router.get("/api/emails/drafts", ({ query }) => {
    const w = ["t.type = 'email'", "t.status = 'draft'"], p = [];
    if (query.get("clientId")) { w.push("t.client_id = ?"); p.push(num(query.get("clientId"))); }
    return { drafts: db.all(`SELECT t.*, l.username FROM tasks t LEFT JOIN leads l ON l.id = t.lead_id WHERE ${w.join(" AND ")} ORDER BY t.created_at DESC LIMIT 100`, ...p)
      .map((r) => { const parts = String(r.text || "").split("\n\n"); return { taskId: r.id, leadId: r.lead_id, clientId: r.client_id, username: r.username, to: j(r.payload, {}).to || "", subject: parts[0] || "", body: parts.slice(1).join("\n\n"), createdAt: r.created_at }; }) };
  });
  router.post("/api/emails/:taskId/discard", ({ params }) => {
    const t = db.get("SELECT * FROM tasks WHERE id = ? AND type = 'email' AND status = 'draft'", params.taskId);
    if (!t) throw new HttpError(404, "That email draft is not waiting any more.");
    db.run("UPDATE tasks SET status = 'skipped', result_code = 'discarded', done_at = ? WHERE id = ?", now(), t.id);
    return { ok: true };
  });

  /* ---------- v5: global do-not-contact list (one list for the whole workspace) ---------- */
  router.get("/api/dnc", ({ query }) => {
    const q = lc(query.get("q") || "");
    const rows = db.all(`SELECT * FROM dnc ${q ? "WHERE username LIKE ?" : ""} ORDER BY at DESC LIMIT 200`, ...(q ? [`%${q.replace(/[%_]/g, "")}%`] : []));
    return { entries: rows };
  });
  router.post("/api/dnc", ({ body }) => {
    const u = lc(body.username).replace(/^@/, "");
    if (!/^[a-z0-9._]{1,30}$/.test(u)) throw new HttpError(400, "That is not a valid Instagram username.");
    db.run("INSERT INTO dnc(username, reason, source, client_id, at, by) VALUES(?,?,?,?,?,?) ON CONFLICT(username) DO UPDATE SET reason = excluded.reason, at = excluded.at",
      u, str(body.reason || "", 200), "manual", num(body.clientId) || null, now(), "dashboard");
    db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,NULL,'info','dnc',?)", now(), `@${u} was added to the global do-not-contact list.`);
    bus.publish({ t: "campaign", id: num(body.clientId) || null });
    return { ok: true, username: u };
  });
  router.del("/api/dnc/:username", ({ params }) => {
    const u = lc(params.username).replace(/^@/, "");
    if (!/^[a-z0-9._]{1,30}$/.test(u)) throw new HttpError(400, "That is not a valid Instagram username.");
    const r = db.run("DELETE FROM dnc WHERE username = ?", u);
    if (!r.changes) throw new HttpError(404, "That username is not on the list.");
    db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,NULL,'info','dnc',?)", now(), `@${u} was removed from the global do-not-contact list.`);
    return { ok: true };
  });

  /* ---------- v5: weekly AI campaign audits ---------- */
  router.get("/api/audits", ({ query }) => {
    const clientId = num(query.get("clientId")) || undefined;
    return { audits: db.all(`SELECT a.*, c.name AS client_name FROM campaign_audits a LEFT JOIN clients c ON c.id = a.client_id ${clientId ? "WHERE a.client_id = ?" : ""} ORDER BY a.at DESC, a.id DESC LIMIT 20`, ...(clientId ? [clientId] : []))
      .map((r) => ({ id: r.id, clientId: r.client_id, clientName: r.client_name, at: r.at, findings: j(r.findings, []), changes: j(r.changes, []), summary: r.summary, applied: !!r.applied })) };
  });
  router.post("/api/audits/run", async ({ body }) => {
    if (!num(body.clientId)) throw new HttpError(400, "Say which campaign to audit.");
    return { audit: await growth.runAudit(num(body.clientId)) };
  });
  router.post("/api/audits/:id/apply", ({ params }) => growth.applyAudit(+params.id));

  /* ---------- v5.1: voice clips (upload, name, assign to steps, AI suggest + approve, usage) ---------- */
  const voice = () => { if (!ctx.voice) throw new HttpError(503, "Voice is not available on this server."); return ctx.voice; };
  router.get("/api/voice-clips", ({ query }) => ({ ...voice().list(num(query.get("clientId"))), usage: voice().usage(num(query.get("clientId")) || undefined),
    suggestion: voice().suggestionOf(num(query.get("clientId"))), steps: voice().STEPS, stepLabels: voice().STEP_LABEL, status: voice().status(num(query.get("clientId"))) }));
  router.post("/api/voice-clips", ({ body }) => {
    if (!num(body.clientId)) throw new HttpError(400, "Pick the campaign this clip belongs to.");
    return { clip: voice().add({ clientId: num(body.clientId), name: body.name, mime: body.mime, dataB64: body.dataB64, durationMs: body.durationMs }) };
  });
  router.patch("/api/voice-clips/:id", ({ params, body }) => ({ clip: voice().update(+params.id, body) }));
  router.del("/api/voice-clips/:id", ({ params }) => voice().remove(+params.id));
  router.put("/api/voice-clips/map", ({ body }) => {
    if (!num(body.clientId)) throw new HttpError(400, "Pick the campaign first.");
    const m = voice().mapOf(num(body.clientId));
    const next = { enabled: body.enabled === undefined ? m.enabled : !!body.enabled, steps: m.steps };
    if (body.steps && typeof body.steps === "object") for (const [s, id] of Object.entries(body.steps)) next.steps[s] = id === null ? null : num(id);
    return { map: voice().saveMap(num(body.clientId), next) };
  });
  router.post("/api/voice-clips/assign", ({ body }) => {
    if (!num(body.clientId)) throw new HttpError(400, "Pick the campaign first.");
    return { map: voice().assign({ clientId: num(body.clientId), step: String(body.step || ""), clipId: body.clipId }) };
  });
  router.post("/api/voice-clips/suggest", async ({ body }) => {
    if (!num(body.clientId)) throw new HttpError(400, "Pick the campaign first.");
    return { suggestion: await voice().suggest({ clientId: num(body.clientId) }) };
  });
  router.post("/api/voice-clips/suggest/apply", ({ body }) => {
    if (!num(body.clientId)) throw new HttpError(400, "Pick the campaign first.");
    return voice().applySuggest(num(body.clientId));
  });
  router.post("/api/voice-clips/fails/:taskId/retry-text", ({ params }) => ({ result: voice().retryText(+params.taskId) }));

  /* ---------- overview, quality, activity, report ---------- */
  const activityRows = (limit = 40, since = 0) => db.all(`SELECT a.id, a.at, a.level, a.kind, a.text, a.account_id AS accountId, a.lead_id AS leadId, ac.label AS account FROM activity a LEFT JOIN accounts ac ON ac.id = a.account_id WHERE a.at > ? ORDER BY a.id DESC LIMIT ?`, since, limit);
  router.get("/api/activity", ({ query }) => ({ activity: activityRows(Math.min(200, num(query.get("limit"), 40)), num(query.get("since"), 0)) }));
  router.get("/api/digest", ({ query }) => stats.digest({ clientId: num(query.get("clientId")), days: num(query.get("days"), 7) }));
  router.get("/api/quality", ({ query }) => ({ ...stats.quality({ clientId: num(query.get("clientId")), days: num(query.get("days"), 7) }), haiku: haiku.status() }));
  router.get("/api/report", ({ query }) => ({ __text: stats.report({ clientId: num(query.get("clientId")), days: num(query.get("days"), 7) }) }));
  router.get("/api/overview", ({ query }) => {
    const clientId = num(query.get("clientId")), days = num(query.get("days"), 7), accs = visible(), alerts = [];
    for (const a of accs) {
      if (a.badge === "quarantined") alerts.push({ level: "bad", text: `${a.label} is quarantined. ${a.reason}`, to: "#/accounts" });
      else if (a.state === "paused" && a.reason.startsWith("This is a")) alerts.push({ level: "warn", text: `${a.label}: ${a.reason}`, to: "#/accounts" });
      if (a.state === "active" && a.health.level === "risky") alerts.push({ level: "bad", text: `${a.label} has a risky health score (${a.health.score}). Its limits were cut.`, to: "#/accounts" });
      if (a.state === "active" && (!a.lastSeenAt || now() - a.lastSeenAt > 15 * 60_000)) alerts.push({ level: "warn", text: a.lastSeenAt ? `${a.label} has not checked in for ${Math.round((now() - a.lastSeenAt) / 60000)} minutes. Is its browser open?` : `${a.label} has never connected. Pair the extension.`, to: "#/accounts" });
      if (db.get("SELECT COUNT(*) AS n FROM events WHERE account_id = ? AND kind = 'selector_error' AND at > ?", a.id, now() - DAY).n) alerts.push({ level: "warn", text: `${a.label} could not read Instagram's pages. The layout may have changed.`, to: "#/accounts" });
    }
    const d = stats.digest({ clientId, days });
    if (d.pendingReview) alerts.push({ level: "info", text: `${d.pendingReview} lead${d.pendingReview === 1 ? "" : "s"} waiting for your review.`, to: "#/review" });
    if (d.repliesWaiting) alerts.push({ level: "info", text: `${d.repliesWaiting} reply draft${d.repliesWaiting === 1 ? "" : "s"} waiting for approval.`, to: "#/replies" });
    const held = ctx.supervisor.stats(7).waiting; if (held) alerts.push({ level: "warn", text: `The supervisor is holding ${held} command${held === 1 ? "" : "s"} for your OK.`, to: "#/supervisor" });
    const rs = db.setting("runner_seen_at", 0), runnerAccts = accs.filter((a) => a.driver === "runner" && a.state === "active");
    if (runnerAccts.length && (!rs || now() - rs > 5 * 60_000)) alerts.push({ level: "bad", text: `The runner is offline, so ${runnerAccts.length} account${runnerAccts.length === 1 ? "" : "s"} can't send. Check the VPS.`, to: "#/runner" });
    if (!haiku.enabled()) alerts.push({ level: "warn", text: "Haiku is not connected (no ANTHROPIC_API_KEY). Imported leads pass the pre-filter but cannot be checked by the bouncer.", to: "#/settings" });
    return { digest: d, supervisor: ctx.supervisor.stats(7), quality: stats.quality({ clientId, days }), accounts: accs, alerts, haiku: haiku.status(), activity: activityRows(25), live: { dashboards: bus.subscribers() },
      priorities: growth.priorities({ clientId }).priorities.slice(0, 8), insights: growth.insights({ clientId, days }).insights, unread: db.get("SELECT COUNT(*) AS n FROM notifications WHERE read = 0").n,
      appointmentCounts: crm.listAppointments({ clientId: clientId || undefined, limit: 1000 }).counts, opportunityTotals: crm.listOpportunities({ clientId: clientId || undefined }).totals,
      followups: followupsCounts(clientId) };   // v6.6: the Follow-ups badge and the Home card read this
  });

  /* ---------- runner (the VPS program) ---------- */
  const runnerState = () => { const seenAt = db.setting("runner_seen_at", 0), list = db.all("SELECT * FROM accounts WHERE kind = 'sender' AND driver = 'runner' AND state != 'killed' ORDER BY id").map(accounts.summary);
    return { token: ctx.runner.token(), seenAt, online: !!seenAt && now() - seenAt < 90_000, accounts: list, followCap: db.setting("follow_cap", 3), serverUrl: cfg.publicUrl || "" }; };
  router.get("/api/runner", ({ req }) => ({ ...runnerState(), serverUrl: base(req) }));
  router.post("/api/runner/token", () => { ctx.runner.regenerate(); return runnerState(); });

  /* ---------- supervisor ---------- */
  router.get("/api/supervisor", ({ query }) => ({ items: ctx.supervisor.list({ status: query.get("status") || undefined, limit: num(query.get("limit"), 80) }), stats: ctx.supervisor.stats(num(query.get("days"), 7)),
    visionUsedToday: db.get("SELECT COUNT(*) AS n FROM supervisor_log WHERE kind = 'vision' AND at >= ?", now() - DAY).n, haiku: haiku.enabled() }));
  router.post("/api/supervisor/:id/approve", ({ params, body }) => ctx.supervisor.approve(num(params.id), { text: body.text }));
  router.post("/api/supervisor/:id/deny", ({ params }) => ctx.supervisor.deny(num(params.id)));

  /* ---------- growth command center: appointments, opportunities, alerts, notifications, insights, roi, onboarding ---------- */
  const calToken = () => { let k = db.setting("calendar_token", ""); if (!k) { k = "cal_" + uid(24); db.setSetting("calendar_token", k); } return k; };
  router.get("/api/appointments", ({ query, req }) => {
    const from = query.get("from") ? num(query.get("from"), 0) : undefined, to = query.get("to") ? num(query.get("to"), 0) : undefined;
    return { ...crm.listAppointments({ clientId: num(query.get("clientId")) || undefined, status: query.get("status") || undefined, from, to, limit: num(query.get("limit"), 300) }), statuses: crm.APPT_STATUSES, labels: crm.APPT_LABEL, outcomes: crm.OUTCOMES,
      calendarUrl: `${base(req)}/api/calendar.ics?token=${calToken()}` };
  });
  router.post("/api/appointments", ({ body }) => ({ appointment: crm.apptOut(crm.createAppointment(body)) }));
  router.patch("/api/appointments/:id", ({ params, body }) => ({ appointment: crm.apptOut(crm.updateAppointment(+params.id, body)) }));
  router.del("/api/appointments/:id", ({ params }) => { if (!db.get("SELECT id FROM appointments WHERE id = ?", params.id)) throw new HttpError(404, "Appointment not found."); db.run("DELETE FROM appointments WHERE id = ?", params.id); return { ok: true }; });

  router.get("/api/opportunities", ({ query }) => ({ ...crm.listOpportunities({ clientId: num(query.get("clientId")) || undefined, status: query.get("status") || undefined }) }));
  router.post("/api/opportunities", ({ body }) => ({ opportunity: db.get("SELECT o.*, l.username, l.name FROM opportunities o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.id = ?", crm.createOpportunity(body).id) }));
  router.patch("/api/opportunities/:id", ({ params, body }) => ({ opportunity: crm.updateOpportunity(+params.id, body) }));

  router.get("/api/alerts", ({ query }) => growth.listAlerts({ status: query.get("status") || "open", clientId: num(query.get("clientId")) || undefined }));
  router.post("/api/alerts/:id", ({ params, body }) => growth.setAlert(+params.id, body));

  router.get("/api/notifications", ({ query }) => growth.listNotifications({ unreadOnly: query.get("unread") === "1", limit: num(query.get("limit"), 60) }));
  router.post("/api/notifications/read", ({ body }) => growth.markRead(body));
  /* v6.4: the Follow-ups page. Everyone who is due for a follow-up - including the people who
     never replied to the first message - with when it is due and whether InstantDM can still send
     it: a lead that wrote back within the last 24 hours is inside the 24-hour reply window, so a
     message lands in the conversation; after that the follow-up has to be sent by hand.
     Read-only at heart: the outbound engine no longer books follow-up tasks (scheduler.js), and the
     InstantDM engine itself is untouched - this reads Maison's own database only.
     v6.5: the list is narrowed to the leads you actually want to chase: those rated over 90, and
     those who replied to our first message and then went quiet. Everyone else stays off the page.
     v6.6: the daily list you can act on. EVERYONE due is listed by default (oldest first) with the
     message already written - Copy, Open chat, Mark sent, Skip - and the v6.5 chase list is a
     one-click filter instead of the whole page. The message comes from the campaign's sequence
     (business or agency version, the on-variants only), variables filled for that exact lead, with
     the same deterministic variant pick the openers use. Mark sent / skip advance the sequence
     exactly the way the engine's own afterSent does. The due + overdue counts feed the left menu
     badge and the Home card. */
  const leadVarsFor = (l, client) => leads.vars(l, client, l.sender_account_id ? db.get("SELECT * FROM accounts WHERE id = ?", l.sender_account_id) : null);
  /* the same sticky-per-lead pick the opener pool uses, so a lead keeps "its" variant across the day */
  const hashOf2 = (s) => { let h = 0; for (const c of String(s || "")) h = (h * 31 + c.charCodeAt(0)) | 0; return h; };
  function followupsRow(l, t) {
    const client = l.client_id ? db.get("SELECT * FROM clients WHERE id = ?", l.client_id) : null;
    if (!client) return null;
    const seq = sequenceOf(client);
    const side = (l.entity_classification === "AGENCY" && seq.agency && seq.agency.steps && seq.agency.steps.length ? seq.agency : seq.business);
    const steps = (side && side.steps) || [];
    const fuIndex = l.follow_step || 0;                 // 0-based: 0 = follow-up #1 due next
    const step = steps[fuIndex + 1];
    if (!step) return null;                             // sequence finished or shorter than the lead's step
    const on = (step.variants || []).filter((v) => v.on && String(v.text || "").trim());
    if (!on.length) return null;
    const variant = Math.abs(hashOf2(l.username + ":" + (fuIndex + 1))) % on.length;
    const message = leads.cleanText(fill(String(on[variant].text), leadVarsFor(l, client)), client, true);
    const lastOut = db.get("SELECT MAX(ts) AS m FROM messages WHERE lead_id = ? AND direction = 'out'", l.id).m || 0;
    const lastIn = db.get("SELECT MAX(ts) AS m FROM messages WHERE lead_id = ? AND direction = 'in'", l.id).m || 0;
    const lastInMs = Math.max(lastIn * 1000, (l.last_inbound_ts || 0) * 1000);
    const inWindow = !!(lastInMs && t - lastInMs <= 24 * 3600_000);
    const aiTurn = !!lastIn && lastIn > lastOut;        // they have the last word: InstantDM answers (or you do, by hand)
    const highRated = num(l.score, 0) > 90;
    const repliedThenQuiet = !!lastIn && !!(lastOut && lastOut > lastIn);
    return {
      id: l.id, username: l.username, name: l.name || "", stage: l.stage || "", campaign: client.name || "", campaignId: l.client_id,
      score: l.score == null ? null : num(l.score, 0),
      why: highRated ? "Rated over 90" : repliedThenQuiet ? "Replied to our first message, then went quiet" : lastIn ? "Replied; the conversation moved on" : "Has not replied to the first message",
      when: l.next_follow_at, due: l.next_follow_at <= t, overdue: l.next_follow_at <= t - DAY,
      step: fuIndex + 1, steps: steps.length - 1, message, variant,
      lastOutAt: lastOut * 1000, lastInAt: lastInMs,
      canInstant: inWindow, withAi: ["replied", "interested", "high_intent", "qualified_opportunity", "booking_pending"].includes(l.stage), aiTurn
    };
  }
  router.get("/api/followups", ({ query }) => {
    const clientId = num(query.get("clientId")) || null;
    const t = now();
    const scope = clientId ? "AND l.client_id = ?" : "";
    const rows = db.all(`SELECT l.id, l.username, l.name, l.stage, l.follow_step, l.next_follow_at, l.last_inbound_ts, l.score,
        l.entity_classification, l.sender_account_id, l.client_id
      FROM leads l
      WHERE l.review = 'approved' AND l.no_followup = 0 AND l.next_follow_at IS NOT NULL
        AND l.next_follow_at <= ? AND l.stage NOT IN ('new', 'do_not_contact')
        ${scope}
      ORDER BY l.next_follow_at ASC LIMIT 400`, t + 7 * DAY, ...(clientId ? [clientId] : []));
    const out = [];
    for (const l of rows) { const row = followupsRow(l, t); if (row) out.push(row); }
    return { followups: out, serverTime: t };
  });
  /* the due + overdue counts the left-menu badge and the Home card read */
  function followupsCounts(clientId) {
    const t = now();
    const scope = clientId ? "AND l.client_id = ?" : "";
    const due = db.get(`SELECT COUNT(*) AS n FROM leads l WHERE l.review = 'approved' AND l.no_followup = 0 AND l.next_follow_at IS NOT NULL
        AND l.next_follow_at <= ? AND l.stage NOT IN ('new', 'do_not_contact') ${scope}`, t, ...(clientId ? [clientId] : [])).n;
    const overdue = db.get(`SELECT COUNT(*) AS n FROM leads l WHERE l.review = 'approved' AND l.no_followup = 0 AND l.next_follow_at IS NOT NULL
        AND l.next_follow_at <= ? AND l.stage NOT IN ('new', 'do_not_contact') ${scope}`, t - DAY, ...(clientId ? [clientId] : [])).n;
    return { due, overdue };
  }
  /* Mark sent: the follow-up you just sent by hand. Advances the sequence, records the message,
     writes a manual_sends row (that is what makes the Editor's per-variant numbers real). */
  router.post("/api/followups/:id/sent", ({ params, body }) => {
    const l = leads.must(+params.id);
    return { lead: leads.markFollowupSent(l.id, { step: num(body.step) || undefined, variant: num(body.variant) || 0, text: body.text }) };
  });
  /* Skip: this follow-up only; the sequence keeps going from the next step's wait-days. */
  router.post("/api/followups/:id/skip", ({ params, body }) => {
    const l = leads.must(+params.id);
    return { lead: leads.skipFollowup(l.id, { step: num(body.step) || undefined }) };
  });
  /* v5 I17: fire a test payload through every configured channel and report what actually fired */
  router.post("/api/notifications/test", async ({ body }) => {
    const clientId = num(body.clientId);
    if (!clientId) throw new HttpError(400, "Say which campaign to test.");
    return await growth.testPush(clientId);
  });

  router.get("/api/priorities", ({ query }) => growth.priorities({ clientId: num(query.get("clientId")) || undefined }));
  router.get("/api/insights", ({ query }) => growth.insights({ clientId: num(query.get("clientId")) || undefined, days: num(query.get("days"), 7) }));
  router.get("/api/roi", ({ query }) => growth.roi({ clientId: num(query.get("clientId")) || undefined, days: num(query.get("days"), 30) }));
  router.get("/api/growth-report", ({ query }) => { const r = growth.report({ clientId: num(query.get("clientId")) || undefined, days: num(query.get("days"), 7) }); return { ...r, __text: undefined }; });
  router.get("/api/health-status", () => growth.health());

  router.get("/api/onboarding", ({ query }) => {
    if (query.get("clientId")) { const r = growth.getOnboarding(num(query.get("clientId"))); if (!r) return { onboarding: null, sections: growth.SECTIONS };
      return { onboarding: growth.onboardingOut(r), sections: growth.SECTIONS }; }
    const rows = db.all("SELECT * FROM onboarding ORDER BY updated_at DESC");
    return { onboardings: rows.map(growth.onboardingOut), sections: growth.SECTIONS };
  });
  router.put("/api/onboarding", ({ body }) => { if (!body.clientId) throw new HttpError(400, "Say which campaign this setup belongs to."); return { onboarding: growth.saveOnboarding(num(body.clientId), body) }; });
  router.post("/api/onboarding/complete", ({ body }) => { if (!body.clientId) throw new HttpError(400, "Say which campaign this setup belongs to."); return { onboarding: growth.completeOnboarding(num(body.clientId)) }; });

  router.get("/api/lead-tasks", ({ query }) => ({ tasks: crm.listLeadTasks({ clientId: num(query.get("clientId")) || undefined, leadId: num(query.get("leadId")) || undefined, done: query.get("done") === "" ? undefined : query.get("done") === "1" ? 1 : query.get("done") === "0" ? 0 : undefined }) }));
  router.post("/api/lead-tasks", ({ body }) => ({ task: crm.createLeadTask(body) }));
  router.patch("/api/lead-tasks/:id", ({ params, body }) => ({ task: crm.updateLeadTask(+params.id, body) }));

  router.get("/api/search", ({ query }) => growth.search(query.get("q") || ""));
  router.post("/api/reports/generate", ({ body }) => ({ report: growth.report({ clientId: body.clientId ? num(body.clientId) : undefined, days: num(body.days, 7) }) }));

  /* ---------- Maison One: the AI copilot orb ---------- */
  router.post("/api/copilot/chat", async ({ body }) => ctx.copilot.chat(body));
  router.post("/api/copilot/confirm", ({ body }) => ctx.copilot.confirm(body));
  router.get("/api/copilot/summary", ({ query }) => {
    if (query.get("leadId")) return ctx.copilot.summarizeLead(query.get("leadId"));
    if (query.get("replies") === "1") return ctx.copilot.summarizeReplies();
    return { snapshot: ctx.copilot.snapshot() };
  });

  /* ---------- Maison One: deliverability (A/B stats, DM gaps, tests) ---------- */
  router.get("/api/deliverability/ab", ({ query }) => ({ arms: abStats(db, num(query.get("clientId")) || undefined) }));
  router.get("/api/deliverability/gap", ({ query }) => {
    const c = db.get("SELECT * FROM clients WHERE id = ?", num(query.get("clientId")));
    if (!c) throw new HttpError(404, "Campaign not found.");
    return { gap: ctx.deliverability.gapOf(c) };
  });
  router.put("/api/deliverability/gap", ({ body }) => ({ gap: ctx.deliverability.saveGap(num(body.clientId), body) }));
  router.post("/api/deliverability/run", ({ body }) => ctx.deliverability.runTest(body));
  router.get("/api/deliverability/tests", ({ query }) => ctx.deliverability.listTests({ accountId: query.get("accountId") || undefined, limit: query.get("limit") }));
  router.post("/api/deliverability/cancel/:id", ({ params }) => {
    const row = db.get("SELECT * FROM deliverability_tests WHERE id = ? AND status = 'queued'", params.id);
    if (!row) throw new HttpError(404, "That test is not waiting any more.");
    db.run("UPDATE deliverability_tests SET status = 'cancelled', updated_at = ? WHERE id = ?", now(), row.id);
    db.run("UPDATE tasks SET status = 'skipped', done_at = ? WHERE type = 'test' AND status = 'pending' AND payload LIKE ?", now(), `%"testId":${row.id}%`);
    return { ok: true };
  });
  /* v6.7: "Promote winner" finally works. The winning opener becomes the ONLY opener: the
     template is rewritten with the exact text that won (read back from the task that sent it),
     the A/B pool is emptied, and the Editor's step 1 keeps the same text so both doors agree. */
  router.post("/api/deliverability/ab/promote", ({ body }) => {
    const c = db.get("SELECT * FROM clients WHERE id = ?", num(body.clientId));
    if (!c) throw new HttpError(404, "Campaign not found.");
    const index = num(body.index);
    const arm = abStats(db, c.id).find((x) => x.step === 0 && x.index === index);
    if (!arm || !arm.sent) throw new HttpError(400, "That variant has no sends yet.");
    const last = db.get(`SELECT t.text FROM tasks t WHERE t.client_id = ? AND t.type = 'dm' AND t.status = 'done' AND t.payload LIKE ? ORDER BY t.id DESC LIMIT 1`, c.id, `%"step":0,"index":${index}%`);
    if (!last || !String(last.text || "").trim()) throw new HttpError(400, "Could not read that variant's text from its sends - promote it from the Editor tab instead.");
    db.run("UPDATE clients SET opener_template = ?, opener_variants = '[]' WHERE id = ?", last.text, c.id);
    const seq = j(c.sequence, null);
    if (seq && seq.business && Array.isArray(seq.business.steps) && seq.business.steps[0]) {
      const on = (seq.business.steps[0].variants || []).filter((v) => v && v.on && String(v.text || "").trim());
      if (on.length) { on[0].text = last.text; db.run("UPDATE clients SET sequence = ? WHERE id = ?", JSON.stringify(seq), c.id); }
    }
    db.run("INSERT INTO activity(at, lead_id, level, kind, text) VALUES(?,NULL,'good','ab',?)", now(),
      `A/B promote: opener #${index + 1} (${arm.sent} sent, ${arm.replies} replies) is now the only opener for ${c.name}.`);
    bus.publish({ t: "campaign", id: c.id }); wakeCampaign(c.id);
    return { ok: true, arm: { index, sent: arm.sent, replies: arm.replies, text: last.text } };
  });

  /* ---------- Maison One: bulk add sender accounts ---------- */
  router.post("/api/accounts/bulk", ({ req, body }) => {
    const list = (Array.isArray(body.usernames) ? body.usernames : String(body.usernames || "").split(/[\s,;]+/))
      .map((x) => lc(String(x || "")).replace(/^@/, "")).filter((x) => /^[a-z0-9._]{1,30}$/.test(x));
    if (!list.length) throw new HttpError(400, "Paste at least one Instagram username.");
    const clientId = num(body.clientId);
    if (!clientId || !db.get("SELECT id FROM clients WHERE id = ?", clientId)) throw new HttpError(400, "Choose which campaign these accounts send for.");
    const igAge = ["new", "young", "established"].includes(body.igAge) ? body.igAge : "young";
    const made = [], skipped = [];
    for (const u of [...new Set(list)].slice(0, 200)) {
      try { const r = accounts.create({ kind: "sender", label: u, igUsername: u, clientId, igAge }); made.push({ username: u, pairingCode: accounts.pairingCode(r.account, r.token, base(req)) }); }
      catch (e) { skipped.push({ username: u, why: e.message }); }
    }
    return { added: made.length, pairingCodes: made, skipped };
  });

  /* ---------- v6.6: two reads the Campaigns page always wanted but only the demo mock answered ----------
     /api/deliverability/checklist : a real, state-derived checklist (paired senders, warm-up,
     caps, keys) instead of a 404 the page silently caught.
     /api/campaign/stops : the engine's stop rules. They are enforced in code and always on
     (reply, do-not-contact, negative intent, recall), so the page shows them all on. */
  router.get("/api/deliverability/checklist", () => {
    const accs = db.all("SELECT * FROM accounts WHERE kind = 'sender' AND state != 'killed' ORDER BY id");
    const paired = accs.filter((a) => a.last_seen_at);
    const warming = accs.filter((a) => !a.warm_disabled);
    const capHigh = db.all("SELECT name, daily_cap FROM clients WHERE active = 1 AND daily_cap > 25");
    const ai = haiku.status();
    const items = [
      { state: accs.length ? (paired.length ? "ok" : "warn") : "bad", label: "Senders paired", detail: paired.length + " of " + accs.length + " sender browsers have connected at least once" },
      { state: warming.length ? "ok" : "warn", label: "Warm-up on", detail: warming.length + " of " + accs.length + " senders keep their warm-up program on" },
      { state: capHigh.length ? "warn" : "ok", label: "Daily caps", detail: capHigh.length ? capHigh.map((c) => c.name + " at " + c.daily_cap + "/day").join(", ") + " - over 25 a day per sender is where accounts get flagged" : "every campaign's daily cap is at or under 25 per sender" },
      { state: ai.active ? "ok" : "warn", label: "AI connected", detail: ai.active ? ai.provider + " is answering" : "no AI key: the bouncer and the writers are off" },
      { state: db.get("SELECT COUNT(*) AS n FROM leads WHERE review = 'pending' AND gate != ''").n > 30 ? "warn" : "ok", label: "Review queue", detail: db.get("SELECT COUNT(*) AS n FROM leads WHERE review = 'pending' AND gate != ''").n + " leads waiting for your OK" }
    ];
    return { items, digest: items.map((x) => (x.state === "ok" ? "OK - " : x.state === "warn" ? "Check - " : "Fix - ") + x.label).join("; ") };
  });
  router.get("/api/campaign/stops", () => ({ list: [], enforced: ["stopOnReply", "stopOnDnc", "stopOnNegativeIntent", "autoRecallQueued"], note: "These four stops are enforced by the engine and always on." }));
  router.put("/api/campaign/stops", ({ body }) => {
    const list = (Array.isArray(body.list) ? body.list : []).map((x) => str(x, 40)).filter((x) => ["stopOnReply", "stopOnDnc", "stopOnNegativeIntent", "autoRecallQueued"].includes(x));
    db.setSetting("campaign_stops_display", list);
    return { list: [], enforced: ["stopOnReply", "stopOnDnc", "stopOnNegativeIntent", "autoRecallQueued"], note: "The four stops stay enforced by the engine." };
  });

  /* ---------- Maison One v6.1: bulk connect senders to their own InstantDM business ----------
     A spreadsheet of three columns - name (the sender account), InstantDM key (the business's
     InstantDM platform API key), Instagram account ID (the sender's numeric Instagram id) - links
     every outbound sender to its own InstantDM business. Paste it as CSV/TSV (with or without a
     header row) or send rows as JSON. Rules:
       - the sender is matched by its account name (label), or created when missing (it needs a
         campaign: `clientId`); the Instagram account id is stored on the account;
       - the InstantDM key is matched against the vendored businesses' own platform_api_key
         (read-only). The key itself is never stored - only the resolved business id is;
       - a key no business owns fails that row with a plain message (create the business on the
         InstantDM dashboard first, then re-run the sheet). */
  router.post("/api/accounts/bulk-connect", async ({ req, body }) => {
    const bridge = ctx.instantdm;
    if (!bridge || bridge.state.state === "off") throw new HttpError(503, "The InstantDM engine is not running, so there is nothing to connect to.");
    /* parse the sheet */
    let rows = Array.isArray(body.rows) ? body.rows : null;
    if (!rows) {
      const text = String(body.csv || "").replace(/\r/g, "");
      const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
      const split = (line) => (line.includes("\t") ? line.split("\t") : line.includes(",") ? line.split(",") : line.split(";"))
        .map((c) => c.trim().replace(/^["']|["']$/g, ""));
      rows = lines.map(split);
      if (rows.length && /^(sender|account)?\s*name/i.test((rows[0][0] || "")) && /key|instantdm/i.test((rows[0][1] || ""))) rows = rows.slice(1);   // header row
    }
    const norm = (r) => (Array.isArray(r) ? { name: r[0], key: r[1], igUserId: r[2] } : { name: r.name, key: r.key || r.instantdmKey || r.instantdm_key, igUserId: r.instagramUserId ?? r.instagram_user_id ?? r.igUserId });
    const parsed = rows.map(norm).map((r) => ({ name: str(r.name, 80).trim(), key: str(r.key, 200).trim(), igUserId: str(r.igUserId, 60).replace(/^@/, "").trim() }))
      .filter((r) => r.name || r.key).slice(0, 500);
    if (!parsed.length) throw new HttpError(400, "Paste the sheet (columns: name, InstantDM key, Instagram account ID) or send rows as JSON.");
    const clientId = num(body.clientId);
    const results = [];
    for (const r of parsed) {
      try {
        if (!r.name) throw new HttpError(400, "Every row needs the sender account's name.");
        if (!r.key) throw new HttpError(400, "Every row needs the InstantDM key.");
        /* the key decides first: creating an account for a key no business owns would only litter */
        const biz = await bridge.businessForKey(r.key);
        if (!biz) throw new HttpError(400, "No InstantDM business has this key - create the business on the InstantDM dashboard first, then re-run the sheet.");
        let acc = db.get("SELECT * FROM accounts WHERE kind = 'sender' AND lower(label) = lower(?) ORDER BY id LIMIT 1", r.name)
          || db.get("SELECT * FROM accounts WHERE kind = 'sender' AND lower(ig_username) = lower(?) ORDER BY id LIMIT 1", lc(r.name).replace(/^@/, "").replace(/[^a-z0-9._]/g, ""));
        let created = false, pairingCode = "";
        if (!acc) {
          if (!clientId || !db.get("SELECT id FROM clients WHERE id = ?", clientId)) throw new HttpError(400, `No sender account is called "${r.name}". Create it (or pass clientId) so it can be added, then re-run the sheet.`);
          const user = lc(r.name).replace(/^@/, "").replace(/[^a-z0-9._]/g, "").slice(0, 30);
          const made = accounts.create({ kind: "sender", label: r.name, igUsername: user || r.name, clientId, igAge: body.igAge });
          acc = made.account; created = true; pairingCode = accounts.pairingCode(acc, made.token, base(req));
        }
        db.run("UPDATE accounts SET instantdm_client_id = ?, ig_user_id = COALESCE(NULLIF(?, ''), ig_user_id) WHERE id = ?", biz.id, r.igUserId, acc.id);
        /* v6.5: a fresh link must be visible to the InstantDM reply poller immediately - drop its
           60-second link caches, or a reply arriving in the first minute could miss its lead. */
        ctx.instantdm?.invalidateCaches?.();
        bus.publish({ t: "account", id: acc.id });
        results.push({ name: r.name, accountId: acc.id, created, pairingCode, clientId: biz.id, clientName: biz.name, igUserId: r.igUserId || acc.ig_user_id || "", status: created ? "created+linked" : "linked" });
      } catch (e) {
        results.push({ name: r.name || "(row)", status: "failed", error: e.status ? e.message : `row failed: ${e.message}` });
      }
    }
    const linked = results.filter((r) => r.status !== "failed").length;
    return { ok: linked > 0, linked, failed: results.length - linked, results };
  });

  /* ---------- Maison One: workspace mode (personal vs client) ----------
     A client campaign is inbound-only: cold outreach (dm/followup tasks) is never queued or served
     for it, so a client's workspace can only ever answer people who wrote in. */
  router.get("/api/workspace", () => ({ mode: db.setting("workspace_mode", "personal") }));
  router.put("/api/workspace", ({ body }) => {
    const m = ["personal", "client"].includes(body.mode) ? body.mode : null;
    if (!m) throw new HttpError(400, "Workspace mode must be personal or client.");
    db.setSetting("workspace_mode", m);
    bus.bumpAll(db.all("SELECT id FROM accounts").map((a) => a.id));
    return { mode: m };
  });

  /* ---------- Maison One: campaign A/B variants ---------- */
  router.get("/api/clients/:id/variants", ({ params }) => {
    const c = db.get("SELECT * FROM clients WHERE id = ?", params.id);
    if (!c) throw new HttpError(404, "Campaign not found.");
    return { openerVariants: j(c.opener_variants, []), followupVariants: j(c.followup_variants, []) };
  });
  router.put("/api/clients/:id/variants", ({ params, body }) => {
    const c = db.get("SELECT * FROM clients WHERE id = ?", params.id);
    if (!c) throw new HttpError(404, "Campaign not found.");
    /* openers: one flat pool of variants. follow-ups: an array per step (up to 6 steps, 8 variants each). */
    const readFlat = (v) => (Array.isArray(v) ? v : []).map((x) => str(x, 800).trim()).filter(Boolean).slice(0, 8);
    const readSteps = (v) => (Array.isArray(v) ? v : []).map((step) => (Array.isArray(step) ? step : [step]).map((x) => str(x, 800).trim()).filter(Boolean).slice(0, 8))
      .map((step) => (step.length ? step : null)).filter(Boolean).slice(0, 6);
    const opener = readFlat(body.openerVariants), follow = readSteps(body.followupVariants);
    db.run("UPDATE clients SET opener_variants = ?, followup_variants = ? WHERE id = ?", JSON.stringify(opener), JSON.stringify(follow), c.id);
    bus.publish({ t: "campaign", id: c.id });
    return { openerVariants: opener, followupVariants: follow };
  });

  /* ---------- v6.6: THE SEQUENCE EDITOR (the campaign page's Editor tab) ----------
     One shape is the source of truth for the editor UI:
       { business: { steps: [ { waitDays, variants: [ { text, on } ] } ] }, agency: { steps: [...] } }
     Step 1 is the first message; every later step is a follow-up sent waitDays after the previous
     message. Every step can hold up to 3 variants (A, B, C), each with its own on/off switch.
     The ENGINE never changes: on every save the legacy fields are rewritten too - opener_template,
     agency_opener_template, followups, agency_followups, opener_variants, followup_variants - so
     approval, the A/B pool, the scheduler and the copier all keep working exactly as before.
     A campaign saved before this version (no sequence column) is migrated on first read: its
     current text becomes variant A, untouched. */
  const onVariants = (step) => (step?.variants || []).filter((v) => v && v.on && String(v.text || "").trim());
  const firstText = (step) => { const on = onVariants(step); return on.length ? String(on[0].text).trim() : ""; };
  function readSequence(input) {
    const s = input && typeof input === "object" ? input : {};
    const readSide = (side, fallbackOpener, fallbackFollowups) => {
      const steps = Array.isArray(side?.steps) ? side.steps.slice(0, 6) : [];
      const out = steps.map((st, i) => ({
        waitDays: clamp(Math.round(num(st?.waitDays, i === 0 ? 0 : 2) * 4) / 4, i === 0 ? 0 : 0.25, 30),
        variants: (Array.isArray(st?.variants) ? st.variants : []).slice(0, 3).map((v) => ({ text: str(v?.text, 500).trim(), on: v?.on === false ? false : true })).filter((v) => v.text)
      })).filter((st) => st.variants.length);
      if (!out.length) return null;
      return { steps: out };
    };
    const business = readSide(s.business, DEFAULT_OPENER, DEFAULT_FOLLOWUPS);
    if (!business) throw new HttpError(400, "The business version needs at least one step with a message.");
    const agency = readSide(s.agency, DEFAULT_AGENCY_OPENER, null) || { steps: business.steps.map((st) => ({ waitDays: st.waitDays, variants: st.variants.map((v) => ({ ...v })) })) };
    return { business, agency };
  }
  /* A campaign that has never been edited in the Editor: derive its sequence from the legacy fields,
     keeping the CURRENT text as variant A and the existing A/B pools as B/C. Nothing is written. */
  function sequenceOf(c) {
    const stored = j(c.sequence, null);
    if (stored && stored.business && Array.isArray(stored.business.steps) && stored.business.steps.length) return stored;
    const pool = j(c.opener_variants, []), fups = j(c.followups, []), fuVars = j(c.followup_variants, []);
    const business = {
      steps: [
        { waitDays: 0, variants: [{ text: c.opener_template || DEFAULT_OPENER, on: true }, ...pool.map((t) => ({ text: t, on: true }))].slice(0, 3) },
        ...fups.map((f, i) => ({ waitDays: clamp(num(f.afterDays, 2), 0.25, 30), variants: [{ text: f.text, on: true }, ...(fuVars[i] || []).map((t) => ({ text: t, on: true }))].slice(0, 3) }))
      ]
    };
    const aPool = j(c.agency_opener_variants, []);   // (never existed; kept for forward safety)
    const agency = { steps: [
      { waitDays: 0, variants: [{ text: c.agency_opener_template || DEFAULT_AGENCY_OPENER, on: true }, ...aPool.map((t) => ({ text: t, on: true }))] },
      ...fups.map((f) => ({ waitDays: clamp(num(f.afterDays, 2), 0.25, 30), variants: [{ text: f.text, on: true }] }))
    ] };
    return { business, agency };
  }
  /* The Editor's save: write the full editor state AND mirror it back into the legacy fields the
     engine already reads, so nothing about sending changes. */
  function legacyFromSequence(seq, c) {
    const bSteps = seq.business.steps, aSteps = seq.agency.steps;
    const b1 = bSteps[0] || { variants: [] };
    const openerTemplate = firstText(b1) || c.opener_template || DEFAULT_OPENER;
    const pool = onVariants(b1).map((v) => String(v.text).trim()).slice(0, 8);
    const followups = bSteps.slice(1).map((st) => ({ afterDays: st.waitDays, text: firstText(st) })).filter((f) => f.text);
    const fuVars = bSteps.slice(1).map((st) => onVariants(st).map((v) => String(v.text).trim()).slice(0, 8));
    const a1 = aSteps[0] || { variants: [] };
    const agencyTemplate = firstText(a1) || c.agency_opener_template || DEFAULT_AGENCY_OPENER;
    const agencyFollowups = aSteps.slice(1).map((st) => ({ afterDays: st.waitDays, text: firstText(st) })).filter((f) => f.text);
    return { opener_template: openerTemplate, opener_variants: pool.length >= 2 ? pool : [], followups, followup_variants: fuVars,
      agency_opener_template: agencyTemplate, agency_followups: agencyFollowups };
  }
  /* Variant stats for the Editor: the dm-task arms (step 0 = the first message) plus every follow-up
     you sent by hand from the Follow-ups page (manual_sends), merged per (step, variant). A reply is
     credited when the lead wrote back after that send. */
  function sequenceArms(clientId) {
    const arms = {};
    const add = (step, index, sent, replies) => { const k = step + ":" + index; arms[k] = arms[k] || { step, index, sent: 0, replies: 0 }; arms[k].sent += sent; arms[k].replies += replies; };
    for (const a of abStats(db, clientId)) add(a.step, a.index, a.sent, a.replies);
    for (const r of db.all("SELECT ms.step, ms.variant, ms.lead_id, ms.at FROM manual_sends ms WHERE ms.client_id = ? AND ms.at > ? ORDER BY ms.at DESC LIMIT 1000", clientId, now() - 90 * DAY)) {
      const replied = db.get("SELECT 1 AS x FROM messages WHERE lead_id = ? AND direction = 'in' AND ts * 1000 > ? LIMIT 1", r.lead_id, r.at) ? 1 : 0;
      add(r.step, r.variant, 1, replied);
    }
    return Object.values(arms).sort((x, y) => x.step - y.step || x.index - y.index);
  }
  router.get("/api/clients/:id/sequence", ({ params, query }) => {
    const c = db.get("SELECT * FROM clients WHERE id = ?", params.id);
    if (!c) throw new HttpError(404, "Campaign not found.");
    const includeArms = query.get("arms") !== "0";
    return { sequence: sequenceOf(c), ...(includeArms ? { arms: sequenceArms(+params.id) } : {}),
      approvedLeads: db.get("SELECT COUNT(*) AS n FROM leads WHERE client_id = ? AND review = 'approved'", params.id).n };
  });
  router.put("/api/clients/:id/sequence", ({ params, body, req }) => {
    const c = db.get("SELECT * FROM clients WHERE id = ?", params.id);
    if (!c) throw new HttpError(404, "Campaign not found.");
    const seq = readSequence(body.sequence);
    const legacy = legacyFromSequence(seq, c);
    db.run("UPDATE clients SET sequence = ?, opener_template = ?, opener_variants = ?, followups = ?, followup_variants = ?, agency_opener_template = ?, agency_followups = ? WHERE id = ?",
      JSON.stringify(seq), legacy.opener_template, JSON.stringify(legacy.opener_variants), JSON.stringify(legacy.followups), JSON.stringify(legacy.followup_variants),
      legacy.agency_opener_template, JSON.stringify(legacy.agency_followups), params.id);
    bus.publish({ t: "campaign", id: +params.id });
    ctx.inboundsync?.syncCampaign(+params.id).catch(() => {});   // same fire-and-forget copier every campaign edit uses
    wakeCampaign(params.id);
    return { sequence: seq, arms: sequenceArms(+params.id) };
  });
  /* The Lead Research preview: the template filled for one real approved lead + everything the
     writer had to work with. Read-only. */
  router.get("/api/clients/:id/preview", ({ params, query }) => leads.previewLead(+params.id, num(query.get("leadId")) || null));

  /* ---------- v6.7: the global event webhook (the Workspace "Save webhook" card) ----------
     v6 shipped the card with no route behind it, so saving toasted "Not found". Now the URL and
     the event list are stored for real, and a small forwarder posts matching bus events to it
     (three tries with backoff, then gives up quietly - exactly what the card always promised).
     The per-campaign webhook (notif_webhook) and the inbound webhook links are untouched. */
  router.get("/api/webhooks", () => ({ webhook: db.setting("event_webhook", {}) || {} }));
  router.put("/api/webhooks", ({ body }) => {
    const url = str((body || {}).url, 300).trim();
    if (url) {
      let u; try { u = new URL(url); } catch { throw new HttpError(400, "The webhook URL must be a full web address."); }
      if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, "The webhook must start with http or https.");
    }
    const events = (Array.isArray(body.events) ? body.events : []).map((x) => str(x, 40)).filter(Boolean).slice(0, 20);
    db.setSetting("event_webhook", { url, events });
    return { webhook: { url, events }, ok: true };
  });
  router.post("/api/webhooks/test", () => {
    const w = db.setting("event_webhook", {}) || {};
    if (!w.url) throw new HttpError(400, "Save a webhook URL first.");
    const payload = { event: "webhook.test", at: new Date().toISOString(), message: "This is a test event from Maison One. If you can read this, the webhook works." };
    return fetch(w.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) })
      .then((r) => ({ ok: r.ok, status: r.status }))
      .catch((e) => ({ ok: false, error: String(e.message || e) }));
  });
  /* the forwarder: bus event -> mapped event name -> POST, retried up to 3 times, never blocking */
  const EV_NAMES = { lead: "lead.created", task: "message.sent", reply: "reply.received", appointment: "appointment.booked", handoff: "handoff.created" };
  const sleep4s = () => new Promise((res) => { const t = setTimeout(res, 4000); t.unref?.(); });
  const postWebhook = async (url, payload, tries = 3) => {
    for (let i = 0; i < tries; i++) {
      try { await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) }); return; }
      catch { if (i < tries - 1) await sleep4s(); }   /* gave up quietly after the last try */
    }
  };
  if (bus && !webhookForwarderAttached) {
    webhookForwarderAttached = true;
    const forwarder = (e) => {
      try {
        const w = db.setting("event_webhook", {}) || {};
        if (!w.url) return;
        const name = EV_NAMES[e.t];
        if (!name) return;                                        // only the five events the card lists
        if (Array.isArray(w.events) && w.events.length && !w.events.includes(name)) return;
        postWebhook(w.url, { event: name, at: new Date().toISOString(), ...e });
      } catch { /* never let a webhook problem touch the bus */ }
    };
    bus.subscribe(forwarder);
  }

  /* ---------- v6.7: the two analytics reads only the demo mock answered ----------
     /api/analytics/insta            - the Analytics page's Overview cards
     /api/campaigns/:id/analytics    - the campaign page's Results tab
     Both return real numbers from tasks, leads and appointments; both keep their old fallbacks. */
  const analyticsFor = (clientId, days) => {
    const since = now() - days * DAY;
    const cw = clientId ? ` AND client_id = ${Number(clientId)}` : "";
    const started = db.get(`SELECT COUNT(*) AS n FROM tasks WHERE type = 'dm' AND status = 'done' AND done_at >= ? ${cw}`, since).n;
    const sent = db.get(`SELECT COUNT(*) AS n FROM tasks WHERE type IN ('dm','followup') AND status = 'done' AND result_code = 'sent' AND done_at >= ? ${cw}`, since).n;
    const replies = db.get(`SELECT COUNT(*) AS n FROM messages m JOIN leads l ON l.id = m.lead_id WHERE m.direction = 'in' AND m.ts * 1000 >= ? ${clientId ? " AND l.client_id = " + Number(clientId) : ""}`, since).n;
    const positive = db.get(`SELECT COUNT(*) AS n FROM leads WHERE stage IN ('interested','high_intent','booking_pending','booked') AND last_inbound_ts >= ? ${cw}`, since).n;
    const handoffs = db.get(`SELECT COUNT(*) AS n FROM leads WHERE needs_human = 1 AND merged_into IS NULL ${cw}`).n;
    const opps = db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN status = 'won' THEN value ELSE 0 END), 0) AS value FROM opportunities WHERE updated_at >= ? ${cw}`, since);
    /* per-day series, same shape the ROI engine keeps, plus the DM counters */
    const series = [];
    for (let i = days - 1; i >= 0; i--) {
      const dStart = now() - (i + 1) * DAY, dEnd = now() - i * DAY;
      series.push({
        d: dEnd,
        sent: db.get(`SELECT COUNT(*) AS n FROM tasks WHERE type IN ('dm','followup') AND status = 'done' AND result_code = 'sent' AND done_at >= ? AND done_at < ? ${cw}`, dStart, dEnd).n,
        replies: db.get(`SELECT COUNT(*) AS n FROM messages m JOIN leads l ON l.id = m.lead_id WHERE m.direction = 'in' AND m.ts * 1000 >= ? AND m.ts * 1000 < ? ${clientId ? " AND l.client_id = " + Number(clientId) : ""}`, dStart, dEnd).n,
        leads: db.get(`SELECT COUNT(*) AS n FROM leads WHERE found_at >= ? AND found_at < ? ${cw}`, dStart, dEnd).n,
        appointments: db.get(`SELECT COUNT(*) AS n FROM appointments WHERE created_at >= ? AND created_at < ? ${cw}`, dStart, dEnd).n,
        revenue: 0
      });
    }
    return { started, sent, replies, positive, handoffs, opps: opps.n, value: opps.value || 0, series };
  };
  router.get("/api/analytics/insta", ({ query }) => analyticsFor(num(query.get("clientId")) || undefined, clamp(num(query.get("days"), 7), 1, 90)));
  router.get("/api/campaigns/:id/analytics", ({ params, query }) => {
    if (!db.get("SELECT id FROM clients WHERE id = ?", params.id)) throw new HttpError(404, "Campaign not found.");
    return analyticsFor(+params.id, clamp(num(query.get("days"), 30), 1, 90));
  });
  /* the Analytics page's Reply quality tab: real numbers from the AI-drafted tasks that shipped */
  router.get("/api/reply-quality", ({ query }) => {
    const days = clamp(num(query.get("days"), 7), 1, 90), since = now() - days * DAY;
    const clientId = num(query.get("clientId")) || undefined;
    const cw = clientId ? " AND t.client_id = " + clientId : "";
    const rows = db.all(`SELECT t.id, t.status, t.result_code, t.text, t.ai_text, t.created_at, l.username FROM tasks t LEFT JOIN leads l ON l.id = t.lead_id
      WHERE t.ai_text != '' AND t.type IN ('dm','followup') AND t.created_at >= ? ${cw} ORDER BY t.id DESC LIMIT 500`, since);
    const shipped = rows.filter((r) => r.status === "done" && r.result_code === "sent");
    const rejected = rows.filter((r) => r.status === "failed" || r.status === "skipped");
    const avgLen = shipped.length ? Math.round(shipped.reduce((a, r) => a + String(r.text || r.ai_text).split(/\s+/).filter(Boolean).length, 0) / shipped.length) : 0;
    const reasonMap = {};
    for (const r of rejected) { const k = r.result_code || "unknown"; reasonMap[k] = (reasonMap[k] || 0) + 1; }
    return {
      sent: shipped.length, avgLen, perfect: shipped.length, rejected: rejected.length,
      reasons: Object.entries(reasonMap).map(([label, n]) => ({ label, n })),
      samples: rows.slice(0, 10).map((r) => ({ username: r.username || "?", verdict: r.status === "done" && r.result_code === "sent" ? "sent" : r.status === "failed" ? "rejected" : "rewritten", text: r.text || r.ai_text, why: r.result_code || "" })),
      note: "Maison-side numbers: every AI-drafted first message and follow-up the guard shipped. InstantDM's own reply quality lives on its Safety Log."
    };
  });

  /* ---------- settings ---------- */
  const importKey = () => { let k = db.setting("import_key", ""); if (!k) { k = "imp_" + uid(24); db.setSetting("import_key", k); } return k; };
  router.get("/api/settings", () => ({ followCap: db.setting("follow_cap", 3), skipList: db.setting("skip_list", []), exclusiveClaims: db.setting("exclusive_claims", true), importKey: importKey(),
    selectors: db.setting("selectors", {}), blockPhrases: db.setting("block_phrases", []), capturePatterns: db.setting("capture_patterns", []), defaultWindow: { start: 9, end: 20, tz: cfg.defaultTz, ...db.setting("default_window", {}) },
    ai: { chosen: db.setting("ai_provider", "") || cfg.aiProvider || "", active: haiku.status().provider, providers: haiku.providers(), status: haiku.status() },
    haiku: haiku.status(), jobErrors: jobs.errors.slice(0, 5),
    /* v5.1: global feature controls that had no dashboard path before */
    minExtVersion: db.setting("min_ext_version", ""), tokenPrice: { input: 0.8, output: 4.0, readMul: 0.1, writeMul: 1.25, ...db.setting("token_price", {}) } }));
  router.post("/api/settings/import-key", () => { db.setSetting("import_key", "imp_" + uid(24)); return { importKey: importKey() }; });
  router.put("/api/settings", ({ body }) => {
    if (body.skipList !== undefined) {
      const list = [...new Set((Array.isArray(body.skipList) ? body.skipList : String(body.skipList).split(/[\s,;]+/)).map((x) => lc(x).replace(/^@/, "")).filter(Boolean))];
      const bad = list.find((x) => !/^[a-z0-9._]{1,30}$/.test(x)); if (bad) throw new HttpError(400, `"${bad}" is not a valid username.`);
      db.setSetting("skip_list", list.slice(0, 2000));
    }
    if (body.exclusiveClaims !== undefined) db.setSetting("exclusive_claims", !!body.exclusiveClaims);
    if (body.followCap !== undefined) db.setSetting("follow_cap", clamp(Math.round(num(body.followCap, 3)), 0, 8));
    if (body.selectors !== undefined) {
      const o = {}; for (const [k, v] of Object.entries(body.selectors || {})) if (/^[A-Za-z]{2,30}$/.test(k) && typeof v === "string" && v.length <= 200) o[k] = v;
      db.setSetting("selectors", o);
    }
    if (body.defaultWindow !== undefined) {
      const w = body.defaultWindow || {}, start = clamp(Math.round(num(w.start, 9)), 0, 23), end = clamp(Math.round(num(w.end, 20)), 1, 24);
      if (end <= start) throw new HttpError(400, "The window must end after it starts.");
      if (w.tz && !validTz(w.tz)) throw new HttpError(400, "That time zone is not recognised.");
      db.setSetting("default_window", { start, end, ...(w.tz ? { tz: w.tz } : {}) });
    }
    if (body.blockPhrases !== undefined) db.setSetting("block_phrases", (Array.isArray(body.blockPhrases) ? body.blockPhrases : []).map((x) => str(x, 120)).filter(Boolean).slice(0, 30));
    // v3.11.2: extra URL patterns the extension's capture hook should also watch (capture_patterns).
    // When Instagram renames a DM endpoint, this adds it back from the dashboard - no republish.
    if (body.capturePatterns !== undefined) db.setSetting("capture_patterns", (Array.isArray(body.capturePatterns) ? body.capturePatterns : []).map((x) => String(x || "").slice(0, 200)).filter(Boolean).slice(0, 30));
    if (body.aiProvider !== undefined) haiku.setProvider(body.aiProvider);            // "haiku" | "gemini" | "" = automatic
    if (body.geminiKey !== undefined && body.geminiKey !== "••••••••") haiku.setGeminiKey(body.geminiKey);   // the dashboard never echoes the key back
    /* v5.1: global feature controls, editable from the new Feature controls page */
    if (body.minExtVersion !== undefined) {
      const v = String(body.minExtVersion || "").trim();
      if (v && !/^\d+\.\d+\.\d+$/.test(v)) throw new HttpError(400, "Use a version like 7.1.0 (numbers and dots only), or empty to stop enforcing.");
      db.setSetting("min_ext_version", v);
    }
    if (body.tokenPrice !== undefined && typeof body.tokenPrice === "object" && !Array.isArray(body.tokenPrice)) {
      const p = body.tokenPrice;
      db.setSetting("token_price", { input: Math.max(0, num(p.input, 0.8)), output: Math.max(0, num(p.output, 4.0)), readMul: Math.max(0, num(p.readMul, 0.1)), writeMul: Math.max(0, num(p.writeMul, 1.25)) });
    }
    bus.bumpAll(db.all("SELECT id FROM accounts").map((a) => a.id));
    return { ok: true };
  });
  /* Ping a provider with a one-word question, so Settings can prove the key works before you rely on it. */
  router.post("/api/settings/ai/test", async ({ body }) => {
    const p = ["haiku", "gemini"].includes(body.provider) ? body.provider : haiku.active();
    if (p === "gemini" && !haiku.providers().gemini) throw new HttpError(400, "Add a Gemini API key first (Settings, or the GEMINI_API_KEY environment variable).");
    if (p === "haiku" && !haiku.providers().haiku) throw new HttpError(400, "Set the ANTHROPIC_API_KEY environment variable first.");
    return await haiku.testProvider(p);
  });

  /* ---------- v6.3 feature round: every NEW endpoint lives in one additive module ----------
     Tags, exports, reporting SQL, goals, saved replies, keyword alerts, away mode, the queue
     preview, hygiene, notification history and the weekly digest. No existing route moved. */
  require("./features").registerFeatures(router, ctx);
  return { importKey, calToken };
}
module.exports = { registerApi };
