# GHL-Only Executive Dashboard — Handover & Build Guide

**Goal:** build the A2B executive performance report for a new client whose
entire CRM lives in **GoHighLevel** — no ServiceM8, no second system. Same
finished product as the JCPS report (CEO-style narrative page, period
dropdown incl. custom ranges, drill-downs, sanity-check auditor, Vercel
deploys from GitHub), with GHL as the single source of record.

**Clone from:** `A2BSolutions/jcps-servicem8-dashboard`, branch
`claude/servicem8-dashboard-integration-0b2z12` (or `main` once merged).
Deeper design docs in that repo: `docs/CEO_REPORT_HANDOVER.md` (the brain),
`docs/CLEANEASY_SETUP_INSTRUCTIONS.md` (operator runbook pattern),
`docs/VERCEL_MIGRATION.md` (deploy pattern).

---

## 1. Why this build is EASIER than JCPS — and where the new danger is

Easier: one system. JCPS's hardest problems were cross-system ones (two date
bases, deleted-job semantics, invoice lag between completion and ServiceM8's
revenue screen). With GHL-only, leads, pipeline AND outcomes live in one
place, and we already have working GHL API code to crib from (the
`ghlLookup`/PIT auth pattern inside `netlify/functions/jcps-servicem8.js`).

The new danger: **in GHL, "revenue" is not one thing.** An opportunity's
`monetaryValue` is what the deal is *expected* to be worth; a GHL
payment/invoice is money that actually moved; and many clients type values in
inconsistently or not at all. THE first discovery question (§4, D1) is: *what
number does this client call revenue, and which GHL screen do they trust?*
Build to match THAT screen — the JCPS prime directive unchanged: **the report
must reconcile 1:1 with the client's own native view, on the same date basis,
or they will never trust it.**

## 2. Architecture (one adapter swap)

```
report.html          ← reuse ~90% as-is (rename sections/labels, drop SM8 badges)
index.html           ← reuse
api/<client>-ghl.js  ← NEW: the ONLY real build. GHL API → the same payload
                        contract the report already consumes
api/sanity-check.js  ← reuse pattern: re-derive every figure from raw
                        opportunities and diff against the aggregates
```

**The elegant move:** make the GHL adapter emit the SAME payload shape the
report already consumes (`totals`, `funnel`, `revenueByServiceLine`,
`byCategory`→ by-pipeline/by-service, `pipeline` rows, `velocity`,
`byCategory[].customers` for drill-downs, `recon`, `debug`). Then report.html
needs only cosmetic changes (titles, source badges become "GHL CRM", service
lines renamed). Do not invent a new contract — the whole front-end, the
narrative engine, and the auditor already trust this one.

## 3. GHL API facts for the adapter (what we already know)

- Base `https://services.leadconnectorhq.com`, headers
  `Authorization: Bearer <PIT>`, `Version: 2021-07-28`. Private Integration
  Token (PIT) is per-location; it needs read scopes only (opportunities,
  contacts, pipelines; payments scope only if revenue = payments). GET/search
  only — the same read-only guarantee as JCPS, enforced by scope AND by code.
- Key endpoints: `opportunities/search` (filter by `location_id`, paginate —
  do NOT assume one page; loop until exhausted), `opportunities/pipelines`
  (pipeline + stage ids/names), `contacts/…` for names/tags, payments/orders
  endpoints if the revenue decision needs them.
- Useful opportunity fields: `pipelineId`, `pipelineStageId`, `status`
  (open/won/lost/abandoned), `monetaryValue`, `createdAt`, `updatedAt`,
  status-change timestamps, `contactId`, `source`, assigned user.
- Gotchas: timestamps are ISO UTC (decide the client's local-day convention
  once, like JCPS's UTC day rule); stage NAMES can be renamed by the client
  at any time — map by **stage ID**, display by name; values can be blank or
  junk (€1 placeholders) — surface them, never silently patch; rate limits
  exist, so cache responses ~5 min like the JCPS function does.

## 4. Discovery — answer ALL before coding (D1 decides the whole build)

1. **D1 — Revenue definition.** What does the client call revenue, and which
   GHL screen shows it? Options: (a) sum of `monetaryValue` on WON
   opportunities (dated by won date), (b) GHL payments/invoices (dated by
   payment date), (c) they track money elsewhere (sheet?) — then the report's
   money section pulls from that and GHL covers pipeline only. Get a
   screenshot of the screen they trust; that's the reconciliation target.
2. PIT token + `locationId` (+ confirm scopes).
3. Pipelines + full stage list (pull via the API; screenshot their pipeline
   board). Decide the stage → funnel mapping (their names, not JCPS's
   Pending/In survey/In quotes labels — relabel the table to THEIR stages).
4. Service lines: how are offerings distinguished — separate pipelines, tags,
   custom fields, or opportunity name conventions? That field becomes the
   `byCategory` equivalent (category-field-only rule applies: classify by the
   structured field, never by parsing free-text names).
5. "Won" definition: status=won enough, or won + a stage, or won + paid?
6. Ad spend source (Google Sheet tabs like JCPS? note the column layout) +
   campaign names from Meta/Google for attribution rules; lead-source
   tagging convention in GHL.
7. Currency, locale, week cycle, history start date, retainer for the all-in
   CPA tile, client token for the URL.

## 5. What carries over verbatim vs what changes

**Verbatim:** page design + sticky masthead; range machinery incl. custom
picker; narrative engine + verdict stamps + action cards (reword triggers to
GHL concepts: stale opportunities instead of unscheduled jobs); charts +
fallbacks; demo-fallback + banner rule (NO silent fallbacks — any demo data
raises the banner); spend distributor/CPA incl. pro-rated retainer;
"Clients paid"-style flat statement (list the won/paid records behind the
revenue figure — clients love this one, build it from day one); deploy
pattern; sanity-check pattern with `?strict=1` for uptime monitors.

**Rebuilt:** the adapter (GHL fetch + pagination + field mapping into the
contract); stage mapping + labels; service-line mapping + colors + tags;
attribution keyword rules + overrides (start EMPTY); demo data labels; all
"ServiceM8" copy on the page → "GHL CRM"; velocity = stage-timestamp deltas
(created → first contact → won) if the client's data supports it, else drop
the section rather than fake it.

**Dropped entirely:** the dual date-basis machinery (counts by created month
vs revenue by completion) — that existed to match ServiceM8's two reports.
With GHL, pick the basis per D1, apply it consistently, document it in the
on-page footnote. Also dropped: deleted-jobs logic (but CHECK: exclude
`abandoned`/deleted opportunities the same way the client's own view does).

## 6. Build order (gates, same discipline)

1. Repo from JCPS copy → renames → push → Vercel import (preset Other, env
   vars: `GHL_PIT`, `GHL_LOCATION_ID`, `CLIENT_TOKENS`; vars need a redeploy
   to take effect).
2. Adapter skeleton returning demo payload → report renders end-to-end.
3. Real GHL fetch → `?debug=1` shows opportunity counts; `?recon=1` lists raw
   records (id, name, stage, value, dates) — build recon FIRST, it is the
   debugging tool for everything after.
4. **Reconciliation gate:** report vs the client's trusted GHL screen for
   last month + MTD — counts per stage and the revenue figure, exact. Nothing
   ships before this passes. (If opportunity values are junk, this is where
   you find out and renegotiate D1 — better now than after launch.)
5. Attribution + CPA from real campaign names; per-platform table must
   reconcile to each platform's spend.
6. Port sanity-check: liveness (PIT valid, opportunities flowing), recompute
   per-category counts/values from raw records vs aggregates, drill-down sums,
   page + endpoint serving. Wire uptime monitor.
7. Hand over URL; schedule the client walkthrough with the "looks wrong but
   isn't" list (below).

## 7. Pitfalls registry (JCPS-earned + GHL-specific)

1. Matching a screen the client doesn't actually look at → reconcile against
   the view they named in D1, nothing else.
2. Classifying from free-text instead of the structured field (JCPS's 14-vs-8
   lesson).
3. Stage mapping by name instead of ID → silently breaks when they rename.
4. Assuming one page of opportunities → paginate until exhausted; assert
   fetched count vs API total in debug.
5. `monetaryValue` treated as cash → it's expected value; say which one the
   page shows, in the footnote.
6. Env vars without redeploy; branch-tracking needs a first deployment
   (empty commit trick) — both bit us on Vercel.
7. Vendor API changes break you silently (ServiceM8 'ge' filter, Sept 2026)
   → keep the banner-on-fallback rule and the strict sanity URL monitored.
8. Timezone day-boundaries → one convention, documented, same in recon.
9. Open-ended ranges ("all time") → cap at history start date like JCPS.
10. Secrets in chat → PIT goes straight into Vercel env vars; rotate anything
    that leaked.

## 8. Definition of done

- Sanity-check full PASS on live data; uptime monitor armed.
- Client's trusted GHL screen and the report agree for a closed month, to
  the cent / to the record.
- Every section either shows real data or an honest banner — no silent demo.
- README states the revenue definition, date basis, and stage mapping so the
  next person never re-litigates them.
