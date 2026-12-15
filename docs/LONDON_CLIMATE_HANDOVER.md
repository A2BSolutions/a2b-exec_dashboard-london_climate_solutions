# London Climate Solutions — Exec Dashboard Client Brief & Kickoff

**Goal:** build the A2B executive performance report for **London Climate
Solutions** ("LCS"; contact: Qerim Rrapushi, second recipient Georgia; Slack
`#qerim-london-climate-solutions`). LCS's CRM is **GoHighLevel only** — no
ServiceM8 — so this is a GHL-only build, same shape as VARCI's.

**Read together, in this order:**
1. `docs/GHL_EXEC_DASHBOARD_HANDOVER.md` — the HOW: GHL-only architecture,
   API facts, discovery questions, build order, pitfalls. Not repeated here.
2. **This file** — the LCS WHAT: verified facts, naming, discovery state,
   and the hazards specific to a days-old account.
3. `docs/CEO_REPORT_HANDOVER.md` — the report brain. Read before changing
   any logic.

**Clone from:** `A2BSolutions/jcps-servicem8-dashboard`, branch
`claude/servicem8-dashboard-integration-0b2z12`, into
**`A2BSolutions/a2b-exec_dashboard-london_climate_solutions`** (Alex creates).

---

## 1. Verified client facts (Slack: #qerim-london-climate-solutions, #home-improvement-team, #sod-eod)

| Fact | Value |
|---|---|
| Company | London Climate Solutions — air conditioning / whole-home cooling installs (units also heat; heating-led angle in review Dec 2026) |
| Contact | Qerim Rrapushi; Georgia also gets lead notifications. Slack `#qerim-london-climate-solutions` |
| Market | Affluent SW London: Fulham, Putney, Earlsfield, Southfields, Richmond, Twickenham, Teddington → **£ GBP**, en-GB, Europe/London |
| Ticket size | **£10k–£15k+ average** (multi-room / whole-home installs; single-room £2k jobs are explicitly NOT the target) |
| Offers (all live) | **O1** Multi-room air conditioning (free survey + written fixed price in 2 days) · **O2** Period home cooling (concealed pipework) · **O3** Winter booking, spring slot. Funnels at `go.londonclimatesolutions.online/<offer>/` |
| Lead flow | Google funnels live **4 Dec 2026** (9/9 tests passed); Meta Lead Forms V2 live ~**7–9 Dec**; each lead → GHL contact + opportunity in "Enquiries" + campaign attribution on the contact + tags + lead-sheet row + email (Qerim, Georgia) + SMS on all 3 Meta offers. Website "Contact Us" form also feeds GHL |
| Spend scale | Offer 3 ran at £30/day from ~8 Dec; small budgets, high ticket → few, valuable leads |
| In motion | A finance offer was under discussion 10 Dec (possible 4th line); heating-led creatives pending Qerim's confirmation |

## 2. Naming for the new build

| Item | Value |
|---|---|
| GitHub repo | `a2b-exec_dashboard-london_climate_solutions` |
| Vercel project | `lcs-executive-dashboard` (team `team_TEfKisRXckC41txQEH8rxufH`; keep it short — the team already uses the `lcs` prefix, e.g. `a2b-funnel-lcs-01`) |
| Core adapter | `api/lcs-ghl.js` (NEW — replaces all ServiceM8 files, which you DELETE: `netlify/`, `api/jcps-servicem8.js`, `api/jcps-history.js`) |
| Calls endpoint | `api/lcs-calls.js` (clone `api/jcps-calls.js` — proven GHL endpoint: token gating, PIT auth, pagination, 5-min cache) |
| Ads endpoint | `api/lcs-ads.js` (from `api/jcps-ads.js`; env-driven, only attribution rules change) |
| Auditor | `api/sanity-check.js` (keep name; recompute from raw opportunities) |
| Client token | mint NEW `lcs-<6 hex>`; never reuse another client's |
| Page identity | "London Climate Solutions" in `<title>`, masthead, titleblock, footer "Prepared by A2B Media for …" |

Reuse/delete map and the adapter approach are §2–3 and §5 of the GHL
handover: emit the SAME payload contract `report.html` already consumes.

## 3. Discovery state (vs §4 of the GHL handover)

| # | Item | Status |
|---|---|---|
| D1 | **Revenue definition** | **OPEN — but expect "no revenue yet" to be the honest answer.** Account is days old; won installs may not exist at launch. Likely basis: `monetaryValue` on WON opportunities by won date (avg ticket £10–15k as sense-check). Confirm the GHL screen Qerim/Alex will treat as truth; if values are blank at the start, ship the revenue section honest-empty rather than fake it. |
| D2 | PIT + locationId | No LCS Claude connector exists yet — Alex mints a **read-only PIT** (GHL sub-account → Settings → Private Integrations; scopes: opportunities, contacts, pipelines; payments only if D1 needs it) and puts it **straight into Vercel env, never chat/code**. `GHL_LOCATION_ID` from the sub-account URL (not a secret). |
| D3 | Pipelines + stages | Leads land in **"Enquiries"** — confirm whether that's the pipeline or a stage, pull the full stage list live (`?debug=1` or the connector once added), map by **stage ID**. Mark removed the Dec test opportunities — verify none linger. |
| D4 | Service-line field | Likely the **offer tags** (O1/O2/O3 + website Contact Us + the possible finance offer). Confirm exact tag strings with Alex/Mark; classify by the structured field only. Candidate lines: Multi-Room Air Con / Period Home Cooling / Winter Booking / Website Enquiries (+ Uncategorised catch-all). |
| D5 | "Won" definition | Confirm: status=won alone, or won + survey booked / deposit. |
| D6 | Ad spend source | Lead sheet EXISTS (automation writes rows). Get `SHEET_ID`/`LEADSHEET_ID` + tab names; verify the fixed column indexes in `report.html` (leadsheet: date=0, tags=6, source=9; Meta tab: name=1, impr=4, spend=8, clicks=10, filter=14; PPC tab: name=2, impr=4, clicks=5, spend=7) or fix the indexes. |
| D7 | Locale pack | £ GBP, en-GB, Europe/London day boundary — document once, use in recon too. |
| D8 | `GHL_START` | **2026-12-04** (Google funnels live; Meta ~7–9 Dec). Confirm, then cap "Since launch" and all presets there. |
| D9 | `AGENCY_FEE_MONTHLY` | Confirm LCS's retainer — do NOT carry JCPS's 4000 over. |

## 4. LCS-specific hazards (beyond the GHL handover's registry)

1. **Days-old history.** "Last month" and most prior periods are genuinely
   empty — that is truth, not a bug. Empty states must render honestly
   (no demo fallback without the banner), prev-period deltas must tolerate
   zero baselines, and the narrative engine must read sensibly on 10 days
   of data. Test every period preset against GHL_START before handover.
2. **Meta API access is PENDING** (Qerim's Meta account not yet in A2B
   Media / fresh token needed — open item in A2B reporting since 10 Dec).
   Build the Meta leg wired but OFF: honest "Meta not connected" state,
   goes live when `META_ACCESS_TOKEN` + `META_AD_ACCOUNT_IDS` land in env.
   Do NOT block the whole build on it.
3. **High ticket, low volume.** A handful of leads and £10k+ jobs mean
   percentage deltas will swing violently; prefer absolute numbers in
   narrative triggers and verdicts (a 1-lead change is not a trend).
4. **A 4th offer (finance) may appear** — keep the tag→line mapping a
   one-line addition, and let unknown tags fall to the catch-all visibly.
5. **Website Contact Us leads** flow into the same GHL — decide with Alex
   whether they are a line, a source, or excluded from paid-performance
   views (they have no ad spend; they'd distort CPA if mixed in).

## 5. Env vars — complete list for the new Vercel project

```
GHL_PIT                      LCS Private Integration Token (Sensitive)
GHL_LOCATION_ID              LCS sub-account id
CLIENT_TOKENS                lcs-<6 hex>   (rename from SM8_CLIENT_TOKENS in code)
META_ACCESS_TOKEN            + META_AD_ACCOUNT_IDS   (PENDING Qerim's access — leg ships OFF)
GOOGLE_ADS_DEVELOPER_TOKEN / _CLIENT_ID / _CLIENT_SECRET /
GOOGLE_ADS_REFRESH_TOKEN / _LOGIN_CUSTOMER_ID / _CUSTOMER_ID /
GOOGLE_ADS_API_VERSION       (LCS Google Ads account, GBP)
```
Not needed: `HISTORY_UPSTREAM`, all `SERVICEM8_*`. Vercel rules that bit us:
env changes need a **redeploy**; branch tracking needs a first deployment on
the branch (empty-commit trick).

## 6. Gates before handover (full order: GHL handover §6)

1. Renames done → page renders end-to-end on demo data (banner showing).
2. `?recon=1` FIRST (raw opportunities: id, name, stage, value, dates).
3. **Reconciliation gate:** report vs the GHL view named in D1/D3 —
   every lead since 4 Dec accounted for, per offer, exactly. With so little
   data this can be checked record-by-record — do it.
4. Google ads leg reconciles to the platform's spend; CPA tiles honest
   (retainer pro-rated); Meta leg shows its honest not-connected state.
5. `api/sanity-check` full PASS on live data ×3, `&strict=1` on an uptime
   monitor.
6. Hand Alex `…/report.html?client=lcs-<token>` + the walkthrough incl.
   the "looks wrong but isn't" list (above all: empty prior periods).
