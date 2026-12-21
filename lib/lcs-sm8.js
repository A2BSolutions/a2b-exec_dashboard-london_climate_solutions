/**
 * LCS ServiceM8 leg: quotes, jobs won and revenue.
 *
 * LCS works a lead in GHL until it is Qualified, then moves it to ServiceM8,
 * where the survey, quote, job and invoice live. This module pulls ServiceM8's
 * jobs and links each one to the GHL lead it came from, so revenue can be
 * split by the offer and channel the lead arrived on.
 *
 * LINK RULE (also restated in api/sanity-check.js): a job belongs to a GHL
 * lead when any email or phone on the job's contacts (job contacts, then the
 * client's contacts) equals the GHL contact's email or phone. Emails compare
 * lower-cased; phones compare on their last 10 digits after a leading 44 is
 * turned back into 0, so "+44 7700 900123" and "07700900123" match. An email
 * match beats a phone match. If several GHL cards share the contact, the job
 * goes to the latest card created on or before the job date (plus one day),
 * else the earliest card.
 *
 * READ-ONLY BY CONSTRUCTION: sm8Get issues GET requests and nothing else.
 * Contact details are used server-side for matching only. They never leave
 * this function: no email or phone is put in any payload.
 */

'use strict';

const SM8_BASE = 'https://api.servicem8.com/api_1.0';
const CACHE_MS = 5 * 60 * 1000;
const DAY = 86400000;

const WON_STATUSES = ['Work Order', 'Completed'];

// ---------------------------------------------------------------------------
// Fetch (GET only) + 5-minute cache
// ---------------------------------------------------------------------------
async function sm8Get(key, path, params) {
  const url = new URL(`${SM8_BASE}/${path}`);
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) url.searchParams.set(k, v);
  const r = await fetch(url.toString(), {
    method: 'GET',
    headers: { 'X-API-Key': key, Accept: 'application/json' },
  });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw new Error(`${path} -> HTTP ${r.status} ${String(text).slice(0, 160)}`);
  }
  const body = await r.json();
  return Array.isArray(body) ? body : [];
}

/** A collection edited since `sinceDay`. ServiceM8's api_1.0 accepts only
 *  eq/gt/lt in $filter ('ge' now returns HTTP 400), so this asks for edit_date
 *  gt the day before. On a 400 it falls back to the whole collection: the
 *  filter only shrinks the transfer, it never decides what is counted. */
async function sm8Since(key, path, sinceDay) {
  if (sinceDay) {
    const from = new Date(Date.parse(sinceDay + 'T00:00:00Z') - DAY).toISOString().slice(0, 10) + ' 00:00:00';
    try {
      return { rows: await sm8Get(key, path, { $filter: `edit_date gt '${from}'` }), filtered: true };
    } catch (e) {
      if (!/HTTP 400/.test(String((e && e.message) || e))) throw e;
    }
  }
  return { rows: await sm8Get(key, path), filtered: false };
}

let _cache = null;

/** Every job edited since the day before launch (a job created after launch
 *  is always in this set), their contacts, client contacts and categories. */
async function fetchAll(key, sinceDay, { fresh } = {}) {
  if (!fresh && _cache && _cache.sinceDay === sinceDay && Date.now() - _cache.at < CACHE_MS) {
    return { ..._cache.data, cacheHit: true };
  }
  const started = Date.now();
  const [jobs, jobContacts, categories] = await Promise.all([
    sm8Since(key, 'job.json', sinceDay),
    sm8Since(key, 'jobcontact.json', sinceDay),
    sm8Get(key, 'category.json'),
  ]);
  // Client contacts can be older than the job, so they are fetched whole. A
  // failure here only narrows matching to job contacts; it is reported.
  let companyContacts = [];
  let companyContactsError = '';
  try { companyContacts = await sm8Get(key, 'companycontact.json'); } catch (e) { companyContactsError = String((e && e.message) || e); }

  const data = {
    jobs: jobs.rows,
    jobContacts: jobContacts.rows,
    companyContacts,
    categories,
    meta: {
      jobsFetched: jobs.rows.length,
      jobFilter: jobs.filtered ? `edit_date after ${sinceDay} minus 1 day` : 'none (filter refused, whole collection)',
      jobContactsFetched: jobContacts.rows.length,
      companyContactsFetched: companyContacts.length,
      companyContactsError,
      categories: categories.length,
      fetchMs: Date.now() - started,
      fetchedAt: new Date().toISOString(),
    },
  };
  _cache = { at: Date.now(), sinceDay, data };
  return { ...data, cacheHit: false };
}

// ---------------------------------------------------------------------------
// Keys and dates
// ---------------------------------------------------------------------------
function emailKey(v) {
  const s = String(v || '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s : '';
}
function phoneKey(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('44')) d = '0' + d.slice(2);
  if (d.startsWith('00')) d = d.slice(1); // "+44 (0)7…" → 4407… → 007… → 07…
  return d.length >= 10 ? d.slice(-10) : '';
}

/** ServiceM8 timestamps are "YYYY-MM-DD HH:MM:SS", UTC (as JCPS verified on
 *  its live account). "0000-00-00 …" means empty. */
function sm8Ms(v) {
  const s = String(v || '').trim();
  if (!s || s.startsWith('0000-00-00')) return null;
  const t = Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
  return isFinite(t) ? t : null;
}
function isActive(j) { return j.active === undefined || j.active === null || j.active === 1 || j.active === '1'; }
function flag(v) { return v === true || v === 1 || v === '1'; }
function status(s) {
  const t = String(s || '').trim();
  const known = ['Quote', 'Work Order', 'Completed', 'Unsuccessful'].find((k) => k.toLowerCase() === t.toLowerCase());
  return known || t || 'Unknown';
}

// ---------------------------------------------------------------------------
// Normalise jobs (contact keys attached, kept server-side)
// ---------------------------------------------------------------------------
function normaliseJobs(data, ukDay) {
  const cat = {};
  for (const c of data.categories || []) if (c && c.uuid) cat[c.uuid] = c.name || '';
  const jc = {};
  for (const c of data.jobContacts || []) {
    if (!c || !c.job_uuid || !isActive(c)) continue;
    (jc[c.job_uuid] = jc[c.job_uuid] || []).push(c);
  }
  const cc = {};
  for (const c of data.companyContacts || []) {
    if (!c || !c.company_uuid || !isActive(c)) continue;
    (cc[c.company_uuid] = cc[c.company_uuid] || []).push(c);
  }
  const out = [];
  let deleted = 0;
  for (const j of data.jobs || []) {
    if (!isActive(j)) { deleted += 1; continue; } // deleted in ServiceM8
    const contacts = (jc[j.uuid] || []).concat(cc[j.company_uuid] || []);
    const emails = new Set();
    const phones = new Set();
    for (const c of contacts) {
      const e = emailKey(c.email);
      if (e) emails.add(e);
      for (const p of [c.mobile, c.phone]) { const k = phoneKey(p); if (k) phones.add(k); }
    }
    const first = (jc[j.uuid] || [])[0] || (cc[j.company_uuid] || [])[0] || {};
    const createdMs = sm8Ms(j.date);
    const quoteMs = sm8Ms(j.quote_date);
    const workOrderMs = sm8Ms(j.work_order_date);
    const completionMs = sm8Ms(j.completion_date);
    out.push({
      uuid: j.uuid,
      jobId: String(j.generated_job_id || j.uuid || ''),
      status: status(j.status),
      value: Math.round((parseFloat(j.total_invoice_amount) || 0) * 100) / 100,
      quoteSent: flag(j.quote_sent),
      category: cat[j.category_uuid] || '',
      contactName: [first.first, first.last].filter(Boolean).join(' ').trim(),
      createdMs, quoteMs, workOrderMs, completionMs,
      created: createdMs ? ukDay(createdMs) : '',
      quoteDay: quoteMs ? ukDay(quoteMs) : '',
      workOrderDay: workOrderMs ? ukDay(workOrderMs) : '',
      completionDay: completionMs ? ukDay(completionMs) : '',
      _emails: [...emails],
      _phones: [...phones],
    });
  }
  return { jobs: out, deleted };
}

/** Revenue date for a job under a basis, or null if it is not revenue. */
function revenueDate(job, basis) {
  if (basis === 'completed') {
    if (job.status !== 'Completed') return null;
    return job.completionDay ? { day: job.completionDay, ms: job.completionMs, basis: 'completion date' }
      : { day: job.created, ms: job.createdMs, basis: 'job date (no completion date)' };
  }
  if (!WON_STATUSES.includes(job.status)) return null;
  if (job.workOrderDay) return { day: job.workOrderDay, ms: job.workOrderMs, basis: 'work order date' };
  if (job.completionDay) return { day: job.completionDay, ms: job.completionMs, basis: 'completion date (no work order date)' };
  return { day: job.created, ms: job.createdMs, basis: 'job date (no work order date)' };
}

// ---------------------------------------------------------------------------
// Link jobs to GHL leads
// ---------------------------------------------------------------------------
function pickCard(cards, job) {
  if (cards.length === 1) return cards[0];
  const sorted = cards.slice().sort((a, b) => (a.createdMs || 0) - (b.createdMs || 0) || String(a.id).localeCompare(String(b.id)));
  if (job.createdMs) {
    const before = sorted.filter((c) => (c.createdMs || 0) <= job.createdMs + DAY);
    if (before.length) return before[before.length - 1];
  }
  return sorted[0];
}

/**
 * Attach jobs to records (mutates records: adds .jobs and re-derives group,
 * value and dates from ServiceM8). Returns the jobs with their link.
 */
function link(records, jobs) {
  const byEmail = {};
  const byPhone = {};
  for (const r of records) {
    r.jobs = [];
    if (r._email) (byEmail[r._email] = byEmail[r._email] || []).push(r);
    if (r._phone) (byPhone[r._phone] = byPhone[r._phone] || []).push(r);
  }
  const linked = [];
  for (const j of jobs) {
    const viaEmail = new Set();
    for (const e of j._emails) for (const r of byEmail[e] || []) viaEmail.add(r);
    const viaPhone = new Set();
    for (const p of j._phones) for (const r of byPhone[p] || []) viaPhone.add(r);
    const pool = viaEmail.size ? [...viaEmail] : [...viaPhone];
    const card = pool.length ? pickCard(pool, j) : null;
    // Email and phone point at different cards with nothing in common.
    const ambiguous = viaEmail.size > 0 && viaPhone.size > 0 && ![...viaPhone].some((r) => viaEmail.has(r));
    const row = { ...j, leadId: card ? card.id : '', matchedBy: card ? (viaEmail.size ? 'email' : 'phone') : '', ambiguous };
    if (card) card.jobs.push(row);
    linked.push(row);
  }
  return linked;
}

/** Re-derive a linked record's group from its ServiceM8 jobs. */
function applyJobs(r) {
  const jobs = r.jobs || [];
  if (!jobs.length) return;
  const won = jobs.filter((j) => WON_STATUSES.includes(j.status));
  const quoted = jobs.filter((j) => j.status === 'Quote' && j.quoteSent);
  const open = jobs.filter((j) => j.status === 'Quote');
  const before = r.group;
  if (won.length) {
    r.group = 'won';
    r.value = Math.round(won.reduce((a, j) => a + j.value, 0) * 100) / 100;
  } else if (quoted.length) {
    r.group = 'quoted';
    r.value = Math.round(quoted.reduce((a, j) => a + j.value, 0) * 100) / 100;
  } else if (open.length) {
    r.group = 'survey'; // in ServiceM8, no quote sent yet
    r.value = 0;
  } else {
    r.group = 'lost'; // every job Unsuccessful
    r.value = 0;
  }
  r.mismatch = false;
  r.ghlBehind = before === 'lost' && r.group !== 'lost';
  // ServiceM8 sets quote_date when a job enters Quote status, sent or not
  // (live: every new Quote job has it). Only a sent quote, or a job that went
  // on to Work Order or Completed, counts as quoted.
  const sent = jobs.filter((j) => j.quoteSent || WON_STATUSES.includes(j.status));
  const q = sent.map((j) => j.quoteMs).filter(Boolean);
  if (q.length) r.quotedMs = Math.min(...q);
  r.reachedQuote = r.reachedQuote || sent.length > 0;
  r.reachedSurvey = true;
  const w = won.map((j) => j.workOrderMs || j.completionMs).filter(Boolean);
  r.wonMs = w.length ? Math.min(...w) : null;
}

module.exports = {
  SM8_BASE, WON_STATUSES, fetchAll, normaliseJobs, link, applyJobs, revenueDate, emailKey, phoneKey, sm8Ms,
  _resetCache: () => { _cache = null; },
};
