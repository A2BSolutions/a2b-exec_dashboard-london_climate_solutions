/**
 * Fake GHL + ServiceM8 for offline tests and the local preview server.
 * Answers like GHL's /opportunities/search (paged), /opportunities/pipelines
 * and /conversations/messages/export, and like ServiceM8's job, jobcontact,
 * companycontact and category collections. THROWS on any non-GET to either.
 * Invented records only: no client data, no secrets.
 *
 * Two boards (state.board):
 *   'generic' — a six-stage board with quote and won stages, for the GHL
 *               revenue rules (REVENUE_SOURCE 'ghl')
 *   'lcs'     — LCS's live shape: one pipeline, the real stage ids, no quote or
 *               won stage, "moved to servicem8" on Qualified cards, and
 *               ServiceM8 jobs linked by email or phone. The shipped config
 *               runs against this one unchanged.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const DAY = 86400000;

// ---------------------------------------------------------------- fixture --
const ukFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });
const ukDay = (ms) => ukFmt.format(new Date(ms));
const LAUNCH = Date.parse('2026-12-04T00:00:00Z');
const NOW = Date.now();
const todayStart = Date.parse(ukDay(NOW) + 'T00:00:00Z');
const spanDays = Math.max(1, Math.round((todayStart - LAUNCH) / DAY) + 1);

const PIPES = [
  { id: 'p-enq', name: 'Enquiries', stages: [
    { id: 's-new', name: 'New Lead' }, { id: 's-con', name: 'Contacted' }, { id: 's-sur', name: 'Survey Booked' },
    { id: 's-quo', name: 'Quote Sent' }, { id: 's-won', name: 'Won' }, { id: 's-lost', name: 'Lost' }] },
  { id: 'p-aft', name: 'Aftercare', stages: [{ id: 's-af1', name: 'Install Booked' }, { id: 's-af2', name: 'Installed' }] },
];
const STAGE_MAP = { 's-new': 'new', 's-con': 'contacting', 's-sur': 'survey', 's-quo': 'quoted', 's-won': 'won', 's-lost': 'lost', 's-af1': 'won', 's-af2': 'won' };
const TAG = { 1: 'offer 1 - multi-room air con', 2: 'offer 2 - period home cooling', 3: 'offer 3 - winter booking spring slot' };

function iso(ms) { return new Date(ms).toISOString(); }
function card(o) {
  const created = o.created;
  const hist = [{ stageId: 's-new', lastEventStartTime: created }];
  if (o.contactedAt) hist.push({ stageId: 's-con', lastEventStartTime: o.contactedAt });
  if (o.quotedAt) hist.push({ stageId: 's-quo', lastEventStartTime: o.quotedAt });
  if (o.wonAt && o.stageHistoryWon !== false) hist.push({ stageId: 's-won', lastEventStartTime: o.wonAt });
  return {
    id: o.id, name: o.name, pipelineId: o.pipelineId || 'p-enq', pipelineStageId: o.stage,
    status: o.status || 'open', monetaryValue: o.value || 0, source: o.source || '',
    createdAt: iso(created), updatedAt: iso(o.wonAt || o.quotedAt || created),
    lastStatusChangeAt: o.status && o.status !== 'open' ? iso(o.statusAt || o.wonAt || created) : undefined,
    lastStageChangeAt: iso(o.wonAt || o.quotedAt || o.contactedAt || created),
    contact: { name: o.name, tags: o.tags || [] },
    customFields: [],
    stageTime: { stages: hist },
  };
}

function buildFixture(n) {
  const out = [];
  // 230 ordinary cards since launch by default: forces 3 pages of 100.
  for (let i = 0; i < (n === undefined ? 230 : n); i++) {
    const created = LAUNCH + (i % spanDays) * DAY + ((i * 37) % 22) * 3600000 + 1800000;
    if (created > NOW) continue;
    const kind = i % 4; // 0 offer1 google, 1 offer2 google, 2 offer3 meta, 3 website
    const tags = kind === 3 ? [] : (kind === 2 ? [TAG[3]] : ['google lead', TAG[kind + 1]]);
    const source = kind === 3 ? 'Website Contact Us' : kind === 2 ? 'facebook' : 'google';
    const step = i % 7; // 0 new,1 con,2 sur,3 quo,4 won,5 lost,6 new
    const o = { id: 'o' + i, name: 'Lead ' + i, created, tags, source };
    if (step >= 1 && step <= 4) o.contactedAt = Math.min(NOW, created + 2 * 3600000);
    if (step === 3 || step === 4) o.quotedAt = Math.min(NOW, created + 2 * DAY);
    o.stage = ['s-new', 's-con', 's-sur', 's-quo', 's-won', 's-lost', 's-new'][step];
    if (step === 3) o.value = 11000 + (i % 5) * 500;
    if (step === 4) { o.status = 'won'; o.wonAt = Math.min(NOW, created + 3 * DAY); o.value = 12000 + (i % 3) * 1000; }
    if (step === 5) { o.status = i % 2 ? 'lost' : 'abandoned'; o.statusAt = created + DAY; }
    out.push(card(o));
  }
  // Edge cases, each with a known destination.
  const d = (n, h) => LAUNCH + n * DAY + (h || 10) * 3600000;
  const lastDay = Math.max(0, spanDays - 1);
  out.push(card({ id: 'e-prelaunch-lead', name: 'Old Enquiry', created: Date.parse('2026-11-30T23:59:00Z'), stage: 's-con', source: 'Website Contact Us' }));
  out.push(card({ id: 'e-prelaunch-won', name: 'Early Bird', created: Date.parse('2026-11-28T09:00:00Z'), stage: 's-won', status: 'won', wonAt: d(Math.min(3, lastDay)), value: 15000, tags: ['google lead', TAG[1]], source: 'google' }));
  out.push(card({ id: 'e-multi', name: 'Two Offers', created: d(1), stage: 's-new', tags: ['google lead', TAG[1], TAG[2]], source: 'google' }));
  out.push(card({ id: 'e-finance', name: 'Finance Lead', created: d(2), stage: 's-new', tags: ['offer 5 - finance'], source: 'facebook' }));
  out.push(card({ id: 'e-open-in-won', name: 'Open In Won Stage', created: d(2), stage: 's-won', value: 13000, tags: [TAG[3]], source: 'facebook' }));
  out.push(card({ id: 'e-won-in-quoted', name: 'Won In Quote Stage', created: d(1), stage: 's-quo', status: 'won', wonAt: d(Math.min(2, lastDay), 15), stageHistoryWon: false, value: 14500, tags: ['google lead', TAG[2]], source: 'google' }));
  out.push(card({ id: 'e-won-zero', name: 'Zero Value Win', created: d(0), stage: 's-won', status: 'won', wonAt: d(Math.min(1, lastDay)), value: 0, tags: ['google lead', TAG[1]], source: 'google' }));
  out.push(card({ id: 'e-placeholder', name: 'Placeholder Quote', created: d(1), stage: 's-quo', value: 1, tags: [TAG[3]], source: 'facebook' }));
  out.push(card({ id: 'e-named-test', name: 'Test Lead Alex', created: d(0), stage: 's-new', tags: ['google lead', TAG[1]], source: 'google' }));
  out.push(card({ id: 'e-test-by-id', name: 'Funnel QA', created: d(0), stage: 's-new', tags: ['google lead', TAG[1]], source: 'google' }));
  out.push(card({ id: 'e-aftercare', name: 'Aftercare Job', pipelineId: 'p-aft', created: d(0, 1), stage: 's-af2', status: 'won', wonAt: d(Math.min(2, lastDay)), value: 12800, tags: ['google lead', TAG[1]], source: 'google' }));
  // 00:30 on launch day, UK time: must count on 4 Dec.
  out.push(card({ id: 'e-midnight', name: 'Just After Midnight', created: Date.parse('2026-12-04T00:30:00Z'), stage: 's-new', tags: [TAG[3]], source: 'facebook' }));
  return out;
}

const CALLS = [
  { dateAdded: iso(NOW - 3600000), direction: 'outbound', meta: { call: { status: 'completed', duration: 240 } } },
  { dateAdded: iso(NOW - 7200000), direction: 'inbound', meta: { call: { status: 'no-answer' } } },
];

// ------------------------------------------------------------ LCS board --
const LCS_PIPE = 'f16QOVXQg3MAFgAmW9fK';
const LS = {
  enq: '922a5444-56b2-4729-8575-34e7eb5fb819', con: '3da5caa9-59d2-48bf-98dd-6ef7ff0cf77e',
  qual: 'd278c10c-f28d-4b80-882a-4aac235c5b5b', dead: '1968d6a9-7e60-4f42-8c79-0969283cfefd',
  nurt: 'ce5d549a-bb3e-4e8f-90a1-4deef4cf90c7', arch: '77a559f9-4a60-4da7-b3c3-7659b7a6334a',
  m8: '62d5a8bf-4ae7-40ab-8ea3-3646bb4777b4', // "Moved to ServiceM8", added on the live board by 21 Dec
};
const LCS_PIPES = [{ id: LCS_PIPE, name: 'LCS Customer Pipeline', stages: [
  { id: LS.enq, name: 'Enquiries' }, { id: LS.con, name: 'Contacted' }, { id: LS.qual, name: 'Qualified' }, { id: LS.m8, name: 'Moved to ServiceM8' },
  { id: LS.dead, name: 'Dead Lead' }, { id: LS.nurt, name: 'Lost/Nurture' }, { id: LS.arch, name: 'Archived' }] }];
const EXTRA_STAGE = { id: 'new-stage-added-in-ghl', name: 'Survey Booked' };
const LTAG = { 1: 'offer 1 - multi-room air con', 2: 'offer 2 - period home cooling', 3: 'offer 3 - winter booking spring slot' };

function sm8Time(ms) { return new Date(ms).toISOString().slice(0, 19).replace('T', ' '); }

function buildLcs() {
  const dd = (n, h) => Math.min(NOW - 60000, LAUNCH + n * DAY + (h || 10) * 3600000);
  const last = Math.max(0, spanDays - 1);
  const at = (n) => Math.min(n, last);
  const cards = [];
  const lcard = (o) => cards.push({
    id: o.id, name: o.name, pipelineId: LCS_PIPE, pipelineStageId: o.stage, status: o.status || 'open',
    monetaryValue: o.value || 0, source: o.source || '', createdAt: iso(o.created), updatedAt: iso(o.created),
    lastStageChangeAt: iso(o.created),
    contact: { id: 'c-' + o.id, name: o.name, email: o.email || '', phone: o.phone || '', tags: o.tags || [] },
    customFields: [], stageTime: { stages: [{ stageId: o.stage, lastEventStartTime: o.created }] },
  });
  // Ordinary since-launch leads: 4 channels x stages, contacts with email + phone.
  const stages = [LS.enq, LS.con, LS.qual, LS.dead, LS.nurt, LS.arch, LS.enq];
  for (let i = 0; i < 42; i++) {
    const created = dd(i % spanDays, 8 + (i % 9));
    const kind = i % 4; // 0 meta offer 3, 1 google offer 1, 2 website, 3 other (hand-added)
    const stage = stages[i % 7];
    const tags = kind === 0 ? ['meta lead', LTAG[3], 'richmond'] : kind === 1 ? ['google lead', LTAG[1]] : [];
    if (stage === LS.qual) tags.push('moved to servicem8');
    lcard({
      id: 'L' + i, name: 'Person ' + i, created, stage, tags,
      source: kind === 0 ? (i % 8 ? 'Offer 3 - Winter Booking Sp…' : 'Facebook') : kind === 1 ? 'google' : kind === 2 ? 'Contact us form' : '',
      email: 'person' + i + '@example.test', phone: '+44 7700 9' + String(10000 + i).slice(-5),
    });
  }
  // Named cases, each with a known destination.
  const Q = (id, name, n, extra) => lcard({ id, name, created: dd(at(n)), stage: LS.qual, tags: ['google lead', LTAG[2], 'moved to servicem8'], source: 'google', ...extra });
  Q('q-completed', 'Completed Job', 0, { email: 'done@example.test', phone: '07700 900001' });
  Q('q-workorder', 'Work Order Job', 1, { email: '', phone: '07700900002' });           // phone-only lead
  Q('q-quoted', 'Quote Sent', 1, { email: 'quoted@example.test', phone: '07700 900003' });
  Q('q-survey', 'Quote Not Sent', 2, { email: 'survey@example.test', phone: '', stage: LS.m8 });
  Q('q-lost', 'Unsuccessful', 2, { email: 'lost@example.test', phone: '' });
  Q('q-two-jobs', 'Two Jobs', 3, { email: 'two@example.test', phone: '', stage: LS.m8 });
  Q('q-m8-nojob', 'Moved No Job', 3, { email: 'm8nojob@example.test', phone: '', stage: LS.m8 });
  Q('q-nojob', 'Qualified No Job', 3, { email: 'nojob@example.test', phone: '07700 900007' });
  Q('q-company', 'Client Contact Match', 4, { email: 'client@example.test', phone: '' });
  Q('q-ghl-won', 'Won In GHL Only', 4, { email: 'ghlwon@example.test', status: 'won', value: 12000 });
  lcard({ id: 'q-dead-but-won', name: 'Dead But Won', created: dd(at(1)), stage: LS.dead, tags: ['meta lead', LTAG[3]], source: 'Facebook', email: 'revived@example.test' });
  // Same person enquired before launch and again after: the job goes to the new card.
  lcard({ id: 'pre-repeat', name: 'Repeat Person', created: Date.parse('2026-08-10T10:00:00Z'), stage: LS.arch, value: 9000, email: 'repeat@example.test' });
  Q('q-repeat', 'Repeat Person', 2, { email: 'Repeat@Example.test', phone: '' });
  // Pre-launch history (June to November), some with values.
  for (let i = 0; i < 9; i++) {
    lcard({ id: 'pre' + i, name: 'Old ' + i, created: Date.parse('2026-0' + (6 + (i % 4)) + '-1' + i + 'T10:00:00Z'),
      stage: [LS.enq, LS.con, LS.arch][i % 3], value: i % 3 === 0 ? 8000 + i * 100 : 0, email: 'old' + i + '@example.test' });
  }
  lcard({ id: 'pre-won-later', name: 'Old Customer', created: Date.parse('2026-10-02T10:00:00Z'), stage: LS.qual, tags: ['moved to servicem8'], email: 'oldcustomer@example.test' });
  // The three test cards Alex listed (excluded by id).
  for (const id of ['aXFl3B8pNUKlYF8kRGHH', 'd5RzrQeEuXkQ0ulSiiVP']) lcard({ id, name: 'Funnel Check', created: dd(at(10)), stage: LS.enq, tags: ['google lead', LTAG[1]], source: 'google', email: 'qa@example.test' });
  lcard({ id: 'xsWmWq5I2g7wW2qWJa3y', name: 'Funnel Check', created: Date.parse('2026-11-14T10:00:00Z'), stage: LS.enq, email: 'qa@example.test' });
  // The four 21 Dec funnel tests (excluded by id): named after the offer, all three offer tags.
  for (const [id, k] of [['RNzQWWXUC6grlELD8WzO', 1], ['m0gNUYZwycW5NBRcVT1k', 2], ['tTMxl6YhE1FjP684isVq', 3], ['yRKwJb3vsaZ5P33wRDpv', 3]]) {
    lcard({ id, name: LTAG[k], created: dd(at(11)), stage: LS.enq, tags: ['google lead', LTAG[1], LTAG[2], LTAG[3]], source: 'google', email: 'qa2@example.test' });
  }
  // Meta lead-form offer with no number, and an offer tag nobody has listed yet.
  lcard({ id: 'm-ffas', name: 'Annual Service Lead', created: dd(at(5)), stage: LS.con, tags: ['meta lead', 'offer - free first annual service', 'richmond'], source: 'Free First Annual Service', email: 'ffas@example.test' });
  lcard({ id: 'm-newoffer', name: 'New Offer Lead', created: dd(at(5)), stage: LS.enq, tags: ['meta lead', 'offer - boiler swap'], source: '', email: 'newoffer@example.test' });

  // ServiceM8 side.
  const jobs = [], jc = [], cc = [];
  let n = 0;
  const job = (o) => {
    n += 1;
    const uuid = 'job-' + n;
    const created = o.created || dd(at(o.day || 0), 12);
    jobs.push({
      uuid, active: o.active === 0 ? 0 : 1, generated_job_id: String(1000 + n), status: o.status,
      date: sm8Time(created), edit_date: sm8Time(Math.min(NOW - 60000, created + 3600000)),
      quote_date: o.quoteAt ? sm8Time(o.quoteAt) : '0000-00-00 00:00:00', quote_sent: o.quoteSent ? '1' : '0',
      work_order_date: o.woAt ? sm8Time(o.woAt) : '0000-00-00 00:00:00',
      completion_date: o.doneAt ? sm8Time(o.doneAt) : '0000-00-00 00:00:00',
      total_invoice_amount: String(o.value || 0), category_uuid: o.cat || 'cat-ac', company_uuid: o.company || 'co-' + n,
    });
    if (o.email !== undefined || o.mobile !== undefined) jc.push({ uuid: 'jc-' + n, job_uuid: uuid, active: 1, type: 'JOB', first: o.first || 'Fixture', last: o.last || 'Contact', email: o.email || '', mobile: o.mobile || '', phone: '' });
    return uuid;
  };
  const t = (d, h) => dd(at(d), h || 14);
  job({ day: 0, status: 'Completed', email: 'DONE@example.test', quoteSent: 1, quoteAt: t(0), woAt: t(1), doneAt: t(at(3)), value: 14200 });
  job({ day: 1, status: 'Work Order', mobile: '+44 (0)7700 900002', quoteSent: 1, quoteAt: t(1), woAt: t(2), value: 12500 });
  job({ day: 1, status: 'Quote', email: 'quoted@example.test', quoteSent: 1, quoteAt: t(2), value: 11800 });
  job({ day: 1, status: 'Quote', email: 'quoted@example.test', active: 0, value: 99999 }); // deleted in ServiceM8
  job({ day: 2, status: 'Quote', email: 'survey@example.test', quoteSent: 0, quoteAt: t(2), value: 0 }); // live: quote_date is set on every new Quote job
  job({ day: 2, status: 'Unsuccessful', email: 'lost@example.test', quoteSent: 1, quoteAt: t(2), doneAt: t(3), value: 10400 });
  job({ day: 3, status: 'Completed', email: 'two@example.test', quoteSent: 1, quoteAt: t(3), woAt: t(3, 16), doneAt: t(4), value: 9800 });
  job({ day: 3, status: 'Quote', email: 'two@example.test', quoteSent: 1, quoteAt: t(4), value: 3200 });
  job({ day: 4, status: 'Work Order', company: 'co-client', quoteSent: 1, quoteAt: t(4), woAt: t(5), value: 13100 });
  cc.push({ uuid: 'cc-1', company_uuid: 'co-client', active: 1, first: 'Client', last: 'Match', email: 'client@example.test', mobile: '', phone: '' });
  job({ day: 2, status: 'Work Order', email: 'revived@example.test', quoteSent: 1, quoteAt: t(2), woAt: t(3), value: 15600 });
  job({ day: 2, status: 'Work Order', email: 'repeat@example.test', quoteSent: 1, quoteAt: t(2), woAt: t(3), value: 11000 });
  job({ day: 1, status: 'Completed', email: 'oldcustomer@example.test', quoteSent: 1, quoteAt: t(1), woAt: t(1, 15), doneAt: t(2), value: 7700 });
  job({ day: 2, status: 'Work Order', email: 'nobody-in-ghl@example.test', mobile: '07700 999999', quoteSent: 1, quoteAt: t(2), woAt: t(2, 16), value: 6400 });
  job({ day: 0, status: 'Completed', created: Date.parse('2026-09-01T10:00:00Z'), email: 'old0@example.test', quoteSent: 1, woAt: Date.parse('2026-09-05T10:00:00Z'), doneAt: Date.parse('2026-09-20T10:00:00Z'), value: 8000 }); // edited before launch: filtered out
  jobs[jobs.length - 1].edit_date = '2026-09-20 10:00:00';
  const categories = [{ uuid: 'cat-ac', name: 'Air Conditioning Install', active: 1 }];
  return { cards, sm8: { jobs, jc, cc, categories } };
}

// ------------------------------------------------------------ fake fetch --
const ghlCalls = [];
const sm8Calls = [];
const metaCalls = [];
// Fake Meta campaign spend: a fixed daily spend per campaign from launch day
// to today, so every preset gets its own figure. Names follow LCS's live
// campaigns, so the page's offer mapping is exercised as it is in production.
const META_CAMPAIGNS = [
  { name: 'A2B | SW London | Offer 3 - Winter Booking Spring Slot | Leads | IF', daily: 21.5 },
  { name: 'A2B | SW London | Offer 4 - Free First Annual Service | Leads | IF', daily: 8.25 },
];
function metaInsights(since, until) {
  const lo = Math.max(Date.parse(since + 'T00:00:00Z'), Date.parse('2026-12-04T00:00:00Z'));
  const hi = Math.min(Date.parse(until + 'T00:00:00Z'), todayStart);
  const days = hi >= lo ? Math.round((hi - lo) / 86400000) + 1 : 0;
  if (!days) return [];
  return META_CAMPAIGNS.map((c) => {
    const spend = Math.round(c.daily * days * 100) / 100;
    return { campaign_name: c.name, spend: spend.toFixed(2), impressions: String(Math.round(spend * 60)), clicks: String(Math.round(spend * 1.1)) };
  });
}
let FIX = buildFixture(process.env.FIXTURE_CARDS ? Number(process.env.FIXTURE_CARDS) : undefined);
const LCS = buildLcs();
function resp(body, status) {
  const st = status || 200;
  return { ok: st < 300, status: st, headers: { get: () => null }, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
}
const state = { handlers: {}, duplicateAcrossPages: false, board: 'generic', extraStage: false, sm8Fail: false, sm8RejectFilter: false, ssoWall: false, metaFail: false };
const cardsNow = () => (state.board === 'lcs' ? LCS.cards : FIX);
const pipesNow = () => {
  if (state.board !== 'lcs') return PIPES;
  if (!state.extraStage) return LCS_PIPES;
  return [{ ...LCS_PIPES[0], stages: LCS_PIPES[0].stages.concat([EXTRA_STAGE]) }];
};
async function fakeFetch(url, opts) {
  const u = new URL(url);
  const method = String((opts && opts.method) || 'GET').toUpperCase();
  if (u.host === 'services.leadconnectorhq.com') {
    ghlCalls.push(method + ' ' + u.pathname);
    if (method !== 'GET') throw new Error('NON-GET REQUEST TO GHL: ' + method + ' ' + u.pathname);
    if (u.pathname === '/opportunities/search') {
      const all = cardsNow();
      const page = Number(u.searchParams.get('page') || 1), limit = Number(u.searchParams.get('limit') || 20);
      let slice = all.slice((page - 1) * limit, page * limit);
      if (state.duplicateAcrossPages && page === 2) slice = [all[0]].concat(slice.slice(1));
      return resp({ opportunities: slice, meta: { total: all.length } });
    }
    if (u.pathname === '/opportunities/pipelines') return resp({ pipelines: pipesNow() });
    if (u.pathname === '/conversations/messages/export') return resp({ messages: CALLS, nextCursor: null });
    return resp({ message: 'not in fixture' }, 404);
  }
  if (u.host === 'api.servicem8.com') {
    sm8Calls.push(method + ' ' + u.pathname);
    if (method !== 'GET') throw new Error('NON-GET REQUEST TO SERVICEM8: ' + method + ' ' + u.pathname);
    const key = opts && opts.headers && opts.headers['X-API-Key'];
    if (!key) return resp({ message: 'no api key' }, 401);
    const filter = u.searchParams.get('$filter');
    if (filter && state.sm8RejectFilter) return resp('Record Filter method not supported', 400);
    if (state.sm8Fail && u.pathname.endsWith('/job.json')) return resp('server error', 500);
    const after = filter && (filter.match(/^edit_date gt '([^']+)'$/) || [])[1];
    const since = (rows) => (after ? rows.filter((r) => !r.edit_date || r.edit_date > after) : rows);
    const jcRows = LCS.sm8.jc.map((c) => ({ ...c, edit_date: (LCS.sm8.jobs.find((j) => j.uuid === c.job_uuid) || {}).edit_date }));
    const routes = {
      '/api_1.0/job.json': () => since(LCS.sm8.jobs),
      '/api_1.0/jobcontact.json': () => since(jcRows),
      '/api_1.0/companycontact.json': () => LCS.sm8.cc,
      '/api_1.0/category.json': () => LCS.sm8.categories,
    };
    const r = routes[u.pathname];
    return r ? resp(r()) : resp({ message: 'not in fixture' }, 404);
  }
  if (u.host === 'graph.facebook.com') {
    metaCalls.push(method + ' ' + u.pathname);
    if (method !== 'GET') throw new Error('NON-GET REQUEST TO META: ' + method + ' ' + u.pathname);
    if (!u.searchParams.get('access_token')) return resp({ error: { message: 'An access token is required' } }, 400);
    if (state.metaFail) return resp({ error: { message: 'Error validating access token: Session has expired' } }, 400);
    if (!/^\/v\d+\.\d+\/act_\d+\/insights$/.test(u.pathname)) return resp({ error: { message: 'not in fixture' } }, 404);
    const tr = JSON.parse(u.searchParams.get('time_range') || '{}');
    return resp({ data: metaInsights(tr.since, tr.until) });
  }
  if (u.host === 'lcs.test') {
    // Vercel's login wall on a protected domain: a 302 to vercel.com/sso-api.
    if (state.ssoWall && !(opts && opts.headers && opts.headers['x-vercel-protection-bypass'])) {
      return { ok: false, status: 302, headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://vercel.com/sso-api?url=x' : null) }, json: async () => ({}), text: async () => '' };
    }
    if (u.pathname === '/report.html') return resp(fs.readFileSync(path.join(ROOT, 'report.html'), 'utf8'));
    const h = state.handlers[u.pathname];
    if (!h) return resp('not found', 404);
    const res = await state.run(h, Object.fromEntries(u.searchParams));
    return resp(res.body, res.statusCode);
  }
  throw new Error('unexpected fetch in fixture: ' + url);
}


module.exports = {
  buildFixture, fakeFetch, state, ghlCalls, sm8Calls, metaCalls, metaInsights, ukDay, PIPES, STAGE_MAP, TAG, LCS,
  get FIX() { return FIX; },
};
