/* Maison One v6.5 — the native InstantDM pages (views part 12). THE WINDOW IS GONE: no iframe, no
   website inside a website, no second scrollbar, no top tab strip. Every InstantDM page is a REAL
   Maison One page - same font, colours, buttons, tables, spacing, forms and light/dark mode as
   the rest of Maison One (it uses the very same CSS classes) - and it reads and writes through
   InstantDM's EXISTING API (/inbound/api/*, reverse-proxied with the admin token injected).
   The vendored engine, its webhooks, their secrets and the send format are untouched (RULE 1).

   Pages (left menu, InstantDM dropdown): Follow-ups, Inbox, Pipeline, Campaigns, Comments,
   Analytics, AI Studio, Ask AI, Settings, Safety Log, Health.

   Same rules as the rest of the UI: no framework, no innerHTML, untrusted text goes through
   textContent only. */
(() => {
"use strict";

const MS = () => window.MS;
let M = null;

/* ---------------------------------------------------------------- shared InstantDM state */
const dmS = { clients: [], clientId: "", modes: [], status: null, statusAt: 0 };

/* fetch through the proxy: the session cookie rides along, the proxy adds the admin token */
async function dmFetch(method, path, body) {
  const r = await fetch("/inbound/api" + path, {
    method,
    headers: method === "GET" ? {} : { "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  if (r.status === 401) throw new Error("Please sign in again.");
  if (r.status === 502) throw new Error("The InstantDM host is not running.");
  let j = null;
  try { j = await r.json(); } catch { j = null; }
  if (!r.ok) {
    let msg = (j && (j.message || j.error)) || `InstantDM answered ${r.status}`;
    if (j && Array.isArray(j.issues) && j.issues.length) msg = "Some fields are missing or out of range: " + j.issues.map((x) => (x.path || []).join(".")).join(", ");
    throw new Error(msg);
  }
  return j;
}
const dmGet = (p) => dmFetch("GET", p);
const dmPost = (p, b) => dmFetch("POST", p, b ?? {});
const dmPatch = (p, b) => dmFetch("PATCH", p, b ?? {});

/* the status of the InstantDM host, cached for 20s (Maison's own API) */
async function dmStatus(force) {
  if (!force && dmS.status && Date.now() - dmS.statusAt < 20_000) return dmS.status;
  const st = await MS().api("GET", "/api/inbound/status");
  dmS.status = st; dmS.statusAt = Date.now();
  return st;
}

/* labels ---------------------------------------------------------------
   v6.7: the inbound lead stages read the way you asked: New, Qualifying, Hot, Booked, Needs me.
   The engine's own states map onto them: objection is still qualifying, and qualified + scheduling
   (picking a time) both read as Hot. Closed leads (lost / not a fit / do not contact) keep their
   own honest labels so nothing is hidden. */
const STATE_LABELS = { new: "New", qualifying: "Qualifying", objection: "Qualifying", qualified: "Hot", scheduling: "Hot", booked: "Booked", lost: "Lost", disqualified: "Not a fit", needs_human: "Needs me", do_not_contact: "Do not contact" };
/* which of the five stages each engine state belongs to (for the board and the counters) */
const STATE_STAGE = { new: "new", qualifying: "qualifying", objection: "qualifying", qualified: "hot", scheduling: "hot", booked: "booked", needs_human: "needs_me", lost: "closed", disqualified: "closed", do_not_contact: "closed" };
const CALLS = ["no_booking_link_sent", "booking_link_sent", "call_booked", "call_rescheduled", "call_canceled", "call_completed", "call_no_show"];
const CALL_LABELS = { no_booking_link_sent: "No booking link sent yet", booking_link_sent: "Booking link sent", call_booked: "Call booked", call_rescheduled: "Call rescheduled", call_canceled: "Call cancelled", call_completed: "Call completed", call_no_show: "Missed the call (no-show)" };
const GOAL_LABELS = { qualify_fit: "find out whether they fit", clarify_objection: "clear up their hesitation", confirm_preferred_slot: "agree on a day and time", get_booking_completed: "get the booking finished", recover_no_show: "rebook after a missed call", rebook_canceled: "rebook after a cancellation" };
const MODE_FALLBACK = { qualify_and_book: "Qualify and book", soft_nurture: "Soft nurture", direct_closer: "Direct closer", noshow_recovery: "No-show recovery", paused_human: "Paused (human handling)" };
const NEED_TAGS = { needs_human: ["Handoff to you", "bad"], flagged_comment: ["Flagged comment", "bad"], held_comment: ["Held for review", "warn"], no_show: ["Missed their call", "warn"], cancelled_call: ["Call cancelled", "warn"] };
const MILESTONE_ICONS = { booking_link_sent: "➜", comment_dm_sent: "❑", human_takeover: "✋", ai_resumed: "▶", opt_out: "⛔", window_blocked: "⏰", next_followup: "⏱", returning_lead: "↩", away_ack_sent: "🌙", handoff_draft: "💡", safelock_blocked: "⛨", duplicate_suppressed: "⧗", quiet_hours_deferred: "🌙" };
const dmMoney = (cents) => "$" + ((Number(cents) || 0) / 100).toFixed(2);
const whenIso = (iso) => (iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "not yet");
const dayIso = (iso) => (iso ? new Date(iso).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) : "");
const pretty = (s) => (s ? String(s).replace(/_/g, " ") : "");
const modeLabel = (id) => { const m = dmS.modes.find((x) => x.id === id); return m ? m.label : (MODE_FALLBACK[id] || pretty(id) || "Campaign default"); };

/* the "who started it" labels: asked from Maison (it reads the conversation's own markers) */
const WHO_CLS = { ours_ai: "accent", ours_human: "warn", theirs: "info" };
function whoBadges(who, id) {
  const w = who && who[id];
  if (!w) return null;
  return M.badge(w.kind === "theirs" ? "They contacted us" : "We started this chat", WHO_CLS[w.kind] || "", true);
}

/* the InstantDM-is-off banner: a REAL Maison card, never a dead page */
function offCard(st, retry) {
  const { h } = M;
  return h("div", { class: "dm-banner err", role: "status" },
    M.ico("alert"),
    h("div", { class: "grow" },
      h("b", { text: st && st.state === "off" ? "InstantDM is switched off." : "InstantDM is not running right now. Maison One itself keeps working." }),
      h("p", { class: "dm-empty-hint", text: st && (st.reason || st.lastError) ? `${st.reason || ""}${st.reason && st.lastError ? " · " : ""}${st.lastError || ""}` :
        "No connection to InstantDM's own database. Everything else on this server is unaffected." }),
      st && st.state === "error" && !st.inboundDatabaseConfigured ? h("p", { class: "dm-empty-hint", text: "Set INBOUND_DATABASE_URL on Railway to InstantDM's own PostgreSQL database (never the Maison one), then redeploy." }) : null,
      retry ? h("p", { style: "margin-top:8px" }, (() => { const b = h("button", { class: "btn sm", type: "button", text: "Check again" }); b.onclick = retry; return b; })()) : null));
}

/* the campaign (business) selector + pause button, shared by every page that scopes to one business */
async function loadClients(force) {
  if (force || !dmS.clients.length) {
    dmS.clients = await dmGet("/clients");
    if (!dmS.modes.length) dmS.modes = await dmGet("/modes").catch(() => []);
  }
  if (!dmS.clients.length) return [];
  const ids = dmS.clients.map((c) => c.id);
  let stored = "";
  try { stored = localStorage.getItem("dm_client") || ""; } catch { /* private mode */ }
  dmS.clientId = stored && ids.includes(stored) ? stored : (ids.includes(dmS.clientId) ? dmS.clientId : ids[0]);
  return dmS.clients;
}
function saveClient() { try { localStorage.setItem("dm_client", dmS.clientId); } catch { /* private mode */ } }
function clientBar(onPick) {
  const { h } = M;
  const wrap = h("div", { class: "card", style: "display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px" });
  const sel = h("select", { "aria-label": "Which InstantDM campaign the page is about", style: "max-width:280px" },
    dmS.clients.map((c) => h("option", { value: c.id, text: c.name, selected: c.id === dmS.clientId ? true : null })));
  sel.onchange = () => { dmS.clientId = sel.value; saveClient(); onPick(); };
  const cur = dmS.clients.find((c) => c.id === dmS.clientId) || null;
  const holdBtn = h("button", { class: "btn sm " + (cur && cur.sendHold ? "" : "ghost"), type: "button", text: cur && cur.sendHold ? "Resume sending" : "Pause sending" });
  holdBtn.onclick = M.guard(holdBtn, async () => {
    const to = !(cur && cur.sendHold);
    await dmPost(`/clients/${dmS.clientId}/send-hold`, { on: to });
    await loadClients(true);
    M.toast(to ? "Sending paused. The AI keeps reading and planning, but nothing goes out." : "Sending resumed. Stale queued replies were thrown out; fresh ones flow again.", "good");
    onPick();
  });
  wrap.append(h("span", { class: "tag", text: "Campaign" }), sel,
    cur && cur.sendHold ? M.badge("Paused - nothing goes out", "bad", true) : M.badge("Sending", "good", true),
    holdBtn,
    h("span", { class: "dm-empty-hint", text: "Everything on this page is about the campaign picked here." }));
  return wrap;
}

/* ---------------------------------------------------------------- conversation pieces (shared by Inbox + Pipeline) */
function tagsEditor(convId, tags, refresh) {
  const { h } = M;
  const wrap = h("div", { class: "chips" });
  (tags || []).forEach((t) => {
    wrap.append(h("span", { class: "tag clickable", text: t + " ×", title: "Remove tag " + t, role: "button", tabindex: "0", onclick: async () => {
      await dmPost(`/conversations/${convId}/tags`, { tags: (tags || []).filter((x) => x !== t) });
      M.toast("Tag removed.", "good"); refresh();
    } }));
  });
  const input = h("input", { type: "text", placeholder: "add tag…", "aria-label": "Add a tag", style: "max-width:9rem" });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const v = input.value.trim().toLowerCase();
    if (!v) return;
    dmPost(`/conversations/${convId}/tags`, { tags: [...(tags || []), v].slice(0, 12) }).then(() => { M.toast("Tag added.", "good"); refresh(); }).catch((err) => M.toast(err.message, "err"));
  });
  wrap.append(input);
  return wrap;
}
function scoreSignals(signals, score) {
  if (!signals || !signals.length) return null;
  const { h } = M;
  return h("div", { style: "margin-top:8px" },
    h("p", { class: "dm-empty-hint", text: `Why this score (the AI's signals${score != null ? ", score " + score + "/100" : ""}):` }),
    h("div", { class: "chips" }, signals.map((s) => h("span", { class: "tag", text: s }))));
}
function handoffDraft(draft) {
  if (!draft) return null;
  const { h } = M;
  const copy = h("button", { class: "btn sm ghost", type: "button", text: "Copy" });
  copy.onclick = () => MS().copyText(draft, "Draft copied. Paste it into Instagram.");
  return h("div", { class: "card", style: "margin-top:8px" },
    h("div", { class: "card-head" }, h("h3", { text: "Suggested reply (from the AI)" }), h("span", { class: "spacer" }), copy),
    h("p", { style: "white-space:pre-wrap;margin:0", text: draft }));
}
function bubblesEl(messages) {
  const { h } = M;
  const box = h("div", { class: "dm-bubbles", "aria-label": "Chat messages" });
  let lastDay = "";
  (messages || []).forEach((m) => {
    const d = m.at ? new Date(m.at).toDateString() : "";
    if (d && d !== lastDay) { lastDay = d; box.append(h("div", { class: "dm-daysep", text: dayIso(m.at) })); }
    box.append(h("div", { class: "bubble " + (m.direction === "in" ? "in" : "out") },
      h("div", { text: m.body }),
      h("div", { class: "dm-empty-hint", text: (m.direction === "in" ? "Lead · " : "Assistant · ") + whenIso(m.at) })));
  });
  if (!messages || !messages.length) box.append(h("p", { class: "dm-empty-hint", text: "No messages yet." }));
  return box;
}
function milestonesEl(milestones) {
  const { h } = M;
  const ol = h("ol", { style: "margin:0;padding-left:18px;display:grid;gap:6px", "aria-label": "What has happened so far" });
  (milestones || []).forEach((m) => {
    ol.append(h("li", null,
      h("b", { text: (MILESTONE_ICONS[m.kind] || "·") + " " + m.label }),
      h("div", { class: "dm-empty-hint", text: (m.atLocal || "unknown time") + (m.detail ? " — " + m.detail : "") })));
  });
  if (!milestones || !milestones.length) ol.append(h("li", { class: "dm-empty-hint", text: "Nothing notable yet." }));
  return ol;
}
function askAboutLead(convId) {
  const { h } = M;
  const ta = h("textarea", { rows: 2, "aria-label": "Ask about this lead", placeholder: "e.g. How does this person talk? What objections came up? When did we send the booking link?" });
  const out = h("div", null);
  const btn = h("button", { class: "btn sm", type: "submit", text: "Ask about this lead" });
  const form = h("form", null,
    h("label", { text: "Ask about this lead" }), ta,
    h("p", { class: "dm-empty-hint", text: "The answer uses only this conversation, and quotes the person word for word with times." }),
    h("p", null, btn), out);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = ta.value.trim();
    if (!q) { M.toast("Type a question about the lead first.", "err"); return; }
    btn.disabled = true;
    out.replaceChildren(h("p", { class: "dm-empty-hint", text: "Thinking…" }));
    dmPost(`/conversations/${convId}/ask`, { question: q }).then((r) => {
      out.replaceChildren(h("div", { class: "card", style: "white-space:pre-wrap", text: r.answer }));
      if (r.unverifiedQuotes && r.unverifiedQuotes.length) out.append(h("p", { class: "dm-empty-hint", text: "Heads up: the model invented a quote, so this answer was rebuilt from the raw thread data instead." }));
      (r.references || []).forEach((x) => out.append(h("p", { class: "dm-empty-hint", text: `${x.atLocal} · ${x.who === "lead" ? "Lead" : "Us"}: “${x.quote}”` })));
    }).catch((err) => out.replaceChildren(h("p", { class: "msg err", text: err.message })))
      .finally(() => { btn.disabled = false; });
  });
  return form;
}

/* the side panel: every switch the vendored Inbox/Pipeline detail offered, nothing dropped */
function convSidePanel(d, refresh) {
  const { h } = M;
  const c = d.conversation;
  const paused = c.humanTakeover || c.mode === "paused_human";
  const modeSel = h("select", { "aria-label": "How the AI handles this thread" },
    [h("option", { value: "", text: "Campaign default" }), ...dmS.modes.filter((m) => m.id !== "paused_human").map((m) => h("option", { value: m.id, text: m.label, selected: (c.mode || "") === m.id ? true : null })), h("option", { value: "paused_human", text: "Paused (human handling)", selected: c.mode === "paused_human" ? true : null })]);
  const applyMode = h("button", { class: "btn sm ghost", type: "button", text: "Apply mode" });
  applyMode.onclick = M.guard(applyMode, async () => { await dmPost(`/conversations/${c.id}/mode`, { mode: modeSel.value || null }); M.toast("Mode updated.", "good"); refresh(); });
  const callSel = h("select", { "aria-label": "Call status" }, CALLS.map((v) => h("option", { value: v, text: CALL_LABELS[v], selected: c.callStatus === v ? true : null })));
  const applyCall = h("button", { class: "btn sm ghost", type: "button", text: "Apply call status" });
  applyCall.onclick = M.guard(applyCall, async () => { await dmPost(`/conversations/${c.id}/call-status`, { status: callSel.value }); M.toast("Call status updated.", "good"); refresh(); });
  const takeoverBtn = h("button", { class: "btn sm " + (paused ? "ghost" : ""), type: "button", text: paused ? "Hand back to the AI" : "Pause the AI — take over myself" });
  takeoverBtn.onclick = M.guard(takeoverBtn, async () => {
    await dmPost(`/conversations/${c.id}/${paused ? "handback" : "takeover"}`, {});
    M.toast(paused ? "Handed back. The AI picks this thread up again." : "You have it. The AI will not send anything here.", "good");
    refresh();
  });
  return h("div", { class: "dm-side" },
    h("div", { class: "card" },
      h("h3", { text: "Lead details", style: "margin:0 0 8px" }),
      h("dl", { class: "dm-dl" },
        h("dt", { text: "Where they stand" }), h("dd", null, M.badge(STATE_LABELS[c.state] || pretty(c.state), c.state === "needs_human" ? "bad" : "accent", true)),
        h("dt", { text: "Who started it" }), h("dd", { id: "dm-who-here" }),
        h("dt", { text: "How interested" }), h("dd", { text: c.leadScore == null ? "Not scored yet" : c.leadScore + " out of 100" }),
        h("dt", { text: "How they found us" }), h("dd", { text: c.source === "comment_opener" ? "We DM'd them first (comment-style opener)" : c.source === "story_reply" ? "They replied to a story" : c.source === "ad_comment" ? "They commented on an ad" : "They messaged first" }),
        h("dt", { text: "Call status" }), h("dd", { text: CALL_LABELS[c.callStatus] || pretty(c.callStatus) }),
        h("dt", { text: "Next follow-up" }), h("dd", { text: c.nextFollowUpAt ? whenIso(c.nextFollowUpAt) + (c.goal ? " — " + (GOAL_LABELS[c.goal] || pretty(c.goal)) : "") : "None planned" }),
        h("dt", { text: "Booking link sent" }), h("dd", { text: c.bookingLinkSentAt ? whenIso(c.bookingLinkSentAt) : "Not yet" }),
        h("dt", { text: "DM'd from comment" }), h("dd", { text: c.commentDmSentAt ? whenIso(c.commentDmSentAt) : "No" }),
        h("dt", { text: "AI state" }), h("dd", null, paused ? M.badge("Paused — a human is handling this", "bad", true) : M.badge("AI is answering", "good", true))),
      h("h3", { text: "Tags", style: "margin:12px 0 4px" }),
      tagsEditor(c.id, c.tags, refresh),
      scoreSignals(c.scoreSignals, c.leadScore)),
    handoffDraft(d.handoffDraft),
    h("div", { class: "card" },
      h("h3", { text: "Switches for this thread", style: "margin:0 0 6px" }),
      M.field("dm-mode-" + c.id, "How the AI handles this thread", modeSel, "Thread setting wins over the campaign default. Paused means the AI sends nothing here."),
      h("p", null, applyMode),
      M.field("dm-call-" + c.id, "Call status", callSel, "Keeps the nudges honest: confirming a call cancels 'please book' messages; a no-show starts gentle rebooking."),
      h("p", null, applyCall),
      h("p", null, takeoverBtn)),
    h("div", { class: "card" },
      h("h3", { text: "What has happened so far", style: "margin:0 0 6px" }),
      milestonesEl(d.milestones)),
    h("div", { class: "card" }, askAboutLead(c.id)));
}
/* fill the "Who started it" cell from Maison's whostarted endpoint */
async function attachWho(convId, containerEl) {
  try {
    const r = await MS().api("GET", "/api/inbound/whostarted?ids=" + encodeURIComponent(convId));
    const w = r && r.who && r.who[convId];
    if (w && containerEl) containerEl.replaceChildren(M.badge(w.label, WHO_CLS[w.kind] || "", true));
  } catch { /* the label is a nice-to-have; the page works without it */ }
}

/* ================================================================ FOLLOW-UPS
   v6.6: the Follow-ups page moved to views13.js (the daily action list with Copy / Open chat /
   Mark sent / Skip, due/overdue counts and browser notifications). Its registration in this
   file is gone so exactly one implementation answers the #/dm-followups route. */

/* ================================================================ INBOX */
async function viewInbox(rootEl) {
  M = MS();
  const { h } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  await loadClients(true).catch(() => {});
  if (!dmS.clients.length) {
    rootEl.append(h("div", { class: "card" }, h("h2", { text: "Add your first campaign" }),
      h("p", { class: "sub", text: "The AI works per campaign: its offer, its tone, its rules. Add one on the InstantDM Campaigns page and every other page fills up." })));
    return { unmount() {} };
  }
  const state = { rows: [], openId: null, filter: "", who: {} };
  const searchBtn = h("button", { class: "btn sm ghost", type: "button", text: "Search all messages" });

  const drawList = () => {
    const list = rootEl.querySelector("#dm-convlist");
    if (!list) return;
    const rows = state.rows.filter((r) => !state.filter || ("@" + (r.username || r.platformUserId)).toLowerCase().includes(state.filter));
    list.replaceChildren();
    if (!rows.length) { list.append(h("p", { class: "dm-empty-hint", text: "No lead matches that search." })); return; }
    for (const r of rows) {
      const paused = r.humanTakeover || r.mode === "paused_human";
      const btn = h("button", { class: "convo-item", type: "button", "aria-current": String(r.id === state.openId) });
      btn.onclick = () => { state.openId = r.id; drawList(); openConv(r.id); };
      btn.append(
        h("span", { class: "cv-top" }, h("b", { text: "@" + (r.username || r.platformUserId) })),
        h("span", { class: "cv-meta" },
          whoBadges(state.who, r.id),
          r.returningLead ? M.badge("returned", "warn") : null,
          r.state === "needs_human" ? M.badge("Needs you", "bad") : null,
          paused ? M.badge("AI paused", "warn") : null,
          (r.tags || []).slice(0, 3).map((t) => h("span", { class: "tag", text: t }))),
        h("span", { class: "cv-sub", text: STATE_LABELS[r.state] || pretty(r.state) }));
      list.append(btn);
    }
  };
  const openConv = async (id) => {
    const chat = rootEl.querySelector("#dm-chat"), side = rootEl.querySelector("#dm-side");
    if (!chat || !side) return;
    chat.replaceChildren(h("p", { class: "sub", text: "Loading conversation…" }));
    side.replaceChildren();
    try {
      const d = await dmGet(`/conversations/${id}`);
      chat.replaceChildren(h("h3", { text: "@" + (d.conversation.username || "unknown"), style: "margin:0" }), bubblesEl(d.messages));
      const panel = convSidePanel(d, () => openConv(id));
      side.replaceChildren(panel);
      const whoHere = panel.querySelector("#dm-who-here");
      const w = state.who[id];
      if (whoHere && w) whoHere.replaceChildren(M.badge(w.label, WHO_CLS[w.kind] || "", true));
      else if (whoHere) attachWho(id, whoHere);
    } catch (e) { chat.replaceChildren(h("p", { class: "msg err", text: e.message })); }
  };
  const openSearch = () => {
    const dlg = h("div", null);
    const input = h("input", { type: "search", placeholder: "e.g. price, tuesday, refund…", "aria-label": "Search phrase" });
    const results = h("div", { style: "margin-top:10px" });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const q = input.value.trim();
      if (q.length < 2) { M.toast("Type at least two characters.", "err"); return; }
      results.replaceChildren(h("p", { class: "dm-empty-hint", text: "Searching…" }));
      dmGet(`/clients/${dmS.clientId}/search?q=` + encodeURIComponent(q)).then((r) => {
        results.replaceChildren();
        if (!(r.hits || []).length) { results.append(h("p", { class: "dm-empty-hint", text: "Nothing found for that." })); return; }
        for (const hit of r.hits) {
          const open = h("button", { class: "btn sm ghost", type: "button", text: "Open" });
          open.onclick = () => { MS().closeDrawer(); openConv(hit.conversationId); };
          results.append(h("div", { style: "padding:8px 0;border-bottom:1px solid var(--border)" },
            h("b", { text: "@" + (hit.username || hit.platformUserId) }),
            h("p", { class: "dm-empty-hint", text: (hit.direction === "in" ? "Lead: " : "You: ") + String(hit.body || "").slice(0, 140) }),
            h("div", { style: "display:flex;align-items:center;gap:8px" }, h("span", { class: "dm-empty-hint", text: whenIso(hit.createdAt) }), open)));
        }
      }).catch((err) => results.replaceChildren(h("p", { class: "msg err", text: err.message })));
    });
    dlg.append(h("p", { class: "sub", text: "Full-text search over every message in this campaign." }), input, results);
    MS().openDrawer("Search every message", dlg);
    setTimeout(() => input.focus(), 60);
  };
  searchBtn.onclick = openSearch;
  const draw = async () => {
    const headerRow = h("div", { style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px" },
      h("p", { class: "sub", style: "margin:0", text: "Read every chat, pause the AI on a thread or take over yourself. If you reply from Instagram, the AI stays quiet automatically." }),
      h("span", { class: "spacer", style: "margin-left:auto" }), searchBtn);
    rootEl.replaceChildren(clientBar(draw), headerRow);
    const wrap = h("div", { class: "dm-3pane" });
    const filter = h("input", { type: "search", placeholder: "Find a lead…", "aria-label": "Search conversations by name", value: state.filter });
    filter.addEventListener("input", () => { state.filter = filter.value.toLowerCase(); drawList(); });
    wrap.append(h("div", null, filter, h("div", { class: "dm-list", id: "dm-convlist" })), h("div", { class: "dm-thread", id: "dm-chat" }), h("div", { id: "dm-side" }));
    rootEl.append(wrap);
    const data = await dmGet(`/clients/${dmS.clientId}/conversations`);
    state.rows = data || [];
    const ids = state.rows.map((r) => r.id).join(",");
    state.who = {};
    if (ids) { try { const r = await MS().api("GET", "/api/inbound/whostarted?ids=" + encodeURIComponent(ids)); state.who = r.who || {}; } catch { /* labels are optional */ } }
    if (!state.rows.length) { rootEl.querySelector("#dm-chat").append(M.empty("No conversations yet", "They appear here the moment someone comments or messages you.")); return; }
    if (!state.openId || !state.rows.some((r) => r.id === state.openId)) state.openId = state.rows[0].id;
    drawList();
    openConv(state.openId);
  };
  await draw();
  return { unmount() {} };
}

/* ================================================================ PIPELINE */
async function viewPipeline(rootEl) {
  M = MS();
  const { h } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  await loadClients(true).catch(() => {});
  if (!dmS.clients.length) { rootEl.append(M.empty("No campaigns yet", "Add one on the InstantDM Campaigns page.")); return { unmount() {} }; }
  /* v6.7: the board columns are the five stages you asked for, plus Closed so finished leads are
     never invisible: New / Qualifying / Hot / Booked / Needs me / Closed. */
  const PIPE_COLS = [
    { key: "new", title: "New", states: ["new"] },
    { key: "qualifying", title: "Qualifying", states: ["qualifying", "objection"] },
    { key: "hot", title: "Hot", states: ["qualified", "scheduling"] },
    { key: "booked", title: "Booked", states: ["booked"] },
    { key: "needs_me", title: "Needs me", states: ["needs_human"] },
    { key: "closed", title: "Closed", states: ["lost", "disqualified", "do_not_contact"] },
  ];
  let who = {};
  const openThread = (id) => {
    const dlg = h("div", null);
    MS().openDrawer("Conversation", dlg);
    const paint = async () => {
      const d = await dmGet(`/conversations/${id}`);
      dlg.replaceChildren(
        h("div", { style: "display:flex;gap:8px;align-items:center" }, h("b", { text: "@" + (d.conversation.username || "unknown") }),
          (() => { const c = h("button", { class: "btn sm ghost", type: "button", text: "Close" }); c.onclick = () => MS().closeDrawer(); return c; })()),
        bubblesEl(d.messages),
        h("hr", { style: "border-color:var(--border)" }),
        convSidePanel(d, paint));
      const whoHere = dlg.querySelector("#dm-who-here");
      if (whoHere) attachWho(id, whoHere);
    };
    paint().catch((e) => dlg.replaceChildren(h("p", { class: "msg err", text: e.message })));
  };
  const draw = async () => {
    rootEl.replaceChildren(clientBar(draw), h("p", { class: "sub", text: "Every lead as a card, newest activity first. Click a card to read the whole chat." }));
    const wrap = h("div", { class: "kanban" });
    rootEl.append(wrap);
    const rows = await dmGet(`/clients/${dmS.clientId}/pipeline`);
    const ids = rows.map((r) => r.id).join(",");
    who = {};
    if (ids) { try { const r = await MS().api("GET", "/api/inbound/whostarted?ids=" + encodeURIComponent(ids)); who = r.who || {}; } catch { /* labels are optional */ } }
    for (const col of PIPE_COLS) {
      const items = rows.filter((r) => col.states.includes(r.state));
      const colEl = h("div", { class: "col" }, h("h3", null, col.title + " ", h("span", { class: "tag", text: String(items.length) })));
      if (!items.length) colEl.append(h("p", { class: "dm-empty-hint", text: "Nobody here yet." }));
      for (const r of items) {
        const paused = r.humanTakeover || r.mode === "paused_human";
        const card = h("button", { class: "convo-item", type: "button", style: "border:1px solid var(--border);background:var(--surface)" });
        card.onclick = () => openThread(r.id);
        card.append(
          h("span", { class: "cv-top" }, h("b", { text: "@" + (r.username || r.platformUserId) })),
          h("span", { class: "cv-meta" },
            whoBadges(who, r.id),
            r.returningLead ? M.badge("back", "warn") : null,
            r.state === "needs_human" ? M.badge("Needs you", "bad") : null,
            paused ? M.badge("AI paused", "warn") : null,
            r.doNotContact ? M.badge("Do not contact", "") : null),
          h("span", { class: "cv-sub", text: r.lastMessage ? (r.lastDirection === "in" ? "" : "You: ") + r.lastMessage : "No messages yet" }),
          h("span", { class: "cv-meta" },
            M.badge(r.leadScore == null ? "Interest: not scored" : "Interest: " + r.leadScore + "/100", "accent"),
            M.badge(dayIso(r.lastInboundAt || r.lastOutboundAt) || "new", ""),
            (r.tags || []).slice(0, 2).map((t) => h("span", { class: "tag", text: t }))));
        colEl.append(card);
      }
      wrap.append(colEl);
    }
  };
  await draw();
  return { unmount() {} };
}

/* ================================================================ CAMPAIGNS (businesses) + THE COPIER */
async function viewDmCampaigns(rootEl) {
  M = MS();
  const { h, api } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  await loadClients(true).catch(() => {});
  const TYPE_LABEL = { outbound: "Outbound only", outbound_inbound: "Outbound + Inbound", inbound: "Inbound" };
  const TYPE_CLS = { outbound: "", outbound_inbound: "accent", inbound: "info" };

  /* --- all-campaigns overview (the old Home's "All campaigns" view) + stop everything --- */
  const stopEverything = () => {
    const dlg = h("div", null,
      h("p", { class: "sub", text: "Every campaign stops sending immediately. The AI keeps reading and planning. You can resume per campaign or all at once." }),
      h("div", { style: "display:flex;gap:8px;justify-content:flex-end" },
        (() => { const c = h("button", { class: "btn ghost", type: "button", text: "Cancel" }); c.onclick = () => MS().closeDrawer(); return c; })(),
        (() => { const y = h("button", { class: "btn", type: "button", text: "Yes, stop everything" }); y.onclick = M.guard(y, async () => { await dmPost("/safelock/stop-all", { on: true }); MS().closeDrawer(); M.toast("Everything stopped. Nothing goes out until you resume.", "good"); draw(); }); return y; })()));
    MS().openDrawer("Stop everything?", dlg);
  };
  const resumeEverything = M.guard(null, async () => {
    await dmPost("/safelock/stop-all", { on: false });
    M.toast("Sending resumed for every campaign that was stopped.", "good");
    draw();
  });

  const allOverview = async () => {
    const box = h("div", { class: "card" }, h("div", { class: "card-head" }, h("h3", { text: "All campaigns at a glance" }),
      h("span", { class: "spacer" }), h("button", { class: "btn sm ghost", type: "button", text: "Resume everything", onclick: resumeEverything }),
      h("button", { class: "btn sm", type: "button", text: "Stop everything", onclick: stopEverything })), h("p", { class: "sub", text: "Every campaign's rolling last 24 hours." }));
    try {
      const rows = await dmGet("/overview/all");
      if (!rows.length) { box.append(h("p", { class: "dm-empty-hint", text: "No campaigns yet." })); return box; }
      box.append(h("div", { class: "table-wrap" }, h("table", { class: "itable" },
        h("thead", null, h("tr", null, h("th", { text: "Campaign" }), h("th", { text: "Status" }), h("th", { text: "Sent" }), h("th", { text: "Replies" }), h("th", { text: "Booked" }), h("th", { text: "Sales" }), h("th", { text: "Needs you" }), h("th", { text: "" }))),
        h("tbody", null, rows.map((r) => h("tr", null,
          h("td", { text: r.name }),
          h("td", null, M.badge(r.sendHold ? "Stopped" : r.braked ? "Brake on" : "Running", r.sendHold ? "bad" : r.braked ? "warn" : "good", true)),
          h("td", { text: String(r.sent) }), h("td", { text: String(r.replies) }), h("td", { text: String(r.booked) }), h("td", { text: dmMoney(r.revenueCents) }),
          h("td", null, r.needsYou > 0 ? M.badge(r.needsYou + " need you", "bad") : M.badge("clear", "good")),
          h("td", null, (() => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Open" }); b.onclick = () => { dmS.clientId = r.id; saveClient(); draw(); }; return b; })())))))));
    } catch (e) { box.append(h("p", { class: "msg err", text: e.message })); }
    return box;
  };

  /* --- the business edit/add form (every vendored field, incl. key + IG id) --- */
  const businessForm = (clientId) => {
    const isNew = !clientId;
    const card = h("div", { class: "card" });
    const f = (id, label, control, hint) => { control.id = id; return M.field(id, label, control, hint); };
    const nameIn = h("input", { type: "text", required: true });
    const tzIn = h("input", { type: "text", placeholder: "America/Toronto" });
    const toneIn = h("input", { type: "text" });
    const offerIn = h("input", { type: "text" });
    const idealIn = h("input", { type: "text" });
    const sumIn = h("input", { type: "text" });
    const linkIn = h("input", { type: "url", placeholder: "https://cal.com/you/call" });
    const keyIn = h("input", { type: "password", autocomplete: "off" });
    const igIn = h("input", { type: "text" });
    const factsTa = h("textarea", { rows: 8 });
    const dqTa = h("textarea", { rows: 3, placeholder: "One per line" });
    const qqTa = h("textarea", { rows: 3, placeholder: "One per line" });
    const fcTa = h("textarea", { rows: 3, placeholder: "One per line" });
    const save = h("button", { class: "btn primary", type: "submit", text: isNew ? "Create business" : "Save changes" });
    const form = h("form", null,
      h("div", { class: "grid two" },
        f("df-name", "Business name", nameIn, "Shown only inside this dashboard."),
        f("df-tz", "Timezone", tzIn, "Keeps 'today' and quiet hours correct. e.g. America/Toronto or Europe/London."),
        f("df-tone", "How should it talk? (tone)", toneIn, "e.g. 'Friendly, casual, a bit of humour. Short sentences.' The AI reads this on every message."),
        f("df-offer", "What do you book people in for?", offerIn, "The actual thing the call is about. e.g. 'A free 20-minute strategy call.'"),
        f("df-ideal", "Who is a great fit?", idealIn, "Describe your ideal customer in a sentence or two - this drives who gets a DM and who does not."),
        f("df-sum", "What does the business do?", sumIn, "Two or three sentences. The AI uses this to answer 'what is this about?'."),
        f("df-link", "Booking link", linkIn, "The only link the AI may ever send. Leave empty if you book by calendar instead."),
        f("df-key", "InstantDM API key", keyIn, isNew ? "From your InstantDM dashboard. Used to send the DMs for this business." : "Leave empty to keep the stored key."),
        f("df-ig", "Instagram account ID", igIn, "The Instagram business account id InstantDM gave you for this account.")),
      f("df-facts", "Facts the AI should know", factsTa, "Prices, process, FAQ answers - anything it may tell people. It may not invent facts, so put them here. One topic per paragraph."),
      f("df-dq", "Not a fit - who should get a polite no?", dqTa, "One per line. e.g. 'People outside North America'."),
      f("df-qq", "What to find out before booking", qqTa, "One per line. The AI asks these naturally, one at a time."),
      f("df-fc", "Things it must never say", fcTa, "One per line. e.g. 'guaranteed results'."),
      h("p", null, save));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const linesOf = (ta) => ta.value.split("\n").map((x) => x.trim()).filter(Boolean);
      const payload = {
        name: nameIn.value.trim(),
        timezone: tzIn.value.trim() || "America/Toronto",
        settings: {
          tone: toneIn.value.trim(), offer: offerIn.value.trim(), idealCustomer: idealIn.value.trim(),
          businessSummary: sumIn.value.trim(), bookingLink: linkIn.value.trim() || null,
          disqualifiers: linesOf(dqTa), qualificationQuestions: linesOf(qqTa), forbiddenClaims: linesOf(fcTa),
        },
        knowledge: factsTa.value,
      };
      save.disabled = true;
      const done = () => { save.disabled = false; };
      if (!isNew) {
        if (!keyIn.value.trim()) delete payload.platformApiKey; else payload.platformApiKey = keyIn.value.trim();
        if (!igIn.value.trim()) delete payload.instagramAccountId; else payload.instagramAccountId = igIn.value.trim();
        dmPatch(`/clients/${clientId}/settings`, payload).then(async () => {
          M.toast("Saved. The AI reads the new settings from the very next message.", "good");
          await loadClients(true); draw();
        }).catch((err) => { M.toast(err.message, "err"); done(); });
        return;
      }
      payload.platformApiKey = keyIn.value.trim();
      payload.instagramAccountId = igIn.value.trim();
      dmPost("/clients", payload).then(async (r) => {
        M.toast("Business created. Now connect InstantDM with the webhook link below.", "good");
        const copy = (t, label) => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Copy " + label }); b.onclick = () => MS().copyText(t, "Copied. Paste it into InstantDM."); return b; };
        const hookCard = h("div", { class: "card", style: "margin-top:12px" },
          h("h3", { text: "Almost done: connect InstantDM" }),
          h("p", { class: "sub", text: "Paste this webhook link into InstantDM for this Instagram account. Every comment and DM then flows into this dashboard. The link carries its own secret; copy it whole." }),
          h("p", { class: "mono", style: "word-break:break-all", text: r.webhookUrl }), copy(r.webhookUrl, "the InstantDM webhook link"),
          h("p", { class: "sub", style: "margin-top:10px", text: "Optional: if you use Cal.com or a CRM, this second link tells the AI about booked, cancelled and missed calls." }),
          h("p", { class: "mono", style: "word-break:break-all", text: r.calendarWebhookUrl }), copy(r.calendarWebhookUrl, "the calendar webhook link"));
        card.after(hookCard);
        await loadClients(true);
        dmS.clientId = dmS.clients[dmS.clients.length - 1] ? (dmS.clients.find((c) => c.name === payload.name) || dmS.clients[dmS.clients.length - 1]).id : dmS.clientId;
        saveClient(); done();
      }).catch((err) => { M.toast(err.message, "err"); done(); });
    });
    card.append(h("div", { class: "card-head" }, h("h3", { text: isNew ? "Add a business" : "Edit business" }), h("span", { class: "spacer" })), form);
    if (!isNew) {
      dmGet(`/clients/${clientId}/settings`).then((full) => {
        nameIn.value = full.name || ""; tzIn.value = full.timezone || ""; toneIn.value = full.settings?.tone || "";
        offerIn.value = full.settings?.offer || ""; idealIn.value = full.settings?.idealCustomer || ""; sumIn.value = full.settings?.businessSummary || "";
        linkIn.value = full.settings?.bookingLink || ""; keyIn.value = full.platformApiKey || ""; igIn.value = full.instagramAccountId || "";
        factsTa.value = full.knowledge || "";
        dqTa.value = (full.settings?.disqualifiers || []).join("\n");
        qqTa.value = (full.settings?.qualificationQuestions || []).join("\n");
        fcTa.value = (full.settings?.forbiddenClaims || []).join("\n");
        const copy = (t, label) => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Copy " + label }); b.onclick = () => MS().copyText(t, "Copied."); return b; };
        card.append(h("hr", { style: "border-color:var(--border)" }),
          h("h3", { text: "Webhook links for this business" }),
          h("p", { class: "dm-empty-hint", text: "These connect the Instagram account to this dashboard. Copy them into InstantDM (and your calendar) if you have not already." }),
          h("p", { class: "mono", style: "word-break:break-all", text: full.webhookUrl }), copy(full.webhookUrl, "the InstantDM webhook link"),
          h("p", { class: "mono", style: "word-break:break-all", text: full.calendarWebhookUrl }), copy(full.calendarWebhookUrl, "the calendar webhook link"));
      }).catch(() => { /* the form still works for editing later */ });
    }
    return card;
  };

  /* --- THE COPIER card --- */
  const copierCard = async () => {
    const card = h("div", { class: "card" },
      h("div", { class: "card-head" }, h("h3", { text: "The copier - Maison campaigns into InstantDM" }), h("span", { class: "spacer" }),
        (() => { const b = h("button", { class: "btn sm", type: "button", text: "Sync all now" }); b.onclick = M.guard(b, async () => { const r = await api("POST", "/api/inbound/campaigns/sync", {}); M.toast(r.sync && r.sync.ok ? `Copied: ${r.sync.synced} campaign(s).` : "Some campaigns could not be copied - see the list.", r.sync && r.sync.ok ? "good" : "err"); draw(); }); return b; })()));
    card.append(h("p", { class: "sub", text: "When you create or edit a campaign in Maison, its matching settings are copied into the InstantDM campaign this campaign's senders are linked to - automatically, updating the same one every time. Keys, secrets and connections are never touched, a filled setting is never blanked, and anything you edited on the InstantDM side is left alone and reported." }));
    let rep = null;
    try { rep = await api("GET", "/api/inbound/campaigns"); } catch (e) { card.append(h("p", { class: "msg err", text: e.message })); return card; }
    if (!rep.campaigns || !rep.campaigns.length) { card.append(M.empty("No Maison campaigns yet", "Create one on the Maison Campaigns page - it will be copied here automatically.")); return card; }
    const statusBadge = (s) => M.badge(s === "synced" ? "Copied" : s === "conflict" ? "Conflict - nothing written" : s === "error" ? "Error" : s === "unmatched" ? "Can't be matched" : s === "off" ? "InstantDM off" : s === "pending" ? "Not copied yet" : pretty(s),
      s === "synced" ? "good" : s === "conflict" ? "bad" : s === "error" ? "bad" : s === "unmatched" ? "warn" : "");
    const body = h("div", { class: "table-wrap" }, h("table", { class: "itable" },
      h("thead", null, h("tr", null, h("th", { text: "Maison campaign" }), h("th", { text: "Type" }), h("th", { text: "Senders" }), h("th", { text: "InstantDM campaign(s)" }), h("th", { text: "Last copy" }), h("th", { text: "" }))),
      h("tbody", null, rep.campaigns.map((c) => {
        const syncBtn = h("button", { class: "btn sm ghost", type: "button", text: "Sync" });
        syncBtn.onclick = M.guard(syncBtn, async () => { await api("POST", `/api/inbound/campaigns/${c.id}/sync`, {}); M.toast("Synced.", "good"); draw(); });
        const forceBtn = h("button", { class: "btn sm ghost", type: "button", text: "Copy over InstantDM's version" });
        forceBtn.onclick = M.guard(forceBtn, async () => { await api("POST", `/api/inbound/campaigns/${c.id}/sync`, { force: true }); M.toast("Copied over. Anything typed on the InstantDM side for these fields was replaced.", "good"); draw(); });
        return h("tr", null,
          h("td", { text: c.name }),
          h("td", null, M.badge(TYPE_LABEL[c.type] || c.type, TYPE_CLS[c.type] || "", true)),
          h("td", null, (c.senders || []).length ? (c.senders || []).map((s) => s.linked ? M.badge(s.label, "good") : M.badge(s.label + " (not linked)", "warn")) : h("span", { class: "dm-empty-hint", text: "none" })),
          h("td", null, (c.businesses || []).map((b) => h("div", { style: "margin:2px 0" }, M.badge(b.name || b.id, "info", true), " ", statusBadge(b.status),
            b.note ? h("div", { class: "dm-empty-hint", text: b.note }) : null)),
            (c.warnings || []).map((w) => h("div", { class: "msg err", style: "font-size:11px", text: w })),
            !(c.businesses || []).length ? h("div", { class: "dm-empty-hint", text: "Nothing to copy to yet - link a sender first." }) : null),
          h("td", { text: c.businesses && c.businesses[0] && c.businesses[0].lastSyncAt ? M.ago(c.businesses[0].lastSyncAt) : "-" }),
          h("td", { style: "white-space:nowrap" }, syncBtn, " ", forceBtn));
      }))));
    card.append(body);
    const twoCol = h("div", { class: "grid two" });
    twoCol.append(
      h("div", { class: "card", style: "box-shadow:none" }, h("h3", { text: "You still type these in yourself (per InstantDM campaign)" }),
        h("ul", { style: "margin:0;padding-left:18px" }, (rep.fillInYourself || []).map((x) => h("li", { class: "dm-empty-hint", text: x })))),
      h("div", { class: "card", style: "box-shadow:none" }, h("h3", { text: "Never copied (on purpose)" }),
        h("ul", { style: "margin:0;padding-left:18px" }, (rep.notCopied || []).map((x) => h("li", { class: "dm-empty-hint", text: x })))));
    card.append(twoCol);
    if (rep.unmappedBusinesses && rep.unmappedBusinesses.length)
      card.append(h("p", { class: "dm-empty-hint", text: "InstantDM campaigns no Maison campaign copies into: " + rep.unmappedBusinesses.map((b) => b.name).join(", ") + ". Their settings (and any webhook link you already pasted) are untouched." }));
    return card;
  };

  /* --- draw the whole page --- */
  const draw = async () => {
    rootEl.replaceChildren();
    const head = h("div", { style: "display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px" },
      h("p", { class: "sub", style: "margin:0", text: "Each business is separate: its own offer, tone, facts and rules. The AI never mixes them up." }));
    rootEl.append(head);
    rootEl.append(await allOverview());
    rootEl.append(await copierCard());
    const listCard = h("div", { class: "card" },
      h("div", { class: "card-head" }, h("h3", { text: "Your businesses" }), h("span", { class: "spacer" }),
        (() => { const add = h("button", { class: "btn sm ghost", type: "button", text: "+ Add a business" }); add.onclick = async () => {
        rootEl.replaceChildren(); rootEl.append(head);
        rootEl.append(await allOverview());
        rootEl.append(await copierCard());
        rootEl.append(businessForm(null));
      }; return add; })()));
    if (!dmS.clients.length) { listCard.append(h("p", { class: "dm-empty-hint", text: "No businesses yet. Add your first one - it takes about two minutes." })); rootEl.append(listCard, businessForm(null)); return; }
    const chips = h("div", { class: "chips" });
    for (const c of dmS.clients) {
      const b = h("button", { class: "btn sm " + (c.id === dmS.clientId ? "" : "ghost"), type: "button", text: c.name });
      b.onclick = () => { dmS.clientId = c.id; saveClient(); draw(); };
      chips.append(b);
    }
    listCard.append(chips);
    rootEl.append(listCard, businessForm(dmS.clientId));
  };
  await draw();
  return { unmount() {} };
}

/* ================================================================ COMMENTS */
async function viewComments(rootEl) {
  M = MS();
  const { h } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  await loadClients(true).catch(() => {});
  if (!dmS.clients.length) { rootEl.append(M.empty("No campaigns yet", "Add one on the InstantDM Campaigns page.")); return { unmount() {} }; }
  const rankChip = (score) => {
    if (score == null) return h("span", { class: "tag", text: "not scored" });
    const s = Number(score);
    return M.badge(s >= 80 ? "Hot " + s + "/100" : s >= 60 ? "Warm " + s + "/100" : s >= 40 ? "Cool " + s + "/100" : "Low " + s + "/100", s >= 80 ? "good" : s >= 60 ? "warn" : "");
  };
  const stageTag = (s) => M.badge(STATE_LABELS[s] || pretty(s), ["booked", "qualified", "scheduling"].includes(s) ? "good" : ["lost", "needs_human", "do_not_contact"].includes(s) ? "bad" : s === "objection" ? "warn" : "");
  const COMMENT_STATUS = { pending: "Just arrived", queued: "DM queued", sent: "DM sent", skipped: "Skipped", expired: "Expired (reply window closed)", flagged: "Flagged for a human", review: "Waiting for review", public_replied: "Public reply sent" };

  const draw = async () => {
    rootEl.replaceChildren(clientBar(draw),
      h("p", { class: "sub", text: "Every comment ranked by how likely it is to book, and every opportunity created so far." }));
    const metrics = h("div", { class: "grid kpis" });
    const oppCard = h("div", { class: "card" }, h("h3", { text: "Opportunities created" }), h("p", { class: "sub", text: "Every conversation a comment has turned into, with its live stage, call status and last activity." }), h("p", { class: "dm-empty-hint", text: "Loading…" }));
    const queueCard = h("div", { class: "card" }, h("h3", { text: "Held for review" }), h("p", { class: "sub", text: "These commenters scored below your bar, so the AI waited for you. Approving sends them a normal first DM within your daily limits." }), h("p", { class: "dm-empty-hint", text: "Loading…" }));
    const allCard = h("div", { class: "card" }, h("h3", { text: "All comments, ranked" }), h("p", { class: "sub", text: "Every comment with its book-likelihood rank and where the conversation went. Sort by rank or time, filter by status." }));
    const rulesCard = h("div", { class: "card" });
    rootEl.append(metrics, oppCard, queueCard, allCard, rulesCard);

    /* metrics */
    dmGet(`/clients/${dmS.clientId}/overview`).then((o) => {
      metrics.replaceChildren(
        M.kpi("Comments checked", String(o.comments7d.classified), "last 7 days"),
        M.kpi("Became DM chats", String(o.comments7d.becameDms), "last 7 days"),
        M.kpi("Became bookings", String(o.comments7d.becameBookings), "last 7 days"),
        M.kpi("Sales from those chats", dmMoney(o.comments7d.revenueCents), "last 7 days"),
        M.kpi("Waiting for review", String(o.counts.heldComments), "in the queue"),
        M.kpi("Flagged for a human", String(o.counts.flaggedComments), "last 7 days"));
    }).catch((e) => metrics.replaceChildren(h("p", { class: "msg err", text: e.message })));

    /* opportunities */
    dmGet(`/clients/${dmS.clientId}/opportunities`).then((rows) => {
      const box = h("div", { class: "table-wrap" });
      if (!rows.length) { oppCard.replaceChildren(h("h3", { text: "Opportunities created" }), M.empty("No opportunities yet", "The moment a comment turns into a DM conversation, it appears here with its live status.")); return; }
      box.append(h("table", { class: "itable" },
        h("thead", null, h("tr", null, h("th", { text: "Lead" }), h("th", { text: "Their comment" }), h("th", { text: "Rank" }), h("th", { text: "Stage" }), h("th", { text: "Call" }), h("th", { text: "How it is going" }), h("th", { text: "Last activity" }))),
        h("tbody", null, rows.map((r) => h("tr", null,
          h("td", { text: "@" + (r.username || "unknown") }),
          h("td", { text: (r.commentText || "").slice(0, 90) }),
          h("td", null, rankChip(r.leadScore)),
          h("td", null, stageTag(r.state)),
          h("td", { text: CALL_LABELS[r.callStatus] || pretty(r.callStatus) }),
          h("td", { text: r.saleCents && Number(r.saleCents) > 0 ? "Closed: " + dmMoney(r.saleCents) : r.appointmentStatus === "no_show" ? "Missed their call, AI rebooking" : r.appointmentStatus === "cancelled" ? "Call cancelled, AI rebooking" : ["showed", "confirmed", "booked"].includes(r.appointmentStatus) ? "Call on the calendar" : r.state === "booked" ? "Call on the calendar" : r.state === "needs_human" ? "Needs you" : ["lost", "disqualified", "do_not_contact"].includes(r.state) ? "Ended" : r.lastDirection === "in" ? "They replied, AI is on it" : r.lastMessage ? "Waiting on their reply" : "DM sent, no reply yet" }),
          h("td", { text: whenIso(r.lastInboundAt || r.lastOutboundAt || r.commentDmSentAt) }))))));
      oppCard.replaceChildren(h("h3", { text: `Opportunities created (${rows.length})` }), box);
    }).catch((e) => oppCard.append(h("p", { class: "msg err", text: e.message })));

    /* review queue */
    dmGet(`/clients/${dmS.clientId}/review-comments`).then((rows) => {
      if (!rows.length) { queueCard.replaceChildren(h("h3", { text: "Held for review" }), M.empty("The queue is clear", "Nothing is waiting for review.")); return; }
      const box = h("div", { class: "table-wrap" }, h("table", { class: "itable" },
        h("thead", null, h("tr", null, h("th", { text: "Commenter" }), h("th", { text: "What they wrote" }), h("th", { text: "How interested" }), h("th", { text: "Why it was held" }), h("th", { text: "Your call" }))),
        h("tbody", null, rows.map((cRow) => {
          const approve = h("button", { class: "btn sm", type: "button", text: "Send them a DM" });
          approve.onclick = M.guard(approve, async () => { await dmPost(`/comments/${cRow.id}/approve`, {}); M.toast("Approved. The DM goes out within your daily limits.", "good"); draw(); });
          const skip = h("button", { class: "btn sm ghost", type: "button", text: "Skip" });
          skip.onclick = M.guard(skip, async () => { await dmPost(`/comments/${cRow.id}/dismiss`, {}); M.toast("Skipped. They will not get a DM.", "good"); draw(); });
          return h("tr", null,
            h("td", { text: "@" + (cRow.authorUsername || cRow.authorId) }),
            h("td", { text: cRow.text }),
            h("td", { text: cRow.leadScore == null ? "not scored" : cRow.leadScore + " out of 100" }),
            h("td", { text: cRow.reason || "" }),
            h("td", { style: "white-space:nowrap" }, approve, " ", skip));
        }))));
      queueCard.replaceChildren(h("h3", { text: `Held for review (${rows.length})` }), box);
    }).catch((e) => queueCard.append(h("p", { class: "msg err", text: e.message })));

    /* all comments with filter + sort */
    const filter = h("select", { "aria-label": "Filter comments by status", style: "max-width:220px" }, h("option", { value: "all", text: "All statuses" }));
    const sortSel = h("select", { "aria-label": "Sort comments", style: "max-width:220px" }, h("option", { value: "new", text: "Sort: newest first" }), h("option", { value: "best", text: "Sort: best ranked first" }));
    const allBox = h("div", null, h("p", { class: "dm-empty-hint", text: "Loading comments…" }));
    allCard.append(h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px" }, filter, sortSel), allBox);
    const loadAll = async () => {
      const status = filter.value, sortVal = sortSel.value;
      try {
        const r = await dmGet(`/clients/${dmS.clientId}/comments` + (status && status !== "all" ? "?status=" + encodeURIComponent(status) : ""));
        if (filter.options.length <= 1) (r.counts || []).forEach((cRow) => filter.append(h("option", { value: cRow.status, text: (COMMENT_STATUS[cRow.status] || pretty(cRow.status)) + " (" + cRow.n + ")" })));
        const rows = (r.rows || []).slice();
        if (sortVal === "best") rows.sort((a, b) => (b.leadScore == null ? -1 : Number(b.leadScore)) - (a.leadScore == null ? -1 : Number(a.leadScore)));
        allBox.replaceChildren();
        if (!rows.length) { allBox.append(h("p", { class: "dm-empty-hint", text: status !== "all" ? "No comments with that status yet." : "No comments have come in yet. They appear here the moment someone comments on a post." })); return; }
        allBox.append(h("div", { class: "table-wrap" }, h("table", { class: "itable" },
          h("thead", null, h("tr", null, h("th", { text: "When" }), h("th", { text: "Commenter" }), h("th", { text: "What they wrote" }), h("th", { text: "Status" }), h("th", { text: "Rank" }), h("th", { text: "Where it went" }), h("th", { text: "Why" }))),
          h("tbody", null, rows.map((cRow) => h("tr", null,
            h("td", { text: whenIso(cRow.commentedAt) }),
            h("td", { text: "@" + (cRow.authorUsername || cRow.authorId) }),
            h("td", { text: cRow.text }),
            h("td", null, M.badge(COMMENT_STATUS[cRow.status] || pretty(cRow.status), cRow.status === "flagged" ? "bad" : ["sent", "public_replied"].includes(cRow.status) ? "good" : "")),
            h("td", null, rankChip(cRow.leadScore)),
            h("td", null, cRow.oppId ? stageTag(cRow.oppState) : h("span", { class: "dm-empty-hint", text: cRow.status === "queued" ? "DM on its way" : ["sent", "public_replied"].includes(cRow.status) ? "no conversation opened yet" : "no DM" })),
            h("td", { class: "dm-empty-hint", text: [cRow.reason || "", cRow.intentScore != null && cRow.fitScore != null ? "intent " + cRow.intentScore + " / fit " + cRow.fitScore : ""].filter(Boolean).join(" · ") })))))));
      } catch (e) { allBox.replaceChildren(h("p", { class: "msg err", text: e.message })); }
    };
    filter.onchange = loadAll; sortSel.onchange = loadAll;
    loadAll();

    /* the comment-to-DM rules form (same fields as the vendored page) */
    const rulesBox = h("div", null, h("p", { class: "dm-empty-hint", text: "Loading…" }));
    rulesCard.append(h("h3", { text: "Comment-to-DM rules, in plain words" }), h("p", { class: "sub", text: "How the AI decides which commenters get a first DM, and how fast." }), rulesBox);
    dmGet(`/clients/${dmS.clientId}`).then((c) => {
      const modeSel = h("select", { "aria-label": "Default way the AI handles new chats" }, dmS.modes.map((m) => h("option", { value: m.id, text: m.label, selected: c.defaultMode === m.id ? true : null })));
      const desc = h("p", { class: "dm-empty-hint" });
      const updDesc = () => { const m = dmS.modes.find((x) => x.id === modeSel.value); desc.textContent = m ? m.description : ""; };
      modeSel.addEventListener("change", updDesc); updDesc();
      const minIn = h("input", { type: "number", min: "0", max: "100", value: String(c.minCommentDmScore) });
      const lowSel = h("select", null, h("option", { value: "review", text: "Hold them for my review" }), h("option", { value: "public_reply_only", text: "Reply publicly only, no DM" }), h("option", { value: "skip", text: "Skip them completely" }));
      lowSel.value = c.lowScoreAction;
      const maxIn = h("input", { type: "number", min: "0", max: "1000", value: c.maxCommentDmsPerDay == null ? "" : String(c.maxCommentDmsPerDay) });
      const gapIn = h("input", { type: "number", min: "2", max: "240", value: String(c.commentDmMinGapMinutes) });
      const pauseIn = h("input", { type: "number", min: "1", max: "168", value: String(c.humanPauseHours) });
      const save = h("button", { class: "btn primary", type: "submit", text: "Save rules" });
      const form = h("form", null,
        h("div", { class: "grid two" },
          M.field("c-mode", "Default way the AI handles new chats", modeSel),
          M.field("c-min", "Lowest score to DM automatically (0-100)", minIn, "0 turns the bar off: every interested commenter gets a DM. A commenter's score mixes how interested they seem (60%) and how well they fit your ideal customer (40%)."),
          M.field("c-low", "What to do with commenters below that score", lowSel, "'Hold for my review' is the safe choice - they land in the queue above."),
          M.field("c-max", "Most comment DMs per day", maxIn, "Leave empty to use the account's normal daily limit. Today: " + c.commentDmsToday + " of " + c.commentDmCapToday + " used."),
          M.field("c-gap", "Minimum minutes between comment DMs", gapIn, "Keeps the DMs spread out so Instagram never sees a burst. A few random extra minutes are added on top."),
          M.field("c-pause", "Hours the AI stays quiet after you reply yourself", pauseIn, "When a human types in a thread, the AI steps back. The Smart Cooldown can shorten this automatically to match how fast the lead talks (Settings > Safe Lock).")),
        h("p", null, save));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const max = maxIn.value.trim();
        save.disabled = true;
        dmPatch(`/clients/${dmS.clientId}/controls`, {
          defaultMode: modeSel.value, minCommentDmScore: Number(minIn.value || 0), lowScoreAction: lowSel.value,
          maxCommentDmsPerDay: max === "" ? null : Number(max), commentDmMinGapMinutes: Number(gapIn.value || 2), humanPauseHours: Number(pauseIn.value || 24),
        }).then(() => { M.toast("Rules saved.", "good"); save.disabled = false; }).catch((err) => { M.toast(err.message, "err"); save.disabled = false; });
      });
      const modeField = form.querySelector("#c-mode");
      if (modeField) modeField.after(desc);
      rulesBox.replaceChildren(form);
    }).catch((e) => rulesBox.replaceChildren(h("p", { class: "msg err", text: e.message })));
  };
  await draw();
  return { unmount() {} };
}

/* ================================================================ ANALYTICS */
async function viewDmAnalytics(rootEl) {
  M = MS();
  const { h } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  await loadClients(true).catch(() => {});
  if (!dmS.clients.length) { rootEl.append(M.empty("No campaigns yet", "Add one on the InstantDM Campaigns page.")); return { unmount() {} }; }
  const range = h("div", { style: "display:flex;gap:4px" },
    [7, 14, 30].map((d) => { const b = h("button", { class: "btn sm " + (d === 14 ? "" : "ghost"), type: "button", text: d + " days", "data-days": String(d) }); return b; }));
  const exportBtn = h("a", { class: "btn sm ghost", href: "/inbound/api/clients/" + dmS.clientId + "/export/analytics", text: "Export CSV" });
  const metrics = h("div", { class: "grid kpis" });
  const chartCard = h("div", { class: "card" }, h("h3", { text: "DMs sent vs replies" }), h("p", { class: "sub", text: "Each day: how many messages went out and how many replies came in. Spikes without replies are worth a look." }), h("div", { id: "dm-chart" }));
  const funnelCard = h("div", { class: "card" }, h("h3", { text: "The funnel" }), h("p", { class: "sub", text: "Where leads come from and how far they get, in the range above." }), h("div", { id: "dm-funnel" }, h("p", { class: "dm-empty-hint", text: "Loading…" })));
  const calCard = h("div", { class: "card" }, h("h3", { text: "Sending calendar" }), h("p", { class: "sub", text: "What went out each day, and what is queued. Quiet hours and caps are enforced before any of this sends." }), h("div", { id: "dm-cal" }, h("p", { class: "dm-empty-hint", text: "Loading…" })));
  /* a small grouped bar chart built from DOM divs (CSP-safe, Maison colours) */
  const barChart = (series, days) => {
    const wrap = h("div", { style: "display:flex;gap:2px;align-items:flex-end;height:150px;border-bottom:1px solid var(--border);padding-bottom:2px" });
    const max = Math.max(1, ...series.flatMap((s) => s.values.map((v) => v || 0)));
    const cols = [];
    for (let i = 0; i < days; i++) {
      const col = h("div", { style: "flex:1;display:flex;gap:1px;align-items:flex-end;height:100%;justify-content:center" });
      for (const s of series) {
        const v = s.values[i] || 0;
        col.append(h("div", { style: `width:38%;min-height:2px;height:${(v / max) * 100}%;background:${s.color};border-radius:2px 2px 0 0;opacity:${v ? 0.9 : 0.25}`, title: s.label + ": " + v }));
      }
      cols.push(col);
    }
    wrap.append(...cols);
    const legend = h("div", { class: "chips", style: "margin-top:8px" }, series.map((s) => h("span", { class: "tag", text: "■ " + s.label, style: "color:" + s.color })));
    return h("div", null, wrap, legend);
  };
  const load = async (days) => {
    exportBtn.setAttribute("href", "/inbound/api/clients/" + dmS.clientId + "/export/analytics");
    try {
      const a = await dmGet(`/clients/${dmS.clientId}/analytics?days=` + days);
      metrics.replaceChildren(
        M.kpi("Messages sent", String(a.totals.sent), "in " + a.days + " days"),
        M.kpi("Replies in", String(a.totals.received), a.replyRate != null ? Math.round(a.replyRate * 100) + "% reply rate" : ""),
        M.kpi("New leads", String(a.totals.newLeads), ""),
        M.kpi("Calls booked", String(a.totals.booked), ""),
        M.kpi("Sales", dmMoney(a.totals.revenueCents), a.totals.sales + (a.totals.sales === 1 ? " sale" : " sales")));
      rootEl.querySelector("#dm-chart").replaceChildren(barChart([
        { label: "sent", color: "var(--accent)", values: a.series.map((d) => d.sent) },
        { label: "replies", color: "var(--good)", values: a.series.map((d) => d.received) },
        { label: "booked", color: "var(--warn)", values: a.series.map((d) => d.booked) },
      ], a.series.length));
      const fun = rootEl.querySelector("#dm-funnel");
      fun.replaceChildren();
      if (!a.funnel.length) fun.append(h("p", { class: "dm-empty-hint", text: "No conversations in this range yet." }));
      else fun.append(h("div", { class: "table-wrap" }, h("table", { class: "itable" },
        h("thead", null, h("tr", null, h("th", { text: "How they found us" }), h("th", { text: "Leads" }), h("th", { text: "Replied" }), h("th", { text: "Qualified" }), h("th", { text: "Booked" }), h("th", { text: "Closed" }), h("th", { text: "Revenue" }))),
        h("tbody", null, a.funnel.map((f) => h("tr", null,
          h("td", { text: pretty(f.source) }), h("td", { text: String(f.conversations) }), h("td", { text: String(f.replied) }),
          h("td", { text: String(f.qualified) }), h("td", { text: String(f.booked) }), h("td", { text: String(f.closed) }), h("td", { text: dmMoney(f.revenueCents) })))))));
      const cal = rootEl.querySelector("#dm-cal");
      cal.replaceChildren();
      if (!a.calendar.length) cal.append(h("p", { class: "dm-empty-hint", text: "Nothing sent or queued yet." }));
      else cal.append(h("div", { class: "table-wrap" }, h("table", { class: "itable" },
        h("thead", null, h("tr", null, h("th", { text: "Day" }), h("th", { text: "Sent" }), h("th", { text: "Queued" }))),
        h("tbody", null, a.calendar.map((d) => h("tr", null,
          h("td", { text: d.day }),
          h("td", { text: Object.keys(d.sent).map((k) => pretty(k) + " " + d.sent[k]).join(", ") || "—" }),
          h("td", { text: Object.keys(d.pending).map((k) => pretty(k) + " " + d.pending[k]).join(", ") || "—" })))))));
    } catch (e) { metrics.replaceChildren(h("p", { class: "msg err", text: e.message })); }
  };
  const draw = async () => {
    rootEl.replaceChildren(clientBar(draw), h("div", { style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px" },
      h("p", { class: "sub", style: "margin:0", text: "What actually happened: sends, replies, bookings and money." }),
      h("span", { class: "spacer", style: "margin-left:auto" }), range, exportBtn), metrics, chartCard, funnelCard, calCard);
    range.querySelectorAll("button").forEach((b) => {
      b.onclick = () => { range.querySelectorAll("button").forEach((x) => x.className = "btn sm ghost"); b.className = "btn sm"; load(Number(b.dataset.days)); };
    });
    load(14);
  };
  await draw();
  return { unmount() {} };
}

/* ================================================================ AI STUDIO */
async function viewStudio(rootEl) {
  M = MS();
  const { h } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  await loadClients(true).catch(() => {});
  if (!dmS.clients.length) { rootEl.append(M.empty("No campaigns yet", "Add one on the InstantDM Campaigns page.")); return { unmount() {} }; }
  const draw = async () => {
    rootEl.replaceChildren(clientBar(draw),
      h("p", { class: "sub", text: "Tune how the AI sounds and what it knows, try it as a pretend lead - then push it live. None of this changes the AI's core rules: it still never invents facts, still hands off to you, still respects every guard rail." }));
    const settingsCard = h("div", { class: "card" }, h("h3", { text: "What the AI reads on every message" }), h("p", { class: "sub", text: "Edit directly, or use the describe-it box below and let the AI draft the change first." }), h("p", { class: "dm-empty-hint", text: "Loading…" }));
    const savedCard = h("div", { class: "card" }, h("h3", { text: "Saved replies" }), h("p", { class: "sub", text: "Your team's go-to answers. The AI reads them as phrasing examples on every conversation, and you can copy one to paste into Instagram yourself." }), h("p", { class: "dm-empty-hint", text: "Loading…" }));
    const describeCard = h("div", { class: "card" });
    const testCard = h("div", { class: "card" });
    rootEl.append(settingsCard, savedCard, describeCard, testCard);

    /* settings form */
    dmGet(`/clients/${dmS.clientId}/settings`).then((full) => {
      const inp = (v) => { const i = h("input", { type: "text" }); i.value = v == null ? "" : String(v); return i; };
      const ta = (v, rows) => { const t = h("textarea", { rows: rows || 3 }); t.value = v == null ? "" : Array.isArray(v) ? v.join("\n") : String(v); return t; };
      const toneIn = inp(full.settings?.tone), offerIn = inp(full.settings?.offer), idealIn = inp(full.settings?.idealCustomer), sumIn = inp(full.settings?.businessSummary), linkIn = inp(full.settings?.bookingLink);
      const dqTa = ta(full.settings?.disqualifiers), qqTa = ta(full.settings?.qualificationQuestions), fcTa = ta(full.settings?.forbiddenClaims), kbTa = ta(full.knowledge, 10);
      const save = h("button", { class: "btn primary", type: "submit", text: "Save settings" });
      const form = h("form", null,
        M.field("s-tone", "Tone", toneIn, "How it should sound. e.g. 'Friendly and casual. Never mention price before they ask.'"),
        M.field("s-offer", "What we book people in for", offerIn, "The offer the call is about."),
        M.field("s-ideal", "Ideal customer", idealIn, "Who this is perfect for."),
        M.field("s-sum", "What the business does", sumIn, "Two or three sentences about the business."),
        M.field("s-dq", "Not a fit (politely disqualify)", dqTa, "One per line."),
        M.field("s-qq", "Things to find out before booking", qqTa, "One per line. Asked naturally, never as a questionnaire."),
        M.field("s-fc", "Never say these", fcTa, "Exact phrases or claims that are off-limits. One per line."),
        M.field("s-kb", "Facts file (knowledge base)", kbTa, "Everything it may tell people: prices, process, FAQs. It may not invent facts - anything missing here, it will not say."),
        M.field("s-link", "Booking link", linkIn, "The only link it may ever send."),
        h("p", null, save));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const linesOf = (t) => t.value.split("\n").map((x) => x.trim()).filter(Boolean);
        save.disabled = true;
        dmPatch(`/clients/${dmS.clientId}/settings`, {
          settings: { tone: toneIn.value.trim(), offer: offerIn.value.trim(), idealCustomer: idealIn.value.trim(), businessSummary: sumIn.value.trim(), disqualifiers: linesOf(dqTa), qualificationQuestions: linesOf(qqTa), forbiddenClaims: linesOf(fcTa), bookingLink: linkIn.value.trim() || null },
          knowledge: kbTa.value,
        }).then(() => { M.toast("Saved. The AI reads the new settings from the very next message.", "good"); save.disabled = false; })
          .catch((err) => { M.toast(err.message, "err"); save.disabled = false; });
      });
      settingsCard.replaceChildren(h("h3", { text: "What the AI reads on every message" }), h("p", { class: "sub", text: "Edit directly, or use the describe-it box below and let the AI draft the change first." }), form);
      describeCardFn(describeCard, full);
    }).catch((e) => settingsCard.replaceChildren(h("p", { class: "msg err", text: e.message })));

    const describeCardFn = (card, full) => {
      card.replaceChildren(h("h3", { text: "Describe-it box" }),
        h("p", { class: "sub", text: "Type what you want in your own words. You will see the exact changes before anything is applied - and you press Apply. It can only change what the AI reads (tone, offer, rules, facts), never how it works inside." }));
      const req = h("textarea", { rows: 2, "aria-label": "Describe the change you want", placeholder: "e.g. Make it more casual, and never mention price first. Also add 'we ship from Canada' to the facts." });
      const out = h("div", null);
      const show = h("button", { class: "btn", type: "button", text: "Show me the changes" });
      show.onclick = M.guard(show, async () => {
        const request = req.value.trim();
        if (request.length < 3) { M.toast("Describe the change first.", "err"); return; }
        out.replaceChildren(h("p", { class: "dm-empty-hint", text: "Drafting the change…" }));
        const r = await dmPost(`/clients/${dmS.clientId}/describe`, { request });
        out.replaceChildren(h("p", { text: r.summary || "" }));
        if (!r.changes.length) { out.append(h("p", { class: "dm-empty-hint", text: "No changes needed - the settings already match what you described." })); return; }
        out.append(h("div", { class: "table-wrap" }, h("table", { class: "itable" },
          h("thead", null, h("tr", null, h("th", { text: "Setting" }), h("th", { text: "Before" }), h("th", { text: "After" }), h("th", { text: "Why" }))),
          h("tbody", null, r.changes.map((ch) => h("tr", null, h("td", { text: ch.label }), h("td", { text: ch.before === "" ? "(empty)" : ch.before }), h("td", { text: ch.after === "" ? "(empty)" : ch.after }), h("td", { class: "dm-empty-hint", text: ch.explanation || "" })))))));
        const apply = h("button", { class: "btn", type: "button", text: "Apply these changes" });
        const discard = h("button", { class: "btn ghost", type: "button", text: "Discard" });
        discard.onclick = () => { out.replaceChildren(); M.toast("Discarded - nothing was changed.", "good"); };
        apply.onclick = M.guard(apply, async () => {
          await dmPost(`/clients/${dmS.clientId}/describe/apply`, { changes: r.changes.map((ch) => ({ field: ch.field, value: ch.afterRaw })) });
          M.toast("Applied. The AI reads the new settings from the very next message.", "good");
          out.replaceChildren();
        });
        out.append(h("p", { style: "display:flex;gap:8px" }, apply, discard));
      });
      card.append(M.field("describe-req", "What do you want changed?", req, "Nothing changes until you press Apply."), h("p", null, show), out);
    };

    /* saved replies */
    const drawSaved = async () => {
      const rows = await dmGet(`/clients/${dmS.clientId}/saved-replies`).catch(() => []);
      savedCard.replaceChildren(h("h3", { text: "Saved replies" }), h("p", { class: "sub", text: "Your team's go-to answers. The AI reads them as phrasing examples, and you can copy one to paste into Instagram yourself." }));
      if (!rows.length) savedCard.append(h("p", { class: "dm-empty-hint", text: "None saved yet. Add the answers you type most: pricing summary, process, 'who is this' intro." }));
      for (const r of rows) {
        const del = h("button", { class: "btn sm ghost", type: "button", text: "Delete" });
        del.onclick = M.guard(del, async () => { await dmFetch("DELETE", "/saved-replies/" + r.id); M.toast("Deleted.", "good"); drawSaved(); });
        const copy = h("button", { class: "btn sm ghost", type: "button", text: "Copy" });
        copy.onclick = () => MS().copyText(r.body, "Copied.");
        savedCard.append(h("div", { class: "card", style: "box-shadow:none;margin-top:6px" },
          h("div", { style: "display:flex;gap:6px;align-items:center" }, h("b", { text: r.title }), h("span", { class: "spacer", style: "margin-left:auto" }), copy, del),
          h("p", { style: "white-space:pre-wrap;margin:6px 0 0", text: r.body })));
      }
      const titleIn = h("input", { type: "text", placeholder: "Short name, e.g. 'Pricing summary'", "aria-label": "Saved reply name" });
      const bodyTa = h("textarea", { rows: 3, placeholder: "The exact wording you like.", "aria-label": "Saved reply text" });
      const add = h("button", { class: "btn sm", type: "button", text: "Save reply" });
      add.onclick = M.guard(add, async () => {
        const t = titleIn.value.trim(), b = bodyTa.value.trim();
        if (!t || !b) { M.toast("Give it a name and the text.", "err"); return; }
        await dmPost(`/clients/${dmS.clientId}/saved-replies`, { title: t, body: b });
        M.toast("Saved. The AI reads it from the next message on.", "good"); drawSaved();
      });
      savedCard.append(M.field("sr-new", "Add a saved reply", h("div", null, titleIn, bodyTa)), h("p", null, add));
    };
    drawSaved();

    /* test chat */
    testCard.replaceChildren(h("h3", { text: "Test chat - be a pretend lead" }),
      h("p", { class: "sub", text: "Talk to your AI exactly like a stranger would. Same brain, same rules as production - but nothing is sent, saved or booked while you are here." }));
    const msgs = h("div", { class: "dm-bubbles", style: "min-height:100px" });
    msgs.append(h("p", { class: "dm-empty-hint", text: "The conversation starts here. Try: 'hey how much is it?' or 'not sure this is for me'." }));
    const ta = h("input", { type: "text", placeholder: "Type what a lead would say…", "aria-label": "Message as the pretend lead", style: "flex:1" });
    const send = h("button", { class: "btn sm", type: "button", text: "Send as lead" });
    const clear = h("button", { class: "btn sm ghost", type: "button", text: "Clear chat" });
    const notes = h("p", { class: "dm-empty-hint" });
    const history = [];
    const doSend = () => {
      const message = ta.value.trim();
      if (!message) { M.toast("Type a message first.", "err"); return; }
      send.disabled = true; ta.disabled = true;
      history.push({ direction: "in", body: message });
      msgs.append(h("div", { class: "bubble in" }, h("div", { text: message }), h("div", { class: "dm-empty-hint", text: "Pretend lead · just now" })));
      dmPost(`/clients/${dmS.clientId}/test-chat`, { message, history: history.slice(0, -1) }).then((r) => {
        if (r.error) { msgs.append(h("div", { class: "bubble out" }, h("div", { text: r.error }))); M.toast("The AI could not reply just now.", "err"); }
        else {
          history.push({ direction: "out", body: r.reply || "" });
          msgs.append(h("div", { class: "bubble out" }, h("div", { text: r.reply || "(no reply — the AI handed off)" }), h("div", { class: "dm-empty-hint", text: "Assistant · just now" })));
          const bits = [];
          if (r.handedOff) bits.push("would hand off to a human");
          (r.sandboxEvents || []).forEach((ev) => bits.push(pretty(ev.tool) + ": " + ev.detail));
          notes.textContent = bits.length ? "Sandbox notes (nothing really happened): " + bits.join(" · ") : "Sandbox notes: none — a plain reply, nothing else.";
        }
      }).catch((e) => M.toast(e.message, "err")).finally(() => { send.disabled = false; ta.disabled = false; ta.focus(); });
    };
    send.onclick = doSend;
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doSend(); } });
    clear.onclick = () => { history.length = 0; msgs.replaceChildren(h("p", { class: "dm-empty-hint", text: "Fresh start." })); notes.textContent = ""; };
    testCard.append(msgs, notes, h("div", { style: "display:flex;gap:8px;margin-top:8px;align-items:center" }, ta, send, clear));
  };
  await draw();
  return { unmount() {} };
}

/* ================================================================ ASK AI */
async function viewAskAi(rootEl) {
  M = MS();
  const { h } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  await loadClients(true).catch(() => {});
  if (!dmS.clients.length) { rootEl.append(M.empty("No campaigns yet", "Add one on the InstantDM Campaigns page.")); return { unmount() {} }; }
  const history = [];
  const openThread = (id) => {
    const dlg = h("div", null);
    MS().openDrawer("Conversation", dlg);
    dmGet(`/conversations/${id}`).then((d) => {
      dlg.replaceChildren(bubblesEl(d.messages), h("hr", { style: "border-color:var(--border)" }), convSidePanel(d, () => { }));
    }).catch((e) => dlg.replaceChildren(h("p", { class: "msg err", text: e.message })));
  };
  const draw = async () => {
    rootEl.replaceChildren(clientBar(draw),
      h("p", { class: "sub", text: "An analyst with perfect memory of your numbers - and no hands. It answers only from your real data, shows which chats it used, and if it thinks something should change it proposes it for you to confirm." }));
    const chat = h("div", { class: "dm-thread" });
    const ta = h("textarea", { rows: 2, "aria-label": "Ask a question", placeholder: "e.g. Who's hottest right now? Why did comments drop? Who should I call back today?" });
    const send = h("button", { class: "btn primary", type: "submit", text: "Ask" });
    const chips = h("div", { class: "chips" });
    ["Who's hottest right now?", "Who needs me today?", "Why did comments drop?", "How did last week go?"].forEach((s) => {
      const b = h("button", { class: "btn sm ghost", type: "button", text: s });
      b.onclick = () => { ta.value = s; ta.focus(); };
      chips.append(b);
    });
    const form = h("form", { class: "card" },
      M.field("ask-q", "Ask a question", ta, "Asking costs one AI request. On the free tier, go easy - and if it says 'slow down', wait a few seconds."),
      h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, send, chips));
    rootEl.append(chat, form);
    if (!history.length) chat.append(M.empty("Ask anything", "About this campaign's DMs, comments, bookings and health."));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = ta.value.trim();
      if (!q) { M.toast("Type a question first.", "err"); return; }
      send.disabled = true;
      history.push({ role: "user", content: q });
      chat.append(h("div", { class: "card", style: "width:fit-content;max-width:80%;margin-left:auto", text: q }));
      ta.value = "";
      const thinking = h("div", { class: "card", style: "width:fit-content;max-width:80%", text: "Thinking…" });
      chat.append(thinking);
      dmPost(`/clients/${dmS.clientId}/ask`, { question: q, history: history.filter((m) => m.role === "user").slice(-6).map((m) => ({ role: "user", content: m.content })) })
        .then((r) => {
          thinking.replaceChildren(h("p", { style: "white-space:pre-wrap;margin:0", text: r.answer }));
          if (r.sources && r.sources.length) {
            const src = h("div", { class: "chips", style: "margin-top:6px" }, h("span", { class: "dm-empty-hint", text: "Used:" }));
            r.sources.slice(0, 8).forEach((s) => { const b = h("button", { class: "btn sm ghost", type: "button", text: "@" + s.username }); b.onclick = () => openThread(s.conversationId); src.append(b); });
            thinking.append(src);
          }
          if (r.proposal) {
            const p = r.proposal;
            const what = p.action === "set_thread_mode" ? "Switch a thread to '" + modeLabel(p.mode) + "'."
              : p.action === "take_over_thread" ? "Pause the AI and take over a thread."
              : p.action === "hand_back_thread" ? "Hand a thread back to the AI."
              : p.action === "update_comment_rules" ? "Change the comment-to-DM rules." : pretty(p.action);
            const confirm = h("button", { class: "btn sm", type: "button", text: "Confirm" });
            const dismiss = h("button", { class: "btn sm ghost", type: "button", text: "Dismiss" });
            const box = h("div", { class: "card", style: "margin-top:8px" },
              h("b", { text: "The AI proposes: " + what }),
              h("p", { class: "dm-empty-hint", text: p.reason || "" }),
              h("p", { class: "dm-empty-hint", text: "Nothing changes until you confirm." }),
              h("p", null, confirm, " ", dismiss));
            dismiss.onclick = () => { box.remove(); M.toast("Proposal dismissed - nothing was changed.", "good"); };
            confirm.onclick = M.guard(confirm, async () => {
              const res = await dmPost("/ask-ai/confirm", { clientId: dmS.clientId, proposal: p });
              M.toast(res.message || "Done.", "good"); box.remove();
            });
            thinking.append(box);
          }
          if (r.usedModel === false) thinking.append(h("p", { class: "dm-empty-hint", text: "No AI model is configured, so this is the raw data." }));
          history.push({ role: "assistant", content: r.answer });
        }).catch((e) => thinking.replaceChildren(h("p", { class: "msg err", text: e.message })))
        .finally(() => { send.disabled = false; });
    });
  };
  await draw();
  return { unmount() {} };
}

/* ================================================================ SETTINGS */
async function viewDmSettings(rootEl) {
  M = MS();
  const { h } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  await loadClients(true).catch(() => {});
  if (!dmS.clients.length) { rootEl.append(M.empty("No campaigns yet", "Add one on the InstantDM Campaigns page.")); return { unmount() {} }; }
  const HOURS = [...Array(24).keys()].map((n) => String(n));
  const hourSel = (value) => { const s = h("select", { style: "max-width:8rem" }, HOURS.map((hr) => h("option", { value: hr, text: hr + ":00" }))); s.value = value == null ? "0" : String(value); return s; };
  const draw = async () => {
    rootEl.replaceChildren(clientBar(draw), h("p", { class: "sub", text: "Everything you can control: rules, hours, the Safe Lock and the objection playbook." }));
    const hoursCard = h("div", { class: "card" }, h("p", { class: "dm-empty-hint", text: "Loading…" }));
    const lockCard = h("div", { class: "card" }, h("p", { class: "dm-empty-hint", text: "Loading…" }));
    const objCard = h("div", { class: "card" }, h("p", { class: "dm-empty-hint", text: "Loading…" }));
    const faqCard = h("div", { class: "card" });
    const expCard = h("div", { class: "card" }, h("h3", { text: "Export your data" }),
      h("p", { class: "sub", text: "One click, a real CSV file: leads, full conversations, comments, or the daily analytics numbers." }),
      h("div", { class: "chips" },
        ["leads", "conversations", "comments", "analytics"].map((w) => h("a", { class: "btn sm ghost", href: "/inbound/api/clients/" + dmS.clientId + "/export/" + w, text: w[0].toUpperCase() + w.slice(1) + " CSV" }))));
    rootEl.append(hoursCard, lockCard, objCard, faqCard, expCard);

    dmGet(`/clients/${dmS.clientId}/settings`).then((full) => {
      /* quiet + away hours */
      const qOn = full.quietHoursStart != null && full.quietHoursEnd != null && full.quietHoursStart !== full.quietHoursEnd;
      const aOn = full.awayHoursStart != null && full.awayHoursEnd != null && full.awayHoursStart !== full.awayHoursEnd;
      const qStart = hourSel(full.quietHoursStart != null ? full.quietHoursStart : 22), qEnd = hourSel(full.quietHoursEnd != null ? full.quietHoursEnd : 8);
      const aStart = hourSel(full.awayHoursStart != null ? full.awayHoursStart : 22), aEnd = hourSel(full.awayHoursEnd != null ? full.awayHoursEnd : 9);
      const awayMsg = h("textarea", { rows: 2, "aria-label": "Away message" }); awayMsg.value = full.awayMessage || "";
      const qSw = M.sw("q-sw", "Quiet hours", "Nothing automated goes out in this window. Replies and follow-ups wait until it ends.", qOn);
      const aSw = M.sw("a-sw", "Away hours", "Leads get a natural ack straight away, then the AI replies properly the moment the hours end. Once per burst.", aOn);
      const saveHours = h("button", { class: "btn primary", type: "button", text: "Save hours" });
      saveHours.onclick = M.guard(saveHours, async () => {
        const q = qSw.querySelector("input").checked ? [Number(qStart.value), Number(qEnd.value)] : [null, null];
        const a = aSw.querySelector("input").checked ? [Number(aStart.value), Number(aEnd.value)] : [null, null];
        if (qSw.querySelector("input").checked && q[0] === q[1]) { M.toast("Quiet hours start and end cannot be the same hour.", "err"); return; }
        if (aSw.querySelector("input").checked && a[0] === a[1]) { M.toast("Away hours start and end cannot be the same hour.", "err"); return; }
        await dmPatch(`/clients/${dmS.clientId}/controls`, { quietHoursStart: q[0], quietHoursEnd: q[1], awayHoursStart: a[0], awayHoursEnd: a[1], awayMessage: awayMsg.value.trim() || null });
        M.toast("Hours saved. The next send respects them.", "good");
      });
      hoursCard.replaceChildren(h("h3", { text: "Quiet hours & away hours" }),
        h("p", { class: "sub", text: "Quiet hours freeze automated sends at night (reminders for booked calls still go out). Away hours send a short 'got it' to leads who write at night, and the real reply lands when you are back on." }),
        qSw, h("div", { style: "display:flex;gap:6px;align-items:center;padding:8px 0" }, h("span", { class: "dm-empty-hint", text: "From" }), qStart, h("span", { class: "dm-empty-hint", text: "to" }), qEnd),
        aSw, h("div", { style: "display:flex;gap:6px;align-items:center;padding:8px 0" }, h("span", { class: "dm-empty-hint", text: "From" }), aStart, h("span", { class: "dm-empty-hint", text: "to" }), aEnd),
        M.field("a-msg", "Away message (optional)", awayMsg, "Leave empty to use the natural default: 'Got your message! We are offline right now, back to you first thing when we are on.'"),
        h("p", null, saveHours));

      /* safe lock */
      const sl = full.safelock || {};
      const hourlyIn = h("input", { type: "number", min: "1", max: "10000", style: "max-width:8rem" }); hourlyIn.value = String(sl.maxPerHour != null ? sl.maxPerHour : 40);
      const dailyIn = h("input", { type: "number", min: "1", max: "50000", style: "max-width:8rem" }); dailyIn.value = String(sl.maxPerDay != null ? sl.maxPerDay : 300);
      const leadIn = h("input", { type: "number", min: "1", max: "200", style: "max-width:8rem" }); leadIn.value = String(sl.maxPerLeadPerDay != null ? sl.maxPerLeadPerDay : 12);
      const dupIn = h("input", { type: "number", min: "1", max: "168", style: "max-width:8rem" }); dupIn.value = String(sl.duplicateWindowHours != null ? sl.duplicateWindowHours : 24);
      const brk = M.sw("sl-brk", "Circuit breaker", "Freezes the whole campaign automatically on an error storm, a send spike or the same text repeating. Resuming is always a human decision.", sl.breaker !== false);
      const saveLock = h("button", { class: "btn primary", type: "button", text: "Save Safe Lock" });
      saveLock.onclick = M.guard(saveLock, async () => {
        await dmPatch(`/clients/${dmS.clientId}/controls`, { safelock: { maxPerHour: Number(hourlyIn.value || 40), maxPerDay: Number(dailyIn.value || 300), maxPerLeadPerDay: Number(leadIn.value || 12), duplicateWindowHours: Number(dupIn.value || 24), breaker: brk.querySelector("input").checked } });
        M.toast("Safe Lock saved. Limits apply from the very next send.", "good");
      });
      const clearBrk = h("button", { class: "btn sm ghost", type: "button", text: "Clear a tripped breaker" });
      clearBrk.onclick = M.guard(clearBrk, async () => { await dmPost(`/clients/${dmS.clientId}/safelock/clear`, {}); M.toast("Breaker cleared. Sending resumes for this campaign.", "good"); });
      lockCard.replaceChildren(h("h3", { text: "Safe Lock" }),
        h("p", { class: "sub", text: "Hard limits the AI cannot talk its way past, enforced the moment before each send. Plus a circuit breaker that freezes everything automatically when something looks wrong. The Safety Log page shows every send it blocked and why." }),
        brk,
        h("div", { class: "grid two", style: "margin-top:6px" },
          M.field("sl-hour", "Max sends per hour", hourlyIn, "All threads combined. Extra sends wait an hour."),
          M.field("sl-day", "Max sends per day", dailyIn, "Local-day ceiling for everything automated."),
          M.field("sl-lead", "Max messages to ONE lead per day", leadIn, "The anti-spam ceiling per person. Reaching it cancels the send, it never queues."),
          M.field("sl-dup", "Duplicate window (hours)", dupIn, "The exact same text (even retyped) is never re-sent to a lead inside this window. Reminders are exempt.")),
        h("p", { style: "display:flex;gap:8px" }, saveLock, clearBrk));

      /* objection playbook */
      const list = (full.objections || []).slice();
      const rowsBox = h("div", null);
      const drawRows = () => {
        rowsBox.replaceChildren();
        if (!list.length) rowsBox.append(h("p", { class: "dm-empty-hint", text: "No objections yet. Add the ones you hear most: 'too expensive', 'need to think', 'who is this?'." }));
        list.forEach((o, i) => {
          const ob = h("input", { type: "text", value: o.objection, "aria-label": "Objection " + (i + 1) });
          const re = h("textarea", { rows: 2, "aria-label": "Answer for objection " + (i + 1) }); re.value = o.response;
          ob.addEventListener("input", () => { o.objection = ob.value; });
          re.addEventListener("input", () => { o.response = re.value; });
          const rm = h("button", { class: "btn sm ghost", type: "button", text: "Remove" });
          rm.onclick = () => { list.splice(i, 1); drawRows(); };
          rowsBox.append(h("div", { class: "card", style: "box-shadow:none;margin-top:6px" },
            h("div", { style: "display:flex;gap:6px;align-items:center" }, h("b", { text: "Objection " + (i + 1) }), h("span", { class: "spacer", style: "margin-left:auto" }), rm),
            M.field("obj-" + i, "What they say", ob), M.field("obja-" + i, "Your angle", re)));
        });
      };
      drawRows();
      const addOb = h("button", { class: "btn sm ghost", type: "button", text: "+ Add objection" });
      addOb.onclick = () => { list.push({ objection: "", response: "" }); drawRows(); };
      const saveObj = h("button", { class: "btn primary", type: "button", text: "Save playbook" });
      saveObj.onclick = M.guard(saveObj, async () => {
        const clean = list.filter((o) => o.objection.trim() && o.response.trim()).map((o) => ({ objection: o.objection.trim(), response: o.response.trim() }));
        await dmPatch(`/clients/${dmS.clientId}/controls`, { objections: clean });
        M.toast("Playbook saved. The AI reads it on the very next message.", "good");
      });
      objCard.replaceChildren(h("h3", { text: "Objection playbook" }),
        h("p", { class: "sub", text: "When a lead raises one of these, the AI answers with your angle (in its own words, always honest). This is how your best closer's answers get used on every chat." }),
        rowsBox, h("p", { style: "display:flex;gap:8px" }, addOb, saveObj));
    }).catch((e) => { hoursCard.replaceChildren(h("p", { class: "msg err", text: e.message })); });

    /* FAQ trainer */
    faqCard.replaceChildren(h("h3", { text: "FAQ trainer" }),
      h("p", { class: "sub", text: "The questions your leads actually ask, straight from your inbox. Pin a perfect answer once and it becomes part of the AI's knowledge base." }));
    const faqBox = h("div", null, h("p", { class: "dm-empty-hint", text: "Looking for patterns…" }));
    faqCard.append(faqBox);
    dmGet(`/clients/${dmS.clientId}/faq`).then((r) => {
      faqBox.replaceChildren();
      if (!(r.rows || []).length) { faqBox.append(h("p", { class: "dm-empty-hint", text: "No repeated questions yet - this fills up as real conversations come in." })); return; }
      r.rows.forEach((q) => {
        const pin = h("button", { class: "btn sm ghost", type: "button", text: "Pin answer" });
        pin.onclick = () => {
          const dlg = h("div", null);
          const answer = h("textarea", { rows: 4 });
          const save = h("button", { class: "btn primary", type: "button", text: "Pin it" });
          save.onclick = M.guard(save, async () => {
            const a = answer.value.trim();
            if (a.length < 2) { M.toast("Write the answer first.", "err"); return; }
            await dmPost(`/clients/${dmS.clientId}/faq/pin`, { question: q.q, answer: a });
            MS().closeDrawer(); M.toast("Pinned. The AI can now use that answer.", "good");
          });
          dlg.append(h("p", { class: "sub", text: "Question: '" + q.q + "'" }), M.field("pin-a", "Your answer (this goes into the knowledge base)", answer), h("p", null, save));
          MS().openDrawer("Pin the perfect answer", dlg);
        };
        faqBox.append(h("div", { style: "display:flex;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)" },
          h("div", { style: "min-width:0" }, h("b", { text: "“" + q.q + "”" }), h("div", { class: "dm-empty-hint", text: q.n + " times · last " + whenIso(q.lastAt) })),
          h("span", { class: "spacer", style: "margin-left:auto" }), pin));
      });
    }).catch((e) => faqBox.replaceChildren(h("p", { class: "msg err", text: e.message })));
  };
  await draw();
  return { unmount() {} };
}

/* ================================================================ SAFETY LOG */
async function viewSafety(rootEl) {
  M = MS();
  const { h } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  await loadClients(true).catch(() => {});
  if (!dmS.clients.length) { rootEl.append(M.empty("No campaigns yet", "Add one on the InstantDM Campaigns page.")); return { unmount() {} }; }
  const SAFETY_LABELS = { safelock_blocked: "Safe Lock blocked a send", duplicate_suppressed: "Duplicate text suppressed", send_blocked_window: "Blocked: outside the 24h window", partial_send: "Partial send (stopped mid-message)", quiet_hours_deferred: "Deferred to after quiet hours", send_hold_skipped: "Held while sending was paused", converse_skipped: "Reply skipped (last message was ours)", followup_not_planned: "Follow-up not planned", followup_cancelled: "Follow-up cancelled", away_ack_sent: "Away hours: ack sent", opt_out: "Lead opted out", human_takeover: "Human took over" };
  const draw = async () => {
    rootEl.replaceChildren(clientBar(draw),
      h("p", { class: "sub", text: "Every message the lock deliberately blocked, held or postponed - and exactly why. Nothing here is an error; this is the lock doing its job." }));
    const brakesCard = h("div", { class: "card" }, h("h3", { text: "Brakes & breaker" }), h("p", { class: "sub", text: "Brakes slow openers automatically when replies drop or errors spike. A tripped Safe Lock freezes everything instead." }), h("p", { class: "dm-empty-hint", text: "Loading…" }));
    const logCard = h("div", { class: "card" }, h("h3", { text: "Blocked & held sends" }), h("p", { class: "sub", text: "Newest first, across this campaign." }), h("p", { class: "dm-empty-hint", text: "Loading…" }));
    rootEl.append(brakesCard, logCard);
    try {
      const r = await dmGet(`/clients/${dmS.clientId}/safety-log`);
      const b = h("div", null);
      if (!(r.brakes || []).length) b.append(h("p", { class: "dm-empty-hint", text: "No brakes are on, and the breaker has not tripped recently." }));
      else r.brakes.forEach((br) => b.append(h("p", null, M.badge("Brake", "warn"), " " + br.reason + " — until " + whenIso(br.until))));
      brakesCard.append(b);
      const log = h("div", { class: "table-wrap" });
      if (!(r.events || []).length) log.append(h("p", { class: "dm-empty-hint", text: "Nothing blocked yet. When the lock stops a send, the reason lands here." }));
      else log.append(h("table", { class: "itable" },
        h("thead", null, h("tr", null, h("th", { text: "When" }), h("th", { text: "Lead" }), h("th", { text: "What the lock did" }), h("th", { text: "Why" }))),
        h("tbody", null, r.events.map((e) => {
          const bits = [];
          if (e.data && typeof e.data === "object") {
            if (e.data.reason) bits.push(String(e.data.reason));
            if (e.data.kind) bits.push("kind: " + pretty(e.data.kind));
            if (e.data.preview) bits.push("“" + String(e.data.preview).slice(0, 80) + "”");
            if (e.data.until) bits.push("until " + whenIso(e.data.until));
            if (e.data.daysAway) bits.push("away " + e.data.daysAway + " days");
          }
          return h("tr", null, h("td", { text: whenIso(e.at) }), h("td", { text: "@" + (e.username || "unknown") }),
            h("td", null, M.badge(SAFETY_LABELS[e.kind] || pretty(e.kind), ["safelock_blocked", "opt_out", "send_blocked_window"].includes(e.kind) ? "bad" : e.kind === "away_ack_sent" ? "accent" : "warn")),
            h("td", { class: "dm-empty-hint", text: bits.join(" · ") }));
        }))));
      logCard.append(log);
    } catch (e) { brakesCard.append(h("p", { class: "msg err", text: e.message })); }
  };
  await draw();
  return { unmount() {} };
}

/* ================================================================ HEALTH */
async function viewHealth(rootEl) {
  M = MS();
  const { h } = M;
  let st = null;
  try { st = await dmStatus(); } catch { st = null; }
  if (!st || st.state !== "on") { rootEl.append(offCard(st, () => M.go())); return { unmount() {} }; }
  rootEl.append(h("p", { class: "sub", text: "Is everything running, what broke recently, and what every setting actually does. InstantDM runs on its own database (INBOUND_DATABASE_URL); Maison One runs on DATABASE_URL - the two never share one." }));
  const cards = h("div", { class: "grid two" });
  rootEl.append(cards);
  const schemaCard = h("div", { class: "card" }, h("h3", { text: "Database" }), h("p", { class: "dm-empty-hint", text: "Checking…" }));
  const workerCard = h("div", { class: "card" }, h("h3", { text: "Is the worker running?" }), h("p", { class: "dm-empty-hint", text: "Checking…" }));
  const limitCard = h("div", { class: "card" }, h("h3", { text: "AI usage today" }), h("p", { class: "dm-empty-hint", text: "Checking…" }));
  const queueCard = h("div", { class: "card" }, h("h3", { text: "Queues" }), h("p", { class: "dm-empty-hint", text: "Checking…" }));
  const brakeCard = h("div", { class: "card" }, h("h3", { text: "Safety brakes" }), h("p", { class: "dm-empty-hint", text: "Checking…" }));
  const errCard = h("div", { class: "card" }, h("h3", { text: "Recent errors (last 24 hours)" }), h("p", { class: "dm-empty-hint", text: "Checking…" }));
  cards.append(schemaCard, workerCard, limitCard, queueCard, brakeCard, errCard);
  try {
    const r = await dmGet("/health" + (dmS.clientId ? "?clientId=" + encodeURIComponent(dmS.clientId) : ""));
    schemaCard.append(r.schema.ok ? M.badge("Database OK", "good", true) : M.badge("Database incomplete", "bad", true), h("p", { class: "dm-empty-hint", text: r.schema.note }));
    workerCard.append(r.worker.alive === true ? M.badge("Running", "good", true) : r.worker.alive === false ? M.badge("Not responding", "bad", true) : M.badge("No heartbeat yet", "", true),
      h("p", { class: "dm-empty-hint", text: r.worker.note }),
      h("p", { class: "dm-empty-hint", text: r.worker.lastHeartbeatAt ? "Last check-in: " + whenIso(r.worker.lastHeartbeatAt) : "The worker writes a heartbeat every 30 seconds once it runs." }));
    const pct = r.usage.limit > 0 ? Math.min(100, Math.round((r.usage.today / r.usage.limit) * 100)) : 0;
    limitCard.append(h("p", null, h("b", { text: r.usage.today + " of about " + r.usage.limit + " AI requests used today" + (pct >= 80 ? " — close to the free limit" : "") })), M.meter(pct, 100, pct >= 80 ? "warn" : "accent"),
      h("p", { class: "dm-empty-hint", text: ((r.usage.byKind || []).map((k) => pretty(k.kind) + ": " + k.calls).join(" · ") || "No requests yet today.") + " " + r.usage.note }),
      pct >= 80 ? h("p", { class: "msg err", text: "When the free tier runs out, replies pause until tomorrow or until you upgrade. Leads are never messaged with an error." }) : null);
    queueCard.append(h("dl", { class: "dm-dl" },
      h("dt", { text: "Jobs waiting" }), h("dd", { text: String(r.queues.jobsPending) }),
      h("dt", { text: "Jobs running now" }), h("dd", { text: String(r.queues.jobsRunning) }),
      h("dt", { text: "Messages waiting to send" }), h("dd", { text: String(r.queues.sendsPending) }),
      h("dt", { text: "Failed jobs (24h)" }), h("dd", { text: String(r.queues.deadJobs24h) })),
      h("p", { class: "dm-empty-hint", text: "'Jobs' are the small tasks the worker chews through: read a message, think, send, schedule. A few waiting is normal; hundreds mean the worker is behind or down." }));
    if (!r.brakes.length) brakeCard.append(h("p", { class: "dm-empty-hint", text: "No brakes are on." }));
    else r.brakes.forEach((b) => brakeCard.append(h("p", null, M.badge("Brake on", "warn"), " " + b.reason + " — until " + whenIso(b.until))));
    brakeCard.append(h("p", { class: "dm-empty-hint", text: "Brakes slow sending automatically when replies drop or errors spike - Instagram protection, not a punishment. The Safe Lock (Settings) is the harder stop." }));
    if (!r.errors.length) errCard.append(h("p", { class: "dm-empty-hint", text: "No errors in the last 24 hours. Nice." }));
    else errCard.append(h("div", { class: "table-wrap" }, h("table", { class: "itable" },
      h("thead", null, h("tr", null, h("th", { text: "Where" }), h("th", { text: "When" }), h("th", { text: "What went wrong" }))),
      h("tbody", null, r.errors.map((eItem) => h("tr", null, h("td", { text: eItem.where }), h("td", { text: whenIso(eItem.at) }),
        h("td", null, h("span", { text: eItem.message }),
          eItem.payload ? h("details", null, h("summary", { class: "dm-empty-hint", text: "Show raw payload (copy this when asking for help)" }), h("pre", { style: "white-space:pre-wrap;font-size:10.5px", text: eItem.payload })) : null)))))));
  } catch (e) {
    for (const c of [schemaCard, workerCard, limitCard, queueCard, brakeCard, errCard]) c.append(h("p", { class: "msg err", text: e.message }));
  }
  /* the vendored "what every setting means" glossary, word for word */
  const helpItems = [
    ["Default way the AI handles new chats (mode)", "The AI's playbook: 'Qualify and book' balances chat and booking; 'Soft nurture' is low pressure; 'Direct closer' pushes to the point for hot leads; 'No-show recovery' gently rebooks missed calls."],
    ["Lowest score to DM automatically", "A commenter's score mixes how interested they seem (60%) and how well they match your ideal customer (40%). Below the bar, they follow the 'what to do with them' rule instead of getting a DM."],
    ["Most comment DMs per day", "A hard ceiling so Instagram never sees a flood. Empty = the account's normal daily limit, which also ramps up slowly on a fresh account."],
    ["Minimum minutes between comment DMs", "Spacing between first DMs. A random extra few minutes are added so the pace feels human."],
    ["Hours the AI stays quiet after you reply yourself", "When a human sends a message in a thread, the AI steps back. Smart Cooldown can shorten this automatically to match how fast the lead normally talks."],
    ["Quiet hours", "Automated sends wait until quiet hours end. Booked-call reminders still go out, because the lead picked that time."],
    ["Away hours", "Leads who write at night get a short 'got it' straight away, and the real reply lands the moment the hours end."],
    ["Safe Lock", "Hard caps on sends per hour, per day, and per lead, plus a duplicate-text window and a circuit breaker that freezes everything when numbers look wrong. Every blocked send is on the Safety Log."],
    ["Pause the AI - take over myself", "Instantly stops all sends and follow-ups on that thread until you press 'Hand back'. Replying from Instagram does the same thing automatically."],
    ["Call status", "Tracks the actual call: booked, rescheduled, cancelled, completed, no-show. It drives the nudges - a confirmed call cancels 'please book' messages; a no-show starts gentle rebooking."],
    ["Next follow-up", "After every message the AI plans whether to follow up, when, and why. Hard limits still apply: opt-outs, quiet hours, caps and Instagram's 24-hour window always win."],
    ["Held for review (comments)", "Commenters below your score bar wait here. Approve to send them a first DM, skip to leave them alone."],
    ["Flagged comments", "Hostile or sensitive comments the AI will not touch. A human should read them."],
    ["Tags", "Little labels you put on leads (vip, follow-up-friday). The AI sees them for context, and you can filter and search by them."],
    ["Objection playbook", "Your best answers to 'too expensive', 'need to think' and friends. The AI uses them as its angle, in its own words."],
    ["Saved replies", "Phrasing the team likes. The AI mirrors their spirit, and you can copy one to paste yourself."],
    ["FAQ trainer", "Finds the questions leads ask over and over. Pin an answer once and it joins the knowledge base."],
    ["Facts file (knowledge base)", "The only source the AI may quote for prices, process and FAQs. If a fact is not there, it will not invent one - it hands off instead."],
    ["Booking link", "The only link the AI may ever send. Nothing else gets through, even if a lead asks."],
    ["Describe-it box", "Type what you want changed; the AI drafts exact before/after edits to the settings it reads. Nothing is applied until you press Apply. It can never change the AI's core logic."],
    ["Ask AI", "Answers questions from your live data only, and shows which conversations it used. It never changes anything by itself - proposals need your confirm."],
    ["Free-limit warnings", "Counts today's AI requests against an estimate of the free tier (set AI_FREE_DAILY_REQUEST_LIMIT to match your plan). Near the limit, the Health page warns you before replies start pausing."],
  ];
  rootEl.append(h("div", { class: "card" }, h("h3", { text: "What every setting means" }), h("p", { class: "sub", text: "Plain words, no jargon." }),
    h("dl", { class: "dm-dl" }, helpItems.flatMap(([a, b]) => [h("dt", { text: a }), h("dd", { text: b })]))));
  return { unmount() {} };
}

/* ---------------------------------------------------------------- registration */
function reg() {
  M = window.MS;
  if (!M || !M.VIEWS) return setTimeout(reg, 300);
  M.VIEWS["dm-inbox"] = viewInbox;
  M.VIEWS["dm-pipeline"] = viewPipeline;
  M.VIEWS["dm-campaigns"] = viewDmCampaigns;
  M.VIEWS["dm-comments"] = viewComments;
  M.VIEWS["dm-analytics"] = viewDmAnalytics;
  M.VIEWS["dm-studio"] = viewStudio;
  M.VIEWS["dm-ask"] = viewAskAi;
  M.VIEWS["dm-settings"] = viewDmSettings;
  M.VIEWS["dm-safety"] = viewSafety;
  M.VIEWS["dm-health"] = viewHealth;
  /* v6.7: the campaign pages (views14.js) embed the inbound views and write through the same
     proxy the InstantDM pages use. Exposing the small toolkit here keeps one code path: same
     fetch helper, same state cache, same business selector. The vendored engine is untouched. */
  M.dm = {
    get: dmGet, post: dmPost, patch: dmPatch, fetch: dmFetch, status: dmStatus,
    setClient: (id) => { if (id) { dmS.clientId = id; saveClient(); } },
    clientId: () => dmS.clientId, loadClients,
    stateLabels: STATE_LABELS, stateStage: STATE_STAGE,
    offCard: (st, retry) => offCard(st, retry),
    when: whenIso, money: dmMoney, pretty
  };
}
reg();
})();
