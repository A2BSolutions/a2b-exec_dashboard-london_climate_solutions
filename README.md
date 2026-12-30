# London Climate Solutions — executive performance report

A2B's executive report for London Climate Solutions (LCS). One page
(`report.html`) fed by three read-only serverless functions on Vercel.

LCS works a lead in GoHighLevel (GHL) until it is **Qualified**, then moves it
to **ServiceM8** (stage "Moved to ServiceM8", tag `moved to servicem8`), where the survey, quote, job and
invoice live. So: leads, channels, offers and the pipeline up to Qualified come
from GHL; quotes, jobs won and revenue come from ServiceM8 jobs linked back to
the GHL lead. Ad spend comes live from Meta and Google.

Link format: `https://lcs-executive-dashboard.vercel.app/report.html?client=<CLIENT_TOKEN>`

Use that short production domain. The team domain
(`lcs-executive-dashboard-a2-b-solutions.vercel.app`) and every deployment URL
sit behind Vercel's login (Deployment Protection), so a client can't open
them. Run the sanity check and point the uptime monitor at the short domain
too; on a protected domain the serving checks fail and name the login wall.

**Status (15 Dec 2026): GHL is live and mapped. ServiceM8 is built and tested
on fixture data, waiting on `SERVICEM8_API_KEY`. Not handed over.** Until the
key is set, the page shows quotes, jobs won and revenue as NOT CONNECTED. The
reconciliation gate must pass before the link goes to LCS.

Live GHL (15 Dec): 115 opportunities, one pipeline (LCS Customer Pipeline),
all status open. 90 cards pre-date launch (back to 19 Jun 2026); 25 since.
No quote or won stage in GHL: those live in ServiceM8.

## Files

| File | Job |
|---|---|
| `report.html` | the page; regenerates every write-up from the selected range |
| `api/lcs-ghl.js` | GHL opportunities + ServiceM8 jobs → the payload the page reads. `&recon=1`, `&debug=1`, `&fresh=1` |
| `api/lcs-ads.js` | Meta + Google spend, each leg independent (LIVE / NOT CONNECTED) |
| `api/lcs-calls.js` | GHL call activity |
| `api/sanity-check.js` | the auditor: re-derives the numbers from raw GHL and raw ServiceM8 and checks every breakdown ties |
| `lib/lcs-config.js` | **every business rule**: stage map, won rule, offers, channels, launch date |
| `lib/lcs-core.js` | GHL fetch (GET only), classify, aggregate. Shared by the report and the auditor |
| `lib/lcs-sm8.js` | ServiceM8 fetch (GET only), job → GHL lead linking |
| `assets/` | LCS logo: white for the dark bar, ink for the masthead, round mark for the tab |
| `scripts/` | offline tests and a local preview. Never deployed (`.vercelignore`) |

## Definitions

### Revenue won (ServiceM8)

**Revenue won = the job total (`total_invoice_amount`) of each ServiceM8 job
linked to an A2B lead that became a Work Order (quote accepted) or was
Completed, counted on its work order date.** It is the agreed price, not cash
received. `REVENUE_BASIS` in `lib/lcs-config.js` picks the headline:

- `'sold'` (default): Work Order or Completed, by work order date.
- `'completed'`: Completed only, by completion date (ServiceM8's own Revenue
  report; lags installs by weeks).

Both figures are in the payload (`sm8.sold`, `sm8.completed`) whichever is
the headline. **D1 decided 21 Dec 2026: `sold`.**

**A2B leads only (D8).** A job counts only if its GHL lead was created on or
after 4 Dec 2026. Jobs for older enquiries, or for customers not in GHL at
all, are listed as "other ServiceM8 work" (`sm8.otherWork`, `?recon=1`
`sm8Jobs`) and never enter the headline.

### Linking a ServiceM8 job to its GHL lead

A job belongs to a GHL lead when any email or phone on the job's contacts
(job contacts, then the client's contacts) equals the GHL contact's email or
phone. Emails compare lower-cased. Phones compare on the last 10 digits after
a leading 44 becomes 0, so `+44 (0)7700 900123` matches `07700900123`. Email
beats phone. If several GHL cards share the contact, the job goes to the
latest card created on or before the job date (plus a day), else the earliest.

Contact details are used server-side only. No email or phone is ever put in a
payload, recon or debug output (the fixture test checks this).

### Stages

| GHL stage | Report column |
|---|---|
| Enquiries | New |
| Contacted | Contacted |
| Qualified, Moved to ServiceM8 | Qualified |
| Dead Lead, Lost/Nurture, Archived | Lost |

Mapped by stage ID in `STAGE_GROUP`. The GHL stage decides these four columns
because LCS leaves every card's status open. Once a lead has a ServiceM8 job,
the job decides the rest: quote sent → Quoted; Work Order or Completed → Won;
an open Quote job with no quote sent stays Qualified (ServiceM8 sets
`quote_date` on every job created in Quote status, so it is not proof a quote
went out: only `quote_sent` is);
every job Unsuccessful → Lost. A job beats GHL (a Dead Lead card with a won
job counts as won, and is flagged). A card set to Won in GHL with no job
counts as quoted, flagged, never as revenue.

### Date basis

| Figure | Counts on |
|---|---|
| Leads, pipeline table, stage table | the UK day the GHL card was **created** |
| Revenue won, jobs won, CPA | the ServiceM8 **work order date** (`sold`) or **completion date** (`completed`); a job missing it falls back to its other dates and is flagged |

ServiceM8 timestamps are read as UTC (as JCPS verified on its account). Every
timestamp is bucketed by its UK calendar day (Europe/London). Weeks run
Monday to Sunday.

### GHL revenue rules (not used for LCS)

`REVENUE_SOURCE = 'ghl'` switches to the VARCI model: `monetaryValue` of won
opportunities by won date, with `WON_RULE` `'status'` or `'stage'`. The
fixture tests keep this path covered.

### Launch and empty periods

History starts **4 Dec 2026** (Google funnels live; Meta Lead Forms ~7–9 Dec).

- Every preset is capped at 4 Dec. "Last 90 days" today covers 11 days and
  says so.
- A preset that ends before launch ("Last month" in December) shows LCS's
  older GHL cards as GHL has them, under a "Before launch" note that says they
  are not A2B leads. No revenue counts there.
- A period gets a comparison only when the period before it ran wholly after
  launch. Until then the deltas read "no prior period yet".
- Changes are shown in pounds and counts ("▲ +2 (was 3)"), never percentages.
  With a few £10k+ jobs, one job is not a trend.
- The verdict reads **Early days** for any range ending within 28 days of
  launch, unless something is actually wrong (no leads for 7+ days).
  Revenue only counts as "down" on a base of 3+ jobs and a 25%+ drop.

### Offers (service lines)

From the funnel build rules (`a2b-funnel-lcs/shared/RULES.md`): every Google
funnel lead gets the tag `google lead` plus its offer tag, and Source `google`.

| Tag | Line |
|---|---|
| `offer 1 - multi-room air con` | Multi-room air con |
| `offer 2 - period home cooling` | Period home cooling |
| `offer 3 - winter booking spring slot` | Winter booking, spring slot |
| `offer - free first annual service` or `offer 4 …` (Meta lead form, Source "Free First Annual Service"; Meta campaign "Offer 4") | Free first annual service |
| none, channel Website | Website enquiries |
| two or more offer tags | Multiple offers |
| none, or an unknown tag starting `offer` | Uncategorised (unknown tags are listed in hygiene) |

A new offer (e.g. finance) is one line in `OFFERS` in `lib/lcs-config.js` and
one in `OFFER` in `report.html`. Until then its leads sit in Uncategorised,
visibly.

### Channels and paid ratios

Channel comes from the opportunity source, else the contact's tags: Meta,
Google, Website, Referral, Other. **Cost per lead, cost per job and return on
ad spend use Meta + Google leads and jobs only.** Website "Contact Us"
enquiries and referrals have no ad spend, so they count in leads and revenue
but stay out of those ratios.

**A platform whose spend isn't connected stays out of the ratios too.** With
Meta live and Google not, cost per lead is Meta spend ÷ Meta leads, and cost
per job and return use jobs won from Meta leads only. Google leads still count
in leads and the channel table. Dividing Meta's spend by Meta + Google leads
would make cost per lead look cheaper than it is (on 30 Dec: £11.67 instead of
the true £13.36). The page names the missing platform beside each ratio.

### Test cards

Left out by ID (`TEST_OPPORTUNITY_IDS`): `aXFl3B8pNUKlYF8kRGHH`,
`d5RzrQeEuXkQ0ulSiiVP` (14 Dec, Google offer 1), `xsWmWq5I2g7wW2qWJa3y`
(14 Nov), and the four 21 Dec Google funnel tests `RNzQWWXUC6grlELD8WzO`,
`m0gNUYZwycW5NBRcVT1k`, `tTMxl6YhE1FjP684isVq`, `yRKwJb3vsaZ5P33wRDpv`
(named after the offer, all three offer tags). Cards named like a test are
flagged, not dropped.

### Adding a stage in GHL

`/api/lcs-ghl?client=…&start=…&end=…&debug=1` lists every stage with its ID
and mapping. A new stage shows as Unmapped and the sanity check **fails on
purpose** until it gets one line in `STAGE_GROUP`.

## Read-only

GHL, ServiceM8 and Meta are called with GET only (`lib/lcs-core.js` and
`lib/lcs-sm8.js` each have one network helper and it sends GET; the fixture
test fails on any non-GET to GHL or ServiceM8).
Google Ads is the one exception in HTTP terms: its OAuth token refresh and its
reporting query (`googleAds:search`) are POST by API design. Both only read;
neither can change the account.

## Environment variables (Vercel project `lcs-executive-dashboard`)

```
GHL_PIT                      read-only Private Integration Token (Sensitive)
GHL_LOCATION_ID              LCS sub-account id
CLIENT_TOKENS                lcs-<6 hex>
SERVICEM8_API_KEY            LCS's ServiceM8 API key (Sensitive). Missing = revenue NOT CONNECTED
META_ACCESS_TOKEN            + META_AD_ACCOUNT_IDS   (account 1464289855725956; token added 30 Dec: System User with ads_read). LIVE since 30 Dec
GOOGLE_ADS_DEVELOPER_TOKEN / _CLIENT_ID / _CLIENT_SECRET /
GOOGLE_ADS_REFRESH_TOKEN / _LOGIN_CUSTOMER_ID / _CUSTOMER_ID / _API_VERSION
```

Env changes need a redeploy. Secrets only ever live here: never in code,
commits or chat.

## Checks

```
npm test                  offline: fake GHL + ServiceM8 + Meta, linking, edge cases, auditor (9 scenarios)
npm run render-check      headless: every preset + custom range; demo, fixture, fixture without ServiceM8,
                          fixture with Meta live and Google not (cost per lead = Meta spend ÷ Meta leads)
npm run preview           local page in demo mode (banner must show)
npm run preview:fixture   local page on the fake GHL + ServiceM8 (add -- --no-sm8 for not connected, -- --meta for Meta live)
```

Live: `/api/sanity-check?client=<token>` (`&strict=1` returns 503 on failure,
for an uptime monitor). Handover needs a full PASS on live data three times in
a row.

## Open decisions (from docs/LONDON_CLIMATE_HANDOVER.md §3)

| # | Item | State |
|---|---|---|
| D1 | Revenue source and definition | decided: ServiceM8, `sold` (work order date) as the headline (21 Dec) |
| D2 | PIT + location ID in Vercel env | done |
| D3 | Pipelines + stage map | done from the live pull (one pipeline, seven stages; "Moved to ServiceM8" added 21 Dec) |
| D4 | Offer tags | confirmed on live cards: Google `google lead` + offer tag; Meta `meta lead` + offer tag + area tag; website source "Contact us form" / "Website" |
| D5 | Won rule | not needed: ServiceM8 decides won |
| D6 | Lead sheet ID | optional cross-check only; spend comes from the ad APIs |
| D8 | Launch date | 4 Dec 2026, A2B's funnels only (decided) |
| D9 | A2B retainer | open: the all-in CPA tile stays blank until set |
| D10 | ServiceM8 API key | done (21 Dec), Production only |
