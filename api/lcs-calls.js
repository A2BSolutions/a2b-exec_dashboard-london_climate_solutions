/**
 * London Climate Solutions — CRM call activity for the executive report.
 * GET /api/lcs-calls?client=<token>&start=YYYY-MM-DD&end=YYYY-MM-DD   (end inclusive, UK days)
 *
 * Pulls every phone call logged in GHL (channel=Call) for the period via the
 * bulk export endpoint and ships an aggregate: total / outbound / inbound,
 * answered vs no-answer, talk time, and a per-day breakdown (UK days).
 * Only calls through LCS's GHL number are logged; calls from a personal
 * mobile never reach GHL.
 *
 * Read-only throughout: GET requests only, nothing is written to GHL.
 *
 * Env vars (Vercel):
 *   GHL_PIT          Private Integration Token (LCS sub-account, read-only
 *                    scopes incl. conversations/message.readonly)
 *   GHL_LOCATION_ID  LCS sub-account id
 *   CLIENT_TOKENS    same allow-list as the other functions
 */

'use strict';

const { ukDay } = require('../lib/lcs-core');

const BASE = 'https://services.leadconnectorhq.com';

function iso(d) { return d.toISOString().slice(0, 10); }

async function fetchCalls(pit, locationId, start, endExclusive) {
  const out = [];
  let cursor = null, pages = 0, truncated = false;
  do {
    let url = `${BASE}/conversations/messages/export?locationId=${encodeURIComponent(locationId)}`
      + `&channel=Call&startDate=${start}&endDate=${endExclusive}`
      + `&limit=1000&sortBy=createdAt&sortOrder=desc`;
    if (cursor) url += `&cursor=${encodeURIComponent(cursor)}`;
    const r = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${pit}`, Version: '2021-07-28', Accept: 'application/json' },
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = (body && (body.message || body.error)) || `HTTP ${r.status}`;
      throw new Error(`messages/export -> ${Array.isArray(msg) ? msg.join('; ') : msg}`);
    }
    out.push(...(body.messages || []));
    cursor = body.nextCursor || null;
    pages += 1;
  } while (cursor && pages < 10);
  if (cursor) truncated = true;
  return { messages: out, truncated };
}

function aggregate(msgs, start, endExclusive) {
  // The export is fetched a day wider each side (its dates are UTC and
  // date-granular); filter strictly here on the UK day of each call.
  const calls = msgs.filter((m) => {
    const d = ukDay(m.dateAdded);
    return d >= start && d < endExclusive;
  });
  const agg = {
    total: 0, outbound: 0, inbound: 0,
    answered: 0, noAnswer: 0, other: 0,
    talkSec: 0, answeredWithDuration: 0,
  };
  const byDay = {};
  for (const m of calls) {
    const day = ukDay(m.dateAdded);
    const dir = m.direction === 'inbound' ? 'inbound' : 'outbound';
    const call = (m.meta && m.meta.call) || {};
    const status = String(call.status || m.status || '').toLowerCase();
    const answered = status === 'completed';
    agg.total += 1;
    agg[dir] += 1;
    if (answered) agg.answered += 1;
    else if (status === 'no-answer' || status === 'voicemail' || status === 'busy') agg.noAnswer += 1;
    else agg.other += 1;
    const dur = Number(call.duration);
    if (answered && isFinite(dur) && dur > 0) { agg.talkSec += dur; agg.answeredWithDuration += 1; }
    if (!byDay[day]) byDay[day] = { d: day, out: 0, inb: 0, ans: 0, sec: 0 };
    byDay[day][dir === 'inbound' ? 'inb' : 'out'] += 1;
    if (answered) byDay[day].ans += 1;
    if (answered && isFinite(dur) && dur > 0) byDay[day].sec += dur;
  }
  return {
    ...agg,
    avgSec: agg.answeredWithDuration > 0 ? Math.round(agg.talkSec / agg.answeredWithDuration) : 0,
    byDay: Object.values(byDay).sort((a, b) => (a.d < b.d ? 1 : -1)),
  };
}

module.exports = async (req, res) => {
  const q = req.query || {};
  const allowed = (process.env.CLIENT_TOKENS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!q.client || !allowed.includes(q.client)) {
    res.status(403).json({ error: 'Invalid client token' });
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.start || '') || !/^\d{4}-\d{2}-\d{2}$/.test(q.end || '')) {
    res.status(400).json({ error: 'start and end (YYYY-MM-DD, end inclusive) are required' });
    return;
  }

  const pit = process.env.GHL_PIT;
  const locationId = process.env.GHL_LOCATION_ID;
  if (!pit || !locationId) {
    // No silent degradation: the page shows an OFFLINE chip from this.
    res.status(200).json({
      source: 'ghl-calls', configured: false,
      error: 'GHL_PIT / GHL_LOCATION_ID not set in this deployment',
      hint: 'Add GHL_PIT + GHL_LOCATION_ID in Vercel env vars (Production and Preview), then redeploy.',
      generatedAt: new Date().toISOString(),
    });
    return;
  }

  try {
    const DAY = 86400000;
    const endEx = new Date(new Date(`${q.end}T00:00:00Z`).getTime() + DAY);
    const from = new Date(new Date(`${q.start}T00:00:00Z`).getTime() - DAY);
    const got = await fetchCalls(pit, locationId, iso(from), iso(new Date(endEx.getTime() + DAY)));
    const agg = aggregate(got.messages, q.start, iso(endEx));
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.status(200).json({
      source: 'ghl-calls', configured: true,
      range: { start: q.start, end: q.end },
      ...agg,
      truncated: got.truncated,
      generatedAt: new Date().toISOString(),
    });
  } catch (e) {
    res.status(200).json({
      source: 'ghl-calls', configured: true,
      error: String((e && e.message) || e),
      generatedAt: new Date().toISOString(),
    });
  }
};
