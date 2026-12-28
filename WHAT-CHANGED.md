# Maison One server 6.7.1 — the inbound connect flow fixed and every InstantDM connection restored

**Why this hotfix exists:** v6.7.0 shipped the inbound wizard's Connect step without the two fields the InstantDM engine REQUIRES (`platformApiKey` and `instagramAccountId`), so "Create the InstantDM account" always failed with HTTP 400. There were no boxes anywhere to type them, the old InstantDM Campaigns page (businesses + copier + Stop everything) had been hidden and its bookmark redirected away, "Send me a test" chatted to the FIRST business on the list instead of this campaign's, and none of it had ever been verified against real PostgreSQL databases. v6.7.1 fixes all of it.

**RULES kept, all of them:**
- `inbound/**` (the InstantDM engine) is **byte-for-byte untouched** — verified by `diff -rq` against both v6.6.0 and v6.7.0: zero differences.
- The two-database rule is unchanged: Maison on `DATABASE_URL`, InstantDM on `INBOUND_DATABASE_URL`.
- The Chrome extension is unchanged (v7.3.0).
- No existing API route changed shape; every change is additive. Your campaigns, leads, senders, pairings, saved keys and both databases are untouched.
- The three campaign types and everything v6.6/v6.7 shipped stay (all 56 `scripts/test-v66.js` checks and all 34 `scripts/smoke-v67.js` checks still pass).

## 1. THE CONNECT STEP ASKS FOR THE CONNECTION FIELDS (public/views14.js)
- The wizard's Connect step and the campaign Settings tab now render the SAME card (`dmConnectCard`), which can:
  - **Create a new InstantDM account for this campaign** with real boxes for **InstantDM API key** (password box + a Show button) and **Instagram account ID**, plus the four AI fields the engine refuses to create without (what the business does, what you book people in for, who is a great fit, tone). Every box says where to find the value (the v6.6.0 hints, kept word-for-word). Create now sends `platformApiKey` + `instagramAccountId` — the 400 is gone.
  - **Link a business you already have**: pick it from the list of InstantDM businesses. Duplicates are refused in plain words ("…already belongs to the campaign X — one InstantDM business carries one campaign's brain"), and linking the same business twice to the same campaign is a friendly no-op.
  - **Plain-words errors under the wrong box**: empty required boxes get their own red line under them before anything is sent; if the engine still refuses, its field names are matched back to the box they belong to.
  - **Webhook + calendar links with Copy buttons** (from the engine's own response / `GET /clients/:id/settings`), and a **Show the webhook secret** reveal — the secret is the token InstantDM generated at the end of each link; you never type it anywhere, you paste the links whole.
  - **"Send me a test" uses THIS campaign's business** — the card names the account it is testing, and the id it posts to is the linked one, never "the first on the list".
  - **Sync now** copies this campaign's settings into the linked business through the copier, right on the card. A hand-linked row can be unlinked ("Stop using this business") without touching the InstantDM business itself.

## 2. THE SAME FIELDS ON THE CAMPAIGN SETTINGS TAB (public/views9.js)
- Inbound and Outbound + Inbound campaigns get **"The InstantDM connection"** section on Settings: linked account(s) with status, the webhook + calendar links with Copy, the secret reveal, the scoped test, create-or-link, and Sync. A **blank key box never wipes a saved key** — only filled boxes are sent to the engine (the same rule the v6.6.0 business form had).

## 3. A CAMPAIGN CAN LINK A BUSINESS WITHOUT SENDERS (src/api.js + src/inboundsync.js)
- New: `POST /api/inbound/campaigns/:id/link` (body `{ businessId }`) and `POST /api/inbound/campaigns/:id/unlink`. The link is a row in the SAME `inbound_campaign_map` table the copier already drives, so copier, wizard, campaign pages and report all see one source of truth. The engine is asked to prove the business exists before the link is written; a business owned by another campaign is refused with its owner's name.
- `businessesFor()` now adds hand links on top of sender links, so **the copier copies into a hand-linked business even when the campaign has no senders yet** (an inbound campaign often has none). The conflict guard treats a fresh hand link as a claim ("pending"), and stale rows (`maison_deleted`, `removed`) never come back.
- The copier report now says HOW each business is linked (`source: "hand" | "sender"`).

## 4. THE OLD INSTANTDM CAMPAIGNS PAGE IS BACK, IDENTICAL TO v6.6.0
- The menu entry is restored (InstantDM ▸ **Campaigns (businesses)**) and the `#/dm-campaigns` bookmark loads the real page again (the redirect to the Maison campaigns list is gone). The page itself was never deleted from the code — it is byte-identical to v6.6.0's: **All campaigns at a glance** with **Stop everything** / **Resume everything**, **the copier** with **Sync all now**, per-campaign **Sync** and **Copy over InstantDM's version**, and the **business add/edit form** with every field: name, timezone, tone, offer, ideal customer, summary, booking link, **InstantDM API key (password box, blank never overwrites)**, **Instagram account ID**, facts, not-a-fit list, qualification questions, forbidden claims — plus the **webhook and calendar links with Copy**.
- v6.6.0 (and the engine's own API) never had a "delete business" button or route — pausing/stop is how a business stands down. Nothing was invented beyond v6.6.0's behaviour here.

## 5. THE OUTBOUND + INBOUND WIZARD HAS ITS CONNECT STEP
- The Both-type create flow now walks: Shared → **Connect** → Who to reach → Messages → Senders → Warm-up → How to talk → What to find out → Answers → Booking and handover → Review — so the AI side gets its InstantDM account during setup, same as the Inbound wizard.
- The wizard's **Test chat** step resolves THIS campaign's business from the copier report (sender links and hand links both count) and says which account answers; with nothing linked it refuses in plain words instead of chatting to the last-opened business.

## 6. THE BULK-CONNECT SHEET FINALLY HAS A SCREEN (public/views6.js)
- The `POST /api/accounts/bulk-connect` endpoint existed since v6.1 but no screen ever called it. Senders ▸ **Add & tools** now has **"Link senders to InstantDM businesses"**: paste rows of `sender name, InstantDM key, Instagram account ID`; the key decides the business (matched read-only, never stored), missing senders can be created onto a chosen campaign, every row reports created+linked / linked / failed in plain words, and fresh links drop the engine's 60-second link caches immediately.

## 7. PROOF — RUN ON TWO REAL POSTGRESQL DATABASES
- The full before/after list (every InstantDM connection, field, button, page and link across v6.6.0 / v6.7.0 / v6.7.1) is in `BEFORE-AFTER-CHECKLIST.txt`.
- `scripts/test-v65.js` (the existing two-database harness) passes: copier copies, same business updated (no dupes), keys/secrets/IG id untouched, blanks never overwrite, hand-edit reported, force copies over, conflict + unmatched never guessed, outbound+inbound bridges with the outreach note, outbound-only parks the thread, inbound never bridges, who-started right for all kinds, follow-ups filter, database-down recovery, once-only auto-reply flip.
- New `scripts/test-v671.js` runs the whole connect flow the wizard performs — create with key+IG id (200 + webhook/calendar URLs), link, sync, reload, edit, blank-never-wipes, unlink/relink, duplicate refused with the owner's name, wrong-business create refused with the field named, webhook secret unchanged through it all, and the scoped test-chat routing — for **every campaign type that uses inbound (inbound, outbound_inbound)**, plus Maison's database holding none of the vendored tables and vice versa.
- `scripts/smoke-v67.js` (34 checks) and `scripts/test-v66.js` (56 checks) still pass on the new build.

# Maison One server 6.7.0 — the campaign type system, honest buttons, and one page per thing

**RULES kept, all of them:**
- `inbound/**` (the InstantDM engine) is **byte-for-byte untouched** — same API, same webhooks, same secrets, same send format. Nothing in this update patches that folder.
- The two-database rule is unchanged: Maison on `DATABASE_URL`, InstantDM on `INBOUND_DATABASE_URL`. If the inbound database is down, Maison keeps running (every inbound pane shows an honest "switched off" card with how to fix it).
- The Chrome extension is unchanged (v7.3.0). Everything below is server + dashboard code.
- No existing API route changed shape; every change is additive (new routes, new columns, new reads). Existing campaigns, leads, senders, pairings and both databases keep working as they are.

## 1. THE CAMPAIGN TYPE IS REAL NOW (the big one)
Every campaign has a **saved type** — `clients.campaign_type`: `outbound` (we message first), `inbound` (they message us first), `outbound_inbound` (both). No more guessing from two hidden switches.
- **Your existing campaigns are converted automatically on first boot**, using exactly the rule the dashboard showed before: client-workspace = Inbound, auto-reply on = Outbound + Inbound, otherwise Outbound. Nothing else about the campaign changes. The two legacy switches (mode, auto_reply) stay in sync with the type on every save, so every existing engine gate keeps working.
- **Three different create flows** (public/views14.js): each type gets its own wizard in a drawer, one step at a time, plain-words fields, Back works, nothing is lost if you stop halfway (the draft is saved as a paused campaign).
  - **Outbound (6 steps):** Offer → Who to reach → Messages → Senders → Warm-up → Review and start.
  - **Inbound (7 steps):** Business → Connect → How to talk → What to find out → Answers → Booking and handover → Test chat. The Connect step creates the InstantDM account and shows the webhook links with a "Send me a test" check; the Test chat step lets you pretend to be a customer before switching it on.
  - **Both (10 steps):** one shared card (name, offer, prices, booking link, shared facts), then the **People we messaged** steps, then the **People who messaged us** steps, then review. Two clearly separated sides, shared once, separate everything else.
- **Three different campaign pages:** the tabs belong to the type.
  - Outbound: Overview · Leads · Editor · Follow-ups · Senders · Results · Settings.
  - Inbound: Overview · Conversations · How to reply · Booking · Results · Settings — **never** Editor, Flow, follower limits, lead brief, lead import, approval, warm-up, sender daily limits or sending hours.
  - Both: the two sides as two labelled groups in one tab bar (People we messaged / People who messaged us), then Results and Settings.
- **Inbound campaigns have their own settings surfaces:** How to reply (tone, questions to work through, never-say, example replies, auto vs approve-each, comment rules + reply delay), Booking (the only allowed link, who gets turned away, quiet/away hours, handover rules), Results (enquiries, replies, reply rate, qualified, booked, handed to me). They read and write through the same `/inbound/api` proxy the InstantDM pages use — the engine's own database, kept separate.
- **Changing type warns first, deletes never:** the Change type card (campaign Settings tab) says exactly what gets hidden; switching hides, never deletes. Verified round-trip: outbound_inbound → inbound → back, all settings intact.
- **The AI always knows who started the chat** (unchanged v6.5 bridge behaviour, now type-driven): Outbound-only threads are parked under InstantDM's human-takeover state (a human replies from Instagram); Both-type threads hand to the vendored AI with the outreach marker; Inbound campaigns never queue cold outreach at all (engine gate: mode client).
- **Lead stages, inbound side:** New, Qualifying, Hot, Booked, Needs me (+ Closed so finished leads stay visible) — the board and labels read that way everywhere (views12).
- **The old hidden auto-reply switch is gone** from the edit drawer. In its place: a visible "Who answers when someone replies" control that says what it changes (the type) and warns before flipping it. Inbound campaigns get a note instead.

## 2. EVERY DEAD BUTTON NOW HAS A REAL ENDPOINT (src/api.js)
All of these existed only in the demo mock and toasted "Not found" on a real deployment. Each now runs the same primitives the working buttons use:
- **Senders: Pause everything** (`POST /api/accounts/pause-all`) — pauses every sender AND every active campaign (the kill switch), tells you exactly how to resume both.
- **Senders: bulk pause / resume / quarantine** (`POST /api/accounts/bulk-action`).
- **Senders: Recall queued DMs** (`POST /api/accounts/recall-queued`) — pulls not-yet-sent messages for the selected senders out of the queue, instantly, with an activity log entry.
- **A/B "Promote winner"** (`POST /api/deliverability/ab/promote`) — the winning opener becomes the only opener: template, pool and the Editor's step 1 all take the exact text that won.
- **Workspace: Save webhook** (`GET/PUT /api/webhooks`) — the URL and the event list persist for real, and a small forwarder posts the five bus events to it (3 tries, then gives up quietly). Plus **Send me a test** (`POST /api/webhooks/test`) that fires a real `webhook.test` event so you can see it arrive.
- **Inbox Engine tab** (`GET /api/inbound/engine`) — a real 24-hour digest (messages read, replied to, handed to a human) instead of the copilot fallback.
- **Reply quality** (`GET /api/reply-quality`) — real numbers from every AI-drafted first message and follow-up the guard shipped, with reasons and samples.
- **Inbox draft Approve & send / Discard** (`POST /api/tasks/:id/approve|discard`) and **`GET /api/replies`** — the human-handoff queue the Inbox, Handoffs and Intents read, instead of their permanent empty states.
- **Analytics Overview** (`GET /api/analytics/insta`) and **campaign Results** (`GET /api/campaigns/:id/analytics`) — real started/sent/replies/positive/handoffs/value plus per-day series.

## 3. EMAIL-TOOL LEFTOVERS REMOVED
- The "Open rate" and "Click rate — Disabled" cards on the campaign Results tab: gone, replaced by real DM metrics (Replies, Reply rate, Positive replies, Booked calls).
- "Deliverability checklist" renamed **Sending readiness**; "Deliverability tests" renamed **Account health checks**; the warm-up chart's spam wording now says what actually happens (practice DMs rescued from Instagram's hidden requests folder); the account page no longer describes itself as "a deliverability platform per inbox".
- Sender identity, field by field: **Sender name** is real (it fills `{my_name}`/`{sender_name}`, falling back to the account name) with a one-line explanation; **Signature** and **Human-takeover alert email** were dead (nothing ever read them — alerts go to webhook/Telegram) and are removed from the drawer (stored values kept in the database, only hidden); the two separate link-domain settings are merged into the campaign's **Allowed booking website**, and the strip-every-other-link check that already existed keeps running unchanged.
- The v4.2.0 "New in this build" box: gone.
- Grammar: a shared pluralizer, so nothing reads "1 senders" / "1 of 1 campaigns" / "1 messages read" anywhere.

## 4. ONE PAGE PER THING
- **One Inbox** with two clearly separated sides: "People we messaged" (threads, outbox, drafts, handoffs, saved views, Engine) and "People who messaged us" (the InstantDM inbox). Old bookmark `#/dm-inbox` opens the new side.
- **One Campaigns page**: all types in one list with type badges and a type filter. The old InstantDM "Campaigns" page (businesses + copier) lives on as the inbound campaign's own settings surfaces + the copier card on the Senders/tools side; the old bookmark redirects to Campaigns.
- **One Analytics**: Overview · **Inbound** (the old dm-analytics) · Reports · Reply quality · Intents.
- **One Follow-ups list**: top-level page (the daily action list). The campaign page's Follow-ups tab embeds the same list.
- **Flow merged into Editor**: the old Flow tab is gone; its A/B results and Promote winner button live at the bottom of the Editor tab. One door into the scripts.
- **Daily limits and sending hours: one place** — the campaign's Settings tab (per campaign), the sender drawer's Sending tab (per-account override, same field as before), and the global Settings' defaults (unchanged). The duplicate "Daily campaign limit" on the sender drawer's Settings tab is gone (it pointed at the same column the Sending tab edits).
- **Senders page keeps**: Accounts · Senders live · Sender test · Add & tools — every InstantDM page that had no top-level twin stays under the InstantDM group (Pipeline, Comments, AI Studio, Ask AI, Settings, Safety Log, Health).

## 5. HONEST STATES
- A sender that never connected says **Not connected** with **no health score** (the old code showed a green 100/100 off zero evidence — the engine's own scoring is unchanged, only the display).
- Campaign type shown and set where you'd expect: the edit drawer's header, the campaign page header, the campaigns list, the copier report.
- The wizard's cancelled drafts are kept as paused campaigns (never thrown away), and the review step reads the campaign fresh from the server.

## Tests (all green here)
`scripts/smoke-v67.js` (34 checks: boot, sign-in, three typed creates, type change keeping settings, bulk add senders, never-connected display, pause-all/bulk/resume/recall, webhook save + read + bad-URL refusal, /api/replies shape, /api/inbound/engine, /api/reply-quality, /api/analytics/insta, /api/campaigns/:id/analytics + 404, promote's clean 400 without data, checklist, stops, draft discard idempotence, sequence round-trip) and `scripts/test-v66.js` (all 56 checks still pass on the new build — the v6.6 features are untouched). Browser-tested through real Chromium: every wizard step of all three types (screenshots in `download/screens/`), every campaign tab of every type, type-change round-trip, merged Inbox sides, Analytics tabs, senders bulk buttons, webhook save + live test event, the whole page sweep with zero console errors.

## Not tested (cannot be, without your accounts and a real PostgreSQL in the sandbox)
Real Instagram sends, the live Chrome extension loop, and the live InstantDM host (its database needs PostgreSQL, which this sandbox does not have — every inbound pane was tested in its honest "switched off" state; the code paths behind it are the same proxy calls the working InstantDM pages already use). The two-database separation test (`scripts/test-v65.js` part two) needs both PostgreSQL databases and could not run here either.
