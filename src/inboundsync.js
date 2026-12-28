/* THE COPIER (v6.5) - Maison campaigns copied into InstantDM automatically.
 *
 * What it does: whenever a campaign is created or edited in Maison (or you press "Sync now"), the
 * campaign's matching settings are copied into the InstantDM business (InstantDM's "campaign") that
 * this campaign's senders are linked to. One row per (Maison campaign, InstantDM business) in the
 * inbound_campaign_map table remembers the exact payload last written, so:
 *
 *   - the SAME InstantDM business is updated every time (never a duplicate), for every sender of the
 *     campaign that is linked to it;
 *   - InstantDM's keys and secrets are never written: the copier only ever PATCHes the settings the
 *     AI reads (name, timezone, offer, tone, ideal customer, business summary, booking link, facts,
 *     quiet hours). The InstantDM API key, the Instagram account id, the webhook secrets and the
 *     platform connection are never in a copier payload;
 *   - a filled setting is never replaced with a blank one: empty Maison fields are simply not sent;
 *   - a field someone edited on the InstantDM side (pinned FAQ answers land in the same facts file)
 *     is LEFT ALONE and reported, unless you press "Copy over InstantDM's version" (force);
 *   - senders are linked through the existing bulk-connect links (accounts.instantdm_client_id).
 *     A campaign whose senders are not linked, or two Maison campaigns that would share one
 *     InstantDM business, are never guessed at: they are reported and skipped.
 *
 * RULE 1: nothing under inbound/ is touched. The writes go through InstantDM's own admin API
 * (PATCH /api/clients/:id/settings and /controls) exactly like its dashboard does.
 */
const { now, str, j } = require("./util");
const { campaignTypeOf } = require("./instantdm");

/* What the copier never touches, in plain words for the report. */
const NOT_COPIED = [
  "InstantDM API key and Instagram account ID - they are the connection; edit them on the InstantDM Campaigns page if you ever need to.",
  "Webhook links and secrets - they belong to the connection.",
  "Pause/active status - Maison's pause stops outreach; InstantDM's Pause sending button stops its AI. One never switches the other.",
  "Opener and follow-up texts - InstantDM's AI writes its own messages; Maison's scripts stay in Maison.",
  "Excluded words - those decide which leads Maison imports; InstantDM does not use them.",
];
/* What Maison has no source for, so you type it once on the InstantDM pages (per business). */
const FILL_IN_YOURSELF = [
  "Not-a-fit list (who should get a polite no)",
  "What to find out before booking (the questions the AI asks)",
  "Claims the AI must never make",
  "Away hours + the away message (late-night auto-ack)",
  "Safe Lock numbers (max per hour / per day / per lead per day)",
  "Objection playbook entries",
  "Saved replies",
  "Pinned FAQ answers (the FAQ trainer builds these from real chats)",
  "The default AI mode and the comment-to-DM rules (score bar, caps, gap)",
];

function createInboundsync(ctx) {
  const { db, bus } = ctx;
  const bridge = () => ctx.instantdm;
  const log = (...a) => console.log("[copier]", ...a);
  const hostUp = () => bridge()?.state?.state === "on";

  /* ---------- the vendored admin API (internal, same as the dashboard's own buttons) ---------- */
  async function dmApi(method, path, body) {
    const b = bridge();
    const r = await fetch(`http://127.0.0.1:${b.internalPort()}${path}`, {
      method,
      headers: { authorization: `Bearer ${b.adminToken()}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let out; try { out = JSON.parse(text); } catch { out = {}; }
    if (!r.ok) throw new Error((out && (out.message || out.error)) || `InstantDM answered ${r.status}`);
    return out;
  }

  /* ---------- mapping rows ---------- */
  const mapRow = (campaignId, clientId) =>
    db.get(`SELECT * FROM inbound_campaign_map WHERE campaign_id = ? AND inbound_client_id = ?`, campaignId, clientId);
  const setMap = (campaignId, clientId, fields) => {
    const cur = mapRow(campaignId, clientId);
    if (cur) db.run(`UPDATE inbound_campaign_map SET status = ?, note = ?, last_payload = ?, last_sync_at = ? WHERE campaign_id = ? AND inbound_client_id = ?`,
      fields.status ?? cur.status, fields.note ?? cur.note, fields.last_payload ?? cur.last_payload, fields.last_sync_at ?? cur.last_sync_at, campaignId, clientId);
    else db.run(`INSERT INTO inbound_campaign_map(campaign_id, inbound_client_id, status, note, last_payload, last_sync_at, created_at) VALUES(?,?,?,?,?,?,?)`,
      campaignId, clientId, fields.status || "synced", fields.note || "", fields.last_payload || "{}", fields.last_sync_at || null, now());
  };
  const mapAll = () => db.all(`SELECT * FROM inbound_campaign_map`);

  /* ---------- what a Maison campaign wants on the InstantDM side ---------- */
  function wantedPayload(c) {
    const offer = str(c.offer, 2000).trim();
    const target = str(c.target, 2000).trim();
    /* v6.7: the inbound wizard's own plain-words fields win when they are filled - a campaign
       with a real "what the business does" and service area should not be overridden by a guess. */
    const summary = str(c.biz_summary, 1500).trim() ||
      [offer ? `What we offer: ${offer}` : "", target ? `Who it is for: ${target}` : ""].filter(Boolean).join(". ");
    let facts = "";
    try {
      facts = str(ctx.brain?.kbBlock?.(c.id) || "", 190_000).trim();
      /* kbBlock's empty placeholder is a prompt instruction, not knowledge - never copy it over. */
      if (facts.startsWith("(none provided yet")) facts = "";
    } catch { /* no onboarding data yet */ }
    /* the wizard's price range and service area travel with the facts, so the AI can quote them */
    const extras = [
      str(c.price_range, 300).trim() ? `Prices: ${str(c.price_range, 300).trim()}` : "",
      str(c.service_area, 300).trim() ? `Service area: ${str(c.service_area, 300).trim()}` : "",
      str(c.opening_hours, 300).trim() ? `Opening hours: ${str(c.opening_hours, 300).trim()}` : ""
    ].filter(Boolean).join("\n");
    if (extras && !facts.includes(extras)) facts = facts ? extras + "\n\n" + facts : extras;
    const qh = j(c.reply_quiet_hours, {});
    return {
      name: str(c.name, 120).trim(),
      timezone: str(c.tz, 60).trim() || "America/Toronto",
      settings: {
        tone: str(c.tone, 1000).trim(),
        offer,
        idealCustomer: [target, str(c.service_area, 300).trim() ? `serves ${str(c.service_area, 300).trim()}` : ""].filter(Boolean).join(" - "),
        businessSummary: summary,
        bookingLink: str(c.booking_link, 500).trim() || undefined,   // undefined = not sent = untouched
      },
      knowledge: facts,
      quietHoursStart: qh && qh.enabled ? Number(qh.start) : null,
      quietHoursEnd: qh && qh.enabled ? (Number(qh.end) % 24) : null,
    };
  }
  const norm = (v) => (v == null ? "" : String(v).trim());
  /* per-field comparison of the vendored current value against our last snapshot */
  function drift(full, snap, wanted, force) {
    const sent = { settings: {} };
    const skipped = [];
    const push = (key, current, want, isSettings) => {
      if (!norm(want) && key !== "bookingLink") { skipped.push(`${key}: Maison is empty - InstantDM's value kept`); return; }
      if (!force && snap[key] !== undefined && norm(current) !== norm(snap[key])) {
        skipped.push(`${key}: edited on the InstantDM side - left alone (use "Copy over" to force)`);
        return;
      }
      if (norm(current) === norm(want) && snap[key] !== undefined) { sent._same = sent._same || []; sent._same.push(key); return; }   // already right
      if (isSettings) sent.settings[key] = want;
      else sent[key] = want;
    };
    push("name", full.name, wanted.name, false);
    push("timezone", full.timezone, wanted.timezone, false);
    push("tone", full.settings?.tone, wanted.settings.tone, true);
    push("offer", full.settings?.offer, wanted.settings.offer, true);
    push("idealCustomer", full.settings?.idealCustomer, wanted.settings.idealCustomer, true);
    push("businessSummary", full.settings?.businessSummary, wanted.settings.businessSummary, true);
    if (wanted.settings.bookingLink !== undefined) {
      if (!force && snap.bookingLink !== undefined && norm(full.settings?.bookingLink) !== norm(snap.bookingLink)) skipped.push("bookingLink: edited on the InstantDM side - left alone");
      else if (norm(full.settings?.bookingLink) !== norm(wanted.settings.bookingLink)) sent.settings.bookingLink = wanted.settings.bookingLink;
    } else if (norm(full.settings?.bookingLink) && !snap.bookingLink) {
      skipped.push("bookingLink: Maison has none - InstantDM's value kept");
    }
    if (wanted.knowledge) {
      /* v6.7.1: a FRESH link to a business that already has a facts file (pasted long ago, before
         any snapshot) must not REPLACE it - anything already pasted into InstantDM keeps working.
         Maison's facts go on TOP of what is already there; the merged text becomes the snapshot, so
         the next sync only writes again when Maison's own facts actually change. Once a snapshot
         exists the old v6.5 rules apply unchanged: a hand-edit on the InstantDM side is left alone
         and reported (force copies over), and a Maison with no facts never blanks the file. */
      if (!force && snap.knowledge === undefined && norm(full.knowledge) && norm(full.knowledge) !== norm(wanted.knowledge)) {
        sent.knowledge = wanted.knowledge + "\n\n" + full.knowledge;
        sent._mergedFacts = true;
      }
      else if (!force && snap.knowledge !== undefined && norm(full.knowledge) !== norm(snap.knowledge)) skipped.push("facts file: edited on the InstantDM side (pinned FAQ answers land there too) - left alone");
      else if (norm(full.knowledge) !== norm(sent.knowledge || wanted.knowledge)) sent.knowledge = wanted.knowledge;
    } else if (norm(full.knowledge) && !snap.knowledge) {
      skipped.push("facts file: Maison has no knowledge for this campaign yet - InstantDM's value kept");
    }
    return { sent, skipped };
  }

  /* ---------- which InstantDM businesses does a campaign copy into? ----------
     v6.7.1: a campaign can also be linked to a business BY HAND (the wizard's Connect step or the
     campaign Settings tab) - the inbound_campaign_map row IS the link, so it works even when the
     campaign has no senders yet. Sender links and hand links add up; stale rows (a campaign that
     was deleted, a hand link you removed) never come back. */
  function businessesFor(campaignId) {
    const accs = db.all(`SELECT id, label, ig_username, instantdm_client_id FROM accounts WHERE kind = 'sender' AND client_id = ? AND state != 'killed' ORDER BY id`, campaignId);
    const linked = accs.filter((a) => str(a.instantdm_client_id, 60));
    const unlinked = accs.filter((a) => !str(a.instantdm_client_id, 60));
    const ids = [...new Set(linked.map((a) => a.instantdm_client_id))];
    for (const m of db.all(`SELECT inbound_client_id, status FROM inbound_campaign_map WHERE campaign_id = ?`, campaignId))
      if (!LINK_GONE.includes(m.status) && !ids.includes(m.inbound_client_id)) ids.push(m.inbound_client_id);
    return { senders: accs, linked, unlinked, businessIds: ids };
  }
  /* map statuses that mean "this hand link (or campaign) is gone - never copy into it again" */
  const LINK_GONE = ["maison_deleted", "removed"];

  /* ---------- the sync itself ---------- */
  const inflight = new Map();
  async function syncCampaign(campaignId, opts = {}) {
    campaignId = Number(campaignId);
    if (!campaignId) throw new Error("Say which campaign to sync.");
    if (inflight.has(campaignId)) return inflight.get(campaignId);
    const p = (async () => {
      const c = db.get("SELECT * FROM clients WHERE id = ?", campaignId);
      if (!c) { markDeleted(campaignId); return { ok: true, note: "campaign deleted" }; }
      if (!hostUp()) return { ok: false, note: "InstantDM is not running - nothing was copied. Press Sync when it is back." };
      const { senders, unlinked, businessIds } = businessesFor(campaignId);
      /* v6.7.1: a hand-linked campaign syncs even with zero senders (an inbound campaign may have none) */
      if (!senders.length && !businessIds.length) return { ok: false, unmatched: true, note: "No sender accounts and no linked InstantDM business on this campaign yet - connect one on the campaign's Settings tab (or add a sender, then run the bulk-connect sheet)." };
      if (!businessIds.length) return { ok: false, unmatched: true, note: `None of this campaign's ${senders.length} sender${senders.length === 1 ? "" : "s"} is linked to an InstantDM campaign yet - run the bulk-connect sheet (Senders > Account tools) or link a business on the campaign's Settings tab, then Sync again.` };

      /* conflict guard: one InstantDM business may carry only ONE Maison campaign's brain
         (v6.7.1: a hand link that has not copied yet counts too - "pending" is still a claim) */
      const conflicts = [];
      for (const bid of businessIds) {
        const others = mapAll().filter((m) => m.inbound_client_id === bid && m.campaign_id !== campaignId && ["synced", "conflict", "pending"].includes(m.status));
        if (others.length) conflicts.push(bid);
      }
      const results = [];
      for (const bid of businessIds) {
        const valid = await bridge().resolveClientId(bid);
        if (!valid) { setMap(campaignId, bid, { status: "error", note: "The linked InstantDM campaign no longer exists - re-run the bulk-connect sheet.", last_sync_at: now() }); results.push({ bid, status: "error", skipped: [] }); continue; }
        if (conflicts.includes(bid)) {
          const other = db.get("SELECT name FROM clients WHERE id = ?", mapAll().find((m) => m.inbound_client_id === bid && m.campaign_id !== campaignId)?.campaign_id);
          setMap(campaignId, bid, { status: "conflict", note: `Two Maison campaigns would share this InstantDM campaign (the other is "${other?.name || "?"}") - nothing was written. Give each campaign its own sender.`, last_sync_at: now() });
          results.push({ bid, status: "conflict", skipped: [] });
          continue;
        }
        try {
          const full = await dmApi("GET", `/api/clients/${bid}/settings`);
          const wanted = wantedPayload(c);
          const row = mapRow(campaignId, bid);
          const snap = j(row?.last_payload, {});
          const { sent, skipped } = drift(full, snap, wanted, !!opts.force);
          const quiet = [];
          if (wanted.quietHoursStart != null && wanted.quietHoursStart !== wanted.quietHoursEnd) {
            if (snap.quietHoursStart !== undefined && !opts.force && (full.quietHoursStart !== snap.quietHoursStart || full.quietHoursEnd !== snap.quietHoursEnd)) {
              skipped.push("quiet hours: edited on the InstantDM side - left alone");
            } else if (full.quietHoursStart !== wanted.quietHoursStart || full.quietHoursEnd !== wanted.quietHoursEnd) {
              await dmApi("PATCH", `/api/clients/${bid}/controls`, { quietHoursStart: wanted.quietHoursStart, quietHoursEnd: wanted.quietHoursEnd });
              quiet.push("quiet hours copied");
            }
          } else if (wanted.quietHoursStart == null && (full.quietHoursStart != null || full.quietHoursEnd != null) && snap.quietHoursStart !== null && snap.quietHoursStart !== undefined && !opts.force) {
            skipped.push("quiet hours: Maison has none - InstantDM's kept");
          }
          const settingsKeys = Object.keys(sent.settings || {});
          if (settingsKeys.length || sent.name || sent.timezone || sent.knowledge !== undefined) {
            const payload = {};
            if (sent.name) payload.name = sent.name;
            if (sent.timezone) payload.timezone = sent.timezone;
            if (settingsKeys.length) payload.settings = sent.settings;
            if (sent.knowledge !== undefined) payload.knowledge = sent.knowledge;
            await dmApi("PATCH", `/api/clients/${bid}/settings`, payload);
          }
          /* new snapshot = what we believe the InstantDM side now holds for the fields we manage */
          const nextSnap = { ...snap };
          for (const k of ["name", "timezone", "knowledge"]) if (sent[k] !== undefined) nextSnap[k] = sent[k];
          for (const k of settingsKeys) nextSnap[k] = sent.settings[k];
          if (sent.settings.bookingLink !== undefined) nextSnap.bookingLink = sent.settings.bookingLink;
          if (wanted.quietHoursStart == null) nextSnap.quietHoursStart = null;
          else if (quiet.length) { nextSnap.quietHoursStart = wanted.quietHoursStart; nextSnap.quietHoursEnd = wanted.quietHoursEnd; }
          const mergedNote = sent._mergedFacts ? "Maison's facts were added on top of the facts file that was already there - nothing was replaced; " : "";
          const note = skipped.length ? mergedNote + skipped.join("; ") : (mergedNote || "") + "copied";
          setMap(campaignId, bid, { status: "synced", note: (quiet.length ? quiet.join(", ") + (skipped.length ? "; " : "") : "") + mergedNote + (skipped.length ? skipped.join("; ") : "all matching settings copied"), last_payload: JSON.stringify(nextSnap), last_sync_at: now() });
          results.push({ bid, status: "synced", skipped, quiet });
          if (opts.log !== false) log(`synced campaign ${campaignId} -> business ${bid} (${settingsKeys.length + (sent.name ? 1 : 0) + (sent.knowledge !== undefined ? 1 : 0)} field(s) written)`);
        } catch (e) {
          setMap(campaignId, bid, { status: "error", note: e.message, last_sync_at: now() });
          results.push({ bid, status: "error", skipped: [e.message] });
        }
      }
      const ok = results.every((r) => r.status === "synced");
      if (unlinked.length && businessIds.length) results.push({ status: "warn", note: `${unlinked.length} sender${unlinked.length === 1 ? " is" : "s are"} not linked to an InstantDM campaign: ${unlinked.map((u) => u.label).join(", ")}. Run the bulk-connect sheet (Senders > Account tools).` });
      else if (unlinked.length && !businessIds.length) results.push({ status: "warn", note: `${unlinked.length} sender${unlinked.length === 1 ? " is" : "s are"} not linked to an InstantDM campaign: ${unlinked.map((u) => u.label).join(", ")}.` });
      bus?.publish?.({ t: "campaign", id: campaignId });
      return { ok, results };
    })().finally(() => inflight.delete(campaignId));
    inflight.set(campaignId, p);
    return p;
  }

  function markDeleted(campaignId) {
    for (const m of db.all(`SELECT * FROM inbound_campaign_map WHERE campaign_id = ?`, campaignId))
      setMap(campaignId, m.inbound_client_id, { status: "maison_deleted", note: "The Maison campaign was deleted. Its InstantDM campaign and data were left untouched.", last_sync_at: now() });
  }

  /** Copy every campaign (the boot-time backfill and the "Sync now" button). */
  async function syncAll(opts = {}) {
    if (!hostUp()) return { ok: false, note: "InstantDM is not running - nothing was copied." };
    const rows = db.all("SELECT id FROM clients ORDER BY id");
    let synced = 0, failed = 0;
    for (const r of rows) {
      try { const out = await syncCampaign(r.id, opts); (out && out.ok) ? synced++ : failed++; }
      catch { failed++; }
    }
    return { ok: failed === 0, synced, failed, total: rows.length };
  }

  /* ---------- the report the Campaigns page shows ---------- */
  async function report() {
    const up = hostUp();
    const b = bridge();
    const out = { ok: up, state: b?.state?.state || "off", campaigns: [], fillInYourself: FILL_IN_YOURSELF, notCopied: NOT_COPIED, unmappedBusinesses: [] };
    let businesses = [];
    if (up) { try { businesses = await b.q(`SELECT id, name FROM clients ORDER BY name`); } catch { businesses = []; } }
    const maps = mapAll();
    for (const c of db.all("SELECT * FROM clients ORDER BY name")) {
      const { senders, unlinked, businessIds } = businessesFor(c.id);
      const rows = [];
      for (const bid of businessIds) {
        const m = maps.find((x) => x.campaign_id === c.id && x.inbound_client_id === bid);
        const name = (businesses.find((x) => x.id === bid) || {}).name || "";
        /* v6.7.1: say HOW the business is linked, so a hand link is never mistaken for a sender link */
        const viaSender = senders.some((s) => s.instantdm_client_id === bid);
        rows.push({ id: bid, name, status: m?.status || "pending", note: m?.note || "not copied yet - press Sync", lastSyncAt: m?.last_sync_at || null, source: viaSender ? "sender" : "hand" });
      }
      let status = "pending";
      if (!up) status = "off";
      else if (!rows.length) status = "unmatched";
      else if (rows.some((r) => r.status === "conflict")) status = "conflict";
      else if (rows.some((r) => r.status === "error")) status = "error";
      else if (rows.every((r) => r.status === "synced")) status = "synced";
      const warnings = [];
      if (unlinked.length) warnings.push(`${unlinked.length} sender${unlinked.length === 1 ? " is" : "s are"} not linked to an InstantDM campaign: ${unlinked.map((u) => u.label).join(", ")}. Run the bulk-connect sheet (Senders > Account tools).`);
      out.campaigns.push({
        id: c.id, name: c.name, type: campaignTypeOf(c),
        status, businesses: rows,
        senders: senders.map((s) => ({ id: s.id, label: s.label, linked: !!str(s.instantdm_client_id, 60) })),
        warnings,
      });
    }
    const mappedBusinesses = new Set(maps.filter((m) => !LINK_GONE.includes(m.status)).map((m) => m.inbound_client_id));
    out.unmappedBusinesses = businesses.filter((x) => !mappedBusinesses.has(x.id)).map((x) => ({ id: x.id, name: x.name }))
      .map((x) => ({ ...x, note: "No Maison campaign copies into this InstantDM campaign. Its own settings (and any webhook link you already pasted) are untouched." }));
    return out;
  }

  return { syncCampaign, syncAll, report, markDeleted };
}
module.exports = { createInboundsync, NOT_COPIED, FILL_IN_YOURSELF };
