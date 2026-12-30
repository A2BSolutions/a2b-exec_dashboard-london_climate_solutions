/**
 * LCS GHL core: fetch, normalise, aggregate.
 * Shared by api/lcs-ghl.js (the report's data) and api/sanity-check.js (the
 * auditor), so both always apply the same rules from lib/lcs-config.js.
 *
 * READ-ONLY BY CONSTRUCTION: the only network helper here (ghlGet) issues GET
 * requests and nothing else. Nothing is ever written to GHL. ServiceM8 lives
 * in lib/lcs-sm8.js under the same rule.
 */

'use strict';

const CFG = require('./lcs-config');
const SM8 = require('./lcs-sm8');

const BASE = 'https://services.leadconnectorhq.com';
const PAGE_LIMIT = 100;
const MAX_PAGES = 60; // 6,000 opportunities; LCS is nowhere near this
const CACHE_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------------------
// Dates: every timestamp is placed on its UK calendar day (Europe/London).
// Ranges are YYYY-MM-DD strings, start and end both inclusive, compared as
// strings (ISO dates sort correctly).
// ---------------------------------------------------------------------------
const DAY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: CFG.TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});
function ukDay(v) {
  if (v === null || v === undefined || v === '') return '';
  const d = typeof v === 'number' || /^\d{10,13}$/.test(String(v)) ? new Date(Number(v)) : new Date(String(v));
  if (isNaN(d.getTime())) return '';
  return DAY_FMT.format(d); // en-CA formats as YYYY-MM-DD
}
function inDays(day, start, end) { return !!day && day >= start && day <= end; }
function daysBetweenMs(a, b) { return Math.max(0, (b - a) / 86400000); }
function toMs(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' || /^\d{10,13}$/.test(String(v)) ? Number(v) : Date.parse(String(v));
  return isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// GHL fetch (GET only) + 5-minute in-memory cache
// ---------------------------------------------------------------------------
async function ghlGet(pit, path, params) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const r = await fetch(url.toString(), {
    method: 'GET',
    headers: { Authorization: `Bearer ${pit}`, Version: '2021-07-28', Accept: 'application/json' },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (body && (body.message || body.error)) || `HTTP ${r.status}`;
    throw new Error(`${path} -> ${r.status} ${Array.isArray(msg) ? msg.join('; ') : msg}`);
  }
  return body;
}

let _cache = null; // { at, locationId, data }

/**
 * Pull EVERY opportunity in the location (all pipelines, all statuses) plus the
 * pipeline/stage names. Never assumes one page: page 1 gives the API's total,
 * the rest are fetched in small parallel batches, de-duplicated by id, and the
 * fetched count is asserted against the total (reported in debug, failed by
 * the auditor if it ever differs).
 */
async function fetchAll(pit, locationId, { fresh } = {}) {
  if (!fresh && _cache && _cache.locationId === locationId && Date.now() - _cache.at < CACHE_MS) {
    return { ..._cache.data, cacheHit: true };
  }
  const started = Date.now();
  const search = (page) => ghlGet(pit, '/opportunities/search', {
    location_id: locationId, status: 'all', limit: PAGE_LIMIT, page,
  });

  const [first, pipes] = await Promise.all([
    search(1),
    ghlGet(pit, '/opportunities/pipelines', { locationId }),
  ]);
  const total = Number(first && first.meta && first.meta.total) || 0;
  const pages = Math.min(MAX_PAGES, Math.max(1, Math.ceil(total / PAGE_LIMIT)));
  const byId = new Map();
  for (const o of first.opportunities || []) byId.set(o.id, o);

  const rest = [];
  for (let p = 2; p <= pages; p++) rest.push(p);
  const BATCH = 4; // stays well inside GHL's burst limit
  for (let i = 0; i < rest.length; i += BATCH) {
    const bodies = await Promise.all(rest.slice(i, i + BATCH).map(search));
    for (const b of bodies) for (const o of b.opportunities || []) byId.set(o.id, o);
  }

  const data = {
    raw: Array.from(byId.values()),
    pipelines: (pipes && pipes.pipelines) || [],
    meta: {
      apiTotal: total,
      fetched: byId.size,
      pages,
      complete: byId.size === total,
      fetchMs: Date.now() - started,
      fetchedAt: new Date().toISOString(),
    },
  };
  _cache = { at: Date.now(), locationId, data };
  return { ...data, cacheHit: false };
}

// ---------------------------------------------------------------------------
// Classification: structured fields only (tags, source, status, stage id).
// Nothing is inferred from free text such as the opportunity name.
// ---------------------------------------------------------------------------
function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
const OFFER_BY_KEY = {};
const OFFER_BY_NUM = {};
for (const o of CFG.OFFERS) {
  for (const k of o.keys) OFFER_BY_KEY[k] = o;
  if (o.num) OFFER_BY_NUM[o.num] = o;
}

function fieldValue(opp, id) {
  if (!id) return null;
  const f = (opp.customFields || []).find((x) => x.id === id);
  if (!f) return null;
  const v = f.fieldValueString ?? f.fieldValueDate ?? f.fieldValueNumber ?? f.fieldValue ?? f.value;
  return v === undefined || v === null || v === '' ? null : v;
}

function tagsOf(opp) {
  return ((opp.contact && opp.contact.tags) || []).map((t) => String(t).trim().toLowerCase());
}

/** A tag or field value -> known offer, unknown offer tag, or nothing. */
function offerFromText(t) {
  const hit = OFFER_BY_KEY[norm(t)];
  if (hit) return { known: hit };
  const m = String(t || '').trim().toLowerCase().match(/^offer\s*(\d+)\b/);
  if (m && OFFER_BY_NUM[+m[1]]) return { known: OFFER_BY_NUM[+m[1]] };
  if (m || /^offer\b/i.test(String(t || '').trim())) return { unknown: String(t).trim().toLowerCase() };
  return null;
}

/** Lead channel: Lead Channel field, else the opportunity source, else tags. */
function classifyChannel(opp) {
  const field = fieldValue(opp, CFG.FIELDS.leadChannel);
  if (field) return String(field);
  const s = norm(opp.source);
  if (s === 'facebook' || s === 'fb' || s.includes('meta') || s.includes('instagram') || s.includes('facebook')) return 'Meta';
  if (s.includes('google') || s === 'ppc') return 'Google';
  if (s.includes('website') || s.includes('contactus') || s.includes('contactform')) return 'Website';
  if (s.includes('wordofmouth') || s.includes('referral')) return 'Referral';
  const tags = tagsOf(opp);
  if (tags.includes('google lead') || tags.includes('google')) return 'Google';
  if (tags.includes('meta lead') || tags.includes('facebook lead') || tags.includes('fb lead')) return 'Meta';
  if (tags.includes('website lead') || tags.includes('contact us')) return 'Website';
  return 'Other';
}

/** Offer (= service line). Opportunity-level evidence beats contact tags,
 *  because tags accumulate on a contact across every funnel they opt into. */
function classifyOffer(opp, channel) {
  const field = fieldValue(opp, CFG.FIELDS.offer);
  if (field) {
    const f = offerFromText(field);
    if (f && f.known) return { offer: f.known.name, basis: 'field' };
    return { offer: CFG.UNCATEGORISED, basis: 'field', unknownTags: [String(field)] };
  }
  const src = offerFromText(opp.source);
  if (src && src.known) return { offer: src.known.name, basis: 'source' };

  const found = new Set();
  const unknown = [];
  for (const t of tagsOf(opp)) {
    const hit = offerFromText(t);
    if (!hit) continue;
    if (hit.known) found.add(hit.known.name);
    else unknown.push(hit.unknown);
  }
  if (found.size === 1) return { offer: [...found][0], basis: 'tag', unknownTags: unknown };
  if (found.size > 1) return { offer: CFG.MULTIPLE_OFFERS, basis: 'tags', offers: [...found], unknownTags: unknown };
  if (unknown.length) return { offer: CFG.UNCATEGORISED, basis: 'unknown offer tag', unknownTags: unknown };
  if (channel === 'Website') return { offer: CFG.WEBSITE_LINE, basis: 'channel' };
  return { offer: CFG.UNCATEGORISED, basis: 'none' };
}

/** When a stage group was first entered, from GHL's stageTime history (ms). */
function firstEntry(opp, group) {
  const st = (opp.stageTime && opp.stageTime.stages) || [];
  let best = null;
  for (const s of st) {
    if (CFG.STAGE_GROUP[s.stageId] !== group) continue;
    const t = Number(s.lastEventStartTime);
    if (t && (best === null || t < best)) best = t;
  }
  return best;
}

/** Group for the report's columns.
 *  ServiceM8 as the revenue source (LCS): the GHL STAGE decides new /
 *  contacted / qualified / lost, because LCS leaves every card's status open
 *  and closes leads by moving them to Dead Lead, Lost/Nurture or Archived.
 *  A status of lost or abandoned also counts as lost. A card set to Won in GHL
 *  counts as quoted and is flagged until a linked ServiceM8 job says it was
 *  won (lib/lcs-sm8.js applyJobs then decides quoted / won / lost).
 *  GHL as the revenue source: the configured won rule (WON_RULE). */
function groupOf(opp) {
  const sg = CFG.STAGE_GROUP[opp.pipelineStageId] || 'unmapped';
  const status = String(opp.status || '').toLowerCase();
  if (CFG.REVENUE_SOURCE === 'servicem8') {
    if (status === 'won' || sg === 'won') return { group: 'quoted', mismatch: true };
    if (status === 'lost' || status === 'abandoned') return { group: 'lost', mismatch: false };
    return { group: sg, mismatch: false };
  }
  if (CFG.WON_RULE === 'stage') {
    return { group: sg, mismatch: (sg === 'won') !== (status === 'won') && sg !== 'unmapped' };
  }
  // status rule
  if (status === 'won') return { group: 'won', mismatch: sg !== 'won' && sg !== 'unmapped' };
  if (status === 'lost' || status === 'abandoned') return { group: 'lost', mismatch: sg !== 'lost' && sg !== 'unmapped' };
  if (sg === 'won' || sg === 'lost') return { group: 'quoted', mismatch: true }; // open card in a closed stage
  return { group: sg, mismatch: false };
}

/** DATE BASIS for won jobs: Won Date field if configured and filled; else,
 *  under the status rule, the day the status last changed (to Won); else the
 *  day the card first entered a won stage; else its last stage change. */
function wonDateOf(opp) {
  const f = fieldValue(opp, CFG.FIELDS.wonDate);
  if (f !== null) {
    const s = String(f);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ukDay(s);
    if (day) return { day, ms: toMs(s), basis: 'Won Date field' };
  }
  if (CFG.WON_RULE === 'status' && opp.lastStatusChangeAt) {
    return { day: ukDay(opp.lastStatusChangeAt), ms: toMs(opp.lastStatusChangeAt), basis: 'status set to won' };
  }
  const t = firstEntry(opp, 'won');
  if (t) return { day: ukDay(t), ms: t, basis: 'entered won stage' };
  if (opp.lastStageChangeAt) return { day: ukDay(opp.lastStageChangeAt), ms: toMs(opp.lastStageChangeAt), basis: 'last stage change' };
  return { day: ukDay(opp.updatedAt || opp.createdAt), ms: toMs(opp.updatedAt || opp.createdAt), basis: 'last update' };
}

function normalise(raw, pipelines) {
  const stageName = {}, pipeName = {};
  for (const p of pipelines || []) {
    pipeName[p.id] = p.name;
    for (const s of p.stages || []) stageName[s.id] = s.name;
  }
  const tests = new Set(CFG.TEST_OPPORTUNITY_IDS);
  const onlyPipes = Object.keys(CFG.PIPELINES);
  const out = [];
  const excluded = [];
  const otherPipeline = {};
  for (const o of raw) {
    if (tests.has(o.id)) { excluded.push({ id: o.id, name: o.name }); continue; }
    if (onlyPipes.length && !onlyPipes.includes(o.pipelineId)) {
      const k = pipeName[o.pipelineId] || o.pipelineId;
      otherPipeline[k] = (otherPipeline[k] || 0) + 1;
      continue;
    }
    const { group, mismatch } = groupOf(o);
    const channel = classifyChannel(o);
    const offer = classifyOffer(o, channel);
    const created = ukDay(o.createdAt);
    const won = group === 'won' ? wonDateOf(o) : null;
    const quotedAt = firstEntry(o, 'quoted');
    const surveyedAt = firstEntry(o, 'survey');
    const contactedAt = firstEntry(o, 'contacting') || surveyedAt || quotedAt;
    // "Reached" flags for the conversion tiles: a card counts as having reached a
    // stage if its history shows it there, it sits there or further on now, or it
    // was lost from a lost-after-quote stage.
    const reachedQuote = !!quotedAt || group === 'quoted' || group === 'won' || CFG.LOST_AFTER_QUOTE_STAGES.includes(o.pipelineStageId);
    const reachedSurvey = reachedQuote || !!surveyedAt || group === 'survey';
    const value = Number(o.monetaryValue) || 0;
    const c = o.contact || {};
    out.push({
      id: o.id,
      name: String(o.name || (o.contact && o.contact.name) || '(no name)').trim(),
      pipelineId: o.pipelineId,
      pipeline: pipeName[o.pipelineId] || CFG.PIPELINES[o.pipelineId] || o.pipelineId,
      stageId: o.pipelineStageId,
      stage: stageName[o.pipelineStageId] || o.pipelineStageId,
      group,
      ghlGroup: group,
      status: o.status,
      mismatch,
      value,
      placeholder: value > 0 && value < CFG.PLACEHOLDER_VALUE_BELOW,
      created,
      createdAt: o.createdAt || '',
      createdMs: toMs(o.createdAt),
      lastStatusChangeAt: o.lastStatusChangeAt || '',
      lastStageChangeAt: o.lastStageChangeAt || '',
      wonDay: won ? won.day : '',
      wonBasis: won ? won.basis : '',
      wonMs: won ? won.ms : null,
      quotedMs: quotedAt,
      contactedMs: contactedAt,
      reachedSurvey,
      reachedQuote,
      offer: offer.offer,
      offers: offer.offers || null,
      offerBasis: offer.basis,
      unknownOfferTags: offer.unknownTags && offer.unknownTags.length ? offer.unknownTags : null,
      channel,
      paid: CFG.PAID_CHANNELS.includes(channel),
      source: o.source || '',
      tags: tagsOf(o),
      looksLikeTest: /\btest/i.test(String(o.name || '')) || /\btest/i.test(String((o.contact && o.contact.name) || '')),
      // Server-side only, for linking ServiceM8 jobs. Never put in a payload.
      _email: SM8.emailKey(c.email),
      _phone: SM8.phoneKey(c.phone),
      jobs: [],
    });
  }
  return { records: out, excluded, otherPipeline };
}

// ---------------------------------------------------------------------------
// ServiceM8: link jobs to leads, then let the jobs decide quoted / won / lost
// ---------------------------------------------------------------------------
/** Mutates records. Returns every active job with its link (leadId, bucket). */
function attachServiceM8(records, sm8data) {
  const { jobs, deleted } = SM8.normaliseJobs(sm8data, ukDay);
  const linked = SM8.link(records, jobs);
  for (const r of records) SM8.applyJobs(r);
  const byId = {};
  for (const r of records) byId[r.id] = r;
  for (const j of linked) {
    const lead = j.leadId ? byId[j.leadId] : null;
    j.leadName = lead ? lead.name : '';
    j.leadCreated = lead ? lead.created : '';
    j.bucket = !lead ? 'not linked' : lead.created >= CFG.HISTORY_START ? 'A2B lead' : 'pre-launch lead';
  }
  return { jobs: linked, deleted };
}

function isLaunchLead(r) { return !CFG.REVENUE_LAUNCH_LEADS_ONLY || r.created >= CFG.HISTORY_START; }

/** Revenue rows, one per job won (ServiceM8) or per won card (GHL). Only
 *  leads created on or after launch count (D8: A2B's funnels only). */
function revenueRows(records, sm8) {
  if (CFG.REVENUE_SOURCE !== 'servicem8') {
    return records.filter((r) => r.group === 'won' && isLaunchLead(r));
  }
  if (!sm8 || !sm8.ok) return [];
  const rows = [];
  for (const r of records) {
    if (!isLaunchLead(r)) continue;
    for (const j of r.jobs || []) {
      const d = SM8.revenueDate(j, CFG.REVENUE_BASIS);
      if (!d) continue;
      rows.push({
        ...r, value: j.value, wonDay: d.day, wonMs: d.ms, wonBasis: d.basis,
        jobRef: j.jobId, jobStatus: j.status, category: j.category,
        placeholder: j.value > 0 && j.value < CFG.PLACEHOLDER_VALUE_BELOW,
      });
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Aggregation: the payload contract the report consumes
// ---------------------------------------------------------------------------
function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
function pct(part, whole) { return whole ? Math.round((part / whole) * 1000) / 10 : 0; }
function sum(a) { return a.reduce((x, y) => x + (y || 0), 0); }
function avg(a) { return a.length ? round2(sum(a) / a.length) : 0; }
function blankFunnel() {
  return { allLeads: 0, new: 0, contacting: 0, inSurvey: 0, inQuotes: 0, closedWon: 0, lost: 0, unmapped: 0, pending: 0, quotedValue: 0, reachedSurvey: 0, reachedQuote: 0 };
}
const GROUP_KEY = { new: 'new', contacting: 'contacting', survey: 'inSurvey', quoted: 'inQuotes', won: 'closedWon', lost: 'lost', unmapped: 'unmapped' };
function addToFunnel(b, r) {
  b.allLeads += 1;
  b[GROUP_KEY[r.group]] += 1;
  if (r.group === 'new' || r.group === 'contacting') b.pending += 1;
  if (r.group === 'quoted') b.quotedValue += r.value;
  if (r.reachedSurvey) b.reachedSurvey += 1;
  if (r.reachedQuote) b.reachedQuote += 1;
}
function finishFunnel(label, b) {
  return { serviceLine: label, ...b, quotedValue: round2(b.quotedValue), closeRate: pct(b.closedWon, b.allLeads) };
}

/**
 * Two date bases, both documented on the page:
 *   LEADS   — an opportunity counts in the period its lead was CREATED (UK day).
 *             Drives lead counts, the pipeline table and the stage table.
 *   REVENUE — a won opportunity counts in the period it was WON (wonDateOf).
 *             Drives revenue, jobs won and the jobs-won statement.
 */
function buildPayload(records, start, end, opts = {}) {
  const sm8 = opts.sm8 || null; // { configured, ok, error, jobs } when REVENUE_SOURCE is servicem8
  const viaSm8 = CFG.REVENUE_SOURCE === 'servicem8';
  const revenueConnected = !viaSm8 || !!(sm8 && sm8.ok);
  const leads = records.filter((r) => inDays(r.created, start, end));
  const allRevenue = revenueRows(records, sm8);
  const wins = allRevenue.filter((r) => inDays(r.wonDay, start, end));
  const paidLeads = leads.filter((r) => r.paid);
  const paidWins = wins.filter((r) => r.paid);

  // --- totals
  const revenue = round2(sum(wins.map((r) => r.value)));
  const quoted = leads.filter((r) => r.group === 'quoted');
  const totals = {
    jobCount: leads.length,               // leads raised in the period
    completedCount: wins.length,          // jobs won in the period
    completedRevenue: revenue,            // value of jobs won in the period
    quotedValue: round2(sum(quoted.map((r) => r.value))),
    quoteCount: quoted.length,
    quotesSent: leads.filter((r) => r.reachedQuote).length,
    avgJobValue: wins.length ? round2(revenue / wins.length) : 0,
    wonZeroValue: wins.filter((r) => !r.value).length,
    paidLeads: paidLeads.length,          // Meta + Google leads (cost per lead uses these)
    paidWon: paidWins.length,
    paidRevenue: round2(sum(paidWins.map((r) => r.value))),
  };

  // --- funnel (GHL-shaped; LCS has no booked-not-done stage)
  const funnel = {
    stages: CFG.GROUPS.map((g) => {
      const rs = leads.filter((r) => r.group === g);
      return { status: CFG.GROUP_LABELS[g], group: g, count: rs.length, value: round2(sum(rs.map((r) => r.value))) };
    }),
    conversion: { winRate: pct(leads.filter((r) => r.group === 'won').length, leads.filter((r) => r.group === 'won' || r.group === 'lost').length) },
  };

  // --- by offer (service line): pipeline rows (lead basis) + revenue (won basis)
  const lines = {};
  const line = (name) => (lines[name] = lines[name] || { funnel: blankFunnel(), won: [] });
  for (const r of leads) addToFunnel(line(r.offer).funnel, r);
  for (const r of wins) line(r.offer).won.push(r);
  const tail = [CFG.WEBSITE_LINE, CFG.MULTIPLE_OFFERS, CFG.UNCATEGORISED];
  const order = [...CFG.OFFER_ORDER];
  for (const k of Object.keys(lines)) if (!order.includes(k) && !tail.includes(k)) order.push(k);
  order.push(...tail);
  const present = order.filter((k) => lines[k]);

  const revenueByServiceLine = present
    .map((k) => ({
      serviceLine: k,
      jobs: lines[k].funnel.allLeads,
      completed: lines[k].won.length,
      revenue: round2(sum(lines[k].won.map((r) => r.value))),
      // Jobs won per lead channel, so the page can leave out jobs from an ad
      // platform whose spend it doesn't have.
      byChannel: lines[k].won.reduce((m, r) => {
        const c = (m[r.channel] = m[r.channel] || { won: 0, revenue: 0 });
        c.won += 1;
        c.revenue = round2(c.revenue + r.value);
        return m;
      }, {}),
    }))
    .sort((a, b) => b.revenue - a.revenue || b.jobs - a.jobs);

  // byCategory: the line-for-line revenue statement, with the jobs behind each
  // figure (drill-down + "Jobs won" statement). Same grouping as above.
  const byCategory = present
    .filter((k) => lines[k].won.length)
    .map((k) => ({
      category: k,
      jobs: lines[k].funnel.allLeads,
      completed: lines[k].won.length,
      revenue: round2(sum(lines[k].won.map((r) => r.value))),
      customers: lines[k].won
        .map((r) => ({ name: r.name, jobId: r.jobRef || r.id, leadId: r.id, status: r.jobStatus || r.status, stage: r.stage, pipeline: r.pipeline, channel: r.channel, completed: r.wonDay, basis: r.wonBasis, value: round2(r.value) }))
        .sort((a, b) => b.value - a.value),
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const total = blankFunnel();
  for (const r of leads) addToFunnel(total, r);
  const pipeline = {
    rows: present.filter((k) => lines[k].funnel.allLeads).map((k) => finishFunnel(k, lines[k].funnel)),
    total: finishFunnel('TOTAL', total),
  };

  // --- stage snapshot: GHL's opportunities board, line for line (by stage id)
  const stageMap = {};
  for (const r of leads) {
    const k = r.stageId;
    stageMap[k] = stageMap[k] || { pipeline: r.pipeline, pipelineId: r.pipelineId, stageId: k, stage: r.stage, group: CFG.STAGE_GROUP[k] || 'unmapped', count: 0, value: 0 };
    stageMap[k].count += 1;
    stageMap[k].value += r.value;
  }
  const gi = (g) => { const i = CFG.GROUPS.indexOf(g); return i < 0 ? 99 : i; };
  const byStage = Object.values(stageMap).map((s) => ({ ...s, value: round2(s.value) }))
    .sort((a, b) => String(a.pipeline).localeCompare(String(b.pipeline)) || gi(a.group) - gi(b.group) || b.count - a.count);

  // --- leads by channel / day; wins by channel
  const byChannel = {};
  const byDay = {};
  const byDayChannel = {};
  for (const r of leads) {
    byChannel[r.channel] = (byChannel[r.channel] || 0) + 1;
    byDay[r.created] = (byDay[r.created] || 0) + 1;
    const dc = (byDayChannel[r.created] = byDayChannel[r.created] || {});
    dc[r.channel] = (dc[r.channel] || 0) + 1;
  }
  const wonByChannel = {};
  for (const r of wins) {
    const w = (wonByChannel[r.channel] = wonByChannel[r.channel] || { won: 0, revenue: 0 });
    w.won += 1;
    w.revenue = round2(w.revenue + r.value);
  }
  const wonByDay = {};
  for (const r of wins) {
    const d = (wonByDay[r.wonDay] = wonByDay[r.wonDay] || { count: 0, value: 0 });
    d.count += 1;
    d.value = round2(d.value + r.value);
  }
  const leadsByOffer = {};
  const paidLeadsByOffer = {};
  // Paid leads by offer AND channel: the page divides spend only by leads from
  // the ad platforms whose spend it has, so it needs the split per platform.
  const paidByOfferChannel = {};
  for (const r of leads) {
    leadsByOffer[r.offer] = (leadsByOffer[r.offer] || 0) + 1;
    if (!r.paid) continue;
    paidLeadsByOffer[r.offer] = (paidLeadsByOffer[r.offer] || 0) + 1;
    const oc = (paidByOfferChannel[r.offer] = paidByOfferChannel[r.offer] || {});
    oc[r.channel] = (oc[r.channel] || 0) + 1;
  }

  // --- velocity (stage history; only spans where both ends exist)
  const winIds = new Set(wins.map((r) => r.id));
  const inScope = records.filter((r) => inDays(r.created, start, end) || winIds.has(r.id));
  const sp = { contact: [], quote: [], won: [] };
  for (const r of inScope) {
    if (r.createdMs && r.contactedMs && r.contactedMs >= r.createdMs) sp.contact.push((r.contactedMs - r.createdMs) / 3600000);
    if (r.createdMs && r.quotedMs && r.quotedMs >= r.createdMs) sp.quote.push(daysBetweenMs(r.createdMs, r.quotedMs));
    if (r.createdMs && r.wonMs && r.wonMs >= r.createdMs) sp.won.push(daysBetweenMs(r.createdMs, r.wonMs));
  }
  const velocity = {
    avgHoursLeadToContact: avg(sp.contact),
    avgDaysLeadToQuote: avg(sp.quote),
    avgDaysLeadToClose: avg(sp.won),
    sampleSizes: { leadToContact: sp.contact.length, leadToQuote: sp.quote.length, leadToClose: sp.won.length },
  };

  // --- latest leads
  const recent = leads.slice().sort((a, b) => (b.createdMs || 0) - (a.createdMs || 0)).slice(0, 8)
    .map((r) => ({ name: r.name, offer: r.offer, channel: r.channel, stage: r.stage, group: r.group, date: r.created }));

  // --- data-hygiene flags (surfaced, never patched)
  const unknownTags = {};
  for (const r of leads) for (const t of r.unknownOfferTags || []) unknownTags[t] = (unknownTags[t] || 0) + 1;
  const hygiene = {
    wonWithoutWonDate: viaSm8 ? 0 : wins.filter((r) => r.wonBasis !== 'Won Date field').length,
    weakRevenueDates: wins.filter((r) => /^job date|no work order date|last (stage change|update)/.test(r.wonBasis)).length,
    wonZeroValue: totals.wonZeroValue,
    placeholderValues: leads.filter((r) => r.placeholder).length + wins.filter((r) => r.placeholder && !inDays(r.created, start, end)).length,
    quotedZeroValue: quoted.filter((r) => !r.value).length,
    multipleOffers: leads.filter((r) => r.offer === CFG.MULTIPLE_OFFERS).length,
    uncategorised: leads.filter((r) => r.offer === CFG.UNCATEGORISED).length,
    unknownOfferTags: Object.keys(unknownTags).map((t) => ({ tag: t, leads: unknownTags[t] })),
    unmappedStages: [...new Set(records.filter((r) => !CFG.STAGE_GROUP[r.stageId]).map((r) => `${r.pipeline} → ${r.stage} (${r.stageId})`))],
    statusStageMismatch: leads.filter((r) => r.mismatch).length,
    possibleTestCards: leads.filter((r) => r.looksLikeTest).map((r) => ({ id: r.id, name: r.name })),
    // ServiceM8 hand-off: leads GHL calls Qualified (moved to ServiceM8) with
    // no ServiceM8 job found for their email or phone.
    qualifiedWithoutJob: viaSm8 && sm8 && sm8.ok ? leads.filter((r) => r.ghlGroup === 'survey' && !(r.jobs || []).length).length : 0,
    ghlWonWithoutJob: viaSm8 ? leads.filter((r) => String(r.status).toLowerCase() === 'won' && !(r.jobs || []).length).length : 0,
    ghlStageBehindServiceM8: leads.filter((r) => r.ghlBehind).length,
  };

  const payload = {
    source: 'ghl',
    configured: true,
    range: { start, end },
    revenueSource: CFG.REVENUE_SOURCE,
    revenueConnected,
    rules: {
      wonRule: CFG.WON_RULE, historyStart: CFG.HISTORY_START, timezone: CFG.TIMEZONE, stagesMapped: Object.keys(CFG.STAGE_GROUP).length,
      revenueSource: CFG.REVENUE_SOURCE, revenueBasis: viaSm8 ? CFG.REVENUE_BASIS : 'won', launchLeadsOnly: CFG.REVENUE_LAUNCH_LEADS_ONLY,
    },
    totals, funnel, revenueByServiceLine, byCategory, pipeline, byStage,
    leads: { total: leads.length, byChannel, byDay, byDayChannel, byOffer: leadsByOffer, paidByOffer: paidLeadsByOffer, paidByOfferChannel },
    wonByChannel,
    offers: CFG.OFFERS.map((o) => ({ name: o.name })),
    paidChannels: CFG.PAID_CHANNELS,
    wonByDay,
    velocity, recent, hygiene,
  };

  if (viaSm8) payload.sm8 = sm8Summary(sm8, records, start, end);
  if (opts.recon) payload.recon = buildRecon(records, allRevenue, sm8, start, end);
  return payload;
}

/** The ServiceM8 side in one block: connection state, the headline basis and
 *  the other basis, and the work that is NOT in the headline (jobs for older
 *  leads or with no GHL lead), so the totals tie out against ServiceM8. */
function sm8Summary(sm8, records, start, end) {
  if (!sm8 || !sm8.configured) return { configured: false, ok: false };
  if (!sm8.ok) return { configured: true, ok: false, error: sm8.error || 'ServiceM8 fetch failed' };
  const launch = new Set(records.filter(isLaunchLead).map((r) => r.id));
  const tally = (basis, keep) => {
    const out = { count: 0, value: 0 };
    for (const j of sm8.jobs) {
      const d = SM8.revenueDate(j, basis);
      if (!d || !inDays(d.day, start, end) || !keep(j)) continue;
      out.count += 1;
      out.value = round2(out.value + j.value);
    }
    return out;
  };
  const mine = (j) => !!j.leadId && launch.has(j.leadId);
  const touches = (j) => [j.created, j.quoteDay, j.workOrderDay, j.completionDay].some((d) => inDays(d, start, end));
  const inRange = sm8.jobs.filter(touches);
  return {
    configured: true,
    ok: true,
    basis: CFG.REVENUE_BASIS,
    sold: tally('sold', mine),            // Work Order or Completed, by work order date
    completed: tally('completed', mine),  // Completed, by completion date
    otherWork: tally(CFG.REVENUE_BASIS, (j) => !mine(j)), // revenue-basis jobs not from A2B leads
    jobsInRange: inRange.length,
    linkedA2B: inRange.filter((j) => j.bucket === 'A2B lead').length,
    linkedPreLaunch: inRange.filter((j) => j.bucket === 'pre-launch lead').length,
    notLinked: inRange.filter((j) => j.bucket === 'not linked').length,
    ambiguousMatches: inRange.filter((j) => j.ambiguous).length,
  };
}

/** ?recon=1 — every record in scope with the fields a human needs to tie the
 *  report out against GHL's board (and ServiceM8's jobs list), row by row. */
function buildRecon(records, allRevenue, sm8, start, end) {
  const rev = allRevenue.filter((r) => inDays(r.wonDay, start, end));
  const revByLead = {};
  for (const r of rev) (revByLead[r.id] = revByLead[r.id] || []).push(r);
  const rows = records
    .filter((r) => inDays(r.created, start, end) || revByLead[r.id])
    .map((r) => ({
      id: r.id, name: r.name, pipeline: r.pipeline, stage: r.stage, stageId: r.stageId, ghlGroup: r.ghlGroup, group: r.group,
      status: r.status, mismatch: r.mismatch, value: r.value, placeholder: r.placeholder,
      created: r.created, createdAt: r.createdAt, lastStatusChangeAt: r.lastStatusChangeAt, lastStageChangeAt: r.lastStageChangeAt,
      wonDay: r.wonDay, wonBasis: r.wonBasis, reachedSurvey: r.reachedSurvey, reachedQuote: r.reachedQuote,
      offer: r.offer, offerBasis: r.offerBasis, unknownOfferTags: r.unknownOfferTags,
      channel: r.channel, source: r.source, tags: r.tags, looksLikeTest: r.looksLikeTest,
      jobs: (r.jobs || []).map((j) => `${j.jobId} ${j.status}${j.quoteSent ? ' (quote sent)' : ''} £${j.value} via ${j.matchedBy}`),
      inLeads: inDays(r.created, start, end),
      inRevenue: !!revByLead[r.id],
    }))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const count = (key) => {
    const o = {};
    for (const r of rows.filter((x) => x.inLeads)) o[r[key]] = (o[r[key]] || 0) + 1;
    return o;
  };
  const out = {
    note: 'inLeads: lead created in range (UK day): drives lead counts and the pipeline table. inRevenue: the lead has revenue dated in range'
      + (CFG.REVENUE_SOURCE === 'servicem8'
        ? ` (ServiceM8 jobs, basis "${CFG.REVENUE_BASIS}", leads created on or after ${CFG.HISTORY_START} only). revenueRows lists each job. sm8Jobs lists every ServiceM8 job with a date in range and the GHL lead it linked to.`
        : ` (won rule: ${CFG.WON_RULE}).`)
      + ' Compare against GHL → Opportunities with the same dates, card by card.',
    leads: rows.filter((r) => r.inLeads).length,
    revenueJobs: rev.length,
    revenue: round2(sum(rev.map((r) => r.value))),
    leadsByStage: count('stage'),
    leadsByOffer: count('offer'),
    leadsByChannel: count('channel'),
    rows,
    revenueRows: rev.map((r) => ({ leadId: r.id, name: r.name, jobId: r.jobRef || r.id, status: r.jobStatus || r.status, value: r.value, day: r.wonDay, basis: r.wonBasis, offer: r.offer, channel: r.channel, category: r.category || '' })),
  };
  if (sm8 && sm8.ok) {
    out.sm8Jobs = sm8.jobs
      .filter((j) => [j.created, j.quoteDay, j.workOrderDay, j.completionDay].some((d) => inDays(d, start, end)))
      .map((j) => ({
        jobId: j.jobId, status: j.status, quoteSent: j.quoteSent, value: j.value, category: j.category, contact: j.contactName,
        created: j.created, quoteDay: j.quoteDay, workOrderDay: j.workOrderDay, completionDay: j.completionDay,
        bucket: j.bucket, leadId: j.leadId, leadName: j.leadName, leadCreated: j.leadCreated, matchedBy: j.matchedBy, ambiguous: j.ambiguous,
      }))
      .sort((a, b) => String(b.created).localeCompare(String(a.created)));
  }
  return out;
}

/** Every pipeline and stage on the board, with its id and current mapping —
 *  the list the stage map in lib/lcs-config.js is written from. */
function describeBoard(pipelines) {
  return (pipelines || []).map((p) => ({
    id: p.id,
    name: p.name,
    included: !Object.keys(CFG.PIPELINES).length || !!CFG.PIPELINES[p.id],
    stages: (p.stages || []).map((s) => ({ id: s.id, name: s.name, mappedTo: CFG.STAGE_GROUP[s.id] || null })),
  }));
}

module.exports = {
  fetchAll, normalise, attachServiceM8, revenueRows, buildPayload, describeBoard, ukDay, round2,
  _resetCache: () => { _cache = null; },
};
