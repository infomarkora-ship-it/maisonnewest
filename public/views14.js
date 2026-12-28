/* Maison One — views part 14 (v6.7): THE CAMPAIGN TYPE SYSTEM.
   Outbound, Inbound and Outbound + Inbound stop sharing one form. Each type gets:
     - its own CREATE WIZARD (drawer, one step at a time, plain-words fields);
     - its own SETTINGS (the old editCampaign drawer hides what does not belong to the type);
     - its own CAMPAIGN PAGE (tabs that match the type: Editor/Follow-ups/Senders only where
       there is cold outreach; Conversations/How to reply/Booking where they write in first);
     - a saved TYPE on the campaign itself (clients.campaign_type), never guessed again.
   Rules honoured: the API shape, webhooks, secrets and the inbound folder are untouched; the
   two databases stay separate (inbound panes read and write through the same /inbound/api
   proxy the InstantDM pages already use); switching type hides settings, never deletes them. */
(() => {
"use strict";
const MS = () => window.MS;

/* ================================================================ the three types */
const TYPES = {
  outbound: { key: "outbound", label: "Outbound", cls: "", icon: "target",
    who: "We message them first",
    blurb: "Cold outreach: approve leads, send first messages and follow-ups by DM. When someone answers, a human replies from Instagram.",
    hiddenWhenLeaving: ["Nothing is lost switching away - every field below is kept and hidden"] },
  outbound_inbound: { key: "outbound_inbound", label: "Outbound + Inbound", cls: "accent", icon: "bolt",
    who: "Both sides, kept separate",
    blurb: "Cold outreach on one side, and the AI answers everyone who replies or writes in - each side with its own tone and rules." },
  inbound: { key: "inbound", label: "Inbound", cls: "info", icon: "inbox",
    who: "They message us first",
    blurb: "No cold DMs at all, ever. The AI answers comments and DMs, qualifies, books, and hands over to you when it should." }
};
const campaignTypeOf = (c) => (c && c.type) || (c && c.mode === "client" ? "inbound" : (c && c.autoReply ? "outbound_inbound" : "outbound"));
const typeMetaOf = (c) => TYPES[campaignTypeOf(c)] || TYPES.outbound;
const typeBadge = (c) => { const M = MS(); const t = typeMetaOf(c); const b = M.badge(t.label, t.cls, true); b.title = t.who; return b; };
/* a compact initiator badge for thread rows and lists: Outbound / Inbound / Both */
const sideBadge = (who) => { const M = MS(); if (who === "inbound") return M.badge("Inbound", "info", true); if (who === "both") return M.badge("Both", "accent", true); return M.badge("Outbound", "", true); };

/* what each type shows on its campaign page */
const TABS_BY_TYPE = {
  outbound: [
    { group: null, id: "overview", label: "Overview" },
    { group: null, id: "leads", label: "Leads" },
    { group: null, id: "editor", label: "Editor" },
    { group: null, id: "followups", label: "Follow-ups" },
    { group: null, id: "senders", label: "Senders" },
    { group: null, id: "analytics", label: "Results" },
    { group: null, id: "settings", label: "Settings" }
  ],
  inbound: [
    { group: null, id: "overview", label: "Overview" },
    { group: "they", id: "conversations", label: "Conversations" },
    { group: "they", id: "howtoreply", label: "How to reply" },
    { group: "they", id: "booking", label: "Booking" },
    { group: null, id: "analytics", label: "Results" },
    { group: null, id: "settings", label: "Settings" }
  ],
  outbound_inbound: [
    { group: null, id: "overview", label: "Overview" },
    { group: "we", id: "leads", label: "Leads" },
    { group: "we", id: "editor", label: "Editor" },
    { group: "we", id: "followups", label: "Follow-ups" },
    { group: "we", id: "senders", label: "Senders" },
    { group: "they", id: "conversations", label: "Conversations" },
    { group: "they", id: "howtoreply", label: "How to reply" },
    { group: "they", id: "booking", label: "Booking" },
    { group: null, id: "analytics", label: "Results" },
    { group: null, id: "settings", label: "Settings" }
  ]
};
const GROUP_LABEL = { we: "People we messaged", they: "People who messaged us" };

/* ================================================================ the "+ Create" chooser */
function createChooser(done) {
  const M = MS(); const { h, ico } = M;
  const body = h("div", { class: "stack sm" },
    h("p", { class: "muted small", text: "What kind of Instagram campaign is this? Each type has its own setup steps, its own settings and its own page." }),
    ...Object.values(TYPES).map((t) => {
      const card = h("button", { class: "create-choice", type: "button" },
        h("span", { class: "cc-icon", "aria-hidden": "true" }, ico(t.icon)),
        h("span", { class: "cc-main" }, h("b", { text: t.label }), h("span", { class: "cc-desc", text: t.blurb })),
        h("span", { class: "chev", "aria-hidden": "true" }, "›"));
      card.onclick = () => { M.closeDrawer(); campaignWizard(t.key, done); };
      return card;
    }));
  M.openDrawer("What would you like to create?", body);
}

/* ================================================================ the wizard shell */
function campaignWizard(type, done) {
  const M = MS(); const { h, ico, api, guard, toast } = M;
  const steps = wizardSteps(type);
  let cur = 0;
  /* the running wizard context: the same object for every step's .apply(W). setCampaign is how
     the first step publishes the created campaign (and its id) to every later step. */
  const W = { api, M, campaign: null, patch: null, setCampaign: null };
  const patchCampaign = async (body) => { W.campaign = await api("PATCH", "/api/clients/" + W.campaign.id, body); return W.campaign; };
  W.patch = patchCampaign;
  W.setCampaign = (c2) => { W.campaign = c2; currentWizardId = c2 ? c2.id : null; };
  const stepBar = h("div", { class: "wz-steps", role: "tablist", "aria-label": "Wizard steps" });
  const bodyEl = h("div", { class: "wz-body" });
  const footEl = h("div", { class: "wz-foot" });
  const drawerBody = h("div", { class: "wz" }, stepBar, bodyEl, footEl);
  const titleByType = { outbound: "New outbound campaign", inbound: "New inbound campaign", outbound_inbound: "New outbound + inbound campaign" };

  async function finish(startIt) {
    if (startIt) W.campaign = await patchCampaign({ active: true });
    M.closeDrawer();
    toast(startIt ? `${W.campaign.name} is live. Its page opens now.` : `${W.campaign.name} saved as a paused draft.`, "good");
    if (done) await done();
    location.hash = "#/campaigns?c=" + W.campaign.id;
  }

  function drawSteps() {
    stepBar.replaceChildren(...steps.map((s, i) => h("button", {
      type: "button", role: "tab", "aria-selected": String(i === cur), class: "wz-step" + (i === cur ? " on" : i < cur ? " done" : ""), onclick: () => { if (i < cur) { cur = i; render(); } }
    }, h("span", { class: "n", text: String(i + 1) }), h("span", { class: "t", text: s.label }))));
  }

  async function render() {
    drawSteps();
    const s = steps[cur];
    bodyEl.replaceChildren(h("p", { class: "muted", text: "Loading…" }));
    try { await s.build(bodyEl); } catch (e) { bodyEl.replaceChildren(h("p", { class: "msg err", text: e.message })); }
    const last = cur === steps.length - 1;
    footEl.replaceChildren(
      cur > 0 ? h("button", { class: "btn ghost", type: "button", text: "← Back", onclick: () => { cur--; render(); } }) : null,
      h("span", { class: "grow" }),
      h("span", { class: "muted small", text: `Step ${cur + 1} of ${steps.length}` }),
      last ? h("button", { class: "btn primary", type: "button", onclick: guard(null, () => finish(true)), text: "Start campaign" }) : null,
      last ? h("button", { class: "btn ghost", type: "button", onclick: guard(null, () => finish(false)), text: "Save as paused" }) : null,
      last ? null : h("button", { class: "btn primary", type: "button", text: "Next →", onclick: guard(null, async () => {
        const okStep = s.apply ? await s.apply(W) : true;
        if (okStep !== false) { cur++; render(); }
      }) }));
  }
  M.openDrawer(titleByType[type] || "New campaign", drawerBody);
  render();
}

/* ================================================================ per-type wizard steps */
function wizardSteps(type) {
  const shared = { key: "shared", label: "Basics" };
  if (type === "outbound") return [
    stepOffer("outbound"), stepWhoToReach(), stepMessages(), stepSenders(), stepWarmup(), stepReview("outbound")
  ];
  if (type === "inbound") return [
    stepBusiness(), stepConnect(), stepHowToTalk(), stepFindOut(), stepAnswers(), stepHandover(), stepTestChat()
  ];
  /* both: the shared card, then the connect step (v6.7.1: the AI side needs its own InstantDM
     account linked - without it the Conversations / How to reply / Booking tabs have nothing to
     talk to), then the outbound side, then the inbound side, then review */
  return [
    stepSharedBoth(), stepConnect("they"), stepWhoToReach("we"), stepMessages("we"), stepSenders("we"), stepWarmup("we"),
    stepHowToTalk("they"), stepFindOut("they"), stepAnswers("they"), stepHandover("they"), stepReview("both")
  ];
}

/* ---------- shared plumbing for every step card ---------- */
function stepCtx() {
  const M = MS(); const { h, api, guard, toast, field, sw, badge } = M;
  const ta = (val, rows, ph) => { const t = h("textarea", { rows: String(rows || 3), placeholder: ph || "" }); t.value = val == null ? "" : String(val); return t; };
  const inp = (val, ph, type) => { const i = h("input", { type: type || "text", placeholder: ph || "" }); i.value = val == null ? "" : String(val); return i; };
  const num = (val, min, max) => { const i = h("input", { type: "number", min: String(min), max: String(max) }); i.value = val == null ? "" : String(val); return i; };
  return { M, h, api, guard, toast, field, sw, badge, ta, inp, num };
}
const SIDE_TAG = (M, group) => group === "they"
  ? M.badge("People who messaged us", "info", true)
  : group === "we" ? M.badge("People we messaged", "", true) : null;

/* ---------- OUTBOUND step 1: the offer ---------- */
function stepOffer() {
  const { M, h, api, field, ta, inp } = stepCtx();
  let name, offer, result, price, tone;
  return {
    label: "Offer",
    async build(el) {
      name = inp("", "Pool installs");
      offer = ta("", 3, "What you sell, in plain words");
      result = ta("", 2, "e.g. booked quotes in 3 days");
      price = inp("", "from $500");
      tone = inp("friendly, short, casual", "friendly, short, casual");
      el.replaceChildren(
        M.badge("We message them first", "", true),
        h("p", { class: "small muted", text: "What you sell, the result people get, and roughly what it costs. The AI reads this on every message it writes for you." }),
        field("wz-name", "Campaign name", name),
        field("wz-offer", "What do you sell?", offer),
        field("wz-result", "The result your customer gets", result, "One line. It goes into the AI's research and messages."),
        field("wz-price", "Price range", price, "Rough is fine. The AI only mentions it if the lead asks."),
        field("wz-tone", "Tone of voice", tone));
    },
    async apply(wiz) {
      if (!name.value.trim()) throw new Error("Give the campaign a name first.");
      const body = { type: "outbound", name: name.value.trim(), offer: offer.value, offerResult: result.value, priceRange: price.value, tone: tone.value, active: false };
      wiz.setCampaign(await wiz.api("POST", "/api/clients", body));
      return true;
    }
  };
}
/* ---------- OUTBOUND step 2: who to reach ---------- */
function stepWhoToReach(group) {
  const { M, h, api, field, sw, ta, inp, num, badge } = stepCtx();
  let brief, target, min, max, act, req, ex, agf;
  return {
    label: "Who to reach",
    async build(el) {
      brief = ta("", 5, "Family-owned roofers within 50 miles of Tulsa, posting real jobs. Never: plumbers, franchises, anyone outside Oklahoma.");
      target = ta("", 2, "Local roofers and contractors in Texas");
      min = num(150, 0, 1e9); max = num(100000, 0, 1e9); act = num(30, 0, 3650);
      req = sw("wzReq", "Require a website, phone or email", "Reject profiles with no contact details.", true);
      ex = ta("", 3, "One word per line");
      agf = sw("wzAgf", "Filter out marketing agencies", "On: agencies never get messaged. Off: they get the agency version in the Editor.", true);
      el.replaceChildren(SIDE_TAG(M, group) || badge("We message them first", "", true),
        h("p", { class: "small muted", text: "Describe the leads you want in your own words. The AI bouncer follows this on every single lead." }),
        field("wz-brief", "In your own words: who is a perfect lead, and who must never be messaged?", brief),
        field("wz-target", "Niche and location", target),
        h("div", { class: "field-row" }, field("wz-min", "Fewest followers", min), field("wz-max", "Most followers", max), field("wz-act", "Must have posted in the last (days)", act)),
        req, agf,
        field("wz-ex", "Reject if the bio contains (one per line)", ex));
    },
    async apply(wiz) {
      await wiz.api("PATCH", "/api/clients/" + wiz.campaign.id, {
        leadBrief: brief.value, target: target.value,
        minFollowers: Number(min.value) || 0, maxFollowers: Number(max.value) || 0, activeWithinDays: Number(act.value) || 30,
        requireContact: req.querySelector("input").checked, allowAgencies: !agf.querySelector("input").checked, excludeWords: ex.value
      });
      return true;
    }
  };
}
/* ---------- OUTBOUND step 3: the messages ---------- */
function stepMessages(group) {
  const { M, h, api, guard, toast, field, badge } = stepCtx();
  let stepsBox, tone, aiNote;
  const state = { seq: [{ waitDays: 0, variants: [{ text: "", on: true }] }] };
  return {
    label: "Messages",
    async build(el) {
      tone = h("input"); tone.value = (M.S.clients.find((c) => c.id === wizId()) || {}).tone || "friendly, short, casual";
      el.replaceChildren(
        SIDE_TAG(M, group) || badge("We message them first", "", true),
        h("p", { class: "small muted", text: "The first message and the follow-ups. Two or more variants per step = automatic A/B. The full editor (variables, agency version, per-variant stats) opens on the campaign's Editor tab after you finish here." }),
        (stepsBox = h("div", { class: "stack sm" })),
        h("div", { class: "row" }, (() => { const b = h("button", { class: "btn", type: "button" }, M.ico("bot"), " Build with AI"); b.onclick = guard(b, async () => {
          aiNote.className = "msg small"; aiNote.textContent = "Thinking… it reads your offer, who you reach and your tone.";
          try {
            const r = await api("POST", "/api/ai/build", { clientId: wizId(), what: "sequence", description: "" });
            const seq = r.fields && r.fields.sequence;
            if (!seq) throw new Error(r.explanation || "The AI returned nothing usable.");
            state.seq = seq.business.steps.map((st) => ({ waitDays: st.waitDays, variants: (st.variants || []).map((v) => ({ text: v.text, on: true })) }));
            drawSteps(); aiNote.className = "msg good small"; aiNote.textContent = "Drafted. Review each step - nothing saves until you press Next.";
          } catch (e) { aiNote.className = "msg err small"; aiNote.textContent = e.message; }
        }); return b; })()),
        (aiNote = h("p", { class: "msg small", role: "status" })));
      function drawSteps() {
        stepsBox.replaceChildren(...state.seq.map((st, i) => h("div", { class: "card wz-msg-step" },
          h("div", { class: "row between" }, h("b", { text: i === 0 ? "First message" : "Follow-up " + i }),
            i > 0 ? (() => { const w = h("input", { type: "number", min: "0.25", max: "30", step: "0.25", style: "width:70px" }); w.value = String(st.waitDays ?? 2); w.oninput = () => { st.waitDays = Number(w.value) || 2; }; return h("span", { class: "row small" }, "wait ", w, " days"); })() : null,
            h("span", { class: "grow" }),
            i > 0 ? (() => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Remove" }); b.onclick = () => { state.seq.splice(i, 1); drawSteps(); }; return b; })() : null),
          ...st.variants.map((v, vi) => { const t = h("textarea", { rows: "3", "aria-label": "Variant " + ("ABC"[vi] || vi + 1) }); t.value = v.text || ""; t.oninput = () => { v.text = t.value; }; return h("div", { class: "wz-variant" }, h("b", { class: "small muted", text: "Variant " + ("ABC"[vi] || vi + 1) }), t); }),
          st.variants.length < 3 ? (() => { const b = h("button", { class: "btn sm ghost", type: "button", text: "+ variant" }); b.onclick = () => { st.variants.push({ text: "", on: true }); drawSteps(); }; return b; })() : null)),
          (() => { const b = h("button", { class: "btn sm", type: "button" }, M.ico("plus"), " Add follow-up step"); b.onclick = () => { state.seq.push({ waitDays: 3, variants: [{ text: "", on: true }] }); drawSteps(); }; return b; })());
      }
      drawSteps();
      /* keep a reference to the running wizard id (set on apply of the first step) */
      function wizId() { return currentWizardId; }
    },
    async apply(wiz) {
      const first = state.seq[0] && state.seq[0].variants.find((v) => v.text && v.text.trim());
      if (!first) throw new Error("Write the first message (or press Build with AI) before moving on.");
      const seq = { business: { steps: state.seq.map((st) => ({ waitDays: st.waitDays, variants: st.variants.filter((v) => (v.text || "").trim()) })) },
        agency: { steps: state.seq.map((st) => ({ waitDays: st.waitDays, variants: st.variants.filter((v) => (v.text || "").trim()).map((v) => ({ ...v })) })) } };
      await wiz.api("PUT", "/api/clients/" + wiz.campaign.id + "/sequence", { sequence: seq });
      if (tone.value.trim()) await wiz.api("PATCH", "/api/clients/" + wiz.campaign.id, { tone: tone.value.trim() });
      return true;
    }
  };
}
/* ---------- OUTBOUND step 4: senders ---------- */
function stepSenders(group) {
  const { M, h, api, guard, toast, field, sw, num, badge, plural } = stepCtx();
  let usernames, cap, startH, endH, tz, codes;
  return {
    label: "Senders",
    async build(el) {
      usernames = h("textarea", { rows: 3, placeholder: "One Instagram username per line" });
      cap = num(20, 1, 40); startH = num(9, 0, 23); endH = num(20, 1, 24);
      tz = h("input"); tz.value = "America/Toronto";
      codes = h("div", { class: "stack sm" });
      const addBtn = h("button", { class: "btn", type: "button" }, M.ico("plus"), " Add senders");
      addBtn.onclick = guard(addBtn, async () => {
        const list = usernames.value.split(/[\s,;]+/).map((x) => x.replace(/^@/, "")).filter(Boolean);
        if (!list.length) { toast("Paste at least one Instagram username.", "err"); return; }
        const r = await api("POST", "/api/accounts/bulk", { usernames: list.join(","), clientId: currentWizardId, igAge: "young" });
        codes.replaceChildren(
          h("p", { class: "msg good small", text: `${plural(r.added, "sender")} added. Pair each one: open Chrome with the extension, click Pair account, and paste its code.` }),
          ...r.pairingCodes.map((p) => h("div", { class: "key-row" }, h("span", { class: "kv-name", text: "@" + p.username }), h("code", { class: "mono", style: "word-break:break-all", text: p.pairingCode }),
            (() => { const b = h("button", { class: "btn sm", type: "button", text: "Copy" }); b.onclick = () => M.copyText(p.pairingCode, "Pairing code copied."); return b; })())));
      });
      el.replaceChildren(SIDE_TAG(M, group) || badge("We message them first", "", true),
        h("p", { class: "small muted", text: "The Instagram accounts that send for this campaign, how many DMs each may send per day, and the hours they send in." }),
        field("wz-users", "Sender accounts (Instagram usernames)", usernames, "Add them now - each gets a pairing code for the Chrome extension. You can also add them later on the Senders page."),
        h("div", { class: "row" }, addBtn),
        codes,
        h("div", { class: "field-row" }, field("wz-cap", "Most DMs per sender per day", cap), field("wz-start", "Sending starts (hour)", startH), field("wz-end", "Sending ends (hour)", endH), field("wz-tz", "Time zone", tz)));
    },
    async apply(wiz) {
      const s = Number(startH.value) || 9, e = Number(endH.value) || 20;
      if (e <= s) throw new Error("Sending must end after it starts.");
      await wiz.api("PATCH", "/api/clients/" + wiz.campaign.id, { dailyCap: Number(cap.value) || 20, sendStart: s, sendEnd: e, tz: tz.value.trim() || undefined });
      return true;
    }
  };
}
/* ---------- OUTBOUND step 5: warm-up ---------- */
function stepWarmup(group) {
  const { M, h, api, field, ta, badge } = stepCtx();
  let pool;
  return {
    label: "Warm-up",
    async build(el) {
      pool = ta("", 4, "Niche pages, local businesses, suppliers - one per line");
      el.replaceChildren(SIDE_TAG(M, group) || badge("We message them first", "", true),
        h("p", { class: "small muted", text: "Warm-up teaches Instagram each sender is a normal person: every day it follows a few niche accounts, views stories and reels, and trades short practice DMs with your own pool. It is on by default, and a sender's cold DMs stay gated until its program allows them." }),
        field("wz-pool", "Accounts it may follow while warming up", pool, "Only a few per day, never the same one twice. The browser also discovers fresh niche accounts on its own while browsing."),
        h("p", { class: "hint", text: "Per-account detail (day, phase, custom plans, the on/off switch) lives on the Senders page - open any sender to see it." }));
    },
    async apply(wiz) { await wiz.api("PATCH", "/api/clients/" + wiz.campaign.id, { followPool: pool.value }); return true; }
  };
}

/* ---------- INBOUND step 1: the business ---------- */
function stepBusiness() {
  const { M, h, api, field, ta, inp, badge } = stepCtx();
  let name, what, offer, prices, area, hours, tz;
  return {
    label: "Business",
    async build(el) {
      name = inp("", "Brampton Pool Care"); what = ta("", 3, "What your business does, in two or three sentences");
      offer = inp("", "A free 20-minute advice call"); prices = inp("", "from $500, or hourly"); area = inp("", "Brampton, Mississauga, Caledon");
      hours = inp("", "Mon-Fri 9-5, Sat 10-2"); tz = h("input"); tz.value = "America/Toronto";
      el.replaceChildren(
        badge("They message us first", "info", true),
        h("p", { class: "small muted", text: "The AI answers as your business. Everything it knows about you starts here - it never invents facts." }),
        field("wz-name", "Business / campaign name", name),
        field("wz-what", "What you do", what, "Two or three sentences. The AI uses this to answer \u201cwhat is this about?\u201d"),
        field("wz-offer", "What you book people in for", offer),
        field("wz-prices", "Your prices", prices, "Rough is fine. It only comes up if the lead asks."),
        field("wz-area", "Service area", area, "Cities or radius. People outside it get a polite no."),
        field("wz-hours", "Opening hours", hours, "Used for when messages are answered outside hours."),
        field("wz-tz", "Time zone", tz));
    },
    async apply(wiz) {
      if (!name.value.trim()) throw new Error("Give the campaign a name first.");
      const body = { type: "inbound", name: name.value.trim(), offer: offer.value, priceRange: prices.value, bizSummary: what.value, serviceArea: area.value, openingHours: hours.value, tz: tz.value.trim() || undefined, active: false };
      wiz.setCampaign(await wiz.api("POST", "/api/clients", body));
      return true;
    }
  };
}
/* ---------- v6.7.1: THE CONNECT CARD - the one builder every connect surface shares ----------
   The wizard's Connect step and the campaign Settings tab both render this card. It can:
     - create the InstantDM account for THIS campaign with real boxes for the InstantDM API key
       and the Instagram account ID (the two fields the engine refuses to create without - the
       v6.7.0 wizard never asked for them, so the server answered 400);
     - link a business you ALREADY have (no duplicates: the server refuses a business another
       campaign already owns, in plain words);
     - show the webhook and calendar links with Copy buttons and reveal the webhook secret
       (the token InstantDM generated at the end of the links - you never type it anywhere);
     - run "Send me a test" against THIS campaign's account - never "the first one on the list";
     - put every error in plain words directly under the box it belongs to. */
const HOOK_TEST_MESSAGE = "Hi, quick question - how much is it?";
async function dmConnectCard(c, opts = {}) {
  const M = MS(); const { h, api, guard, badge } = M;
  const dm = M.dm;
  const box = h("div", { class: "stack sm" });
  const errUnder = (input, msg) => {
    const host = input.parentNode || input;
    let e = host.querySelector ? host.querySelector(":scope > .field-err") : null;
    if (msg == null) { if (e) e.remove(); return; }
    if (!e) { e = h("p", { class: "field-err", role: "alert" }); host.appendChild(e); }
    e.textContent = msg;
  };
  const clearErrs = (root) => root.querySelectorAll(".field-err").forEach((n) => n.remove());
  const copyBtn = (t, label) => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Copy " + label }); b.onclick = () => M.copyText(t, "Copied. Paste it into InstantDM."); return b; };

  const draw = async () => {
    box.replaceChildren(h("p", { class: "muted small", text: "Checking the InstantDM engine\u2026" }));
    if (!dm) { box.replaceChildren(h("p", { class: "msg err", text: "The InstantDM pages did not load. Reload the dashboard and try again." })); return; }
    let st = null; try { st = await dm.status(); } catch { st = null; }
    if (!st || st.state !== "on") { box.replaceChildren(dm.offCard(st, () => draw()), h("p", { class: "small muted", text: "You can finish the rest of the setup and connect later - this same card is on the campaign's Settings tab." })); return; }
    const rep = await api("GET", "/api/inbound/campaigns").catch(() => null);
    if (!rep) { box.replaceChildren(h("p", { class: "msg err", text: "The copier report is unavailable right now. Reload and try again." })); return; }
    const mine = (rep.campaigns || []).find((x) => String(x.id) === String(c.id));
    const rows = (mine && mine.businesses || []).slice();
    const head = [h("p", { class: "small muted", text: "This campaign answers through the InstantDM engine (its own database, kept separate). Connect the Instagram account by pasting the webhook link into InstantDM." })];
    if (!rows.length) head.push(h("p", { class: "small muted", text: "No InstantDM account is linked to this campaign yet." }));
    const rowsArea = h("div", { class: "stack sm" }, await Promise.all(rows.map((r) => linkedRow(r))));
    /* v6.7.1: a successful connect leaves the card in the connected state - the create/link form
       only comes back when the person presses "Use a different business" */
    formArea.replaceChildren();
    const toggle = opts.canChange === false ? null : (() => {
      const b = h("button", { class: "btn " + (rows.length ? "ghost" : "primary"), type: "button" }, M.ico(rows.length ? "shuffle" : "plus"), " " + (rows.length ? "Use a different business" : "Connect an InstantDM account"));
      b.onclick = () => {
        if (formArea.childElementCount) { formArea.replaceChildren(); }
        else formArea.replaceChildren(form(rows));
      };
      return b;
    })();
    box.replaceChildren(...head, rowsArea, toggle, formArea);
    if (!rows.length && opts.canChange !== false) formArea.replaceChildren(form(rows));
  };

  /* one linked business: its status, its webhook + calendar links, its own test button */
  async function linkedRow(r) {
    const card = h("div", { class: "card", style: "box-shadow:none" });
    const linksArea = h("div", { class: "stack sm" }, h("p", { class: "muted small", text: "Loading the webhook links\u2026" }));
    const statusBadge = (s) => M.badge(s === "synced" ? "Connected - settings copied" : s === "pending" ? "Connected - settings not copied yet" : s === "conflict" ? "Conflict - nothing written" : s === "error" ? "Needs a look" : "Connected", s === "synced" ? "good" : s === "conflict" || s === "error" ? "bad" : "warn", true);
    card.append(h("div", { class: "row between", style: "align-items:center" },
      h("span", null, h("b", { text: r.name || r.id }), " ", statusBadge(r.status),
        r.source === "hand" ? M.badge("linked by hand", "", true) : M.badge("via its sender", "", true)),
      h("span", { class: "row", style: "gap:6px" },
        r.source === "hand" && opts.canChange !== false ? (() => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Stop using this business" }); b.onclick = guard(b, async () => { const out2 = await api("POST", `/api/inbound/campaigns/${c.id}/unlink`, { businessId: r.id }); M.toast(out2.note || "Link removed.", "good"); if (opts.onDone) await opts.onDone(); await draw(); }); return b; })() : null)));
    if (r.note && r.status !== "synced") card.append(h("p", { class: "msg warn small", text: r.note }));
    card.append(linksArea,
      h("div", { class: "row", style: "align-items:flex-start" },
        r.status !== "synced" && r.status !== "conflict" ? syncButton(r) : null,
        await testButton(r)));
    try {
      const full = await dm.get(`/clients/${r.id}/settings`);
      linksArea.replaceChildren(
        h("p", { class: "dm-empty-hint", text: "These connect the Instagram account to this campaign. Copy them into InstantDM (and your calendar) if you have not already - paste them whole." }),
        h("p", { class: "mono", style: "word-break:break-all", text: full.webhookUrl || "" }), h("div", { class: "row" }, copyBtn(full.webhookUrl || "", "the InstantDM webhook link"), secretBtn(full.webhookUrl || "", "webhook")),
        h("p", { class: "small muted", style: "margin-top:8px", text: "Optional, if you use Cal.com or a CRM: the AI learns about booked, cancelled and missed calls from this one." }),
        h("p", { class: "mono", style: "word-break:break-all", text: full.calendarWebhookUrl || "" }), h("div", { class: "row" }, copyBtn(full.calendarWebhookUrl || "", "the calendar webhook link"), secretBtn(full.calendarWebhookUrl || "", "calendar")));
    } catch (e) { linksArea.replaceChildren(h("p", { class: "msg err small", text: "The links could not be read: " + e.message })); }
    /* the connection's own fields, editable here, blank never wipes (hidden until asked for) */
    try {
      const full2 = await dm.get(`/clients/${r.id}/settings`);
      const { editArea, keyIn } = editConnectionForm(r, full2);
      const editBtn = h("button", { class: "btn sm ghost", type: "button", text: "Edit this business's connection fields" });
      editBtn.onclick = () => { editArea.hidden = !editArea.hidden; editBtn.textContent = editArea.hidden ? "Edit this business's connection fields" : "Close the connection fields"; };
      card.append(h("div", { class: "row", style: "margin-top:8px" }, editBtn), editArea);
      void keyIn;
    } catch { /* the edit form is optional; the rest of the card still works */ }
    return card;
  }

  /* v6.7.1: EDIT the linked business's connection fields in place - the same fields the create
     form has, with the v6.6.0 rule: a BLANK box never wipes the stored value (only filled boxes
     are sent to the engine). The key is masked with a Show button. */
  function editConnectionForm(r, full) {
    const { field } = M;
    const showBtn = (input) => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Show" }); b.onclick = () => { const hiddenNow = input.type === "password"; input.type = hiddenNow ? "text" : "password"; b.textContent = hiddenNow ? "Hide" : "Show"; }; return b; };
    const keyIn = h("input", { type: "password", autocomplete: "off" });
    const igIn = h("input", { type: "text" }); igIn.value = full.instagramAccountId || "";
    const save = h("button", { class: "btn primary", type: "button", text: "Save this business's connection" });
    const out = h("p", { class: "msg small", role: "status" });
    const editArea = h("div", { class: "stack sm", hidden: true },
      field("dmcc-ekey-" + r.id, "InstantDM API key", h("span", { class: "row", style: "gap:6px" }, keyIn, showBtn(keyIn)), "Leave empty to keep the stored key. From your InstantDM dashboard; used to send the DMs for this business."),
      field("dmcc-eig-" + r.id, "Instagram account ID", igIn, "The Instagram business account ID InstantDM gave you for this account."),
      h("p", null, save), out);
    save.onclick = guard(save, async () => {
      clearErrs(editArea); out.className = "msg small"; out.textContent = "Saving\u2026";
      const payload = {};
      if (keyIn.value.trim()) payload.platformApiKey = keyIn.value.trim();
      if (igIn.value.trim()) payload.instagramAccountId = igIn.value.trim();
      if (!Object.keys(payload).length) { out.className = "msg warn small"; out.textContent = "Nothing to save - both boxes are empty, so the stored key and ID stay exactly as they are."; return; }
      try {
        await dm.patch(`/clients/${r.id}/settings`, payload);
        out.className = "msg good small"; out.textContent = "Saved. The very next DM uses it. A blank box never wiped the stored value.";
        M.toast("Connection saved.", "good");
        await draw();
      } catch (e) { out.className = "msg err small"; out.textContent = e.message; }
    });
    return { editArea, keyIn };
  }

  /* the webhook secret: the token InstantDM generated, at the end of each link. Never typed anywhere. */
  function secretBtn(url, which) {
    const m = String(url || "").match(/token=([^&]+)/);
    const b = h("button", { class: "btn sm ghost", type: "button", text: "Show the " + which + " secret" });
    b.onclick = () => {
      if (!m) { M.toast("No secret found in that link - copy the link whole instead.", "err"); return; }
      M.toast("Secret: " + m[1] + " - it is already inside the link you copy. Never share it.", "");
      const p = h("p", { class: "mono small", style: "word-break:break-all", text: m[1] });
      b.after(h("span", { class: "row", style: "gap:6px;align-items:center" }, p, copyBtn(m[1], "the secret"), (() => { const hb = h("button", { class: "btn sm ghost", type: "button", text: "Hide" }); hb.onclick = () => p.parentElement.remove(); return hb; })()));
    };
    return b;
  }

  /* "Sync now" - copies THIS campaign's settings into its linked business through the copier */
  function syncButton(r) {
    const b = h("button", { class: "btn", type: "button", text: "Sync now - copy this campaign's settings over" });
    b.onclick = guard(b, async () => {
      b.disabled = true; b.textContent = "Syncing\u2026";
      const out2 = await api("POST", `/api/inbound/campaigns/${c.id}/sync`, {}).catch((e) => ({ error: e.message }));
      M.toast(out2.error ? "Sync failed: " + out2.error : "Copied. The engine reads the new settings from the very next message.", out2.error ? "err" : "good");
      await draw();
    });
    return b;
  }
  /* "Send me a test" - ALWAYS this campaign's own business, named in the result line */
  async function testButton(r) {
    const { guard } = M;
    const testBtn = h("button", { class: "btn", type: "button" }, M.ico("bolt"), " Send me a test");
    const testOut = h("p", { class: "msg small", role: "status" });
    testBtn.onclick = guard(testBtn, async () => {
      testOut.className = "msg small"; testOut.textContent = `Testing the \u201c${r.name || "campaign"}\u201d account the way a real customer would\u2026`;
      try {
        const out2 = await dm.post(`/clients/${r.id}/test-chat`, { message: HOOK_TEST_MESSAGE, history: [] });
        testOut.className = "msg good small";
        testOut.textContent = "The AI answered: " + (out2.reply ? "\u201c" + String(out2.reply).slice(0, 120) + "\u201d" : "(it handed off to a human - still a working chain)") + " Nothing was sent to a real person.";
      } catch (e) { testOut.className = "msg err small"; testOut.textContent = "The test did not reach the engine: " + e.message; }
    });
    /* the button AND its result line travel together - a click with nowhere to answer is a lie */
    return h("span", { class: "stack sm", style: "display:inline-flex" }, h("span", { class: "row" }, testBtn), testOut);
  }

  /* the create-or-link form (shown on demand, or right away when nothing is linked yet) */
  let formArea = h("div", { class: "stack sm" });
  function form(rows) {
    const wrap = h("div", { class: "stack sm" });
    let mode = "create";
    const choice = h("div", { class: "seg modes", role: "radiogroup", "aria-label": "New account or an existing one" },
      [["create", "Create a new InstantDM account", "for this campaign, from the boxes below"],
       ["link", "Link a business I already have", "pick it from InstantDM - no duplicates, ever"]].map(([k, label, sub]) =>
        h("label", null, h("input", { type: "radio", name: "dmccMode", value: k, checked: k === "create" ? true : null }), label, h("small", { text: sub }))));
    const formHolder = h("div");
    choice.addEventListener("change", () => { mode = (document.querySelector('input[name="dmccMode"]:checked') || {}).value || "create"; drawMode(); });
    const drawMode = () => formHolder.replaceChildren(mode === "create" ? createForm() : linkForm());
    wrap.append(choice, formHolder);
    drawMode();
    return wrap;
  }

  /* CREATE: the engine requires the key + the Instagram id; the AI requires what it reads */
  function createForm() {
    const { field } = M;
    const showBtn = (input) => { const b = h("button", { class: "btn sm ghost", type: "button", text: "Show" }); b.onclick = () => { const hiddenNow = input.type === "password"; input.type = hiddenNow ? "text" : "password"; b.textContent = hiddenNow ? "Hide" : "Show"; }; return b; };
    const keyIn = h("input", { type: "password", autocomplete: "off" });
    const igIn = h("input", { type: "text" });
    const sumIn = h("input", { type: "text" }); sumIn.value = (c.bizSummary || c.offer || "").trim();
    const offerIn = h("input", { type: "text" }); offerIn.value = (c.offer || "").trim();
    const idealIn = h("input", { type: "text" }); idealIn.value = (c.target || c.serviceArea || "").trim();
    const toneIn = h("input", { type: "text" }); toneIn.value = (c.tone || "friendly, short, casual").trim();
    const save = h("button", { class: "btn primary", type: "button" }, M.ico("plus"), " Create the InstantDM account for this campaign");
    const out = h("p", { class: "msg small", role: "status" });
    const req = (input, emptyMsg) => { const v = String(input.value || "").trim(); if (!v) { errUnder(input, emptyMsg); return false; } errUnder(input, null); return true; };
    save.onclick = guard(save, async () => {
      clearErrs(formArea); out.className = "msg small"; out.textContent = "";
      let good = true;
      good = req(keyIn, "The InstantDM API key is required - InstantDM refuses to create the account without it. Find it in your InstantDM dashboard.") && good;
      good = req(igIn, "The Instagram account ID is required - this is the account the DMs are sent from. InstantDM gave it to you when the account was set up.") && good;
      good = req(sumIn, "The AI reads this on every chat. Two or three sentences about what the business does - InstantDM will not save the account without it.") && good;
      good = req(offerIn, "What you book people in for. The AI offers it once someone sounds like a fit.") && good;
      good = req(idealIn, "Who is a great fit? One sentence - it decides who gets answers and who gets a polite no.") && good;
      good = req(toneIn, "Give the AI its tone, e.g. \u201cFriendly and casual. Short sentences.\u201d") && good;
      if (!good) { out.className = "msg err small"; out.textContent = "Fix the boxes marked in red - the engine refuses to create the account while any of them is empty."; return; }
      out.className = "msg small"; out.textContent = "Creating the account\u2026";
      const knowledge = [c.priceRange ? "Prices: " + c.priceRange : "", c.serviceArea ? "Service area: " + c.serviceArea : "", c.openingHours ? "Opening hours: " + c.openingHours : ""].filter(Boolean).join("\n") || undefined;
      try {
        const r = await dm.post("/clients", { name: (c.name || "Inbound").slice(0, 120), timezone: c.tz || "America/Toronto",
          platformApiKey: keyIn.value.trim(), instagramAccountId: igIn.value.trim(),
          settings: { tone: toneIn.value.trim(), offer: offerIn.value.trim(), idealCustomer: idealIn.value.trim(), businessSummary: sumIn.value.trim() },
          knowledge });
        out.className = "msg good small"; out.textContent = "Created. Now linking it to this campaign\u2026";
        await api("POST", `/api/inbound/campaigns/${c.id}/link`, { businessId: r.id });
        out.textContent = "Linked. Copying this campaign's settings into it\u2026";
        await api("POST", `/api/inbound/campaigns/${c.id}/sync`, {}).catch(() => {});
        M.toast("Connected. Paste the webhook link below into InstantDM - every comment and DM then flows into this campaign.", "good");
        if (opts.onDone) await opts.onDone();
        await draw();
      } catch (e) {
        const msg = String(e.message || e);
        const mentioned = [];
        const map = [[/platformApiKey/i, keyIn], [/instagramAccountId/i, igIn], [/businessSummary/i, sumIn], [/offer/i, offerIn], [/idealCustomer/i, idealIn], [/tone/i, toneIn]];
        for (const [re, input] of map) if (re.test(msg)) { mentioned.push(input); errUnder(input, "InstantDM refused this box: " + msg); }
        out.className = "msg err small";
        out.textContent = mentioned.length ? "Fix the box(es) marked in red and press the button again." : msg;
      }
    });
    return h("div", { class: "stack sm" },
      field("dmcc-key", "InstantDM API key", h("span", { class: "row", style: "gap:6px" }, keyIn, showBtn(keyIn)), "From your InstantDM dashboard. Used to send the DMs for this business. A saved key is never shown again here and a blank box never wipes it."),
      field("dmcc-ig", "Instagram account ID", igIn, "The Instagram business account ID InstantDM gave you for this account."),
      field("dmcc-sum", "What the business does", sumIn, "Two or three sentences. The AI uses this to answer \u201cwhat is this about?\u201d."),
      field("dmcc-offer", "What you book people in for", offerIn, "The actual thing the call is about. e.g. \u201cA free 20-minute strategy call.\u201d"),
      field("dmcc-ideal", "Who is a great fit?", idealIn, "Describe your ideal customer in a sentence or two - this drives who gets answers and who does not."),
      field("dmcc-tone", "How should it talk? (tone)", toneIn, "e.g. \u201cFriendly, casual, a bit of humour. Short sentences.\u201d The AI reads this on every message."),
      h("p", null, save), out);
  }

  /* LINK: pick a business that already exists on the InstantDM side */
  function linkForm() {
    const { field } = M;
    const sel = h("select", { "aria-label": "Which InstantDM business" });
    const note = h("p", { class: "msg small", role: "status" });
    const go = h("button", { class: "btn primary", type: "button", text: "Link this business" });
    const draw0 = async () => {
      let list = [];
      try { list = await dm.get("/clients"); } catch (e) { sel.replaceChildren(h("option", { text: "(could not load: " + e.message + ")" })); return; }
      sel.replaceChildren(...(list.length ? list.map((b2) => h("option", { value: b2.id, text: b2.name + (b2.status ? " (" + b2.status + ")" : "") })) : [h("option", { text: "(no businesses yet - create one instead)" })]));
    };
    draw0();
    go.onclick = guard(go, async () => {
      note.className = "msg small"; note.textContent = "Linking\u2026";
      try {
        const r = await api("POST", `/api/inbound/campaigns/${c.id}/link`, { businessId: sel.value });
        note.className = "msg good small"; note.textContent = (r.note || "Linked.") + " Copying settings\u2026";
        await api("POST", `/api/inbound/campaigns/${c.id}/sync`, {}).catch(() => {});
        M.toast("Linked and copied. The engine reads the settings from the very next message.", "good");
        if (opts.onDone) await opts.onDone();
        await draw();
      } catch (e) { note.className = "msg err small"; note.textContent = e.message; }
    });
    return h("div", { class: "stack sm" },
      field("dmcc-pick", "Pick the business", sel, "Only businesses that exist on the InstantDM side. A business already used by another campaign is refused - every campaign gets its own."),
      h("p", null, go), note);
  }

  await draw();
  return box;
}

/* ---------- INBOUND step 2: connect (v6.7.1: the same card the Settings tab uses) ---------- */
function stepConnect(group) {
  const { M, h, api, badge } = stepCtx();
  return {
    label: "Connect",
    async build(el) {
      const c = await readWizardCampaign();
      el.replaceChildren(badge(group === "they" ? "People who messaged us" : "They message us first", "info", true),
        h("p", { class: "small muted", text: "Create the InstantDM account for this campaign (or link one you already have). The webhook links this step shows are what you paste into InstantDM - nothing else needs touching." }),
        await dmConnectCard(c, { onDone: null }));
    },
    async apply() { return true; }   /* nothing mandatory: connect now or later */
  };
}
/* read the campaign the wizard just created (the sidebar list may not know it yet) */
async function readWizardCampaign() {
  const M = MS();
  let c = {};
  try { const all = await M.api("GET", "/api/clients"); c = (all.clients || []).find((x) => String(x.id) === String(currentWizardId)) || {}; } catch { /* keep defaults */ }
  return c && c.id ? c : { id: currentWizardId, name: "Inbound", tz: "America/Toronto", tone: "friendly, short, casual" };
}
/* ---------- INBOUND step 3: how to talk ---------- */
function stepHowToTalk(group) {
  const { M, h, field, ta, inp, badge } = stepCtx();
  let tone, saved;
  return {
    label: "How to talk",
    async build(el) {
      tone = inp("", "Friendly and casual. Short sentences.");
      saved = ta("", 3, "One per line. Example:\nName - Pricing summary\nBody under it");
      el.replaceChildren(SIDE_TAG(M, group),
        h("p", { class: "small muted", text: "How the AI sounds when people write in. It mirrors the customer's language and message length automatically." }),
        field("wz-tone", "Its tone", tone, "e.g. \u201cFriendly and casual. Never mention price before they ask.\u201d"),
        field("wz-saved", "Example replies (saved replies)", saved, "Your go-to answers. The AI reads them as phrasing examples on every conversation."),
        h("p", { class: "hint", text: "Replies to comments and story mentions, reply delay, and approve-each-reply live on the campaign's How to reply tab after you finish." }));
    },
    async apply(wiz) { wiz.wizardTone = tone.value; wiz.wizardSaved = saved.value; return true; }
  };
}
/* ---------- INBOUND step 4: what to find out ---------- */
function stepFindOut(group) {
  const { M, h, field, ta, inp, badge } = stepCtx();
  let hot, questions, turnAway;
  return {
    label: "What to find out",
    async build(el) {
      hot = ta("", 2, "Homeowners in our service area who mention a pool problem");
      questions = ta("", 3, "One per line. e.g.\nWhat's the pool made of?\nWhen do you want it done?");
      turnAway = ta("", 2, "One per line. e.g.\nPeople outside our service area\nRental property managers");
      el.replaceChildren(SIDE_TAG(M, group),
        h("p", { class: "small muted", text: "The AI qualifies before it books: it asks these naturally, one at a time, never as a questionnaire." }),
        field("wz-hot", "What makes someone hot", hot, "Who deserves the booking link fastest."),
        field("wz-qq", "Questions to ask", questions),
        field("wz-dq", "Who to politely turn away", turnAway));
    },
    async apply(wiz) { wiz.wizardHot = hot.value; wiz.wizardQuestions = questions.value; wiz.wizardTurnAway = turnAway.value; return true; }
  };
}
/* ---------- INBOUND step 5: answers ---------- */
function stepAnswers(group) {
  const { M, h, field, ta, badge } = stepCtx();
  let facts, objections, never;
  return {
    label: "Answers",
    async build(el) {
      facts = ta("", 6, "Prices, process, service area, warranties - anything it may tell people. It may not invent facts: anything missing here, it will not say.");
      objections = ta("", 3, "One per line:\nToo expensive|Our quotes include the pump\nNot now|No problem - want me to hold a slot for spring?");
      never = ta("", 2, "One per line. e.g.\nguaranteed results\ncheapest in town");
      el.replaceChildren(SIDE_TAG(M, group),
        h("p", { class: "small muted", text: "The facts it may share, the objections it hears (with your angle), and the things it must never say or promise." }),
        field("wz-facts", "Facts and FAQs it may tell people", facts),
        field("wz-obj", "Objections and your answers (objection | your angle, one per line)", objections),
        field("wz-never", "It must never say or promise", never));
    },
    async apply(wiz) { wiz.wizardFacts = facts.value; wiz.wizardObjections = objections.value; wiz.wizardNever = never.value; return true; }
  };
}
/* ---------- INBOUND step 6: booking and handover ---------- */
function stepHandover(group) {
  const { M, h, api, field, ta, inp, badge } = stepCtx();
  let link, whenOffer, alertMe, afterHours;
  return {
    label: "Booking & handover",
    async build(el) {
      link = inp("", "https://cal.com/you/call");
      whenOffer = ta("", 2, "Only after they say what they need and sound like a fit.");
      alertMe = ta("", 2, "The moment someone asks for a human, is angry, or mentions money we don't have a price for.");
      afterHours = ta("", 2, "Send the away message; answer properly in the morning.");
      el.replaceChildren(SIDE_TAG(M, group),
        h("p", { class: "small muted", text: "When the AI may send your booking link, when it must stop and hand the chat to you, and what happens outside opening hours." }),
        field("wz-link", "Booking link", link, "The only link the AI is ever allowed to send. Every other link is blocked."),
        field("wz-when", "When to offer the booking link", whenOffer),
        field("wz-alert", "When to stop and hand it to me", alertMe, "Handed-over chats appear in Conversations with a Needs me badge."),
        field("wz-after", "Outside opening hours", afterHours));
    },
    async apply(wiz) {
      const body = {};
      if (link.value.trim()) body.bookingLink = link.value.trim();
      if (alertMe.value.trim()) body.leadBrief = alertMe.value.trim();   /* handover notes ride with the campaign brain */
      await wiz.api("PATCH", "/api/clients/" + wiz.campaign.id, body);
      wiz.wizardLink = link.value; wiz.wizardWhen = whenOffer.value; wiz.wizardAfterHours = afterHours.value;
      return true;
    }
  };
}
/* ---------- INBOUND step 7: test chat (v6.7.1: scoped to THIS campaign's business) ---------- */
function stepTestChat() {
  const { M, h, guard, badge } = stepCtx();
  let msgs, input, send, notes, aiOut, scopeLine;
  const history = [];
  /* which InstantDM business belongs to THIS campaign? The report is the one source of truth
     (sender links and hand links both show up there). dm.clientId() is only the last resort: it
     is whatever business the InstantDM pages last had open, which is how the old test chatted to
     the WRONG account. */
  const myBiz = async () => {
    const rep = await M.api("GET", "/api/inbound/campaigns").catch(() => null);
    const mine = rep && (rep.campaigns || []).find((x) => String(x.id) === String(currentWizardId));
    const row = mine && (mine.businesses || []).find((b2) => b2.status !== "error");
    return row ? { id: row.id, name: row.name } : null;
  };
  return {
    label: "Test chat",
    async build(el) {
      const biz = await myBiz();
      scopeLine = h("p", { class: "small muted", text: biz ? `Answers come from THIS campaign's \u201c${biz.name}\u201d InstantDM account.` : "No InstantDM account is linked to this campaign yet - go back to the Connect step, or finish now and connect from Settings." });
      msgs = h("div", { class: "dm-bubbles", style: "min-height:110px" },
        h("p", { class: "dm-empty-hint", text: "Pretend to be a customer. Same brain and rules as production - but nothing is sent, saved or booked while you are here." }));
      input = h("input", { type: "text", placeholder: "Type what a customer would say…", style: "flex:1" });
      notes = h("p", { class: "dm-empty-hint" });
      const doSend = async () => {
        const message = input.value.trim(); if (!message) return;
        const dm = M.dm;
        if (!dm) { notes.textContent = "The InstantDM pages did not load."; return; }
        const biz = await myBiz();
        if (!biz) { notes.textContent = "No InstantDM account is linked to this campaign yet - the test has nothing to talk to. Go back to the Connect step."; return; }
        history.push({ direction: "in", body: message });
        msgs.append(h("div", { class: "bubble in" }, h("div", { text: message }), h("div", { class: "dm-empty-hint", text: "You (as the customer) · just now" })));
        input.value = ""; send.disabled = true;
        try {
          const r = await dm.post(`/clients/${biz.id}/test-chat`, { message, history: history.slice(0, -1) });
          history.push({ direction: "out", body: r.reply || "" });
          msgs.append(h("div", { class: "bubble out" }, h("div", { text: r.reply || "(no reply - the AI would hand off to you)" }), h("div", { class: "dm-empty-hint", text: "The AI · just now" })));
          const bits = [];
          if (r.handedOff) bits.push("would hand over to you");
          (r.sandboxEvents || []).forEach((ev) => bits.push(String(ev.tool || ev).replace(/_/g, " ") + ": " + (ev.detail || "")));
          notes.textContent = bits.length ? "Sandbox notes (nothing really happened): " + bits.join(" · ") : "Sandbox notes: none - a plain reply.";
        } catch (e) {
          msgs.append(h("div", { class: "bubble out" }, h("div", { text: "(the test could not run: " + e.message + ")" })));
          notes.textContent = "";
        } finally { send.disabled = false; input.focus(); }
      };
      send = h("button", { class: "btn sm", type: "button", text: "Send as customer" });
      send.onclick = guard(send, doSend);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doSend(); } });
      const clear = h("button", { class: "btn sm ghost", type: "button", text: "Clear" });
      clear.onclick = () => { history.length = 0; msgs.replaceChildren(h("p", { class: "dm-empty-hint", text: "Fresh start." })); notes.textContent = ""; };
      el.replaceChildren(badge("They message us first", "info", true),
        h("p", { class: "small muted", text: "Try it before switching it on: ask the price, push back, ask something off-script." }),
        msgs, notes, h("div", { class: "row" }, input, send, clear));
    },
    async apply() { return true; }
  };
}
/* ---------- BOTH: the one shared card ---------- */
function stepSharedBoth() {
  const { M, h, api, field, ta, inp, badge } = stepCtx();
  let name, offer, prices, link, faqs;
  return {
    label: "Shared",
    async build(el) {
      name = inp("", ""); offer = ta("", 3, "What you sell"); prices = inp("", "from $500");
      link = inp("", "https://cal.com/you/call"); faqs = ta("", 4, "Q&A facts both sides may share. One topic per line.");
      el.replaceChildren(
        badge("Two sides, kept separate", "accent", true),
        h("p", { class: "small muted", text: "One campaign, two sides. Shared once: the name, the offer, prices, the booking link and the facts. Separate: tone, instructions, questions, follow-ups and numbers for each side." }),
        field("wz-name", "Campaign name", name),
        field("wz-offer", "What you sell", offer),
        field("wz-prices", "Price range", prices),
        field("wz-link", "Booking link", link, "The only website either side may ever send."),
        field("wz-faqs", "Shared facts and FAQs", faqs));
    },
    async apply(wiz) {
      if (!name.value.trim()) throw new Error("Give the campaign a name first.");
      const body = { type: "outbound_inbound", name: name.value.trim(), offer: offer.value, priceRange: prices.value, active: false };
      if (link.value.trim()) body.bookingLink = link.value.trim();
      wiz.setCampaign(await wiz.api("POST", "/api/clients", body));
      return true;
    }
  };
}
/* ---------- review ---------- */
function stepReview(kind) {
  const { M, h, badge } = stepCtx();
  return {
    label: "Review",
    async build(el) {
      /* read the campaign fresh - the sidebar's cached list does not know about it yet */
      let c = {};
      try { const all = await M.api("GET", "/api/clients"); c = all.clients.find((x) => String(x.id) === String(currentWizardId)) || {}; } catch { /* keep defaults */ }
      const rows = [
        ["Type", TYPES[campaignTypeOf(c)] ? TYPES[campaignTypeOf(c)].label : ""],
        ["Offer", (c.offer || "").slice(0, 90) || "—"],
        ["Who it reaches", (c.target || (c.bizSummary || "")).slice(0, 90) || "—"],
        ["Booking link", c.bookingLink || "—"],
        ["Daily cap", (c.dailyCap || 20) + " DMs per sender per day"],
        ["Sending window", (c.sendStart ?? 9) + ":00 – " + (c.sendEnd ?? 20) + ":00 " + (c.tz || "")]
      ];
      el.replaceChildren(
        h("p", { class: "small muted", text: "One last look. Starting the campaign switches sending on; you can pause it any time from the campaign page." }),
        h("dl", { class: "facts" }, rows.flatMap(([k, v]) => [h("dt", { text: k }), h("dd", { text: v })])),
        kind === "both" ? h("p", { class: "hint", text: "Both sides have their own tone, rules and numbers - the campaign page keeps them in two separate groups." }) : null);
    },
    async apply() { return true; }
  };
}

/* the wizard stores the id here so step builders can read it (steps run inside one drawer) */
let currentWizardId = null;

/* ================================================================ changing an existing campaign's type */
function changeTypeDrawer(c, done) {
  const M = MS(); const { h, ico, api, guard, toast, badge } = M;
  const cur = campaignTypeOf(c);
  const hidden = {
    outbound_inbound: "switching away hides: the Conversations / How to reply / Booking tabs (the AI stops auto-answering; it will not delete any inbound settings - they come back if you switch back)",
    inbound: "switching away hides: the Editor, Follow-ups, Senders and lead-approval settings (nothing is deleted - the leads, scripts and senders stay on the campaign)",
    outbound: "switching away hides: nothing - this is the narrowest type"
  };
  const cards = Object.values(TYPES).filter((t) => t.key !== cur).map((t) => {
    const card = h("button", { class: "create-choice", type: "button" },
      h("span", { class: "cc-icon", "aria-hidden": "true" }, ico(t.icon)),
      h("span", { class: "cc-main" }, h("b", { text: "Change to " + t.label }), h("span", { class: "cc-desc", text: t.blurb })));
    card.onclick = guard(card, async () => {
      await api("PATCH", "/api/clients/" + c.id, { type: t.key });
      M.closeDrawer();
      toast(`Type changed to ${t.label}. No settings were deleted - what does not belong to this type is hidden until you switch back.`, "good");
      if (done) await done();
    });
    return card;
  });
  M.openDrawer("Campaign type",
    h("div", { class: "stack sm" },
      h("p", null, "Today: ", badge(TYPES[cur].label, TYPES[cur].cls, true)),
      h("p", { class: "small muted", text: `Changing type only hides what the new type does not use. ${hidden[cur]}. Nothing is ever deleted.` }),
      ...cards));
}

/* ================================================================ the inbound campaign page panes */
/* every pane resolves the linked InstantDM business for this campaign first */
async function inboundBiz(c) {
  const M = MS();
  const rep = await M.api("GET", "/api/inbound/campaigns").catch(() => null);
  if (!rep) return { off: true };
  const mine = (rep.campaigns || []).find((x) => String(x.id) === String(c.id));
  const linked = mine && (mine.businesses || []).find((b) => b.status !== "error") || (mine && mine.businesses || [])[0];
  if (!linked) return { off: false, none: true, senders: (mine && mine.senders) || [] };
  return { off: false, id: linked.id, name: linked.name };
}
async function dmReady(c, el) {
  const M = MS(); const { h } = M;
  const dm = M.dm;
  if (!dm) { el.replaceChildren(h("p", { class: "msg err", text: "The InstantDM pages did not load. Reload the dashboard." })); return null; }
  let st = null; try { st = await dm.status(); } catch { st = null; }
  if (!st || st.state !== "on") { el.replaceChildren(dm.offCard(st, () => M.go())); return null; }
  const biz = await inboundBiz(c);
  if (biz.off) { el.replaceChildren(h("p", { class: "msg err", text: "The copier report is unavailable right now." })); return null; }
  if (biz.none) {
    el.replaceChildren(h("div", { class: "card" }, h("h3", { text: "No InstantDM account linked yet" }),
      h("p", { class: "small muted", text: "Link this campaign's senders to an InstantDM account from Senders \u2192 Add & tools (the bulk-connect sheet), or run the create wizard's Connect step. Everything else on this page works already." })));
    return null;
  }
  await dm.setClient(biz.id);
  return { dm, biz };
}

/* Conversations tab: the real InstantDM inbox, scoped to this campaign's business */
async function dmConversationsPane(c) {
  const M = MS(); const { h } = M;
  const box = h("div", { class: "stack" });
  const ready = await dmReady(c, box);
  if (!ready) return { el: box };
  const strip = h("div", { class: "engine-strip" }, M.ico("inbox"),
    h("span", { class: "grow" }, h("b", { text: "People who messaged us. " }), "Every chat this campaign's InstantDM account answers - the AI's own database, kept separate from the outbound side."),
    h("span", { class: "when", text: "the " + (ready.biz.name || "InstantDM") + " account" }));
  const inner = h("div");
  box.replaceChildren(strip, inner);
  await (M.VIEWS["dm-inbox"])(inner);
  return { el: box };
}

/* How to reply tab: tone, example replies, approve-vs-automatic, comments, delay */
async function dmHowToReplyPane(c) {
  const M = MS(); const { h, guard, toast, field, sw } = M;
  const box = h("div", { class: "stack" });
  const ready = await dmReady(c, box);
  if (!ready) return { el: box };
  const dm = ready.dm, id = ready.biz.id;
  const settingsCard = h("div", { class: "card" }, h("p", { class: "dm-empty-hint", text: "Loading…" }));
  const savedCard = h("div", { class: "card" }, h("h3", { text: "Example replies" }), h("p", { class: "dm-empty-hint", text: "Loading…" }));
  const commentsCard = h("div", { class: "card" }, h("p", { class: "dm-empty-hint", text: "Loading…" }));
  box.replaceChildren(settingsCard, savedCard, commentsCard);

  /* tone + auto/hold + never-say */
  dm.get(`/clients/${id}`).then((full) => {
    const toneIn = h("input"); toneIn.value = (full.settings && full.settings.tone) || "";
    const autoT = h("input", { type: "checkbox", id: "hrAuto" + c.id });
    autoT.checked = !(full.sendHold);
    const qqTa = h("textarea", { rows: 3 }); qqTa.value = ((full.settings && full.settings.qualificationQuestions) || []).join("\n");
    const fcTa = h("textarea", { rows: 2 }); fcTa.value = ((full.settings && full.settings.forbiddenClaims) || []).join("\n");
    const save = h("button", { class: "btn primary", type: "button", text: "Save how it replies" });
    save.onclick = guard(save, async () => {
      const linesOf = (t) => t.value.split("\n").map((x) => x.trim()).filter(Boolean);
      await dm.patch(`/clients/${id}/settings`, { settings: { tone: toneIn.value.trim(), qualificationQuestions: linesOf(qqTa), forbiddenClaims: linesOf(fcTa) } });
      await dm.patch(`/clients/${id}/send-hold`, { on: !autoT.checked }).catch(() => {});
      toast("Saved. The AI reads it from the very next message.", "good");
    });
    settingsCard.replaceChildren(h("h3", { text: "How the AI replies" }),
      h("p", { class: "dm-empty-hint", text: "Its tone, the questions it works through before booking, and what it must never say. It mirrors the customer's language and length automatically." }),
      field("hr-tone-" + c.id, "Tone", toneIn, "e.g. \u201cFriendly and casual. Never mention price before they ask.\u201d"),
      field("hr-qq-" + c.id, "Questions to work through before booking", qqTa, "One per line, asked naturally - never as a questionnaire."),
      field("hr-fc-" + c.id, "Never say or promise", fcTa, "One per line. e.g. \u201cguaranteed results\u201d."),
      sw("hrAuto" + c.id, "Send replies automatically", "Off means every reply waits in InstantDM for your OK before it goes out.", !full.sendHold),
      h("p", null, save));
    /* keep the visible switch in sync with the same field */
    const shown = settingsCard.querySelector('input[type="checkbox"]');
    if (shown) shown.checked = autoT.checked;
  }).catch((e) => settingsCard.replaceChildren(h("p", { class: "msg err", text: e.message })));

  /* saved replies */
  const drawSaved = async () => {
    const rows = await dm.get(`/clients/${id}/saved-replies`).catch(() => []);
    savedCard.replaceChildren(h("h3", { text: "Example replies" }),
      h("p", { class: "dm-empty-hint", text: "Your go-to answers. The AI reads them as phrasing examples on every conversation." }));
    if (!rows.length) savedCard.append(h("p", { class: "dm-empty-hint", text: "None yet. Add the answers you type most: pricing summary, process, \u201cwho is this\u201d intro." }));
    for (const r of rows) {
      const del = h("button", { class: "btn sm ghost", type: "button", text: "Delete" });
      del.onclick = guard(del, async () => { await dm.fetch("DELETE", "/saved-replies/" + r.id); toast("Deleted.", "good"); drawSaved(); });
      const copy = h("button", { class: "btn sm ghost", type: "button", text: "Copy" });
      copy.onclick = () => M.copyText(r.body, "Copied.");
      savedCard.append(h("div", { class: "card", style: "box-shadow:none;margin-top:6px" },
        h("div", { style: "display:flex;gap:6px;align-items:center" }, h("b", { text: r.title }), h("span", { style: "margin-left:auto" }), copy, del),
        h("p", { style: "white-space:pre-wrap;margin:6px 0 0", text: r.body })));
    }
    const titleIn = h("input", { type: "text", placeholder: "Short name, e.g. 'Pricing summary'" });
    const bodyTa = h("textarea", { rows: 3, placeholder: "The exact wording you like." });
    const add = h("button", { class: "btn sm", type: "button", text: "Save reply" });
    add.onclick = guard(add, async () => {
      const t = titleIn.value.trim(), b = bodyTa.value.trim();
      if (!t || !b) { toast("Give it a name and the text.", "err"); return; }
      await dm.post(`/clients/${id}/saved-replies`, { title: t, body: b });
      toast("Saved. The AI reads it from the next message on.", "good"); drawSaved();
    });
    savedCard.append(field("sr-" + c.id, "Add an example reply", h("div", null, titleIn, bodyTa)), h("p", null, add));
  };
  drawSaved();

  /* comments and story mentions + reply delay + auto-DM bar */
  dm.get(`/clients/${id}`).then((c2) => {
    const modeSel = h("select", { "aria-label": "Default way the AI handles new chats" });
    dm.get("/modes").then((modes) => {
      modeSel.replaceChildren(...(modes || []).map((m) => h("option", { value: m.id, text: m.label, selected: c2.defaultMode === m.id ? true : null })));
      const d = (modes || []).find((x) => x.id === modeSel.value);
      if (d) modeSel.after(h("p", { class: "dm-empty-hint", text: d.description || "" }));
    }).catch(() => {});
    const gapIn = h("input", { type: "number", min: "2", max: "240" }); gapIn.value = String(c2.commentDmMinGapMinutes ?? 15);
    const minIn = h("input", { type: "number", min: "0", max: "100" }); minIn.value = String(c2.minCommentDmScore ?? 40);
    const save = h("button", { class: "btn primary", type: "button", text: "Save comment rules" });
    save.onclick = guard(save, async () => {
      await dm.patch(`/clients/${id}/controls`, { defaultMode: modeSel.value, minCommentDmScore: Number(minIn.value || 0), commentDmMinGapMinutes: Number(gapIn.value || 15) });
      toast("Saved. Comment DMs follow it from the next comment.", "good");
    });
    commentsCard.replaceChildren(h("h3", { text: "Replies to comments and story mentions" }),
      h("p", { class: "dm-empty-hint", text: "Story mentions arrive as conversations automatically. Comments follow these rules: who gets a DM, and how fast." }),
      field("cm-mode-" + c.id, "Default way the AI handles new chats", modeSel),
      field("cm-min-" + c.id, "Lowest comment score to DM automatically (0-100)", minIn, "Below this, the commenter is held for review. A commenter's score mixes how interested they seem and how well they fit."),
      field("cm-gap-" + c.id, "Minimum minutes between comment DMs", gapIn, "A few random extra minutes are added on top so Instagram never sees a burst."),
      h("p", null, save));
  }).catch((e) => commentsCard.replaceChildren(h("p", { class: "msg err", text: e.message })));

  return { el: box };
}

/* Booking tab: the link, when it goes out, hours, handover */
async function dmBookingPane(c) {
  const M = MS(); const { h, guard, toast, field, sw } = M;
  const box = h("div", { class: "stack" });
  const ready = await dmReady(c, box);
  if (!ready) return { el: box };
  const dm = ready.dm, id = ready.biz.id;
  const card = h("div", { class: "card" }, h("p", { class: "dm-empty-hint", text: "Loading…" }));
  const hoursCard = h("div", { class: "card" }, h("p", { class: "dm-empty-hint", text: "Loading…" }));
  box.replaceChildren(card, hoursCard);

  dm.get(`/clients/${id}`).then((full) => {
    const linkIn = h("input", { type: "url", placeholder: "https://cal.com/you/call" }); linkIn.value = (full.settings && full.settings.bookingLink) || "";
    const dqTa = h("textarea", { rows: 2 }); dqTa.value = ((full.settings && full.settings.disqualifiers) || []).join("\n");
    const save = h("button", { class: "btn primary", type: "button", text: "Save booking rules" });
    save.onclick = guard(save, async () => {
      const linesOf = (t) => t.value.split("\n").map((x) => x.trim()).filter(Boolean);
      await dm.patch(`/clients/${id}/settings`, { settings: { bookingLink: linkIn.value.trim() || null, disqualifiers: linesOf(dqTa) } });
      toast("Saved. The next send respects it.", "good");
    });
    card.replaceChildren(h("h3", { text: "The booking link and when it goes out" }),
      h("p", { class: "dm-empty-hint", text: "The only website the AI may ever send. It offers the link once someone sounds like a fit - and politely declines the people below." }),
      field("bk-link-" + c.id, "Booking link", linkIn, "The only link the AI is allowed to send. Every other link is blocked before sending."),
      field("bk-dq-" + c.id, "Politely turn away (one per line)", dqTa, "People who match a line here get a kind no instead of the booking link."),
      h("p", { class: "hint", text: "The AI stops and hands the chat to you (a Needs me badge) the moment someone asks for a human, gets angry, or the guard trips. Handovers also fire your campaign's webhook and Telegram alerts if they are set." }),
      h("p", null, save));

    const qOn = full.quietHoursStart != null && full.quietHoursEnd != null && full.quietHoursStart !== full.quietHoursEnd;
    const aOn = full.awayHoursStart != null && full.awayHoursEnd != null && full.awayHoursStart !== full.awayHoursEnd;
    const HOURS = [...Array(24).keys()].map((n) => String(n));
    const hourSel = (v) => { const s = h("select", { style: "max-width:7rem" }, HOURS.map((hr) => h("option", { value: hr, text: hr + ":00" }))); s.value = v == null ? "0" : String(v); return s; };
    const qStart = hourSel(full.quietHoursStart ?? 22), qEnd = hourSel(full.quietHoursEnd ?? 8);
    const aStart = hourSel(full.awayHoursStart ?? 22), aEnd = hourSel(full.awayHoursEnd ?? 9);
    const awayMsg = h("textarea", { rows: 2 }); awayMsg.value = full.awayMessage || "";
    const saveH = h("button", { class: "btn primary", type: "button", text: "Save hours" });
    saveH.onclick = guard(saveH, async () => {
      const q = qStart.value !== qEnd.value ? [Number(qStart.value), Number(qEnd.value)] : [null, null];
      const a = aStart.value !== aEnd.value ? [Number(aStart.value), Number(aEnd.value)] : [null, null];
      await dm.patch(`/clients/${id}/controls`, { quietHoursStart: q[0], quietHoursEnd: q[1], awayHoursStart: a[0], awayHoursEnd: a[1], awayMessage: awayMsg.value.trim() || null });
      toast("Hours saved.", "good");
    });
    hoursCard.replaceChildren(h("h3", { text: "Outside opening hours" }),
      h("p", { class: "dm-empty-hint", text: "Quiet hours freeze automated sends at night. Away hours send a short \u201cgot it\u201d and the real reply lands when you are back on." }),
      sw("bk-q-" + c.id, "Quiet hours", "Nothing automated goes out in this window.", qOn),
      h("div", { style: "display:flex;gap:6px;align-items:center;padding:8px 0" }, h("span", { class: "dm-empty-hint", text: "From" }), qStart, h("span", { class: "dm-empty-hint", text: "to" }), qEnd),
      sw("bk-a-" + c.id, "Away hours", "A short ack at night; the real reply lands when the hours end. Once per burst.", aOn),
      h("div", { style: "display:flex;gap:6px;align-items:center;padding:8px 0" }, h("span", { class: "dm-empty-hint", text: "From" }), aStart, h("span", { class: "dm-empty-hint", text: "to" }), aEnd),
      field("bk-away-" + c.id, "Away message (optional)", awayMsg, "Leave empty for the natural default: \u201cGot your message! We are offline right now, back to you first thing when we are on.\u201d"),
      h("p", null, saveH));
  }).catch((e) => card.replaceChildren(h("p", { class: "msg err", text: e.message })));
  return { el: box };
}

/* Results tab (inbound side): enquiries, replies, reply rate, qualified, booked, handed to me */
async function dmResultsPane(c) {
  const M = MS(); const { h, kpi, fmt } = M;
  const box = h("div", { class: "stack" });
  const ready = await dmReady(c, box);
  if (!ready) return { el: box };
  const dm = ready.dm, id = ready.biz.id;
  const kpis = h("div", { class: "grid kpis" });
  const chartCard = h("div", { class: "card" }, h("h3", { text: "Sent vs replies" }), h("p", { class: "dm-empty-hint", text: "Loading…" }));
  box.replaceChildren(kpis, chartCard);
  try {
    const [a, convs] = await Promise.all([
      dm.get(`/clients/${id}/analytics?days=14`),
      dm.get(`/clients/${id}/conversations`).catch(() => [])
    ]);
    const needsMe = (convs || []).filter((r) => r.state === "needs_human").length;
    const t = a.totals || {};
    kpis.replaceChildren(
      kpi("Enquiries", fmt(t.newLeads || 0), "new people wrote in", { icon: "inbox" }),
      kpi("Replies in", fmt(t.received || 0), a.replyRate != null ? Math.round((a.replyRate || 0) * 100) + "% reply rate" : "", { icon: "chat" }),
      kpi("Qualified", fmt(a.funnel ? a.funnel.reduce((s2, f) => s2 + (f.qualified || 0), 0) : 0), "moved past qualifying", { icon: "check" }),
      kpi("Booked", fmt(t.booked || 0), "calls booked", { icon: "cal", cls: "accent" }),
      kpi("Handed to me", fmt(needsMe), "waiting in Conversations", { icon: "user", cls: needsMe ? "warn" : "" }));
    /* small DOM bar chart, same style as the InstantDM Analytics page */
    const series = a.series || [];
    const max = Math.max(1, ...series.flatMap((d) => [d.sent || 0, d.received || 0, d.booked || 0]));
    const bars = h("div", { style: "display:flex;gap:2px;align-items:flex-end;height:130px;border-bottom:1px solid var(--border);padding-bottom:2px" });
    for (const d of series) {
      const col = h("div", { style: "flex:1;display:flex;gap:1px;align-items:flex-end;height:100%;justify-content:center" });
      for (const [k, color] of [["sent", "var(--accent)"], ["received", "var(--good)"], ["booked", "var(--warn)"]]) {
        const v = d[k] || 0;
        col.append(h("div", { style: `width:30%;min-height:2px;height:${(v / max) * 100}%;background:${color};border-radius:2px 2px 0 0;opacity:${v ? 0.9 : 0.25}`, title: k + ": " + v }));
      }
      bars.append(col);
    }
    chartCard.replaceChildren(h("h3", { text: "Sent vs replies" }), h("p", { class: "dm-empty-hint", text: "Last 14 days: what went out and what came back." }),
      series.length ? bars : h("p", { class: "dm-empty-hint", text: "Nothing sent yet." }));
  } catch (e) { kpis.replaceChildren(h("p", { class: "msg err", text: e.message })); }
  return { el: box };
}

/* Senders tab for outbound campaigns (the campaign page's own list) */
async function campaignSendersPane(c) {
  const M = MS(); const { h, api, guard, toast, badge, fmt, ago } = M;
  const box = h("div", { class: "stack" });
  const accs = await api("GET", "/api/accounts").catch(() => ({ accounts: [] }));
  const mine = (accs.accounts || []).filter((a) => String(a.clientId) === String(c.id));
  const rows = mine.map((a) => {
    const paused = a.state === "paused";
    const b = h("button", { class: "btn sm " + (paused ? "good" : ""), type: "button" }, M.ico(paused ? "play" : "pause"), paused ? "Resume" : "Pause");
    b.onclick = guard(b, async () => { await api("PATCH", "/api/accounts/" + a.id, { action: paused ? "resume" : "pause" }); toast(a.label + (paused ? " resumed." : " paused."), "good"); draw(); });
    return h("tr", null,
      h("td", null, h("b", { text: a.label }), h("span", { class: "uhandle", text: "@" + a.igUsername })),
      h("td", null, a.never ? badge("Not connected", "warn") : a.badge === "quarantined" ? badge("Quarantined", "bad") : a.badge === "paused" ? badge("Paused", "") : a.badge === "warming" ? badge("Warming", "warn") : badge("Active", "good")),
      h("td", { class: "num", text: a.never ? "—" : fmt(a.sentToday) + " / " + fmt(a.capToday || 0) }),
      h("td", { class: "small muted", text: a.online ? "now" : a.lastSeenAt ? ago(a.lastSeenAt) : "never" }),
      h("td", { class: "small muted", text: a.never ? "pair the extension first" : (a.queued || 0) + " queued" }),
      h("td", null, b));
  });
  const draw = () => {
    box.replaceChildren(
      h("p", { class: "small muted", text: "The Instagram accounts that send this campaign's DMs. Pairing codes, warm-up plans and live detail live on the Senders page - this is the campaign's own view." }),
      mine.length ? h("div", { class: "table-wrap" }, h("table", { class: "sl-table", "aria-label": "This campaign's senders" },
        h("thead", null, h("tr", null, ["Sender", "Status", "Sent today", "Last seen", "Queue", ""].map((t) => h("th", { text: t })))),
        h("tbody", null, rows)))
        : h("div", { class: "card pad" }, h("h3", { text: "No senders assigned yet" }), h("p", { class: "small muted", text: "Add Instagram accounts on the Senders page and pick this campaign - they start flowing here." }),
          h("div", { class: "row" }, h("a", { class: "btn primary", href: "#/senders", text: "Open Senders" }))),
      h("div", { class: "row" },
        h("a", { class: "btn", href: "#/senders", text: "Senders page (pairing, warm-up, live view)" }),
        h("a", { class: "btn ghost", href: "#/senders?tab=tools", text: "Bulk add & link" })));
  };
  draw();
  return { el: box, reload: campaignSendersPane };
}

/* ================================================================ registration */
function reg() {
  const M = window.MS; if (!M || !M.VIEWS) return setTimeout(reg, 300);
  M.TYPES = TYPES;
  M.campaignTypeOf = campaignTypeOf;
  M.typeMetaOf = typeMetaOf;
  M.typeBadge = typeBadge;
  M.sideBadge = sideBadge;
  M.TABS_BY_TYPE = TABS_BY_TYPE;
  M.GROUP_LABEL = GROUP_LABEL;
  M.createChooser = createChooser;
  M.campaignWizard = campaignWizard;
  M.changeTypeDrawer = changeTypeDrawer;
  M.dmConversationsPane = dmConversationsPane;
  M.dmHowToReplyPane = dmHowToReplyPane;
  M.dmBookingPane = dmBookingPane;
  M.dmResultsPane = dmResultsPane;
  M.campaignSendersPane = campaignSendersPane;
  M.dmConnectCard = dmConnectCard;
}
reg();
})();
