/**
 * Fake GHL for offline tests and the local preview server. Answers like GHL's
 * /opportunities/search (paged), /opportunities/pipelines and
 * /conversations/messages/export, and THROWS on any non-GET to GHL.
 * Invented records only: no client data, no secrets.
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
  out.push(card({ id: 'e-finance', name: 'Finance Lead', created: d(2), stage: 's-new', tags: ['offer 4 - finance'], source: 'facebook' }));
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

// ------------------------------------------------------------ fake fetch --
const ghlCalls = [];
let FIX = buildFixture(process.env.FIXTURE_CARDS ? Number(process.env.FIXTURE_CARDS) : undefined);
function resp(body, status) {
  const st = status || 200;
  return { ok: st < 300, status: st, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
}
const state = { handlers: {}, duplicateAcrossPages: false };
async function fakeFetch(url, opts) {
  const u = new URL(url);
  const method = String((opts && opts.method) || 'GET').toUpperCase();
  if (u.host === 'services.leadconnectorhq.com') {
    ghlCalls.push(method + ' ' + u.pathname);
    if (method !== 'GET') throw new Error('NON-GET REQUEST TO GHL: ' + method + ' ' + u.pathname);
    if (u.pathname === '/opportunities/search') {
      const page = Number(u.searchParams.get('page') || 1), limit = Number(u.searchParams.get('limit') || 20);
      let slice = FIX.slice((page - 1) * limit, page * limit);
      if (state.duplicateAcrossPages && page === 2) slice = [FIX[0]].concat(slice.slice(1));
      return resp({ opportunities: slice, meta: { total: FIX.length } });
    }
    if (u.pathname === '/opportunities/pipelines') return resp({ pipelines: PIPES });
    if (u.pathname === '/conversations/messages/export') return resp({ messages: CALLS, nextCursor: null });
    return resp({ message: 'not in fixture' }, 404);
  }
  if (u.host === 'lcs.test') {
    if (u.pathname === '/report.html') return resp(fs.readFileSync(path.join(ROOT, 'report.html'), 'utf8'));
    const h = state.handlers[u.pathname];
    if (!h) return resp('not found', 404);
    const res = await state.run(h, Object.fromEntries(u.searchParams));
    return resp(res.body, res.statusCode);
  }
  throw new Error('unexpected fetch in fixture: ' + url);
}


module.exports = { buildFixture, fakeFetch, state, ghlCalls, ukDay, PIPES, STAGE_MAP, TAG, get FIX() { return FIX; } };
