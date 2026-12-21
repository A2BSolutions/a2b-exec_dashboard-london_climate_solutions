/**
 * London Climate Solutions (LCS) business rules: the ONE place the report's
 * definitions live. The report (api/lcs-ghl.js) and the auditor
 * (api/sanity-check.js) both read this file, so a rule changed here changes
 * both.
 *
 * STATUS (15 Dec 2026): stage map written from the live GHL pull
 * (/api/lcs-ghl?...&debug=1). LCS runs one pipeline with no quote or won
 * stages: a lead is worked in GHL until it is Qualified, then moved to
 * ServiceM8 (tag "moved to servicem8"), where the quote, the job and the
 * invoice live. So quotes, jobs won and revenue come from ServiceM8 (see
 * REVENUE_SOURCE below and lib/lcs-sm8.js). Items marked OPEN still need a
 * decision from Alex.
 *
 * Stages are mapped by GHL STAGE ID, never by name: LCS can rename a stage in
 * GHL without breaking the report. Names in comments are for humans only; the
 * display name always comes live from GHL's pipelines endpoint.
 */

'use strict';

// Funnel groups, in pipeline order. These are the report's columns.
const GROUPS = ['new', 'contacting', 'survey', 'quoted', 'won', 'lost'];
const GROUP_LABELS = {
  new: 'New',
  contacting: 'Contacted',
  survey: 'Qualified',
  quoted: 'Quoted',
  won: 'Won',
  lost: 'Lost',
};

// D3: pipeline ids to include. LCS has one pipeline. A pipeline added later
// is left out of the report (and named in the sanity check) until it is
// listed here.
const PIPELINES = {
  f16QOVXQg3MAFgAmW9fK: 'LCS Customer Pipeline',
};

// D3: stage id -> group, from the live board (15 Dec 2026; "Moved to
// ServiceM8" added by LCS on the board by 21 Dec). GHL has no quote or won
// stage: "Qualified" and "Moved to ServiceM8" are the hand-off to ServiceM8.
// A ServiceM8 job linked to the lead moves it on to quoted, won or lost
// (lib/lcs-sm8.js).
const STAGE_GROUP = {
  '922a5444-56b2-4729-8575-34e7eb5fb819': 'new',        // Enquiries
  '3da5caa9-59d2-48bf-98dd-6ef7ff0cf77e': 'contacting', // Contacted
  'd278c10c-f28d-4b80-882a-4aac235c5b5b': 'survey',     // Qualified
  '62d5a8bf-4ae7-40ab-8ea3-3646bb4777b4': 'survey',     // Moved to ServiceM8
  '1968d6a9-7e60-4f42-8c79-0969283cfefd': 'lost',       // Dead Lead
  'ce5d549a-bb3e-4e8f-90a1-4deef4cf90c7': 'lost',       // Lost/Nurture
  '77a559f9-4a60-4da7-b3c3-7659b7a6334a': 'lost',       // Archived
};

// D5: what makes a GHL card "won". Only used when REVENUE_SOURCE = 'ghl'.
// With ServiceM8 as the revenue source, a GHL card set to Won with no linked
// ServiceM8 job is flagged (hygiene.ghlWonWithoutJob), never counted.
//   'stage'  — the card sits in a stage mapped to 'won' above (VARCI's rule).
//   'status' — GHL's own status field is Won. Lost and abandoned status count
//              as lost. An open card sitting in a won or lost stage counts as
//              quoted and is flagged as a status/stage mismatch.
// 'status' is the default because it works before the stage map exists and
// it is what GHL's own Opportunities filter (Status = Won) shows.
const WON_RULE = 'status';

// Where quotes, jobs won and revenue come from.
//   'servicem8' — LCS (decided 15 Dec 2026): ServiceM8 jobs linked to the GHL
//                 lead by email or phone. Until SERVICEM8_API_KEY is set, the
//                 page shows revenue as NOT CONNECTED, never as £0.
//   'ghl'       — the opportunity's monetaryValue on won cards (VARCI model).
const REVENUE_SOURCE = 'servicem8';

// D1 (decided 21 Dec 2026: 'sold'): which ServiceM8 figure is "revenue".
//   'sold'      — jobs that became a Work Order (quote accepted) or Completed,
//                 dated by the work order date, valued at the job total.
//   'completed' — Completed jobs only, dated by the completion date (what
//                 ServiceM8's own Revenue report shows; lags installs).
// Both figures are in the payload either way; this picks the headline.
const REVENUE_BASIS = 'sold';

// D8 (decided 15 Dec 2026): the report covers A2B's funnels only. A job won
// from a lead created before launch is not A2B revenue: it is listed under
// "other ServiceM8 work", never in the headline.
const REVENUE_LAUNCH_LEADS_ONLY = true;

// Opportunity custom fields, by id. None known yet. A Won Date field, if LCS
// adds one, becomes date basis rule 1 (see wonDateOf in lib/lcs-core.js).
const FIELDS = {
  wonDate: '',
  offer: '',
  leadChannel: '',
};

// Offers = service lines (D4). Tag strings verified from the funnel build
// rules (A2BSolutions/a2b-funnel-lcs, shared/RULES.md): every Google funnel
// lead gets "google lead" + its offer tag, the campaign name equals the offer
// tag, and Source = "google". Keys are tags normalised to lowercase
// alphanumerics. A tag that starts "offer <n>" with a known number also maps
// to that offer, so a Meta variant of the same offer lands on the same line.
// A NEW offer tag (any tag starting "offer" that isn't listed here) falls to
// Uncategorised and is listed in hygiene.unknownOfferTags until it is added
// here (one line).
const OFFERS = [
  { num: 1, keys: ['offer1multiroomaircon'], name: 'Multi-room air con' },
  { num: 2, keys: ['offer2periodhomecooling'], name: 'Period home cooling' },
  { num: 3, keys: ['offer3winterbookingspringslot'], name: 'Winter booking, spring slot' },
  // Meta lead form (seen live 21 Dec): tag "offer - free first annual service",
  // Source "Free First Annual Service"; the Meta campaign calls it "Offer 4".
  { num: 4, keys: ['offerfreefirstannualservice', 'offer4freefirstannualservice', 'freefirstannualservice'], name: 'Free first annual service' },
];
const OFFER_ORDER = OFFERS.map((o) => o.name);
// OPEN (hazard 5): website "Contact Us" leads have no offer tag and no ad
// spend. Default: their own line, kept out of paid cost-per-lead and CPA.
const WEBSITE_LINE = 'Website enquiries';
const MULTIPLE_OFFERS = 'Multiple offers';
const UNCATEGORISED = 'Uncategorised';

// Lead channels. PAID_CHANNELS drive cost per lead, CPA and return on spend.
const CHANNELS = ['Meta', 'Google', 'Website', 'Referral', 'Other'];
const PAID_CHANNELS = ['Meta', 'Google'];

// Test records A2B created while building funnels, BY ID (never by name).
// Confirmed by Alex 15 Dec 2026. Cards whose name looks like a test are
// flagged in hygiene.possibleTestCards, not dropped.
const TEST_OPPORTUNITY_IDS = [
  'aXFl3B8pNUKlYF8kRGHH', // 14 Dec, Google offer 1 test
  'd5RzrQeEuXkQ0ulSiiVP', // 14 Dec, Google offer 1 test
  'xsWmWq5I2g7wW2qWJa3y', // 14 Nov test
  // Confirmed by Alex 21 Dec 2026: Google funnel tests, named after the offer,
  // all three offer tags, created 13:01–13:53 that day.
  'RNzQWWXUC6grlELD8WzO', // offer 1 test
  'm0gNUYZwycW5NBRcVT1k', // offer 2 test
  'tTMxl6YhE1FjP684isVq', // offer 3 test
  'yRKwJb3vsaZ5P33wRDpv', // offer 3 test
];

// A value above zero but below this is treated as a placeholder (e.g. £1) and
// flagged, never patched. LCS's average ticket is £10k–£15k.
const PLACEHOLDER_VALUE_BELOW = 100;

// Day convention: every timestamp is bucketed by its UK calendar day.
const TIMEZONE = 'Europe/London';
// D8: Google funnels went live 4 Dec 2026 (Meta Lead Forms ~7–9 Dec).
const HISTORY_START = '2026-12-04';

// Lost stages a card can only reach after a quote went out. Counted as
// "reached quote" in the conversion tiles so quote→won isn't flattered.
const LOST_AFTER_QUOTE_STAGES = [];

module.exports = {
  GROUPS, GROUP_LABELS, PIPELINES, STAGE_GROUP, WON_RULE, FIELDS, OFFERS, OFFER_ORDER,
  REVENUE_SOURCE, REVENUE_BASIS, REVENUE_LAUNCH_LEADS_ONLY,
  WEBSITE_LINE, MULTIPLE_OFFERS, UNCATEGORISED, CHANNELS, PAID_CHANNELS,
  TEST_OPPORTUNITY_IDS, PLACEHOLDER_VALUE_BELOW, TIMEZONE, HISTORY_START, LOST_AFTER_QUOTE_STAGES,
};
