/* v6.6 UI test: boots the server, seeds a campaign with a real sequence + senders + due
   follow-ups, then drives a real Chromium through every new surface in BOTH themes:
   the campaign Editor tab, the Follow-ups page, the senders drawer (Sending + Pairing),
   the Home follow-ups card, and the left-menu badge. Screenshots land in /tmp for review. */
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

const serverRoot = __dirname + "/..";
process.env.ADMIN_PASSWORD = "uitest66";
process.env.DB_PATH = path.join(os.tmpdir(), "maison-v66-ui-" + Date.now() + ".db");

const { createApp } = require(path.join(serverRoot, "src", "server"));

async function main() {
  const app = createApp();
  const port = await app.listen(0);
  const base = "http://127.0.0.1:" + port;
  console.log("server on", base);
  const db = app.ctx.db;

  const login = await fetch(base + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "uitest66" }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const api = async (method, p, body) => (await fetch(base + p, { method, headers: { "content-type": "application/json", cookie }, body: body ? JSON.stringify(body) : undefined })).json();

  /* seed: one campaign with a real saved sequence, one sender, one approved lead with a due follow-up */
  const c = await api("POST", "/api/clients", { name: "Gym Peptides", offer: "Wholesale peptides for gyms, coaches and boxing clubs. No minimums.", target: "gym owners, coaches, boxing clubs, USA", tone: "chill, direct, short" });
  const cid = c.id;
  await api("PUT", `/api/clients/${cid}/sequence`, { sequence: {
    business: { steps: [
      { waitDays: 0, variants: [
        { text: "Hey {first_name | there}! Do your members ask you about peptides to safely boost performance? We supply gyms, coaches and boxing clubs wholesale. Can I send a sample display box, where should it go?", on: true },
        { text: "Yo {first_name | there}, quick one: ever had members ask about peptides for performance? We wholesale to gyms with no minimums. Worth a 5 min chat?", on: true },
        { text: "OFF variant C for the visual test", on: false }] },
      { waitDays: 3, variants: [{ text: "Just bumping this in case it got buried {first_name | there}. The sample box offer still stands!", on: true }] },
      { waitDays: 7, variants: [{ text: "Last one from me {first_name | there}. If the timing is wrong, no worries at all.", on: true }] }
    ] },
    agency: { steps: [
      { waitDays: 0, variants: [{ text: "Hey {first_name | there}! Swapping notes on client gen for agencies, open to it?", on: true }] },
      { waitDays: 4, variants: [{ text: "Still open to swapping notes {first_name | there}?", on: true }] }
    ] }
  } });
  await api("POST", "/api/accounts", { label: "Evan Michaud", igUsername: "evan.sends", clientId: cid, igAge: "young" });
  await api("POST", "/api/leads/import", { clientId: cid, records: [
    { username: "irongym.dallas", fullName: "Iron Gym LLC", bio: "Dallas boxing gym since 2012 | 3 locations", followers: 4200, externalUrl: "irongym.com", email: "hi@irongym.com", recentPosts: [{ caption: "New heavy bags just arrived", ts: Date.now() / 1000 }] },
    { username: "coach.tam", fullName: "Coach Tam", bio: "boxing coach | ex pro", followers: 900, externalUrl: "coachtam.com", email: "t@coachtam.com", recentPosts: [{ caption: "Fight camp week 4", ts: Date.now() / 1000 }] }
  ] });
  await new Promise((r) => setTimeout(r, 600));
  const leads = (await api("GET", `/api/leads?clientId=${cid}&review=pending&limit=10`)).leads;
  for (const l of leads) await api("POST", `/api/leads/${l.id}/approve`, { clientId: cid });
  /* make follow-up #1 due now for the first lead (like afterSent would after the first message) */
  const first = db.get("SELECT * FROM leads WHERE username = 'irongym.dallas'");
  db.run("UPDATE leads SET stage='contacted', follow_step=0, next_follow_at=?, sender_account_id=(SELECT id FROM accounts LIMIT 1), opener_edited=1, opener='Hey there! Do your members ask you about peptides to safely boost performance? We supply gyms wholesale. Can I send a sample display box?' WHERE id=?", Date.now() - 2 * 86400 * 1000, first.id);
  /* mark the dm task as sent so the Editor's per-variant stats have something real to show */
  db.run("UPDATE tasks SET status='done', result_code='sent', done_at=?, account_id=(SELECT id FROM accounts LIMIT 1) WHERE lead_id=? AND type='dm'", Date.now() - 2 * 86400 * 1000, first.id);
  db.run("INSERT INTO messages(lead_id, direction, text, ts) VALUES(?, 'out', 'Hey there! Do your members ask you about peptides to safely boost performance? We supply gyms wholesale. Can I send a sample display box?', ?)", first.id, Math.floor(Date.now() / 1000) - 172800);

  const py = spawn("python3", ["-c", `
import asyncio, json
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        results = {}
        for theme in ("dark", "light"):
            pg = await b.new_page(viewport={"width": 1440, "height": 940})
            errors = []
            pg.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            pg.on("console", lambda m: errors.append("console.error: " + m.text + " @" + str(m.location)) if m.type == "error" else None)
            await pg.goto("${base}")
            await pg.fill("#pw", "uitest66")
            await pg.click("#loginForm button[type=submit]")
            await pg.wait_for_selector("#app:not([hidden])", timeout=9000)
            await pg.evaluate("(t) => { document.documentElement.dataset.theme = t; try { localStorage.setItem('me_prefs', JSON.stringify({theme: t, size: 'm'})); } catch (e) {} }", theme)
            await pg.wait_for_timeout(900)
            r = {}
            r["nav"] = await pg.eval_on_selector_all("#nav a span", "els => els.map(e => e.textContent.trim())")
            # Home: the follow-ups card
            await pg.goto("${base}/#/overview"); await pg.wait_for_timeout(1300)
            r["fuCard"] = await pg.locator("#fuCard").count()
            r["fuDueText"] = (await pg.locator("#fuCard .num").first.text_content() if r["fuCard"] else "")
            await pg.screenshot(path="/tmp/v66-home-" + theme + ".png", full_page=False)
            # Campaign Editor tab
            await pg.goto("${base}/#/campaigns?c=${cid}&t=editor"); await pg.wait_for_timeout(1600)
            r["tabs"] = await pg.eval_on_selector_all(".page-tab span", "els => els.map(e => e.textContent.trim())")
            r["steps"] = await pg.locator(".ed-step").count()
            r["variants"] = await pg.locator(".ed-variant").count()
            r["offVariant"] = await pg.locator(".ed-variant.off").count()
            r["waitBlocks"] = await pg.locator(".ed-wait").count()
            r["stats"] = await pg.eval_on_selector_all(".ed-stats", "els => els.map(e => e.textContent.trim())")
            r["varMenuBtns"] = await pg.locator(".ed-var-head button:has-text('variable')").count()
            # the variable menu itself
            await pg.locator(".ed-var-head button:has-text('+ variable')").first.click()
            await pg.wait_for_timeout(300)
            r["varMenuItems"] = await pg.locator(".var-menu .vm-item").count()
            r["varMenuFirst"] = (await pg.locator(".var-menu .vm-item code").first.text_content() or "").strip()
            await pg.keyboard.press("Escape")
            await pg.locator(".var-menu").first.evaluate("el => el.remove()") if await pg.locator(".var-menu").count() else None
            await pg.screenshot(path="/tmp/v66-editor-" + theme + ".png")
            # the AI card and the research card are present
            r["aiCard"] = await pg.locator("button:has-text('Build the whole sequence with AI')").count()
            r["researchCard"] = await pg.locator("button:has-text('Preview on a real lead')").count()
            # preview fires and shows the research
            await pg.locator("button:has-text('Preview on a real lead')").click()
            await pg.wait_for_timeout(900)
            r["researchBio"] = (await pg.locator(".ed-research dd").first.text_content() or "").strip()[:60]
            # business/agency switch
            await pg.click("label[for='edsideagency']"); await pg.wait_for_timeout(500)
            r["agencySteps"] = await pg.locator(".ed-step").count()
            r["agencyBadge"] = await pg.locator(".ed-step .badge:has-text('agencies only')").count()
            await pg.screenshot(path="/tmp/v66-editor-agency-" + theme + ".png")
            # Follow-ups page
            await pg.goto("${base}/#/dm-followups"); await pg.wait_for_timeout(1500)
            r["fuRows"] = await pg.locator(".fu-item").count()
            r["fuMsg"] = (await pg.locator(".fu-msg").first.text_content() or "").strip()[:80]
            r["fuButtons"] = await pg.eval_on_selector_all(".fu-actions button, .fu-actions a", "els => els.map(e => e.textContent.trim())")
            r["notifBtn"] = await pg.locator("button:has-text('Browser notifications')").count()
            r["fuOverdue"] = await pg.locator(".fu-item.overdue").count()
            await pg.screenshot(path="/tmp/v66-followups-" + theme + ".png")
            # Senders drawer: Sending tab + Pairing
            await pg.goto("${base}/#/senders"); await pg.wait_for_timeout(1400)
            await pg.locator(".itable tbody tr").first.click()
            await pg.wait_for_timeout(1400)
            r["drawerTabs"] = await pg.eval_on_selector_all(".drawer-tabs button", "els => els.map(e => e.textContent.trim())")
            r["dmBox"] = await pg.locator("#drawer input[type=number]").count()
            r["warmToggle"] = await pg.locator("#drawer .toggle-row:has-text('Warm-up')").count()
            r["progressBars"] = await pg.locator("#drawer .bar").count()
            r["whyList"] = await pg.locator("#drawer .alert.warn").count()
            await pg.screenshot(path="/tmp/v66-sending-" + theme + ".png")
            await pg.locator(".drawer-tabs button:has-text('Pairing')").click()
            await pg.wait_for_timeout(700)
            r["pairExplain"] = await pg.locator("#drawer button:has-text('New code')").count()
            r["pairNotice"] = (await pg.locator("#drawer .engine-strip").last.text_content() or "").strip()[:60]
            await pg.screenshot(path="/tmp/v66-pairing-" + theme + ".png")
            await pg.keyboard.press("Escape")
            # campaign settings drawer no longer holds message boxes
            await pg.goto("${base}/#/campaigns?c=${cid}&t=settings"); await pg.wait_for_timeout(1300)
            await pg.locator("button:has-text('Edit campaign settings')").first.click()
            await pg.wait_for_timeout(800)
            r["settingsNoMessages"] = await pg.locator("#drawer textarea#cOp").count() + await pg.locator("#drawer textarea#cAg").count()
            r["settingsEditorLink"] = await pg.locator("#drawer a:has-text('Open the Editor')").count()
            await pg.keyboard.press("Escape")
            r["errors"] = [e for e in errors if "favicon" not in e][:6]
            results[theme] = r
            await pg.close()
        await b.close()
        print("__UIJSON__" + json.dumps(results))

asyncio.run(main())
`], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  py.stdout.on("data", (d) => { out += d.toString(); });
  await new Promise((r) => py.on("close", r));
  const marker = out.indexOf("__UIJSON__");
  if (marker < 0) { console.error("no UI output. raw:", out.slice(0, 2000)); process.exit(1); }
  const results = JSON.parse(out.slice(marker + 10));

  const checks = [];
  const ok = (name, cond, extra) => checks.push([name, cond ? "PASS" : "FAIL " + (extra || "")]);
  for (const theme of ["dark", "light"]) {
    const r = results[theme];
    const t = (name) => theme + " · " + name;
    ok(t("campaign tabs include Editor"), (r.tabs || []).includes("Editor"), JSON.stringify(r.tabs));
    ok(t("Editor renders 3 steps (business)"), r.steps === 3, r.steps);
    ok(t("Editor renders all variants incl. an off one"), r.variants === 5 && r.offVariant === 1, r.variants + "/" + r.offVariant);
    ok(t("two Wait X days blocks"), r.waitBlocks === 2, r.waitBlocks);
    ok(t("per-variant stats shown"), r.stats.length === 5 && r.stats.some((s) => /sent/.test(s) && !/no sends/.test(s)), JSON.stringify(r.stats));
    ok(t("variable menu on every variant"), r.varMenuBtns >= 3, r.varMenuBtns);
    ok(t("variable menu lists 14 variables"), r.varMenuItems === 14, r.varMenuItems);
    ok(t("variable menu shows the fallback syntax"), (r.varMenuFirst || "").includes("|"), r.varMenuFirst);
    ok(t("AI writer card present"), r.aiCard === 1, r.aiCard);
    ok(t("Lead research preview card present"), r.researchCard === 1, r.researchCard);
    ok(t("research shows the real bio"), /Dallas/.test(r.researchBio || ""), r.researchBio);
    ok(t("agency switch shows the agency version"), r.agencySteps === 2, r.agencySteps);
    ok(t("follow-ups page lists the due row"), r.fuRows >= 1, r.fuRows);
    ok(t("follow-up message written and filled"), !!r.fuMsg && !r.fuMsg.includes("{first_name") && r.fuMsg.length > 30, r.fuMsg);
    ok(t("Copy / Open chat / Mark sent / Skip present"), ["Copy", "Open chat", "Mark sent", "Skip"].every((b) => (r.fuButtons || []).some((x) => x.includes(b))), JSON.stringify(r.fuButtons));
    ok(t("overdue flag shows"), r.fuOverdue === 1, r.fuOverdue);
    ok(t("browser notifications button"), r.notifBtn === 1, r.notifBtn);
    ok(t("sender drawer tabs: Sending first"), (r.drawerTabs || [])[0] === "Sending" && (r.drawerTabs || []).includes("Pairing"), JSON.stringify(r.drawerTabs));
    ok(t("the DMs-today box"), r.dmBox >= 1, r.dmBox);
    ok(t("warm-up toggle"), r.warmToggle === 1, r.warmToggle);
    ok(t("progress bars present"), r.progressBars >= 2, r.progressBars);
    ok(t("plain reasons present"), r.whyList >= 1, r.whyList);
    ok(t("pairing: New code + explanation"), r.pairExplain === 1 && /fingerprint|pairing|one/i.test(r.pairNotice || ""), r.pairNotice);
    ok(t("campaign settings: message boxes gone"), r.settingsNoMessages === 0, r.settingsNoMessages);
    ok(t("campaign settings: link to the Editor"), r.settingsEditorLink >= 1, r.settingsEditorLink);
    ok(t("no page errors"), !(r.errors || []).length, JSON.stringify(r.errors || []));
  }
  const dark = results.dark;
  ok("Home: the follow-ups card", dark.fuCard === 1, dark.fuCard);
  ok("Home: due count reads 1+", (dark.fuDueText || "").trim() === "1", dark.fuDueText);
  ok("left menu badge on Follow-ups", (dark.nav || []).includes("Follow-ups"), "");
  console.log("");
  let fails = 0;
  for (const [name, verdict] of checks) { console.log((String(verdict).startsWith("FAIL") ? "  ✗ " : "ok  ") + name + ": " + verdict); if (String(verdict).startsWith("FAIL")) fails++; }
  console.log(fails ? "\\n" + fails + " UI FAILURES (screenshots in /tmp/v66-*.png)" : "\\nALL v6.6 UI CHECKS PASS in dark and light (" + checks.length + ")");
  await app.close();
  process.exit(fails ? 1 : 0);
}

main().catch(async (e) => { console.error("crashed:", e); process.exit(1); });
