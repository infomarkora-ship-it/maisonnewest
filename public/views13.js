/* Maison One — views part 13 (v6.6): the writing surfaces, moved where you asked.
   1. THE EDITOR TAB on the campaign page (not in campaign settings): numbered steps with
      "Wait X days" between them, add/delete/reorder, variants A/B/C with an on/off switch each,
      real sent/reply numbers per variant, separate business and agency versions, the AI writer,
      the variable menu with fallbacks, and the Lead Research preview on a real lead.
   2. THE FOLLOW-UPS PAGE: one daily list, oldest first, the message already written, with Copy,
      Open chat, Mark sent and Skip; due/overdue counts; browser notifications.
   3. THE SENDER DRAWER'S SENDING TAB: one box for today's DMs, the warm-up switch, safety limits,
      plain reasons, daily/weekly progress bars, and the pairing-code flow.
   Same fonts, colours, spacing and dark/light behaviour as the rest of Maison: everything is built
   from the existing classes plus a few tokens-only additions at the end of style.css. */
(() => {
"use strict";
const MS = () => window.MS;

/* ================================================================ the variable menu (feature 5) */
/* Every variable has a fallback baked in on the server, so a filled message never sends with an
   empty or raw token. The menu lists them in plain words; clicking inserts {name | fallback}. */
const VARIABLES = [
  ["first_name", "there", "First name"], ["username", "@friend", "Username (handle)"], ["full_name", "there", "Full name"],
  ["hook", "what you're doing", "The researched hook"], ["niche", "your field", "Their niche"], ["city", "your area", "Their city"],
  ["business_name", "your business", "Business name"], ["bio_detail", "your page", "A real detail from their bio"],
  ["recent_post_detail", "your latest post", "A real detail from their recent post"], ["follower_count", "", "Follower count"],
  ["offer", "what we do", "Your offer, one line"], ["booking_link", "", "Your booking link"],
  ["my_name", "", "Your name (the sender's label)"], ["sender_name", "", "The sender account's name"]
];
function varMenu(anchor, onPick) {
  const M = MS(); const { h } = M;
  const pop = h("div", { class: "var-menu", role: "menu", "aria-label": "Insert a variable" },
    h("p", { class: "vm-head", text: "Click to insert at the cursor" }),
    VARIABLES.map(([k, fb, label]) => {
      const b = h("button", { class: "vm-item", type: "button", role: "menuitem" },
        h("code", { text: "{" + k + (fb ? " | " + fb : "") + "}" }),
        h("span", { text: label }));
      b.onclick = (e) => { e.preventDefault(); onPick("{" + k + (fb ? " | " + fb : "") + "}"); pop.remove(); };
      return b;
    }),
    h("p", { class: "vm-foot", text: "A message never sends with an empty or raw variable: the fallback fills in, and anything left is stripped." }));
  const close = (e) => { if (!pop.contains(e.target) && e.target !== anchor) { pop.remove(); document.removeEventListener("click", close); } };
  setTimeout(() => document.addEventListener("click", close));
  return pop;
}
/* insert at the caret of a textarea, then restore focus */
function insertAtCaret(ta, text) {
  const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? a;
  ta.value = ta.value.slice(0, a) + text + ta.value.slice(b);
  ta.focus();
  ta.setSelectionRange(a + text.length, a + text.length);
  ta.dispatchEvent(new Event("input", { bubbles: true }));
}

/* ================================================================ THE EDITOR TAB (features 4 + 5 + 6) */
/* Rendered inside the campaign detail (views9.js). One local copy of the sequence is edited; the
   Save button is the only door to the server. The AI writer only fills a preview you must accept. */
async function editorPane(c, { onSaved } = {}) {
  const M = MS(); const { h, ico, api, guard, toast, fmt, badge, debounced } = M;
  const box = h("div", { class: "stack" });
  let seq = null, arms = [], dirty = false, side = "business", aiDraft = null;

  const load = async () => {
    const r = await api("GET", `/api/clients/${c.id}/sequence`);
    seq = r.sequence; arms = r.arms || []; dirty = false; aiDraft = null;
    draw();
  };

  let saveBtn = null, dirtyHint = null;
  const syncSave = () => {
    if (saveBtn) { saveBtn.disabled = !dirty; saveBtn.replaceChildren(M().ico("check"), document.createTextNode(dirty ? "Save sequence" : "Saved")); }
    if (dirtyHint) dirtyHint.hidden = !dirty;
  };
  const armFor = (stepIdx, variant) => {
    /* stats follow the ON variants' order (the pool the engine sends from) */
    const st = seq[side].steps[stepIdx] || { variants: [] };
    const on = st.variants.filter((v) => v.on);
    const i = on.indexOf(variant);
    const step = stepIdx === 0 ? 0 : stepIdx;           // step 0 = the first message in the engine's stats
    return i < 0 ? null : arms.find((a) => a.step === step && a.index === i) || null;
  };

  /* ---------- one step card ---------- */
  const stepCard = (st, i) => {
    const isFirst = i === 0;
    const head = h("div", { class: "ed-step-head" },
      h("span", { class: "ed-step-n", text: String(i + 1) }),
      h("b", { class: "ed-step-title", text: isFirst ? "First message" : "Follow-up " + i }),
      i === 0 && side === "agency" ? badge("agencies only see this version", "warn") : null,
      h("span", { class: "grow" }),
      h("div", { class: "row sm-actions" },
        (() => { const b = h("button", { class: "btn sm ghost", type: "button", "aria-label": "Move up", title: "Move up" }, "↑"); b.disabled = i === 0; b.onclick = () => { const s = seq[side].steps; [s[i - 1], s[i]] = [s[i], s[i - 1]]; markDirtyRedraw(); }; return b; })(),
        (() => { const b = h("button", { class: "btn sm ghost", type: "button", "aria-label": "Move down", title: "Move down" }, "↓"); b.disabled = i === seq[side].steps.length - 1; b.onclick = () => { const s = seq[side].steps; [s[i + 1], s[i]] = [s[i], s[i + 1]]; markDirtyRedraw(); }; return b; })(),
        (() => { const b = h("button", { class: "btn sm ghost danger-text", type: "button", text: "Delete step" }); b.disabled = seq[side].steps.length <= 1; b.onclick = () => { if (confirm("Delete step " + (i + 1) + " and its variants?")) { seq[side].steps.splice(i, 1); markDirtyRedraw(); } }; return b; })()));

    const variants = st.variants.map((v, vi) => {
      const a = armFor(i, v);
      const row = h("div", { class: "ed-variant" + (v.on ? "" : " off") });
      const edit = h("textarea", { rows: "3", "aria-label": `Step ${i + 1} variant ${"ABC"[vi] || vi + 1}` });
      edit.value = v.text;
      edit.oninput = () => { v.text = edit.value; markDirty(); };
      const varBtn = (() => { const b = h("button", { class: "btn sm ghost", type: "button", text: "+ variable" }); b.onclick = (e) => { e.preventDefault(); const menu = varMenu(b, (t) => insertAtCaret(edit, t)); document.body.append(menu); const r = b.getBoundingClientRect(); menu.style.top = Math.min(window.innerHeight - 260, r.bottom + 6) + "px"; menu.style.left = Math.max(8, Math.min(window.innerWidth - 300, r.left - 120)) + "px"; }; return b; })();
      const stats = a && (a.sent || a.replies) ? h("span", { class: "ed-stats", text: fmt(a.sent) + " sent · " + fmt(a.replies) + " replies" }) : h("span", { class: "ed-stats muted", text: "no sends yet" });
      const tog = (() => {
        const inp = h("input", { type: "checkbox", id: `edt${side}${i}${vi}`, checked: !!v.on });
        inp.onchange = () => { v.on = inp.checked; markDirtyRedraw(); };
        return h("span", { class: "toggle", title: v.on ? "Variant on: it can be sent" : "Variant off: never sent" }, inp, h("span", { class: "track", "aria-hidden": "true" }));
      })();
      row.append(
        h("div", { class: "ed-var-head" },
          h("b", { text: "Variant " + ("ABC"[vi] || vi + 1) }),
          stats,
          h("span", { class: "grow" }), tog, varBtn),
        edit);
      return row;
    });

    const addVar = seq[side].steps[i].variants.length < 3 ? (() => { const b = h("button", { class: "btn sm ghost", type: "button", text: "+ variant " + ("ABC"[seq[side].steps[i].variants.length] || "?") }); b.onclick = () => { st.variants.push({ text: "", on: true }); markDirtyRedraw(); }; return b; })() : null;

    return h("section", { class: "card ed-step" }, head,
      ...variants,
      addVar ? h("div", { class: "row", style: "margin-top:6px" }, addVar) : null,
      h("p", { class: "hint", text: isFirst ? "Sent as the first DM. If two or more variants are on, every new lead gets one of them, sticky per lead." : "Sent " + (st.waitDays ?? 2) + " days after the previous message, by hand from the Follow-ups page (or by the AI when they replied within 24 hours)." }));
  };

  const markDirty = () => { dirty = true; syncSave(); };            // typing must never lose focus
  const markDirtyRedraw = () => { dirty = true; syncSave(); draw(); };   // structure changed: redraw

  /* ---------- the AI writer card (feature 5) ---------- */
  const aiCard = () => {
    const desc = h("textarea", { rows: "2", "aria-label": "Describe what to build", placeholder: "Anything extra to tell the AI (optional). It already reads your offer, who you target and your tone. Example: more direct, mention the free audit, 4 touches, last one is a clean breakup." });
    const msg = h("p", { class: "msg small", role: "status" });
    const btn = h("button", { class: "btn primary", type: "button" }, ico("bot"), "Build the whole sequence with AI");
    const out = h("div", { class: "stack sm", hidden: true });
    btn.onclick = guard(btn, async () => {
      msg.className = "msg small"; msg.textContent = "Building your sequence... it never touches your saved version until you press Use it.";
      try {
        const r = await api("POST", "/api/ai/build", { clientId: c.id, what: "sequence", description: desc.value });
        aiDraft = r.fields && r.fields.sequence;
        if (!aiDraft) throw new Error(r.explanation || "The AI returned nothing usable.");
        msg.className = "msg good"; msg.textContent = r.explanation || "Draft ready. Review it below, then press Use it or Discard.";
        out.hidden = false;
        out.replaceChildren(...aiDraft.business.steps.map((st, i) => h("div", { class: "ed-ai-step" },
          h("b", { text: (i === 0 ? "First message" : "Follow-up " + i) + (i > 0 ? " · after " + st.waitDays + " days" : "") }),
          h("div", { class: "stack sm" }, st.variants.map((v) => h("p", { class: "ed-ai-text", text: v.text })))),
          aiDraft.agency && aiDraft.agency.steps ? h("p", { class: "hint", text: "Includes its own agency version for the first " + (aiDraft.agency.steps.length - 1 > 0 ? "message and " + (aiDraft.agency.steps.length - 1) + " follow-ups" : "message") + "." }) : h("p", { class: "hint", text: "The agency version keeps your current text." })));
        const use = h("button", { class: "btn primary", type: "button", text: "Use it (replaces the editor below; nothing saves until you press Save)" });
        const drop = h("button", { class: "btn ghost", type: "button", text: "Discard" });
        use.onclick = () => { seq = JSON.parse(JSON.stringify(aiDraft)); aiDraft = null; dirty = true; syncSave(); out.hidden = true; msg.textContent = ""; toast("The AI draft is in the editor. Review it, then press Save to keep it.", "good"); draw(); };
        drop.onclick = () => { aiDraft = null; out.hidden = true; msg.textContent = ""; };
        out.append(h("div", { class: "row" }, use, drop));
      } catch (e) { msg.className = "msg err"; msg.textContent = e.message; }
    });
    return h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, ico("bot"), " Build with AI"), badge("offer · niche · tone", "")),
      h("p", { class: "small muted", text: `The AI builds the whole sequence (first message + follow-ups) with A/B/C variants from this campaign's offer ("${(c.offer || "").slice(0, 60)}${(c.offer || "").length > 60 ? "..." : ""}"), who you target and its tone. Everything stays editable, and it never overwrites your saved version without you pressing Use it, then Save.` }),
      desc, h("div", { class: "row" }, btn), msg, out);
  };

  /* ---------- the Lead Research preview (feature 6) ---------- */
  const previewCard = () => {
    const out = h("div", { class: "stack sm", hidden: true });
    const btn = h("button", { class: "btn", type: "button" }, ico("search"), "Preview on a real lead");
    btn.onclick = guard(btn, async () => {
      out.hidden = false;
      out.replaceChildren(h("p", { class: "muted small", text: "Loading a real approved lead..." }));
      try {
        const r = await api("GET", `/api/clients/${c.id}/preview`);
        const rs = r.research || {};
        out.replaceChildren(
          h("div", { class: "row between" },
            h("b", { text: "@" + (r.lead.username || "?") + (r.lead.name ? " · " + r.lead.name : "") }),
            r.lead.isAgency ? badge("agency lead", "warn") : badge("business lead", "good")),
          h("div", { class: "ed-research" },
            h("h4", { text: "What the writer read" }),
            h("dl", { class: "facts" },
              h("dt", { text: "Bio" }), h("dd", { text: rs.bio || "(empty)" }),
              h("dt", { text: "Recent posts" }), h("dd", { text: (rs.recentPosts || []).join(" · ") || "(none found)" }),
              h("dt", { text: "Niche / city" }), h("dd", { text: [rs.niche, rs.city].filter(Boolean).join(" · ") || "(none)" }),
              h("dt", { text: "The hook in use" }), h("dd", { text: (rs.hook || "(none)") + (rs.hookSource ? " (from " + rs.hookSource + ")" : "") }),
              rs.hookDetail ? h("dt", { text: "The real detail the AI used" }) : null, rs.hookDetail ? h("dd", { text: rs.hookDetail }) : null,
              rs.aiOpener ? h("dt", { text: "The AI's own opener for this lead" }) : null, rs.aiOpener ? h("dd", { text: rs.aiOpener }) : null)),
          h("div", { class: "stack sm" }, (r.filled || []).map((t, i) => h("div", { class: "ed-ai-text", title: "Filled for this exact lead" },
            h("b", { class: "small muted", text: "Variant " + ("ABC"[i] || i + 1) + " filled now:" }), t))),
          h("p", { class: "hint", text: "If the research is thin, the honest fallback message is used instead - the AI is told never to invent facts." }));
      } catch (e) { out.replaceChildren(h("p", { class: "msg err", text: e.message })); }
    });
    return h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, ico("search"), " Lead research"), h("span", { class: "muted small", text: "read their bio and posts first" })),
      h("p", { class: "small muted", text: "Before a first message goes out, the bouncer reads the lead's bio and recent posts and writes the hook from ONE real detail. Preview what it found on a real lead of this campaign." }),
      h("div", { class: "row" }, btn), out);
  };

  /* ---------- the A/B results card (v6.7: moved in from the old Flow tab) ---------- */
  const abCard = () => {
    const out = h("div", { class: "stack sm" }, h("p", { class: "muted small", text: "Loading the engine's own A/B numbers…" }));
    const btn = h("button", { class: "btn", type: "button" }, ico("chart"), " A/B results and Promote winner");
    btn.onclick = guard(btn, async () => {
      const ab = await api("GET", "/api/deliverability/ab?clientId=" + c.id).catch(() => ({ arms: [] }));
      const openers = (ab.arms || []).filter((x) => x.step === 0);
      if (!openers.length) {
        out.replaceChildren(h("p", { class: "muted small", text: "No A/B data yet. Add 2+ variants to step 1 above and approve some leads - every send is tagged with its variant." }));
        return;
      }
      out.replaceChildren(...openers.map((x, i, arr) => {
        const rate = x.sent ? x.replies / x.sent : 0;
        const best = arr.every((y) => (y.sent ? y.replies / y.sent : 0) <= rate) && x.sent >= 20;
        const promote = h("button", { class: "btn sm " + (best ? "primary" : ""), type: "button", text: best ? "Promote winner — rewrite opener pool" : "Promote" });
        promote.disabled = !x.sent;
        promote.onclick = guard(promote, async () => {
          const r = await api("POST", "/api/deliverability/ab/promote", { clientId: c.id, index: x.index });
          toast(r.arm ? `Opener pool rewritten around #${x.index + 1} (${r.arm.sent} sent, ${r.arm.replies} replies).` : "Promoted.", "good");
          await load();
        });
        return h("div", { class: "ab-arm" + (best ? " winner" : "") },
          h("b", { text: "Opener #" + (x.index + 1) + (best ? " — leading arm" : "") }),
          h("div", { class: "ab-stats" }, h("span", null, h("b", { text: fmt(x.sent) }), " sent"), h("span", null, h("b", { text: fmt(x.replies) }), " replies"), h("span", null, h("b", { text: Math.round(rate * 100) + "%" }), " reply rate")),
          h("div", { class: "row", style: "margin-top:6px" }, promote,
            h("span", { class: "muted small", text: "Promoting makes this variant the only opener: the template, the pool and step 1 above all take its exact sent text." })));
      }));
    });
    return h("section", { class: "card" },
      h("div", { class: "card-head" }, h("h2", null, ico("chart"), " A/B results (was the Flow tab)"), h("span", { class: "muted small", text: "from the engine's own sends" })),
      h("p", { class: "small muted", text: "Everything about the sequence lives here now: writing above, results below. One door." }),
      h("div", { class: "row" }, btn), out);
  };

  /* ---------- the toolbar + draw ---------- */
  const draw = () => {
    if (!seq) return;
    const sideSwitch = h("div", { class: "seg side-seg", role: "radiogroup", "aria-label": "Which leads this version is for" },
      [["business", "Business leads", "what most leads receive"], ["agency", "Marketing agencies", "only when this campaign also reaches agencies"]].map(([id, label, sub]) =>
        h("label", { for: "edside" + id },
          (() => { const r = h("input", { type: "radio", name: "edside", id: "edside" + id, checked: side === id }); r.onchange = () => { side = id; draw(); }; return r; })(),
          label, h("small", { text: sub }))));
    const save = h("button", { class: "btn primary", type: "button" }, ico("check"), dirty ? "Save sequence" : "Saved");
    if (!dirty) save.disabled = true;
    saveBtn = save;
    save.onclick = guard(save, async () => {
      await api("PUT", `/api/clients/${c.id}/sequence`, { sequence: seq });
      dirty = false; syncSave();
      toast("Sequence saved. First messages now use the steps and on-variants exactly as shown.", "good");
      await load();
      if (onSaved) onSaved();
    });
    const addStep = (() => { const b = h("button", { class: "btn", type: "button" }, ico("plus"), "Add follow-up step"); b.disabled = seq[side].steps.length >= 6; b.onclick = () => { seq[side].steps.push({ waitDays: 3, variants: [{ text: "", on: true }] }); markDirtyRedraw(); }; return b; })();
    const steps = [];
    seq[side].steps.forEach((st, i) => {
      if (i > 0) {
        const n = h("input", { type: "number", min: "0.25", max: "30", step: "0.25", value: String(st.waitDays ?? 2), "aria-label": "Wait days before step " + (i + 1) });
        n.oninput = () => { st.waitDays = Math.max(0.25, Math.min(30, Number(n.value) || 2)); dirty = true; };
        n.style.width = "64px";
        steps.push(h("div", { class: "ed-wait", role: "separator" }, "Wait", n, "days"));
      }
      steps.push(stepCard(st, i));
    });
    box.replaceChildren(aiCard(), previewCard(), abCard(),
      h("div", { class: "sl-toolbar" }, sideSwitch, h("span", { class: "grow" }),
        dirtyHint = h("span", { class: "muted small", hidden: !dirty, text: "Unsaved changes" }), addStep, save),
      ...steps,
      h("p", { class: "hint", text: "Step 1 goes to every new approved lead (the extension sends it, at the campaign's safe pace). Every later step is a follow-up: it shows up, already written, on the Follow-ups page on its day - you send it by hand, or the AI does within 24 hours of a reply. Business and agency leads keep separate versions." }));
  };

  await load();
  return { el: box, reload: load };
}

/* ================================================================ FOLLOW-UPS (feature 7) */
async function followupsView(rootEl) {
  const M = MS(); const { h, ico, api, guard, toast, badge, fmt, ago, empty, copyText } = M;
  const box = h("div", { class: "stack" }); rootEl.append(box);
  let rows = [], sel = "", chaseOnly = false, lastDue = null, poll = null, lastBody = null;

  const load = async () => {
    const f = await api("GET", "/api/followups" + (sel ? "?clientId=" + sel : ""));
    rows = f.followups || [];
    lastBody = f;
    draw();
    const dueNow = rows.filter((r) => r.due).length;
    /* browser notifications: only when the count GROWS (a fresh batch became due) */
    if (typeof Notification !== "undefined" && Notification.permission === "granted" && lastDue != null && dueNow > lastDue) {
      const first = rows.filter((r) => r.due).slice(0, 3).map((r) => "@" + r.username).join(", ");
      try { new Notification("Follow-ups due: " + (dueNow - lastDue) + " new", { body: first + (rows.filter((r) => r.due).length > 3 ? " and more" : ""), tag: "ms-followups" }); } catch { /* the browser said no */ }
    }
    lastDue = dueNow;
  };

  const draw = () => {
    const due = rows.filter((r) => r.due && !r.aiTurn);          // your action list: oldest first (server order)
    const aiTalking = rows.filter((r) => r.due && r.aiTurn);    // they replied; the AI answers within 24h
    const upcoming = rows.filter((r) => !r.due);
    const overdue = due.filter((r) => r.overdue).length;

    const campSel = h("select", { class: "sl-select", "aria-label": "Filter by campaign" });
    campSel.replaceChildren(h("option", { value: "", text: "All campaigns" }), ...M.S.clients.map((cl) => h("option", { value: String(cl.id), text: cl.name, selected: String(cl.id) === sel ? true : null })));
    campSel.onchange = () => { sel = campSel.value; lastDue = null; load().catch(() => {}); };

    const chaseT = h("input", { type: "checkbox", id: "fuChase" });
    chaseT.checked = chaseOnly;
    chaseT.onchange = () => { chaseOnly = chaseT.checked; draw(); };
    const notifBtn = (() => {
      const b = h("button", { class: "btn sm ghost", type: "button" }, ico("bell"), "Browser notifications");
      b.onclick = async () => {
        if (typeof Notification === "undefined") { toast("This browser has no notification support.", "err"); return; }
        if (Notification.permission === "granted") { toast("Notifications are on. They fire while a Maison tab is open.", "good"); return; }
        const p = await Notification.requestPermission();
        toast(p === "granted" ? "Notifications on. They fire while a Maison tab is open." : "You said no, so no notifications.", p === "granted" ? "good" : "err");
      };
      return b;
    })();

    const shownDue = chaseOnly ? due.filter((r) => r.score > 90 || /replied/i.test(r.why)) : due;

    const rowEl = (r, actionable) => {
      const item = h("div", { class: "fu-item" + (r.overdue ? " overdue" : "") });
      const msg = h("p", { class: "fu-msg", text: r.message || "" });
      const actions = h("div", { class: "row" });
      const refresh = () => load().catch(() => {});
      const copy = h("button", { class: "btn sm", type: "button" }, ico("out"), "Copy");
      copy.onclick = () => copyText(r.message, "Message copied - paste it into their chat");
      actions.append(copy);
      if (actionable && !r.canInstant) {
        const open = h("a", { class: "btn sm ghost", href: "https://www.instagram.com/direct/new/?to=" + encodeURIComponent(r.username || ""), target: "_blank", rel: "noopener" }, ico("chat"), "Open chat");
        actions.append(open);
        const sent = h("button", { class: "btn sm good", type: "button", text: "Mark sent" });
        sent.onclick = guard(sent, async () => { await api("POST", `/api/followups/${r.id}/sent`, { step: r.step, variant: r.variant, text: r.message }); toast("Marked sent. The next follow-up is scheduled.", "good"); refresh(); });
        const skip = h("button", { class: "btn sm ghost", type: "button", text: "Skip" });
        skip.onclick = guard(skip, async () => { await api("POST", `/api/followups/${r.id}/skip`, { step: r.step }); toast("Skipped this one; the sequence continues.", "good"); refresh(); });
        actions.append(sent, skip);
      }
      item.append(
        h("div", { class: "fu-head" },
          h("b", { text: "@" + (r.username || "?") }), r.name ? h("span", { class: "muted small", text: r.name }) : null,
          r.score != null ? M.scorePill(r.score) : null,
          r.why ? h("span", { class: "muted small", text: r.why }) : null,
          h("span", { class: "grow" }),
          r.overdue ? badge("overdue", "bad", true) : null,
          h("span", { class: "muted small", text: "Follow-up " + r.step + " of " + r.steps + " · " + (r.campaign || "") }),
          h("span", { class: "muted small", text: r.lastOutAt ? "our last word " + ago(r.lastOutAt) : "" })),
        msg,
        h("div", { class: "fu-actions" }, actions));
      return item;
    };

    box.replaceChildren(
      h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h2", { text: "Follow-ups" }),
          badge(due.length + " due", due.length ? "warn" : "good", true),
          overdue ? badge(overdue + " overdue", "bad", true) : null,
          h("span", { class: "grow" }), notifBtn),
        h("p", { class: "small muted", text: "The daily list, oldest first, with the message already written. They stay here until you act. Copy it, open their chat, then press Mark sent (or Skip). Someone replied? The AI owns them for the next 24 hours; after that they come back to you." }),
        h("div", { class: "sl-toolbar" }, campSel,
          h("label", { class: "check inline", for: "fuChase" }, chaseT, " My chase list only (over 90, or replied then quiet)")),
        due.length ? h("div", { class: "stack sm" }, shownDue.map((r) => rowEl(r, true))) :
          empty("Nothing is due right now", "When a follow-up's day arrives it lands here, message written, until you act on it.")),
      aiTalking.length ? h("section", { class: "card" },
        h("div", { class: "card-head" }, h("h3", { text: "The AI is on these (" + aiTalking.length + ")" }), h("span", { class: "muted small", text: "they replied within 24h - InstantDM answers, not you" })),
        h("div", { class: "stack sm" }, aiTalking.map((r) => rowEl(r, false)))) : null,
      upcoming.length ? h("details", { class: "ws-sec" },
        h("summary", null, ico("clock"), "Coming up in the next 7 days (" + upcoming.length + ")"),
        h("div", { class: "stack sm" }, upcoming.map((r) => h("div", { class: "fu-item" },
          h("div", { class: "fu-head" }, h("b", { text: "@" + r.username }), h("span", { class: "muted small", text: r.why }),
            h("span", { class: "grow" }), h("span", { class: "muted small", text: "Follow-up " + r.step + " of " + r.steps + " · " + (r.campaign || "") + " · " + new Date(r.when).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) })))))) : null);
  };

  await load().catch(() => draw());
  poll = setInterval(() => { load().catch(() => {}); }, 60_000);   // keep the list and the notifications fresh
  return { unmount() { clearInterval(poll); } };
}

/* ================================================================ THE SENDER DRAWER: Sending tab + pairing (features 1 + 2 + 3) */
/* The "Copy pairing code" flow. A stored code cannot be shown again (only a one-way fingerprint
   is kept), so the button explains that, warns what a new code disconnects, and rotates on OK. */
function pairingPane(a, onDone) {
  const M = MS(); const { h, ico, api, guard, toast, badge, ago, copyText } = M;
  const out = h("div", { class: "stack" });
  const show = (code) => {
    out.replaceChildren(
      h("div", { class: "engine-strip" }, ico("key"), h("span", { class: "grow" }, h("b", { text: "Pairing code for " + a.label }), " open the Maison Setter extension, press Pair, paste this, done."), h("span", { class: "when", text: "now" })),
      h("div", { class: "pair-code" }, h("code", { text: code })),
      h("div", { class: "row" }, (() => { const b = h("button", { class: "btn primary", type: "button", text: "Copy pairing code" }); b.onclick = () => copyText(code, "Pairing code copied - paste it into the extension's Pair box"); return b; })(),
        h("button", { class: "btn ghost", type: "button", text: "New code again", onclick: () => rotate() })));
  };
  const rotate = () => {
    if (!confirm(`Make a new code for ${a.label}?\n\n` + (a.online ? "Its browser is connected RIGHT NOW: it stops being able to talk to the server until you re-pair it with the new code." : (a.lastSeenAt ? `Its browser last checked in ${ago(a.lastSeenAt)}: after this, that pairing stops working until you re-pair with the new code.` : "This sender has never paired, so nothing disconnects.")) + "\n\nYour leads, queued messages, warm-up and settings all stay.")) return;
    guard(null, async () => {
      const r = await api("POST", `/api/accounts/${a.id}/rotate`, {});
      show(r.pairingCode);
      toast("New pairing code made. The old one is dead.", "good");
      if (onDone) onDone();
    })()();
  };
  out.replaceChildren(
    h("div", { class: "engine-strip" }, ico("key"), h("span", { class: "grow" }, h("b", { text: "What this does: " }), "a pairing code connects one Maison Setter extension to exactly this sender. Use it after you update the extension, move browsers, or re-pair."), h("span", { class: "when", text: a.lastSeenAt ? "last seen " + ago(a.lastSeenAt) : "never paired" })),
    a.online ? badge("browser connected now", "good", true) : null,
    h("p", { class: "small muted", text: "The old code can't be shown again: the server keeps only a one-way fingerprint of it (that's the point of a secret). Making a NEW code disconnects the currently paired browser until you re-pair. Your leads, messages and settings are untouched." }),
    (() => { const b = h("button", { class: "btn primary", type: "button" }, ico("plus"), "New code"); b.onclick = rotate; return b; })());
  return out;
}

/* The Sending tab: one box for today's DMs, the warm-up switch, safety limits, the plain reasons,
   and daily/weekly progress with bars. Everything real, from /api/accounts/:id/detail. */
async function sendingPane(a, reloadAccounts) {
  const M = MS(); const { h, ico, api, guard, toast, badge, meter, fmt, ago } = M;
  const out = h("div", { class: "stack", id: "sending-pane" });
  out.replaceChildren(h("p", { class: "muted small", text: "Loading this sender's numbers..." }));
  let d;
  try { d = await api("GET", `/api/accounts/${a.id}/detail`); } catch (e) { out.replaceChildren(h("p", { class: "msg err", text: e.message })); return out; }
  const prog = d.progress || {}, why = d.why || [];

  /* --- the main box: How many DMs to send today --- */
  const capInput = h("input", { type: "number", min: "0", max: "40", step: "1", "aria-label": "How many DMs to send today" });
  capInput.value = d.settings && d.settings.dailyCampaignLimit != null ? d.settings.dailyCampaignLimit : 20;
  const warn = h("p", { class: "msg small", role: "status" });
  const rateRisk = () => {
    const want = Number(capInput.value) || 0, capToday = (d.account && d.account.capToday) || 0, capWanted = want;
    const reasons = [];
    if (want > capToday) {
      const w = d.warmup && d.warmup.program;
      reasons.push(`Today's safe cap is ${capToday}` + (w && !w.active ? ` (warm-up day ${w.day} of ${w.total}: this phase allows ${w.dmsAllowed})` : "") + `. Above it, extra DMs stay queued for another day.`);
    }
    const health = d.account && d.account.health;
    if (health && health.level === "caution") reasons.push("Health is caution: every cap is halved until the score recovers.");
    if (health && health.level === "risky") reasons.push("Health is risky: this account sends nothing right now, whatever the number says.");
    if (a.igAge === "new" && want > 10) reasons.push("This is a NEW Instagram account: over ~10 DMs a day is where bans start.");
    if (a.igAge === "young" && want > 25) reasons.push("This is a young account: over ~25 a day is risky.");
    warn.className = "msg small " + (reasons.length ? "err" : "good");
    warn.textContent = reasons.length ? reasons.join(" ") : want + " a day is inside the safety limits for this account.";
  };
  capInput.oninput = rateRisk; rateRisk();
  const saveCap = h("button", { class: "btn primary", type: "button", text: "Save today's number" });
  saveCap.onclick = guard(saveCap, async () => {
    await api("PATCH", `/api/accounts/${a.id}`, { dailyCapOverride: capInput.value === "" ? null : Number(capInput.value) });
    toast("Saved. Safety limits still apply on top of your number.", "good");
    if (reloadAccounts) await reloadAccounts();
  });

  /* --- the warm-up switch --- */
  const warmT = h("input", { type: "checkbox", id: "sw" + a.id });
  warmT.checked = !!(d.warmup && d.warmup.enabled);
  const warmRow = h("label", { class: "toggle-row", for: "sw" + a.id },
    h("span", { class: "toggle" }, warmT, h("span", { class: "track" })),
    h("span", { class: "tx" }, h("b", null, "Warm-up", h("span", { class: "rec", text: "Recommended" })),
      h("span", { text: d.warmup && d.warmup.program ? `Day ${d.warmup.program.day} of ${d.warmup.program.total} · ${d.warmup.program.phaseLabel}. Practice threads with your own pool, so Instagram sees a normal, active person.` : "Off: no practice threads, and the program no longer gates cold DMs. Keep it on unless this account is already aged and warmed." })));
  warmT.onchange = guard(null, async () => {
    await api("PUT", `/api/accounts/${a.id}/warmup`, { enabled: warmT.checked });
    toast(warmT.checked ? "Warm-up on. Practice threads resume with today's phase." : "Warm-up off. Practice threads stop; safety caps still apply.", "good");
    if (reloadAccounts) await reloadAccounts();
    const pane = await sendingPane(a, reloadAccounts);
    document.getElementById("sending-pane")?.replaceWith(pane);
  });

  /* --- progress: daily and weekly --- */
  const pbar = (v, max, label, cls) => h("div", { class: "ed-progress" },
    h("div", { class: "row between small" }, h("span", { text: label }), h("b", { class: "num", text: fmt(v) + " of " + fmt(Math.max(max, v)) })),
    meter(v, Math.max(max, v || 1), cls || ""));
  const stat = (label, v, sub) => h("div", { class: "sum" }, h("b", { class: "num", text: String(v) }), h("span", { text: sub || label }));

  out.replaceChildren(
    h("div", { class: "engine-strip" }, ico("bolt"), h("span", { class: "grow" }, h("b", { text: "What this does: " }), "set today's pace for this one sender, keep its warm-up on, and see exactly where its sending stands."), h("span", { class: "when", text: d.account && d.account.online ? "live" : d.account && d.account.lastSeenAt ? ago(d.account.lastSeenAt) : "never connected" })),
    h("div", { class: "sl-sec" },
      h("h3", { text: "How many DMs to send today" }),
      h("p", { class: "desc", text: "Your number rides on top of the safety limits: warm-up phase, health, the sending window and the 3-minute human gap always win." }),
      h("div", { class: "sl-inline-fields" }, (() => { const w = h("div", { class: "fld" }); w.append(capInput); w.append(h("span", { class: "unit", text: "DMs / day" })); return w; })()),
      warn, h("div", { class: "row" }, saveCap)),
    warmRow,
    h("div", { class: "sl-sec" },
      h("h3", { text: "Safety limits right now" }),
      h("div", { class: "sl-chips" },
        h("span", { class: "sl-chip" }, "Sent today ", h("b", { text: fmt(d.account && d.account.sentToday) + " / " + fmt(d.account && d.account.capToday) })),
        h("span", { class: "sl-chip" }, "Health ", h("b", { text: (d.account && d.account.health ? d.account.health.score : "-") + "/100" })),
        h("span", { class: "sl-chip" }, "Window ", h("b", { text: (d.settings && d.settings.window ? d.settings.window.start + ":00 - " + d.settings.window.end + ":00" : "-") })),
        h("span", { class: "sl-chip" }, "Queued ", h("b", { text: fmt(d.account && d.account.queued) })),
        h("span", { class: "sl-chip" }, "Never above ", h("b", { text: "40/day" }))),
      h("p", { class: "hint", style: "margin:0", text: "The hard limits (health gating, the 40/day ceiling, the human-like gaps, the sending window) can't be turned off from here, on purpose." })),
    h("div", { class: "sl-sec" },
      h("h3", { text: "Today" }),
      pbar(prog.today ? prog.today.dmSent : 0, prog.today ? prog.today.target : 0, "first messages sent today"),
      h("div", { class: "sum-grid" },
        stat("DMs sent", prog.today ? prog.today.dmSent : 0),
        stat("Replies", prog.today ? prog.today.replies : 0, "replied today"),
        h("div", { class: "sum" }, h("b", { class: "num", text: (prog.today ? prog.today.replyRate : 0) + "%" }), h("span", { text: "reply rate today" })),
        stat("Follow-ups done", prog.today ? prog.today.followupsDone : 0),
        stat("Calls booked", prog.today ? prog.today.callsBooked : 0),
        stat("Failures", prog.today ? prog.today.failures : 0, "failed today"))),
    h("div", { class: "sl-sec" },
      h("h3", { text: "This week" }),
      pbar(prog.week ? prog.week.dmSent + prog.week.followupsDone : 0, prog.week ? prog.week.target : 0, "DMs + follow-ups this week", "accent"),
      h("div", { class: "sum-grid" },
        stat("DMs sent", prog.week ? prog.week.dmSent : 0),
        stat("Replies", prog.week ? prog.week.replies : 0, "replied this week"),
        h("div", { class: "sum" }, h("b", { class: "num", text: (prog.week ? prog.week.replyRate : 0) + "%" }), h("span", { text: "reply rate week" })),
        stat("Follow-ups done", prog.week ? prog.week.followupsDone : 0),
        stat("Calls booked", prog.week ? prog.week.callsBooked : 0),
        stat("Failures", prog.week ? prog.week.failures : 0, "failed this week"))),
    why.length ? h("div", { class: "sl-sec" },
      h("h3", { text: "Why sending is paused or behind" }),
      h("div", { class: "stack sm" }, why.map((w) => h("div", { class: "alert warn", style: "padding:.5rem .7rem" }, h("span", { class: "grow small", text: w }))))) : h("p", { class: "hint", text: "Nothing is holding this sender back right now." }));
  return out;
}

/* ================================================================ register */
function reg() {
  const M = window.MS; if (!M || !M.VIEWS) return setTimeout(reg, 300);
  M.VIEWS["dm-followups"] = followupsView;      // the Follow-ups page itself (replaces v6.5's read-only list)
  M.editorPane = editorPane;                      // the campaign Editor tab (views9.js embeds it)
  M.followupsView = followupsView;
  M.sendingPane = sendingPane;                    // the sender drawer's Sending tab (views7.js embeds it)
  M.pairingPane = pairingPane;                    // the sender drawer's pairing card
  M.VARIABLES = VARIABLES; M.varMenu = varMenu; M.insertAtCaret = insertAtCaret;
}
reg();
})();
