/**
 * London Climate Solutions (LCS) business rules: the ONE place the report's
 * definitions live. The report (api/lcs-ghl.js) and the auditor
 * (api/sanity-check.js) both read this file, so a rule changed here changes
 * both.
 *
 * STATUS: built 15 Dec 2026, before the GHL token was available. Every item
 * marked OPEN below must be confirmed with Alex and filled in from the live
 * pipeline pull (/api/lcs-ghl?...&debug=1 lists every stage id and name)
 * before the reconciliation gate. Until the stage map is filled in, every
 * card shows as "unmapped" and the sanity check FAILS on purpose.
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
  contacting: 'Contacting',
  survey: 'Survey booked',
  quoted: 'Quoted',
  won: 'Won',
  lost: 'Lost',
};

// OPEN (D3): pipeline ids to include. Empty = every pipeline in the location.
// Leads land in "Enquiries" (pipeline or stage: confirm from the live pull).
// Example once known:  { '<pipelineId>': 'Enquiries' }
const PIPELINES = {};

// OPEN (D3): stage id -> group. Fill from /api/lcs-ghl?...&debug=1, which
// lists every pipeline's stages with their ids. One line per stage, e.g.
//   '<stageId>': 'new',        // New Lead
const STAGE_GROUP = {};

// OPEN (D5): what makes a job "won".
//   'stage'  — the card sits in a stage mapped to 'won' above (VARCI's rule).
//   'status' — GHL's own status field is Won. Lost and abandoned status count
//              as lost. An open card sitting in a won or lost stage counts as
//              quoted and is flagged as a status/stage mismatch.
// 'status' is the default because it works before the stage map exists and
// it is what GHL's own Opportunities filter (Status = Won) shows.
const WON_RULE = 'status';

// OPEN (D1): revenue = the opportunity's monetaryValue on won cards, dated by
// the day they were won. It is the agreed job value, not cash received. If LCS
// decides revenue = GHL payments instead, the adapter needs a payments leg.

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
// A NEW offer tag (e.g. a 4th finance offer) falls to Uncategorised and is
// listed in hygiene.unknownOfferTags until it is added here (one line).
const OFFERS = [
  { num: 1, keys: ['offer1multiroomaircon'], name: 'Multi-room air con' },
  { num: 2, keys: ['offer2periodhomecooling'], name: 'Period home cooling' },
  { num: 3, keys: ['offer3winterbookingspringslot'], name: 'Winter booking, spring slot' },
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

// Test records A2B created while building funnels. Mark removed the Dec test
// opportunities; add any that linger here BY ID (never by name). Cards whose
// name looks like a test are flagged in hygiene.possibleTestCards, not dropped.
const TEST_OPPORTUNITY_IDS = [];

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
  WEBSITE_LINE, MULTIPLE_OFFERS, UNCATEGORISED, CHANNELS, PAID_CHANNELS,
  TEST_OPPORTUNITY_IDS, PLACEHOLDER_VALUE_BELOW, TIMEZONE, HISTORY_START, LOST_AFTER_QUOTE_STAGES,
};
