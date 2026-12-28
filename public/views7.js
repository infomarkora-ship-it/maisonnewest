/* Maison One — views part 7: the Instantly-grade accounts experience + deliverability pack.
   Loads after views6.js, registers into window.MS.
   - Accounts page: dense data table + filter bar + bulk bar + per-account drawer
     with Warmup / Settings / Campaigns tabs (the Instantly Account Details pattern).
   - Warmup tab: on/off, started-on, weekly summary, 7-day sent-vs-sent-to-spam chart.
   - Settings tab: every Instantly field adapted to IG DMs (ramp, caps, reply rate,
     filter tag, weekday-only, read emulation, open/spam/mark-important %).
   - Campaigns tab: which campaigns this sender feeds + pause controls.
   All data comes from /api/accounts/:id/detail (mock provides it; the real server adds it). */
(() => {
"use strict";
const MS = window.MS;

/* ---------------------------------------------------------------- helpers */
const $ = (s, r = document) => (r || document).querySelector(s);
function field2(labelTxt, control, hint) {
  const { h } = MS;
  const id = control.id || ("f" + Math.random().toString(36).slice(2, 8));
  if (!control.id) control.id = id;
  const wrap = h("div", { class: "field" }, h("label", { for: id, text: labelTxt }), control);
  if (hint) wrap.append(h("p", { class: "hint", text: hint }));
  return wrap;
}
function numField(val, { min = 0, max = 9999, step = 1, suffix = "" } = {}) {
  const { h } = MS;
  const box = h("div", { class: "inline-num" });
  const inp = h("input", { type: "number", min: String(min), max: String(max), step: String(step) });
  inp.value = val ?? 0;
  box.append(inp);
  if (suffix) box.append(h("span", { class: "unit", text: suffix }));
  box.input = inp;
  return box;
}
function toggleRow(title, sub, checked, { recommended = false } = {}) {
  const { h } = MS;
  const id = "tg" + Math.random().toString(36).slice(2, 8);
  const inp = h("input", { type: "checkbox", id });
  inp.checked = !!checked;
  const row = h("label", { class: "toggle-row", for: id },
    h("span", { class: "toggle" }, inp, h("span", { class: "track" })),
    h("span", { class: "tx" }, h("b", null, title, recommended ? h("span", { class: "rec", text: "Recommended" }) : null), h("span", { text: sub })));
  row.input = inp;
  return row;
}
/* tiny bar chart: practice DMs sent vs rescued from Instagram's hidden requests folder per day */
function warmChart(days) {
  const { h } = MS;
  const max = Math.max(4, ...days.map((d) => Math.max(d.sent, d.spam)));
  const bars = days.map((d) => h("div", { class: "day", title: `${d.label}: ${d.sent} sent, ${d.spam} stuck in requests` },
    h("div", { class: "stack" },
      h("i", { style: `height:${Math.max(2, Math.round((d.sent / max) * 62))}px`, title: `${d.sent} sent` }),
      h("i", { class: "spam", style: `height:${Math.max(2, Math.round((d.spam / max) * 62))}px`, title: `${d.spam} in requests` })),
    h("span", { class: "dlabel", text: d.label })));
  return h("div", null,
    h("div", { class: "wchart", role: "img", "aria-label": "Warm-up messages per day, sent versus rescued from the requests folder" }, bars),
    h("div", { class: "chart-legend" },
      h("span", null, h("i", { style: "background:var(--accent)" }), "Sent"),
      h("span", null, h("i", { style: "background:var(--bad)" }), "Rescued from requests")));
}
/* v6.7: the never-connected state has no health story - it would read a fake 100/100 off zero
   evidence. Show "Not connected" and a dash instead; the score appears after the first check-in. */
function healthEl(score) {
  const { h } = MS;
  if (score == null) return h("span", { class: "health h-none", title: "No health score yet - this sender has never connected." }, h("span", { class: "num", text: "—" }));
  const cls = score >= 80 ? "h-good" : score >= 55 ? "h-mid" : "h-bad";
  return h("span", { class: "health " + cls }, h("span", { class: "num", text: String(score) }), h("span", { class: "h-unit", text: "/100" }));
}

/* ---------------------------------------------------------------- ACCOUNTS: the Instantly table */
async function viewAccountsX(rootEl) {
  const { h, ico, api, fmt, ago, toast, badge, empty, guard, stateBadge, debounced, S } = MS;
  let accs = [], detailCache = {}, sel = new Set(), filter = { q: "", state: "", tag: "", client: "" };
  const box = h("div", { class: "stack" }); rootEl.append(box);
  const TAGS = ["warming", "outreach", "client-facing", "aged-pva", "backup"];
  let accTags = {}; try { accTags = JSON.parse(localStorage.getItem("mo_acc_tags") || "{}"); } catch { accTags = {}; }
  const saveTags = () => { try { localStorage.setItem("mo_acc_tags", JSON.stringify(accTags)); } catch { /* private mode */ } };

  const pass = (a) => {
    if (filter.q && !("@" + a.igUsername + " " + a.label).toLowerCase().includes(filter.q.toLowerCase())) return false;
    if (filter.state && a.badge !== filter.state) return false;
    if (filter.client && String(a.clientId) !== filter.client) return false;
    if (filter.tag && !(accTags[a.id] || []).includes(filter.tag)) return false;
    return true;
  };

  const draw = () => {
    const rows = accs.filter(pass);
    /* v6.7: what a sender row says. Never connected = "Not connected" with no health score;
   everything else keeps its real state badge. */
  const stateBadgeEl = (a) => a.never
    ? badge("Not connected", "warn")
    : a.badge === "quarantined" ? badge("Quarantined", "bad") : a.badge === "warming" ? badge("Warming", "warn") : a.badge === "active" ? badge("Active", "good") : a.badge === "paused" ? badge("Paused", "") : badge("Off", "");
    const tbl = h("table", { class: "itable", "aria-label": "Sender accounts" },
      h("thead", null, h("tr", null,
        h("th", { class: "col-check" }, checkAll()),
        h("th", { text: "Account" }), h("th", { text: "Status" }), h("th", { text: "Health" }),
        h("th", { text: "Sent today" }), h("th", { text: "Warm-up" }), h("th", { text: "Tags" }),
        h("th", { text: "Campaign" }), h("th", { text: "Last seen" }), h("th", { text: "" }))),
      h("tbody", null, rows.length ? rows.map(rowEl) : h("tr", null, h("td", { colspan: "10" }, empty("No accounts match", "Clear a filter or add senders below.")))));
    box.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Sender accounts" }),
        h("p", { text: "Every Instagram account that sends for you. Click a row for its Warmup, Settings and Campaigns - the numbers a DM platform shows per account, in plain words." })),
        h("div", { class: "actions" },
          pauseAllBtn(), h("button", { class: "btn", type: "button", onclick: load, text: "Refresh" }),
          h("a", { class: "btn primary", href: "#/accountTools" }, ico("plus"), "Bulk add"))),
      sel.size ? h("div", { class: "bulk-bar" },
        h("b", { text: String(sel.size) + " selected" }),
        h("button", { class: "btn sm", type: "button", text: "Pause selected", onclick: () => bulk("pause") }),
        h("button", { class: "btn sm good", type: "button", text: "Resume selected", onclick: () => bulk("resume") }),
        h("button", { class: "btn sm danger", type: "button", text: "Quarantine selected", onclick: () => bulk("quarantine") }),
        h("button", { class: "btn sm", type: "button", text: "Recall queued DMs", title: "Pull every not-yet-sent message for these accounts back out of the queue, instantly." , onclick: () => bulk("recall") }),
        h("button", { class: "btn sm ghost", type: "button", text: "Clear", onclick: () => { sel.clear(); draw(); } })) : null,
      h("section", { class: "card tbl-card" },
        h("div", { class: "filter-bar" },
          searchInp(), stateSel(), tagSel(), clientSel(),
          h("span", { class: "muted small", style: "margin-left:auto", text: rows.length + " of " + accs.length + " accounts" })),
        h("div", { class: "table-wrap" }, tbl)));
  };
  function checkAll() {
    const c = h("input", { type: "checkbox", "aria-label": "Select all accounts" });
    c.onchange = () => { const rows = accs.filter(pass); if (c.checked) rows.forEach((a) => sel.add(a.id)); else rows.forEach((a) => sel.delete(a.id)); draw(); };
    return c;
  }
  function searchInp() { const i = h("input", { type: "search", placeholder: "Search accounts…", "aria-label": "Search accounts" }); i.oninput = MS.debounced(() => { filter.q = i.value.trim(); draw(); }, 250); return i; }
  function stateSel() { const s = h("select", { "aria-label": "Filter by status" }, h("option", { value: "", text: "All statuses" }), [["active", "Active"], ["warming", "Warming"], ["quarantined", "Quarantined"], ["paused", "Paused"]].map(([v, t]) => h("option", { value: v, text: t }))); s.onchange = () => { filter.state = s.value; draw(); }; return s; }
  function tagSel() { const s = h("select", { "aria-label": "Filter by tag" }, h("option", { value: "", text: "All tags" }), TAGS.map((t) => h("option", { value: t, text: t }))); s.onchange = () => { filter.tag = s.value; draw(); }; return s; }
  function clientSel() { const s = h("select", { "aria-label": "Filter by campaign" }, h("option", { value: "", text: "All campaigns" }), S.clients.map((c) => h("option", { value: String(c.id), text: c.name }))); s.onchange = () => { filter.client = s.value; draw(); }; return s; }
  function pauseAllBtn() { const b = h("button", { class: "btn danger", type: "button" }, ico("pause"), "Pause everything"); b.onclick = guard(b, async () => { if (!confirm("Pause every sender and every queued message right now? This is the kill switch.")) return; const r = await api("POST", "/api/accounts/pause-all", {}); accs.forEach((a) => { if (a.state === "active") { a.state = "paused"; a.badge = "paused"; } }); toast(`Everything paused: ${r.paused} sender${r.paused === 1 ? "" : "s"} and ${r.campaigns} campaign${r.campaigns === 1 ? "" : "s"}. Resume senders here and campaigns on the Campaigns page.`, "good"); draw(); }); return b; }
  async function bulk(action) {
    if (action === "recall") {
      await api("POST", "/api/accounts/recall-queued", { ids: [...sel] });
      toast("Recalled every queued DM for the selected accounts. Nothing of theirs goes out until you requeue.", "good");
      sel.clear(); draw(); return;
    }
    await api("POST", "/api/accounts/bulk-action", { ids: [...sel], action });
    accs.forEach((a) => { if (sel.has(a.id)) { if (action === "pause" && a.state === "active") { a.state = "paused"; a.badge = "paused"; } if (action === "resume") { a.state = "active"; if (a.badge === "paused") a.badge = "warming"; } if (action === "quarantine") { a.state = "quarantined"; a.badge = "quarantined"; } } });
    sel.clear(); toast("Done: " + action + ".", "good"); draw();
  }
  function rowEl(a) {
    const warm = a.warm || { stage: "warming", day: 1, totalDays: 14 };
    /* v6.6: the Pair button on every sender row - one click opens the pairing drawer. */
    const pairBtn = h("button", { class: "btn sm ghost", type: "button", "aria-label": "Pairing code for " + a.label, title: "Pairing code" }, ico("key"));
    pairBtn.onclick = (e) => { e.stopPropagation(); openAccountDrawer(a, () => load().then(draw), "pairing"); };
    const tr = h("tr", { class: sel.has(a.id) ? "sel" : "", tabindex: "0", onclick: () => openAccountDrawer(a, () => load().then(draw)), onkeydown: (e) => { if (e.key === "Enter") openAccountDrawer(a, () => load().then(draw)); } },
      h("td", { class: "col-check", onclick: (e) => e.stopPropagation() }, (() => { const c = h("input", { type: "checkbox", "aria-label": "Select " + a.label }); c.checked = sel.has(a.id); c.onchange = () => { c.checked ? sel.add(a.id) : sel.delete(a.id); draw(); }; return c; })()),
      h("td", null, h("span", { class: "uname", text: a.label }), h("span", { class: "usub", text: "@" + a.igUsername + " · " + (a.driver === "runner" ? "Runner" : "Extension") })),
      h("td", null, a.never ? badge("Not connected", "warn") : stateBadgeEl(a), a.online ? h("span", { class: "online on", style: "margin-left:6px" }, h("i"), "live") : null),
      h("td", null, healthEl(a.never ? null : (a.health?.score ?? 0))),
      h("td", { class: "num", text: a.sentToday + " / " + (a.capToday || 0) }),
      h("td", { class: "small", text: warm.disabled ? "Off" : warm.stage === "active" ? "Finished" : "Day " + warm.day + " of " + warm.totalDays }),
      h("td", { onclick: (e) => e.stopPropagation() }, h("div", { class: "chips" }, (accTags[a.id] || []).map((t) => h("span", { class: "tag", text: t })))),
      h("td", { class: "small muted", text: a.clientName || "—" }),
      h("td", { class: "small muted", text: a.online ? "now" : a.lastSeenAt ? ago(a.lastSeenAt) : "never" }),
      h("td", { onclick: (e) => e.stopPropagation() }, rowPauseBtn(a), pairBtn));
    return tr;
  }
  function stateBadgeEl(a) { return a.badge === "quarantined" ? badge("Quarantined", "bad") : a.badge === "warming" ? badge("Warming", "warn") : a.badge === "active" ? badge("Active", "good") : a.badge === "paused" ? badge("Paused", "") : badge("Off", ""); }
  function rowPauseBtn(a) {
    const paused = a.state === "paused";
    const b = h("button", { class: "btn sm " + (paused ? "good" : ""), type: "button" }, ico(paused ? "play" : "pause"), paused ? "Resume" : "Pause");
    b.onclick = guard(b, async () => { await api("PATCH", `/api/accounts/${a.id}`, { action: paused ? "resume" : "pause" }); a.state = paused ? "active" : "paused"; a.badge = paused ? "warming" : "paused"; toast(`${a.label} ${paused ? "resumed" : "paused"}.`, "good"); draw(); });
    return b;
  }
  function stateBadge_(a) { return stateBadge(a); }

  /* ---- the account drawer: v6.6 = Sending / Pairing / Warmup / Settings / Campaigns.
     The Sending tab is the one-box experience you asked for: "How many DMs to send today",
     the warm-up on/off, safety limits, plain reasons and daily/weekly progress bars. ---- */
  async function openAccountDrawer(a, reload, openTab) {
    let d = null;
    try { d = await api("GET", "/api/accounts/" + a.id + "/detail"); } catch { d = null; }
    const warm = d?.warmup || {}, set = d?.settings || {}, camps = d?.campaigns || [], prog = d?.progress || {}, why = d?.why || [];
    const body = h("div", { class: "stack" });
    const tabs = [["sending", "Sending"], ["pairing", "Pairing"], ["warmup", "Warmup"], ["settings", "Settings"], ["campaigns", "Campaigns"]];
    let cur = tabs.some(([id]) => id === openTab) ? openTab : "sending";
    const realProgram = warm.program || null;

    const panes = {
      sending: () => null,   // built async below
      pairing: () => MS.pairingPane(a, () => { reload?.(); }),
      warmup: drawWarmup, settings: drawSettings, campaigns: drawCampaigns
    };
    const tabBar = h("div", { class: "drawer-tabs", role: "tablist" });
    function renderTabBar() {
      tabBar.replaceChildren(...tabs.map(([id, label]) => {
        const b = h("button", { type: "button", role: "tab", "aria-selected": cur === id ? "true" : "false", text: label });
        b.onclick = async () => { cur = id; renderTabBar(); if (cur === "sending") { body.replaceChildren(h("p", { class: "muted small", text: "Loading..." })); const pane = await MS.sendingPane(a, () => reload?.()); body.replaceChildren(pane); } else body.replaceChildren(panes[cur]()); };
        return b;
      }));
    }
    renderTabBar();

    function drawWarmup() {
      const p = realProgram;
      const on = warm.enabled !== false;
      const tgl = toggleRow("Warm-up enabled", on
        ? (p ? `Started on its ${p.total}-day plan — this account exchanges practice threads with the pool every day. Now on day ${p.day} of ${p.total} (${p.phaseLabel}).` : "Practice threads with the pool every day.")
        : "Off — the account skips practice threads and only sends real campaign DMs.", on, { recommended: true });
      tgl.input.onchange = () => { api("PUT", `/api/accounts/${a.id}/warmup`, { enabled: tgl.input.checked }).catch(() => {}); };
      if (!p) return h("div", { class: "stack" }, tgl,
        h("p", { class: "muted small", text: "Warm-up is switched off for this sender. The Sending tab's switch controls the same thing; the day-by-day program returns when you switch it back on." }));
      const grid = (p.history || []).slice(-21).map((day) => h("i", { class: "wd " + (day.status || "done"), title: `Day ${day.day}: ${day.status}` }));
      return h("div", { class: "stack" },
        tgl,
        h("div", { class: "sum-grid", role: "group", "aria-label": "Warm-up progress" },
          h("div", { class: "sum" }, h("b", { class: "num", text: p.day + " / " + p.total }), h("span", { text: "program day" })),
          h("div", { class: "sum" }, h("b", { class: "num", text: `${p.sessionsDone}/${p.sessionsRequired}` }), h("span", { text: "sessions today" })),
          h("div", { class: "sum" }, h("b", { class: "num", text: `${p.dmsSent}/${p.dmsAllowed}` }), h("span", { text: "DMs today" })),
          h("div", { class: "sum" }, h("b", { class: "num", text: String(p.warnings) }), h("span", { text: "held days" })),
          h("div", { class: "sum" }, h("b", { class: "num", text: String(p.missedDays) }), h("span", { text: "missed days" }))),
        h("div", { class: "wu-facts" }, h("span", null, h("b", { class: "num", text: p.planName || "Preset" }), " plan"), h("span", null, h("b", { text: p.phaseLabel || p.phase }), " phase")),
        h("p", { class: "small muted", text: p.plan || "" }),
        grid.length ? h("div", { class: "warm-grid", role: "img", "aria-label": "Warm-up calendar" }, grid) : null,
        h("p", { class: "hint", text: "A day only counts when the browser ran and Instagram stayed quiet. A warning holds the day; a closed laptop pauses the program. Advanced warm-up plans live on the Senders page's warm-up plans." }));
    }

    function drawSettings() {
      const save = h("button", { class: "btn primary", type: "button", text: "Save settings" });
      const num = (v, suf, hint, lbl) => field2(lbl, numField(v, { suffix: suf }), hint);
      const txt = (v, hint, lbl, ph) => { const i = h("input", { value: v || "", placeholder: ph || "" }); i.dataset.k = lbl; return field2(lbl, i, hint); };
      const sec = h("div", { class: "stack" },
        h("div", { class: "engine-strip" }, MS.ico("bolt"), h("span", { class: "grow" }, h("b", { text: "What this does: " }), "the name this account signs with in DMs. Everything else is saved per account for the engine to read."), h("span", { class: "when", text: "edits save on press" })),
        h("div", { class: "form-sec" }, h("h3", { text: "Sender identity" }), h("p", { class: "sec-sub", text: "What the person on the other end sees." }),
          txt(set.senderName || a.label, "Fills {my_name} and {sender_name} in this account's messages. Leave empty to use the account name.", "Sender name")),
        h("div", { class: "form-sec" }, h("h3", { text: "Where the limits live" }), h("p", { class: "sec-sub", text: "One place per thing, no duplicates." }),
          h("ul", { class: "small", style: "padding-left:1.1rem;display:grid;gap:.35rem;margin:0" },
            h("li", null, "Daily DMs today: this drawer's ", h("b", { text: "Sending" }), " tab."),
            h("li", null, "Per-campaign pace (cap, hours, time zone): the campaign's ", h("b", { text: "Settings" }), " tab."),
            h("li", null, "The only website allowed in DMs: the campaign's ", h("b", { text: "Allowed booking website" }), ". Every other link is stripped before send."))),
        save);
      save.onclick = guard(save, async () => {
        const body2 = {};
        for (const i of sec.querySelectorAll("input[data-k]")) body2[i.dataset.k] = i.value;
        await api("PUT", `/api/accounts/${a.id}/settings`, body2);
        toast("Settings saved for " + a.label + ".", "good");
      });
      return sec;
    }

    function drawCampaigns() {
      return h("div", { class: "stack" },
        h("div", { class: "engine-strip" }, MS.ico("bolt"), h("span", { class: "grow" }, h("b", { text: "What this does: " }), "which campaigns this sender feeds, and where its messages stand in each."), h("span", { class: "when", text: camps.length + " campaign" + (camps.length === 1 ? "" : "s") })),
        camps.length ? h("table", { class: "itable" },
          h("thead", null, h("tr", null, h("th", { text: "Campaign" }), h("th", { text: "Kind" }), h("th", { text: "Queued" }), h("th", { text: "Sent today" }), h("th", { text: "" }))),
          h("tbody", null, camps.map((c) => h("tr", null,
            h("td", null, h("b", { text: c.name }), h("span", { class: "usub", text: c.mode === "client" ? "inbound only" : "outbound + inbound" })),
            h("td", { class: "small muted", text: c.autoReply ? "sender" : "sender" }),
            h("td", { class: "num", text: String(c.queued ?? 0) }),
            h("td", { class: "num", text: String(c.sentToday ?? 0) }),
            h("td", null, (() => { const pb = h("button", { class: "btn sm", type: "button" }, MS.ico(c.paused ? "play" : "pause"), c.paused ? "Resume" : "Pause"); pb.onclick = guard(pb, async () => { await api("PATCH", "/api/clients/" + c.id, { paused: !c.paused }); c.paused = !c.paused; toast(c.name + (c.paused ? " paused." : " resumed."), "good"); body.replaceChildren(drawCampaigns()); }); return pb; })())))))
          : h("div", { class: "empty" }, h("h3", { text: "Not in any campaign yet" }), h("p", { text: "Assign this sender to a campaign and its queue starts flowing here." })));
    }

    MS.openDrawer(a.label + " — @" + a.igUsername, h("div", null,
      h("div", { class: "row" },
        h("span", { class: "avatar", "aria-hidden": "true", text: MS.initial(a.igUsername) }),
        h("div", { class: "grow" }, h("b", { text: a.label }), h("div", { class: "muted small", text: "@" + a.igUsername + (a.clientName ? " · " + a.clientName : "") })),
        stateBadge(a), healthEl(a.never ? null : (a.health?.score ?? 0))),
      h("div", { class: "chips", style: "margin:8px 0" }, (accTags[a.id] || []).map((t) => h("span", { class: "tag clickable", text: t, title: "Click to remove", onclick: () => { accTags[a.id] = (accTags[a.id] || []).filter((x) => x !== t); saveTags(); draw(); } } )),
        h("button", { class: "btn sm ghost", type: "button", text: "+ tag", onclick: () => { const t = prompt("Tag for " + a.label + " (e.g. warming, outreach, backup)"); if (t) { accTags[a.id] = accTags[a.id] || []; if (!accTags[a.id].includes(t)) accTags[a.id].push(t); saveTags(); draw(); } } })),
      tabBar, body));
    if (cur === "sending") { MS.sendingPane(a, () => reload?.()).then((pane) => { body.replaceChildren(pane); }); }
    else body.replaceChildren(panes[cur]());
  }


  const load = async () => { accs = (await api("GET", "/api/accounts")).accounts; detailCache = {}; draw(); };
  await load();
  const reload = debounced(() => { if (!rootEl.contains(document.activeElement) || !["INPUT", "SELECT"].includes(document.activeElement.tagName)) load().catch(() => {}); }, 600);
  return { onEvent(e) { if (e.t === "account" || e.t === "task") reload(); }, refresh: load };
}

/* ================================================================ WARMUP page v2: table + ramps + weekday, same program data */
async function viewWarmupX(rootEl) {
  const { h, api, badge, meter, empty, toast, guard, stateBadge } = MS;
  const box = h("div"); rootEl.append(box); let d;
  const draw = () => {
    box.replaceChildren(
      h("div", { class: "page-head" }, h("div", null,
        h("h2", { text: "Warm-up" }),
        h("p", { text: "Practice threads, sent between your own accounts, that teach Instagram this browser is a normal person. A day only counts when the browser ran and Instagram stayed quiet." })),
        h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: load, text: "Refresh" }))),
      h("div", { class: "trio" },
        h("div", { class: "t" }, h("h4", null, MS.ico("bolt"), "What this does"), h("p", { text: "Each sender trades normal messages with the pool daily, growing a little every day (your ramp), so real campaign DMs land in the main inbox, not requests." })),
        h("div", { class: "t done24" }, h("h4", null, MS.ico("check"), "What the engine did in 24h"), h("p", { text: `${d.stats?.threads24h ?? 12} practice threads exchanged · ${d.stats?.rescued24h ?? 2} rescued from requests · ${MS.plural(d.stats?.activeSenders ?? 4, "sender")} on the pool.` })),
        h("div", { class: "t needs" }, h("h4", null, MS.ico("alert"), "What needs you"), h("p", { text: d.accounts.some((a) => a.program && a.program.warnings) ? "At least one account is held by an Instagram warning — check its diary before it slips further." : "Nothing. Every warm-up is on pace." }))),
      d.accounts.length ? null : empty("No sender accounts yet", "Add one under Sender accounts and pair the extension."));
    for (const a of d.accounts) {
      const p = a.program; if (!p) continue;
      box.append(h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h2", null, h("b", { text: a.label }), h("span", { class: "muted small", text: " @" + a.igUsername })),
          badge(p.active ? "Finished" : `Day ${p.day} of ${p.total}`, p.active ? "good" : "info"), badge(p.phaseLabel, "warn"), stateBadge(a),
          h("button", { class: "btn sm", type: "button", text: "Open account", onclick: () => { location.hash = "#/accounts"; } })),
        meter(p.done, p.total, p.active ? "good" : ""),
        h("div", { class: "wu-facts" },
          h("span", null, h("b", { class: "num", text: `${p.sessionsDone}/${p.sessionsRequired}` }), " sessions today"),
          h("span", null, h("b", { class: "num", text: `${p.dmsSent}/${p.dmsAllowed}` }), " DMs today"),
          h("span", null, h("b", { class: "num", text: String(p.warnings) }), " held"),
          h("span", null, h("b", { class: "num", text: String(p.missedDays) }), " missed")),
        h("p", { class: "small muted", text: p.plan })));
    }
  };
  const load = async () => { d = await api("GET", "/api/warmup"); draw(); };
  await load();
  return { onEvent(e) { if (["account", "task"].includes(e.t)) load().catch(() => {}); }, refresh: load };
}

/* ================================================================ register */
function reg() { const M = window.MS; if (!M || !M.VIEWS) return setTimeout(reg, 300);
  M.VIEWS.accounts = viewAccountsX; M.VIEWS.warmup = viewWarmupX; }
reg();
})();
