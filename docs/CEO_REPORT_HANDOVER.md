# CEO Performance Report — Complete Handover & Replication Guide

**Purpose:** replicate the JCPS Mechanical CEO-style performance report for a new
client whose system of record is **ProfitMaker** (JCPS's was ServiceM8). This doc
contains (A) the finished-output spec — exactly what the report page is and how
every section behaves — and (B) the backend "brain" — the reasoning system that
generates the write-ups, attribution, and reconciliation. Follow it and you get
the same product on a different data source.

**Reference implementation** (attach these files or pull from
`A2BSolutions/jcps-servicem8-dashboard`, branch
`claude/servicem8-dashboard-integration-0b2z12`):
- `dashboard/report.html` — the complete one-page report (all logic inline, no build step)
- `netlify/functions/jcps-servicem8.js` — the source-system adapter function (the part you swap for ProfitMaker)

---

# PART A — THE FINISHED OUTPUT (what you're building)

## A1. Product definition

A **single self-contained HTML page** (`report.html`) that reads like a board
report written by a sharp operations director — not a wall of dashboards. Every
number is fetched live; every paragraph of prose is **generated from the data
for the selected date range**. It is deployed as a page on the client's existing
Netlify portal, additive to whatever dashboard already exists, and is strictly
**read-only** toward every source system.

Design language: editorial/print feel. Serif-free; IBM Plex Mono for figures,
Barlow Condensed for section headings, Inter for prose. Cream paper background,
copper accent, thin rules between sections, numbered sections (1.0, 2.0 …) like
a formal document. Charts via Chart.js CDN **with a CSS-bar fallback** when the
CDN is unreachable (`typeof Chart==='undefined'` guard) — the page must never
break because a CDN is blocked.

## A2. The header

- Client name + "Performance Report", reporting period, compared-against period,
  prepared-by, generated date, source badges (one per system: CRM, ProfitMaker, Meta, Google).
- **Period dropdown** (top-right) — the single control that drives the ENTIRE
  page. Presets: Last 3/7/14/28/30/90 days, This week, Month to date, Last
  month, Year to date, All time, **Custom range…** (from/to date inputs +
  Apply; end-date inclusive in the UI, exclusive internally).
- A "demo numbers" banner that appears ONLY when a live source is unreachable
  (the page falls back to plausible demo data rather than erroring — this makes
  previews work anywhere and makes data outages obvious rather than silent).

## A3. The sections, in decision order

| # | Section | Content | Source |
|---|---------|---------|--------|
| 1.0 | **Headline verdict** | 5 KPI tiles (Revenue collected, Booked-not-done, Jobs won /all, Cost per job, ROAS) with deltas vs previous period + a generated verdict paragraph with a stamp: On track / Watch / Action needed | all |
| 2.0 | **Needs attention** | Up to 4 dynamically-generated action cards, severity-coloured, each with an owner. Generated from live conditions (open quotes, untriaged leads, unscheduled won jobs, worst-closing service line) | system of record |
| 3.0 | **Where the money came from** | Completed revenue by service line (bar rows), avg job value, quoted-and-waiting, booked-not-invoiced. **PLUS the reconciliation table** — the source system's OWN native grouping, line-for-line (see B2, non-negotiable) | ProfitMaker |
| 4.0 | **Lead → revenue pipeline** | 6-step bridge: Ad spend → Leads → Jobs raised → Quotes sent → Jobs won → Revenue, each with unit economics; then a per-service-line pipeline table (All / Pending / In survey / In quotes / Closed won / Close rate) | CRM + ProfitMaker |
| 5.0 | **Marketing summary** | Spend/Leads/CPL/Cost-per-won/ROAS tiles; per-channel table (Meta, Google); **spend by service line per platform** (Meta × N services, Google × N services) via the attribution brain (B4) | ad sheets + CRM |
| 5.5 | **Cost per job (CPA)** | Per-service CPA table (attributed spend ÷ won jobs) + blended CPA + honesty box explaining the attribution method and its limits | ads × ProfitMaker |
| 6.0 | **How fast jobs move** | Lead→quote, quote→decision, lead→cash, in days, vs. benchmark targets, with sample sizes | ProfitMaker |
| 7.0 | **Ad performance charts** | Leads&CPL, Impressions&CPM, Clicks&CPC, daily leads — Chart.js with CSS fallback | ad sheets |
| 8.0 | **Latest leads** | Most recent 6 leads with service/source/stage chips | CRM |
| — | **Reading notes** | Definitions (close rate, ROAS), the "every write-up is generated from the selected range" note, sources, read-only statement | — |

## A4. Interaction model

One rule: **change the period → everything re-derives.** Numbers, deltas,
narratives, action cards, attribution, charts, reconciliation table. Nothing on
the page is static text. Custom ranges invalidate any cached source pulls for
that key so re-applying new dates refetches.

---

# PART B — THE BACKEND BRAIN (how the report thinks)

## B1. Architecture

```
report.html (all client-side JS, inline)
 ├─ /.netlify/functions/<client>-profitmaker   ← THE ADAPTER (you build this)
 ├─ /.netlify/functions/<client>-history       ← existing CRM/GHL function (reuse)
 └─ Google Sheets (ad spend tabs: Meta + PPC)  ← published CSV endpoints
```

The **adapter function** is the only ProfitMaker-specific code. It pulls raw
records and reshapes them into a fixed payload contract (B3). The report page
never talks to ProfitMaker directly and never knows its schema. Auth lives in
env vars on the function; a `?client=` token gate matches the portal convention.
5-minute edge cache on responses. **GET-only** against the source — the function
must be physically incapable of writing.

## B2. ⭐ THE PRIME DIRECTIVE: match the source system's native reports

This is the most important lesson from the JCPS build. **The client lives in
their system of record. If your report says 14 boiler replacements and their
system's own report says 8, your report is wrong in their eyes — even if your
number is arguably "smarter."** We learned this the hard way: we enriched
classification with job-description keywords, it reassigned jobs out of their
categories, and the client caught the mismatch immediately.

Rules that follow from it:

1. **Group by exactly the field their native report groups by.** For ServiceM8
   that was the raw category field. Find ProfitMaker's equivalent (job type /
   department / cost centre / product group — whatever its built-in revenue
   report groups on) and use ONLY that. No inference, no keyword enrichment, no
   "fixing" their data hygiene in the pipeline.
2. **Match their date basis.** ServiceM8 places completed jobs by completion
   date. Determine what ProfitMaker's report dates by (invoice date?
   completion date? posting date?) and replicate it exactly. Get this wrong and
   every month-boundary job diverges.
3. **Match their inclusion rule.** Ours: status == Completed only; open quotes
   and booked-but-not-done work excluded from revenue (shown separately as
   "quoted & waiting" and "booked, not yet invoiced").
4. **Ship a reconciliation table in the report itself** (`byCategory` in our
   payload): the source system's raw grouping, line-for-line, with a total —
   so anyone can put the report next to ProfitMaker's screen and tie it out
   row by row. This is your permanent defence.
5. **Messy source data stays visibly messy.** JCPS files real installs under
   "Survey". We do NOT silently reassign them — they roll into an explicit
   "Uncategorised" line and we flag the hygiene issue to the client. The number
   still reconciles; the cleanup is their call, in their system.
6. **Sanity-check before shipping:** run the same period through ProfitMaker's
   native report and your payload; every row and the total must match to the
   cent. Do this with real data, not just fixtures.

## B3. The payload contract (what the adapter must produce)

The report consumes this shape; build the ProfitMaker adapter to emit it and
the entire front-end works unchanged:

```jsonc
{
  "range": { "start": "...", "end": "...", "label": "..." },
  "totals": {
    "jobCount": 0, "completedCount": 0, "completedRevenue": 0,
    "quotedValue": 0, "quotesSent": 0, "avgJobValue": 0
  },
  "funnel": { "stages": [ {"status":"Quote","count":0,"value":0},
    {"status":"Work Order",...}, {"status":"Completed",...},
    {"status":"Unsuccessful",...} ], "conversion": {"winRate": 0} },
  "revenueByServiceLine": [                 // grouped by native field, mapped to display lines
    { "serviceLine": "Boiler Service", "completed": 0, "revenue": 0 } ],
  "byCategory": [                            // EXACT native-report replica (B2 rule 4)
    { "category": "<raw source value>", "jobs": 0, "completed": 0, "revenue": 0 } ],
  "pipeline": { "rows": [ { "serviceLine": "...", "allLeads": 0, "pending": 0,
      "inSurvey": 0, "inQuotes": 0, "closedWon": 0, "closeRate": 0 } ],
    "total": { /* same shape */ } },
  "velocity": { "avgDaysLeadToQuote": 0, "avgDaysQuoteToClose": 0,
    "avgDaysLeadToClose": 0, "sampleSizes": { ... } }
}
```

Mapping notes for ProfitMaker (discover, don't assume — see D1):
- **Service lines** = the client's business lines as THEY name them, in the same
  rows as their existing dashboard, mapped 1:1 from ProfitMaker's grouping
  field. Anything unmappable → an explicit "Uncategorised"-style line.
- **Pipeline stages** map from ProfitMaker's job/order statuses:
  closedWon = done or firmly booked; inQuotes = quote issued & open;
  inSurvey = pre-quote visit scheduled; pending = everything else open;
  lost = declined/cancelled. Close rate = closedWon ÷ allLeads.
- **Velocity** from timestamp pairs (created→quoted→closed). Only emit spans
  where both dates exist; always report sample sizes.

## B4. The date-range brain

- All date math in **UTC**, ranges are **[start, end) end-exclusive**
  internally; UI custom dates are end-inclusive (add a day before storing).
- Week = **Sun–Sat** for JCPS (confirm the new client's cycle).
- Every range key has a **previous comparable period** for deltas:
  rolling N days → the N days before; MTD → same number of days of last month;
  last month → month before; YTD → same span last year; all-time → none.
- Cap range starts at the date the client's tracked history begins (don't show
  "vs previous period" against a period with no data).
- `ctx` computed per range: daysElapsed, daysInMonth, **monthsElapsed** (for
  YTD averages — divide by months elapsed, NOT the calendar month index; we
  shipped that bug once), year, month names.

## B5. The narrative engine (the "CEO voice")

The soul of the product. `rangeMode(key)` buckets the selected range, and each
mode has its own narrative logic — because a CEO reads a half-finished month
differently from a closed one:

| Mode | Keys | Narrative logic |
|---|---|---|
| `weekSoFar` | this week | "X days into the week" framing; emphasise immediate money (open quotes awaiting decision) |
| `rollingShort` | last 3/7 | Completed jobs + revenue + delta vs the previous N days; CPL; live quotes |
| `rolling` | last 14/28/30/90 | Adds close-rate trend (± points vs prior window) and near-term upside |
| `mtd` | month to date | **Run-rate projection**: revenue ÷ daysElapsed × daysInMonth → "projects to ~€X by month end", compared to same-days-last-month |
| `lastMonth` | last month | Definitive closing tone: "June closed at €X", final close rate, avg job value |
| `ytd` | year to date | Revenue ÷ **monthsElapsed** monthly average; pipeline into coming months |
| `alltime` | all time | Lifetime totals + blended ROAS |
| `custom` | custom | Neutral summary of the window |

Rules that make the prose feel human:
- **Verdict stamp** from thresholds: close rate < 35% or revenue down vs prior
  → "Watch"; close rate < 30% AND revenue down → "Action needed"; else "On track".
- Deltas rendered as "▲ 12.3% up on the previous 28 days" — always name the
  comparison period in words.
- Singular/plural handled everywhere ("1 job", "3 jobs") — pluralisation bugs
  destroy the polished feel.
- Money in the client's currency/locale (JCPS: EUR, en-IE).
- **No prior period → say so** ("no prior period to compare"), never fake a delta.

**Action cards (section 2)** are generated, not hard-coded, from live
conditions, each with severity + owner:
- Open quotes > 0 → "Chase N open quotes worth €X" (high severity — fastest money available)
- Pending untriaged leads → "Triage N pending leads" (high if > 10)
- Won-but-unscheduled jobs → "Schedule N won jobs worth €X"
- Any service line with ≥3 leads closing under 35% → "Line X closing at Y% — review before spending more"
- Nothing urgent → a single low-severity "Nothing urgent" card (never an empty section)

## B6. The attribution brain (ad spend → service lines → CPA)

Priority-ordered rules; every euro of spend must land somewhere and the
distributed total must reconcile to the platform total:

1. **Explicit overrides** — campaigns whose NAME doesn't reveal the service but
   whose internals do. Maintain an override list mapping campaign-name patterns
   to fixed fractional splits, derived from ad-group-level costs the client
   confirms (e.g. JCPS's "NEW LEADS | 04-13-2026" → 66.7% Boiler Service /
   33.3% Boiler Replacement from its two ad groups).
2. **Self-describing names** — product + work-type keywords in the campaign name
   ("Boiler Services", "Heat Pump Replacement") → 100% to that line.
3. **Product-only names** ("Boiler", "Heat Pump") → split across that product's
   service lines by **lead share** in the selected range (statistical
   distribution; falls back to 50/50 when no leads).
4. **Unrecognisable** → "Unattributed": counted in blended CPA, shown as its own
   row, never force-assigned. New campaigns landing here is the correct failure
   mode — add an override when the client confirms the split.

One shared distributor feeds BOTH the CPA section and the per-platform spend
table so they can never disagree. CPA = attributed spend ÷ **won jobs only**,
with an on-page honesty box: per-service CPA is directional (won jobs can
include non-ad customers); blended is the hard number. Fixed-ratio overrides
apply proportionally within any date window (that's the accuracy limit unless
the client's export gains ad-group-level daily rows — say so).

## B7. Resilience & trust rules

- **Demo fallback:** if a live source fails, render realistic per-range demo
  data + the banner. Never a blank page, never silently wrong.
- **Per-range cache** of source pulls; custom ranges bust their cache on re-apply.
- **CDN guards** for Chart.js and fonts (CSS-bar and system-font fallbacks).
- **Verify by executing:** every change gets run through a node harness (stub
  DOM + fetch, drive `buildModel`/`applyCustom`/render) before shipping —
  the repo's scratchpad has examples. Reconciliation assertions (distributed
  spend == platform totals; byCategory total == service-line total ==
  totals.completedRevenue) live in those harnesses.

## B8. Deploy pattern & guardrails (portal convention)

- **Additive only**: the report is a NEW page beside the existing dashboard;
  never modify the existing dashboard/functions.
- Locked-deploy flow: record current deploy ID (the revert point, tell the
  user) → dated backups of replaced files → `unlockDeploy` → `deploy --prod`
  → `lockDeploy` → verify page + confirm existing pages byte-unchanged.
- Page and adapter **ship together** when both changed.
- Credentials only in env vars; never in the page, repo, or chat. (If a client
  shares a password in chat, tell them to rotate it after setup.)
- One-prompt revert documented every deploy: `restoreSiteDeploy` with the
  recorded pre-deploy ID.

---

# PART C — WHAT CARRIES OVER VS WHAT'S NEW

**Copy verbatim from `report.html`:** all CSS/design language, range +
prev-period + ctx machinery, custom date picker, narrative engine + verdict +
action-card generators, attribution/distributor/CPA code, chart configs +
fallbacks, demo-fallback pattern, render pipeline.

**Rebuild for ProfitMaker:** the adapter function (fetch + auth + field
mapping into the B3 contract), the byCategory replica of ProfitMaker's native
report, service-line names/colours/order, campaign override list, currency/
locale/week-cycle, benchmark thresholds (validate 35%/50% close-rate and
velocity targets against the new client's economics).

# PART D — BUILD SEQUENCE FOR THE PROFITMAKER CLIENT

**D1. Discovery — answer ALL of these before writing code** (we did JCPS's
mid-build and paid for it):
1. How is ProfitMaker accessed — REST API? auth scheme (key/OAuth/basic)? If no
   API: scheduled export, report email, or DB access? (Determines the whole
   adapter. Verify read-only access exists.)
2. Which built-in ProfitMaker report does the client actually look at for
   revenue/job counts? Screenshot it. **That is your reconciliation target.**
3. What field does that report group by, what date does it filter on, what
   statuses count as revenue?
4. The client's service lines as THEY name them + how they map to that field.
5. Job/order status lifecycle → map to the 5 pipeline stages.
6. CRM (GHL again?), lead sheet + tag conventions, ad platforms, spend-sheet
   tabs/columns, full campaign-name list (screenshot ad accounts; note
   generic-named campaigns and get their ad-group splits for overrides).
7. Currency, locale, week cycle, tracked-history start date, portal site +
   deploy workflow + client token.

**D2–D7. Build order:** adapter skeleton with demo payload → wire report.html
(rename badges/lines/currency) → real ProfitMaker fetch → **reconciliation
gate: match their native report to the cent on 2–3 real periods — do not
proceed until it does** → attribution setup from real campaign names →
harness-verify everything → deploy additively with backups + revert note →
have the client tie out Section 3 against ProfitMaker on day one.

# PART E — PITFALL REGISTRY (every one of these bit us)

1. Enriching classification beyond the native grouping field → numbers diverge
   from the system of record (THE big one).
2. Wrong date basis for completed work → month-boundary jobs land differently.
3. YTD average divided by calendar month index instead of months elapsed.
4. Demo data not per-range → absurd projections in previews.
5. Chart.js/fonts CDN blocked → blank charts without the fallback guard.
6. End-inclusive vs end-exclusive confusion → off-by-one-day totals; keep the
   internal convention exclusive, convert at the UI boundary only.
7. Generic campaign names silently mis-attributed → use the override list +
   visible Unattributed row instead of guessing.
8. CPA counting all jobs instead of won only.
9. Shipping page and adapter separately when both changed → page renders,
   numbers don't reconcile.
10. Forgetting the previous-period cap at history start → fake deltas.
11. Credentials pasted in chat → rotate after setup; env vars only.
12. Any write-capable code path against the client system → adapter is GET-only
    by construction.

---
*Prepared by the JCPS ServiceM8 integration session (A2B Media). Reference
files: `dashboard/report.html`, `netlify/functions/jcps-servicem8.js`, deploy
briefs in `docs/`.*
