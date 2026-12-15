# London Climate Solutions — executive performance report

A2B's executive report for London Climate Solutions (LCS). One page
(`report.html`) fed by three read-only serverless functions on Vercel. LCS
runs entirely on GoHighLevel (GHL): leads, pipeline, quotes and won jobs all
come from GHL opportunities. Ad spend comes live from Meta and Google.

Link format: `https://<deployment>/report.html?client=<CLIENT_TOKEN>`

**Status (15 Dec 2026): built and tested on demo and fixture data. Not live.**
The stage map and the open decisions below must be settled, and the
reconciliation gate passed, before the link goes to LCS.

## Files

| File | Job |
|---|---|
| `report.html` | the page; regenerates every write-up from the selected range |
| `api/lcs-ghl.js` | GHL opportunities → the payload the page reads. `&recon=1`, `&debug=1`, `&fresh=1` |
| `api/lcs-ads.js` | Meta + Google spend, each leg independent (LIVE / NOT CONNECTED) |
| `api/lcs-calls.js` | GHL call activity |
| `api/sanity-check.js` | the auditor: re-derives the numbers from raw GHL and checks every breakdown ties |
| `lib/lcs-config.js` | **every business rule**: stage map, won rule, offers, channels, launch date |
| `lib/lcs-core.js` | fetch (GET only), classify, aggregate. Shared by the report and the auditor |
| `scripts/` | offline tests and a local preview. Never deployed (`.vercelignore`) |

## Definitions

### Revenue won

**Revenue won = the `monetaryValue` of every GHL opportunity that is won,
counted in the period it was won.** It is the agreed job price on the card,
not cash received. (D1 is still open: if LCS wants cash received, the adapter
needs a payments leg.)

"Won" follows `WON_RULE` in `lib/lcs-config.js`:

- `'status'` (default today): GHL status = Won. Lost and abandoned count as
  lost. An open card sitting in a won or lost stage counts as quoted and is
  flagged as a status/stage mismatch.
- `'stage'`: the card sits in a stage mapped to `won`. VARCI uses this
  because its status field disagreed with the board. Check LCS's board in
  `?recon=1` before choosing (D5).

### Date basis

| Figure | Counts on |
|---|---|
| Leads, pipeline table, stage table | the UK day the card was **created** |
| Revenue won, jobs won, CPA | the UK day it was **won**: a Won Date field if one is configured; else the day status was set to Won (status rule) or the card first entered a won stage (stage rule); failing that, its last stage change |

Every timestamp is bucketed by its UK calendar day (Europe/London). Weeks run
Monday to Sunday.

### Launch and empty periods

History starts **4 Dec 2026** (Google funnels live; Meta Lead Forms ~7–9 Dec).

- Every preset is capped at 4 Dec. "Last 90 days" today covers 11 days and
  says so.
- A preset that ends before launch ("Last month" in December) shows what GHL
  holds for it under a "Before launch" note. Empty is correct there.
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
| none, channel Website | Website enquiries |
| two or more offer tags | Multiple offers |
| none, or an unknown `offer N …` tag | Uncategorised (unknown tags are listed in hygiene) |

A new offer (e.g. finance) is one line in `OFFERS` in `lib/lcs-config.js` and
one in `OFFER` in `report.html`. Until then its leads sit in Uncategorised,
visibly.

### Channels and paid ratios

Channel comes from the opportunity source, else the contact's tags: Meta,
Google, Website, Referral, Other. **Cost per lead, cost per job and return on
ad spend use Meta + Google leads and jobs only.** Website "Contact Us"
enquiries and referrals have no ad spend, so they count in leads and revenue
but stay out of those ratios.

### Stage mapping

Stages are mapped **by stage ID**, never by name, in `STAGE_GROUP`. The map is
**empty** until the live pull: `/api/lcs-ghl?client=…&start=…&end=…&debug=1`
lists every pipeline and stage with its ID. Until every stage is mapped, cards
show as Unmapped and the sanity check **fails on purpose**.

## Read-only

GHL and Meta are called with GET only (`lib/lcs-core.js` has one network
helper and it sends GET; the fixture test fails on any non-GET to GHL).
Google Ads is the one exception in HTTP terms: its OAuth token refresh and its
reporting query (`googleAds:search`) are POST by API design. Both only read;
neither can change the account.

## Environment variables (Vercel project `lcs-executive-dashboard`)

```
GHL_PIT                      read-only Private Integration Token (Sensitive)
GHL_LOCATION_ID              LCS sub-account id
CLIENT_TOKENS                lcs-<6 hex>
META_ACCESS_TOKEN            + META_AD_ACCOUNT_IDS   (pending: leg ships NOT CONNECTED)
GOOGLE_ADS_DEVELOPER_TOKEN / _CLIENT_ID / _CLIENT_SECRET /
GOOGLE_ADS_REFRESH_TOKEN / _LOGIN_CUSTOMER_ID / _CUSTOMER_ID / _API_VERSION
```

Env changes need a redeploy. Secrets only ever live here: never in code,
commits or chat.

## Checks

```
npm test                  offline: fake GHL, pagination, recon, edge cases, auditor (4 scenarios)
npm run render-check      headless: every preset + custom range, demo and fixture modes
npm run preview           local page in demo mode (banner must show)
npm run preview:fixture   local page on the fake GHL
```

Live: `/api/sanity-check?client=<token>` (`&strict=1` returns 503 on failure,
for an uptime monitor). Handover needs a full PASS on live data three times in
a row.

## Open decisions (from docs/LONDON_CLIMATE_HANDOVER.md §3)

| # | Item | State |
|---|---|---|
| D1 | Revenue definition, and the GHL screen LCS treats as truth | open (built as won value by won date) |
| D2 | PIT + location ID in Vercel env | open |
| D3 | Pipelines + stage map ("Enquiries": pipeline or stage?) | open: needs the live pull |
| D4 | Offer tags | Google tags confirmed from the funnel repo; Meta and website tagging to confirm |
| D5 | Won rule: status or stage | open (default `status`) |
| D6 | Lead sheet ID | optional cross-check only; spend comes from the ad APIs |
| D8 | Launch date | 4 Dec 2026 (confirm) |
| D9 | A2B retainer | open: the all-in CPA tile stays blank until set |
