/**
 * Automated sanity check for the London Climate Solutions executive report.
 * GET /api/sanity-check?client=<token>            → JSON verdict (always 200)
 * GET /api/sanity-check?client=<token>&strict=1   → 503 on failure (for uptime monitors)
 *
 * What it verifies on every run:
 *   1. LIVENESS — GHL answers with the real token; every opportunity was fetched
 *      (fetched == the API's own total); the configured pipelines are present;
 *      every stage on the board is mapped by id (a stage added in GHL fails
 *      here until it is mapped in lib/lcs-config.js).
 *   2. CORRECTNESS — for month-to-date, last month and since launch, re-derives
 *      the headline numbers INDEPENDENTLY from the raw GHL opportunities and
 *      raw ServiceM8 jobs (its own link rule, won rule and date logic, restated
 *      here, not imported) and diffs them against the payload; then checks
 *      every breakdown sums back to its total (offers, drill-downs, stages,
 *      channels, paid leads, recon, chart series), and that every ServiceM8
 *      job in range is in exactly one bucket (A2B lead, older lead, no lead).
 *   3. SERVING — the page, and the GHL / ads / calls endpoints, respond. An ad
 *      platform that is not connected yet (Meta: access pending) is a warning,
 *      not a failure; a connected platform that errors is a failure.
 *
 * Any mismatch names the exact figure, so a failure is actionable in one read.
 * Deterministic on purpose: reconciliation is arithmetic.
 * Read-only: GET requests to GHL and ServiceM8 only.
 */

'use strict';

const core = require('../lib/lcs-core');
const sm8lib = require('../lib/lcs-sm8');
const CFG = require('../lib/lcs-config');

const DAY = 86400000;
const near = (a, b) => Math.abs((a || 0) - (b || 0)) < 0.02;
const sum = (xs, f) => xs.reduce((a, x) => a + (f ? f(x) : x), 0);

// UK calendar day, written independently of lib/lcs-core.
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });
function ukDay(v) {
  if (v === null || v === undefined || v === '') return '';
  const d = typeof v === 'number' || /^\d{10,13}$/.test(String(v)) ? new Date(Number(v)) : new Date(String(v));
  return isNaN(d.getTime()) ? '' : fmt.format(d);
}

// The won rule and date basis, restated from the README rather than imported.
const STATUS_RULE = CFG.WON_RULE === 'status';
const WON_STAGES = new Set(Object.keys(CFG.STAGE_GROUP).filter((k) => CFG.STAGE_GROUP[k] === 'won'));
function isWon(o) {
  return STATUS_RULE ? String(o.status || '').toLowerCase() === 'won' : WON_STAGES.has(o.pipelineStageId);
}
function wonDay(o) {
  const f = CFG.FIELDS.wonDate && (o.customFields || []).find((c) => c.id === CFG.FIELDS.wonDate);
  const fv = f && (f.fieldValueString || f.fieldValueDate || f.fieldValue || f.value);
  if (fv) {
    const s = String(fv);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = ukDay(/^\d{10,13}$/.test(s) ? Number(s) : s);
    if (d) return d;
  }
  if (STATUS_RULE && o.lastStatusChangeAt) return ukDay(o.lastStatusChangeAt);
  const ts = ((o.stageTime && o.stageTime.stages) || [])
    .filter((s) => WON_STAGES.has(s.stageId) && Number(s.lastEventStartTime))
    .map((s) => Number(s.lastEventStartTime));
  if (ts.length) return ukDay(Math.min(...ts));
  return ukDay(o.lastStageChangeAt || o.updatedAt || o.createdAt);
}

// ---- ServiceM8, restated from the README rather than imported -------------
const VIA_SM8 = CFG.REVENUE_SOURCE === 'servicem8';
const sm8Time = (v) => {
  const s = String(v || '').trim();
  if (!s || s.startsWith('0000')) return null;
  const t = Date.parse(s.replace(' ', 'T') + 'Z');
  return isFinite(t) ? t : null;
};
const mail = (v) => { const s = String(v || '').trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s : ''; };
function tel(v) {
  let d = String(v || '').replace(/[^0-9]/g, '');
  d = d.replace(/^00/, '');
  if (d.slice(0, 2) === '44') d = '0' + d.slice(2);
  d = d.replace(/^00/, '0');
  return d.length >= 10 ? d.slice(d.length - 10) : '';
}
const live = (x) => !(x.active === 0 || x.active === '0');
// A quote counts as sent only on ServiceM8's quote_sent flag, or once the job
// went on to Work Order or Completed. quote_date alone is not proof: ServiceM8
// sets it on every job created in Quote status.
const sentOrWon = (j) => j.quote_sent === true || j.quote_sent === 1 || j.quote_sent === '1'
  || ['work order', 'completed'].includes(String(j.status || '').trim().toLowerCase());
/** jobUuid → raw GHL opportunity (or null), by the documented link rule. */
function linkJobs(rawOpps, d) {
  const em = {}, ph = {};
  for (const o of rawOpps) {
    const c = o.contact || {};
    const e = mail(c.email), p = tel(c.phone);
    if (e) (em[e] = em[e] || []).push(o);
    if (p) (ph[p] = ph[p] || []).push(o);
  }
  const contactsOf = {};
  for (const c of d.jobContacts) if (live(c)) (contactsOf['j' + c.job_uuid] = contactsOf['j' + c.job_uuid] || []).push(c);
  for (const c of d.companyContacts) if (live(c)) (contactsOf['c' + c.company_uuid] = contactsOf['c' + c.company_uuid] || []).push(c);
  const out = {};
  for (const j of d.jobs.filter(live)) {
    const cs = (contactsOf['j' + j.uuid] || []).concat(contactsOf['c' + j.company_uuid] || []);
    let pool = [];
    for (const c of cs) pool = pool.concat(em[mail(c.email)] || []);
    if (!pool.length) for (const c of cs) pool = pool.concat(ph[tel(c.mobile)] || [], ph[tel(c.phone)] || []);
    pool = [...new Set(pool)].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || String(a.id).localeCompare(String(b.id)));
    const jt = sm8Time(j.date);
    const early = jt ? pool.filter((o) => Date.parse(o.createdAt) <= jt + DAY) : [];
    out[j.uuid] = early.length ? early[early.length - 1] : (pool[0] || null);
  }
  return out;
}
/** Revenue day for a raw job under a basis, or '' if it is not revenue. */
function jobDay(j, basis) {
  const st = String(j.status || '').toLowerCase();
  if (basis === 'completed') return st === 'completed' ? ukDay(sm8Time(j.completion_date) || sm8Time(j.date)) : '';
  if (st !== 'work order' && st !== 'completed') return '';
  return ukDay(sm8Time(j.work_order_date) || sm8Time(j.completion_date) || sm8Time(j.date));
}

function ranges() {
  const today = fmt.format(new Date());
  const [y, m] = today.split('-').map(Number);
  const iso = (d) => d.toISOString().slice(0, 10);
  const mStart = iso(new Date(Date.UTC(y, m - 1, 1)));
  const lmStart = iso(new Date(Date.UTC(y, m - 2, 1)));
  const lmEnd = iso(new Date(Date.UTC(y, m - 1, 1) - DAY));
  return [
    { label: 'month-to-date', start: mStart, end: today },
    { label: 'last-month', start: lmStart, end: lmEnd },
    { label: 'since-launch', start: CFG.HISTORY_START, end: today },
  ];
}

module.exports = async (req, res) => {
  const q = req.query || {};
  const allowed = (process.env.CLIENT_TOKENS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!q.client || !allowed.includes(q.client)) {
    res.status(403).json({ error: 'Invalid client token' });
    return;
  }

  const checks = [];
  const add = (name, ok, detail, warn) => checks.push({ name, ok: !!ok, warn: !!warn, detail: detail || '' });

  // ---- 1. liveness ---------------------------------------------------------
  const pit = process.env.GHL_PIT, loc = process.env.GHL_LOCATION_ID;
  let data = null;
  if (!pit || !loc) {
    add('GHL configured', false, 'GHL_PIT / GHL_LOCATION_ID not set in this deployment');
  } else {
    try {
      data = await core.fetchAll(pit, loc, { fresh: q.fresh === '1' });
      add('GHL live', true, `${data.meta.fetched} opportunities in ${data.meta.pages} pages, ${data.meta.fetchMs} ms${data.cacheHit ? ' (cached)' : ''}`);
    } catch (e) {
      add('GHL live', false, String((e && e.message) || e));
    }
  }

  let sm8Data = null;
  let sm8State = null;
  if (VIA_SM8) {
    const key = process.env.SERVICEM8_API_KEY;
    if (!key) {
      sm8State = { configured: false, ok: false };
      add('ServiceM8 connected', true, 'not connected yet: SERVICEM8_API_KEY is not set, so the page shows quotes, jobs won and revenue as NOT CONNECTED', true);
    } else {
      try {
        sm8Data = await sm8lib.fetchAll(key, CFG.HISTORY_START, { fresh: q.fresh === '1' });
        const mm = sm8Data.meta;
        add('ServiceM8 live', true, `${mm.jobsFetched} jobs (${mm.jobFilter}), ${mm.jobContactsFetched} job contacts, ${mm.companyContactsFetched} client contacts, ${mm.fetchMs} ms${sm8Data.cacheHit ? ' (cached)' : ''}`);
        add('ServiceM8 client contacts readable', true,
          mm.companyContactsError ? `client contacts failed (${mm.companyContactsError}): jobs match on job contacts only` : 'yes', !!mm.companyContactsError);
      } catch (e) {
        sm8State = { configured: true, ok: false, error: String((e && e.message) || e) };
        add('ServiceM8 live', false, sm8State.error);
      }
    }
  }

  if (data) {
    const m = data.meta;
    add('every opportunity fetched (fetched == API total)', m.fetched === m.apiTotal && m.complete, `${m.fetched} of ${m.apiTotal}`);

    const pipes = data.pipelines || [];
    const pipeFilter = Object.keys(CFG.PIPELINES);
    const included = (pid) => !pipeFilter.length || pipeFilter.includes(pid);
    const pipeIds = pipes.map((p) => p.id);
    const missing = pipeFilter.filter((id) => !pipeIds.includes(id));
    add('configured pipelines present', missing.length === 0,
      missing.length ? `missing: ${missing.join(', ')}`
        : (pipeFilter.length ? Object.values(CFG.PIPELINES).join(' + ') : `no filter set: all ${pipes.length} pipeline(s) count`));

    const unmappedBoard = [];
    for (const p of pipes) {
      if (!included(p.id)) continue;
      for (const s of p.stages || []) if (!CFG.STAGE_GROUP[s.id]) unmappedBoard.push(`${p.name} → ${s.name} (${s.id})`);
    }
    add('every board stage is mapped', unmappedBoard.length === 0,
      unmappedBoard.length ? `add to lib/lcs-config.js STAGE_GROUP: ${unmappedBoard.join('; ')}` : 'all stages mapped by id');

    if (pipeFilter.length) {
      const otherPipes = pipes.filter((p) => !included(p.id)).map((p) => p.name);
      add('no unexpected pipelines', true,
        otherPipes.length ? `pipeline(s) in GHL not in the report: ${otherPipes.join(', ')}` : 'none', otherPipes.length > 0);
    } else {
      add('pipeline filter decided', true,
        pipes.length > 1 ? `no PIPELINES filter yet: ${pipes.map((p) => p.name).join(', ')} all count (D3)` : 'one pipeline in the location',
        pipes.length > 1);
    }

    // ---- 2. correctness ----------------------------------------------------
    const tests = new Set(CFG.TEST_OPPORTUNITY_IDS);
    const raw = data.raw.filter((o) => !tests.has(o.id) && included(o.pipelineId));
    const testsFound = data.raw.filter((o) => tests.has(o.id)).length;
    add('test opportunities excluded', true, `${testsFound} of ${CFG.TEST_OPPORTUNITY_IDS.length} listed test cards present and left out`);

    const { records } = core.normalise(data.raw, data.pipelines);
    add('records after exclusions == raw recompute', records.length === raw.length, `${records.length} vs ${raw.length}`);
    if (sm8Data) sm8State = { configured: true, ok: true, ...core.attachServiceM8(records, sm8Data) };
    const link = sm8Data ? linkJobs(raw, sm8Data) : {};
    const liveJobs = sm8Data ? sm8Data.jobs.filter(live) : [];
    const launchLead = (o) => !CFG.REVENUE_LAUNCH_LEADS_ONLY || ukDay(o.createdAt) >= CFG.HISTORY_START;
    if (sm8Data) {
      const mine = sm8State.jobs;
      const diff = mine.filter((j) => ((link[j.uuid] && link[j.uuid].id) || '') !== j.leadId);
      add('ServiceM8 jobs link to the same GHL leads (independent recompute)', diff.length === 0 && mine.length === liveJobs.length,
        diff.length ? `differs for job(s) ${diff.slice(0, 8).map((j) => j.jobId).join(', ')}` : `${mine.length} live jobs, ${mine.filter((j) => j.leadId).length} linked to a GHL lead`);
    }

    for (const r of ranges()) {
      const p = core.buildPayload(records, r.start, r.end, { recon: true, sm8: sm8State });
      const L = `${r.label} (${r.start} → ${r.end})`;
      const inR = (d) => d && d >= r.start && d <= r.end;

      // independent recompute from the raw opportunities
      const leads = raw.filter((o) => inR(ukDay(o.createdAt)));
      let wonN, rev;
      if (VIA_SM8) {
        const ws = liveJobs.filter((j) => link[j.uuid] && launchLead(link[j.uuid]) && inR(jobDay(j, CFG.REVENUE_BASIS)));
        wonN = ws.length;
        rev = sum(ws, (j) => parseFloat(j.total_invoice_amount) || 0);
      } else {
        const ws = raw.filter((o) => isWon(o) && launchLead(o) && inR(wonDay(o)));
        wonN = ws.length;
        rev = sum(ws, (o) => Number(o.monetaryValue) || 0);
      }
      add(`${L}: leads == raw recompute`, p.totals.jobCount === leads.length, `${p.totals.jobCount} vs ${leads.length}`);
      add(`${L}: jobs won == raw recompute`, p.totals.completedCount === wonN, `${p.totals.completedCount} vs ${wonN}`);
      add(`${L}: revenue won == raw recompute`, near(p.totals.completedRevenue, rev), `£${p.totals.completedRevenue} vs £${rev.toFixed(2)}`);
      if (VIA_SM8) {
        add(`${L}: revenue connection state is honest`, p.revenueConnected === !!(sm8State && sm8State.ok),
          p.revenueConnected ? 'ServiceM8 connected' : 'revenueConnected:false, page shows NOT CONNECTED');
      }
      if (VIA_SM8 && sm8Data) {
        const s8 = p.sm8 || {};
        const headline = s8[CFG.REVENUE_BASIS] || {};
        add(`${L}: ServiceM8 summary agrees with the headline`, headline.count === p.totals.completedCount && near(headline.value, p.totals.completedRevenue),
          `${CFG.REVENUE_BASIS}: ${headline.count} jobs £${headline.value}`);
        const all = liveJobs.filter((j) => inR(jobDay(j, CFG.REVENUE_BASIS)));
        add(`${L}: headline + other ServiceM8 work == every ServiceM8 job on the ${CFG.REVENUE_BASIS} basis`,
          headline.count + s8.otherWork.count === all.length && near(headline.value + s8.otherWork.value, sum(all, (j) => parseFloat(j.total_invoice_amount) || 0)),
          `${headline.count} + ${s8.otherWork.count} other = ${all.length} jobs`);
        const touch = liveJobs.filter((j) => [j.date, j.quote_date, j.work_order_date, j.completion_date].some((v) => inR(ukDay(sm8Time(v)))));
        add(`${L}: every ServiceM8 job in range is in one bucket`,
          s8.jobsInRange === touch.length && s8.linkedA2B + s8.linkedPreLaunch + s8.notLinked === s8.jobsInRange && (p.recon.sm8Jobs || []).length === touch.length,
          `${s8.jobsInRange} jobs: ${s8.linkedA2B} A2B leads, ${s8.linkedPreLaunch} older leads, ${s8.notLinked} no GHL lead`);
        const ids = (p.recon.revenueRows || []).map((x) => x.jobId);
        add(`${L}: no job counted twice`, new Set(ids).size === ids.length, `${ids.length} revenue job(s)`);
        // Leads that reached a quote: a sent (or won) ServiceM8 job, or GHL status Won.
        // Only valid while GHL has no quote/won stage of its own, which is LCS's board.
        const ghlQuoteStages = Object.values(CFG.STAGE_GROUP).some((g) => g === 'quoted' || g === 'won') || CFG.LOST_AFTER_QUOTE_STAGES.length;
        if (!ghlQuoteStages) {
          const sentLead = new Set(liveJobs.filter((j) => link[j.uuid] && sentOrWon(j)).map((j) => link[j.uuid].id));
          const q = leads.filter((o) => sentLead.has(o.id) || String(o.status || '').toLowerCase() === 'won').length;
          add(`${L}: quotes sent == leads with a sent or won ServiceM8 job (quote_date alone doesn't count)`, p.totals.quotesSent === q,
            `${p.totals.quotesSent} vs ${q}`);
        }
      }

      // every breakdown sums back to its total
      const bc = p.byCategory || [];
      add(`${L}: Σ revenue by offer == revenue won`,
        sum(bc, (x) => x.completed) === p.totals.completedCount && near(sum(bc, (x) => x.revenue), p.totals.completedRevenue),
        `${sum(bc, (x) => x.completed)} jobs / £${sum(bc, (x) => x.revenue).toFixed(2)}`);
      const badDrill = bc.filter((x) => !near(sum(x.customers || [], (c) => c.value), x.revenue) || (x.customers || []).length !== x.completed);
      add(`${L}: each offer's jobs sum to its revenue`, badDrill.length === 0,
        badDrill.map((x) => x.category).join('; ') || `${bc.length} offers exact`);
      const sl = p.revenueByServiceLine || [];
      add(`${L}: service-line rollup == totals`,
        sum(sl, (x) => x.completed) === p.totals.completedCount && near(sum(sl, (x) => x.revenue), p.totals.completedRevenue)
          && sum(sl, (x) => x.jobs) === p.totals.jobCount,
        `${sum(sl, (x) => x.jobs)} leads, ${sum(sl, (x) => x.completed)} won`);

      const t = p.pipeline.total;
      const groupsSum = t.new + t.contacting + t.inSurvey + t.inQuotes + t.closedWon + t.lost + t.unmapped;
      add(`${L}: pipeline stages add up to leads`, t.allLeads === p.totals.jobCount && groupsSum === t.allLeads,
        `${groupsSum} in stages, ${t.allLeads} in pipeline, ${p.totals.jobCount} leads`);
      add(`${L}: pipeline rows sum to total`, sum(p.pipeline.rows, (x) => x.allLeads) === t.allLeads && sum(p.pipeline.rows, (x) => x.closedWon) === t.closedWon,
        `${sum(p.pipeline.rows, (x) => x.allLeads)} vs ${t.allLeads}`);
      add(`${L}: no unmapped stages`, t.unmapped === 0 && p.hygiene.unmappedStages.length === 0, p.hygiene.unmappedStages.join('; ') || 'none');

      add(`${L}: GHL board replica (by stage) sums to leads`, sum(p.byStage, (x) => x.count) === p.totals.jobCount, `${sum(p.byStage, (x) => x.count)} cards`);
      add(`${L}: leads by channel, offer and day sum to leads`,
        sum(Object.values(p.leads.byChannel)) === p.totals.jobCount && sum(Object.values(p.leads.byOffer)) === p.totals.jobCount
          && sum(Object.values(p.leads.byDay)) === p.totals.jobCount,
        `channel ${sum(Object.values(p.leads.byChannel))}, offer ${sum(Object.values(p.leads.byOffer))}, days ${sum(Object.values(p.leads.byDay))}`);
      const paidByChannel = sum(CFG.PAID_CHANNELS, (c) => p.leads.byChannel[c] || 0);
      add(`${L}: paid leads == ${CFG.PAID_CHANNELS.join(' + ')} leads`,
        p.totals.paidLeads === paidByChannel && sum(Object.values(p.leads.paidByOffer)) === paidByChannel,
        `${p.totals.paidLeads} paid of ${p.totals.jobCount} leads`);
      const wbd = Object.values(p.wonByDay || {});
      add(`${L}: revenue chart series == revenue won`, near(sum(wbd, (x) => x.value), p.totals.completedRevenue) && sum(wbd, (x) => x.count) === p.totals.completedCount,
        `£${sum(wbd, (x) => x.value).toFixed(2)}`);
      const wbc = Object.values(p.wonByChannel || {});
      add(`${L}: wins by channel == jobs won`, sum(wbc, (x) => x.won) === p.totals.completedCount && near(sum(wbc, (x) => x.revenue), p.totals.completedRevenue),
        `${sum(wbc, (x) => x.won)} won`);
      // The page's paid ratios count only the ad platforms whose spend is live,
      // using these per-channel splits. They must add up, or a platform left out
      // of cost per lead or return would take the wrong leads or jobs with it.
      const wc = p.wonByChannel || {};
      const paidWonCh = sum(CFG.PAID_CHANNELS, (c) => (wc[c] || {}).won || 0);
      const paidRevCh = sum(CFG.PAID_CHANNELS, (c) => (wc[c] || {}).revenue || 0);
      add(`${L}: paid jobs won and revenue by channel == paid totals`,
        paidWonCh === p.totals.paidWon && near(paidRevCh, p.totals.paidRevenue),
        `${paidWonCh} won, £${paidRevCh.toFixed(2)} from ${CFG.PAID_CHANNELS.join(' + ')} leads`);
      const poc = p.leads.paidByOfferChannel || {};
      const pocBad = Object.keys(p.leads.paidByOffer).filter((o) => sum(Object.values(poc[o] || {})) !== p.leads.paidByOffer[o]);
      add(`${L}: paid leads by offer and channel add up`, pocBad.length === 0 && Object.keys(poc).length === Object.keys(p.leads.paidByOffer).length,
        pocBad.length ? `off for: ${pocBad.join(', ')}` : `${Object.keys(poc).length} offers`);
      const rslBad = (p.revenueByServiceLine || []).filter((x) => {
        const ch = Object.values(x.byChannel || {});
        return sum(ch, (y) => y.won) !== x.completed || !near(sum(ch, (y) => y.revenue), x.revenue);
      });
      add(`${L}: jobs won by offer and channel add up`, rslBad.length === 0,
        rslBad.length ? `off for: ${rslBad.map((x) => x.serviceLine).join(', ')}` : `${(p.revenueByServiceLine || []).length} offer lines`);
      add(`${L}: recon (?recon=1) == totals`,
        p.recon.leads === p.totals.jobCount && p.recon.revenueJobs === p.totals.completedCount && near(p.recon.revenue, p.totals.completedRevenue),
        `${p.recon.leads} leads, ${p.recon.revenueJobs} won, £${p.recon.revenue}`);

      if (r.label === 'since-launch') {
        // The whole board since launch, card for card, by stage id.
        const board = {};
        const sinceLaunch = raw.filter((o) => ukDay(o.createdAt) >= r.start);
        for (const o of sinceLaunch) board[o.pipelineStageId] = (board[o.pipelineStageId] || 0) + 1;
        const ids = new Set([...Object.keys(board), ...p.byStage.map((x) => x.stageId)]);
        const diffs = [...ids].filter((id) => {
          const row = p.byStage.find((x) => x.stageId === id);
          return (row ? row.count : 0) !== (board[id] || 0);
        });
        add('since launch: stage table == GHL board, card for card', diffs.length === 0,
          diffs.length ? `differs at stage ids ${diffs.join(', ')}` : `${sinceLaunch.length} cards across ${Object.keys(board).length} stages`);
        const preLaunch = raw.length - sinceLaunch.length;
        add('cards created before launch', true,
          preLaunch ? `${preLaunch} card(s) created before ${r.start}: outside A2B's funnels, so never in since-launch leads or revenue` : 'none',
          preLaunch > 0);

        // Data-hygiene flags over the whole launch period (the report shows them).
        const h = p.hygiene;
        if (VIA_SM8) {
          add('won jobs carry a reliable date', true,
            h.weakRevenueDates ? `${h.weakRevenueDates} job(s) dated without a ${CFG.REVENUE_BASIS === 'completed' ? 'completion' : 'work order'} date` : `date basis: ${CFG.REVENUE_BASIS === 'completed' ? 'completion date' : 'work order date'}`, h.weakRevenueDates > 0);
          add('won jobs carry a value', true,
            h.wonZeroValue ? `${h.wonZeroValue} won job(s) at £0 in ServiceM8` : 'all have a value', h.wonZeroValue > 0);
          if (sm8State && sm8State.ok) {
            const s8 = p.sm8;
            add('every Qualified lead has a ServiceM8 job', true,
              h.qualifiedWithoutJob ? `${h.qualifiedWithoutJob} lead(s) Qualified in GHL with no ServiceM8 job on the same email or phone (see ?recon=1)` : 'all found', h.qualifiedWithoutJob > 0);
            add('ServiceM8 jobs since launch linked to a GHL lead', true,
              s8.notLinked ? `${s8.notLinked} job(s) with no GHL lead (repeat customers, phone or walk-in work): kept out of A2B revenue` : 'all linked', s8.notLinked > 0);
            add('no ambiguous ServiceM8 matches', true,
              s8.ambiguousMatches ? `${s8.ambiguousMatches} job(s) whose email and phone point at different GHL cards (email wins)` : 'none', s8.ambiguousMatches > 0);
            add('GHL stage keeps up with ServiceM8', true,
              h.ghlStageBehindServiceM8 ? `${h.ghlStageBehindServiceM8} card(s) lost in GHL but quoted or won in ServiceM8 (ServiceM8 wins)` : 'in step', h.ghlStageBehindServiceM8 > 0);
          }
          add('no GHL card marked Won without a job', true,
            h.ghlWonWithoutJob ? `${h.ghlWonWithoutJob} card(s) Won in GHL with no ServiceM8 job: shown as quoted, not counted` : 'none', h.ghlWonWithoutJob > 0);
        } else {
          const weakDate = (p.recon.rows || []).filter((x) => x.inRevenue && /last (stage change|update)/.test(x.wonBasis)).length;
          add('won cards carry a reliable won date', true,
            weakDate ? `${weakDate} won card(s) dated from their last stage change or update (no won-status time)` : `date basis: ${STATUS_RULE ? 'day status set to Won' : 'day card entered a won stage'}`, weakDate > 0);
          add('won cards carry a value', true,
            h.wonZeroValue ? `${h.wonZeroValue} won card(s) at £0: revenue understated until filled in` : 'all have a value', h.wonZeroValue > 0);
        }
        add('no placeholder values', true,
          h.placeholderValues ? `${h.placeholderValues} card(s) valued under £${CFG.PLACEHOLDER_VALUE_BELOW}` : 'none', h.placeholderValues > 0);
        add('every lead has an offer', true,
          h.uncategorised ? `${h.uncategorised} lead(s) Uncategorised${h.unknownOfferTags.length ? `; unknown offer tag(s): ${h.unknownOfferTags.map((x) => `${x.tag} (${x.leads})`).join(', ')}` : ''}` : 'all classified',
          h.uncategorised > 0);
        add('status and stage agree', true,
          h.statusStageMismatch ? `${h.statusStageMismatch} card(s) whose GHL status disagrees with their stage` : 'all agree', h.statusStageMismatch > 0);
        add('no test cards left', true,
          h.possibleTestCards.length ? `name looks like a test: ${h.possibleTestCards.map((x) => `${x.name} (${x.id})`).join('; ')}` : 'none found',
          h.possibleTestCards.length > 0);
      }
    }
  }

  // ---- 3. serving ----------------------------------------------------------
  const host = req.headers && req.headers.host;
  if (host) {
    const base = `https://${host}`;
    const headers = {};
    // Vercel Deployment Protection: lets this check reach its own deployment.
    if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers['x-vercel-protection-bypass'] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    const r0 = ranges()[0];
    const qs = `?client=${encodeURIComponent(q.client)}&start=${r0.start}&end=${r0.end}`;
    // redirect: 'manual' so Vercel's login wall (a 302 to vercel.com/sso-api)
    // shows as itself instead of as the 200 login page it lands on.
    const get = async (path) => {
      const r = await fetch(base + path, { headers, redirect: 'manual' });
      return { status: r.status, location: r.headers.get('location') || '', body: r.status >= 300 && r.status < 400 ? '' : await r.text() };
    };
    const wall = ' · Vercel login wall (Deployment Protection) on ' + host + ': run this on the public production domain, or set VERCEL_AUTOMATION_BYPASS_SECRET';
    let lastLoc = '';
    const protectedHint = (s) => (s === 401 || s === 403 || (s >= 300 && s < 400 && /vercel\.com\/(sso|login)/.test(lastLoc)) ? wall : '');

    try {
      const r = await get('/report.html'); lastLoc = r.location;
      add('report page served', r.status === 200 && r.body.includes('London Climate Solutions'), `HTTP ${r.status}${protectedHint(r.status)}`);
    } catch (e) { add('report page served', false, String((e && e.message) || e)); }

    try {
      const r = await get('/api/lcs-ghl' + qs); lastLoc = r.location;
      let j = null; try { j = JSON.parse(r.body); } catch (_) { /* not JSON */ }
      add('CRM endpoint (lcs-ghl) serving', r.status === 200 && j && j.totals,
        `HTTP ${r.status}${protectedHint(r.status)}${j && j.error ? ' · ' + j.error : ''}${j && j.totals ? ` · revenue ${j.revenueConnected ? 'connected' : 'NOT CONNECTED'}` : ''}`);
    } catch (e) { add('CRM endpoint (lcs-ghl) serving', false, String((e && e.message) || e)); }

    try {
      const r = await get('/api/lcs-ads' + qs); lastLoc = r.location;
      let ab = null; try { ab = JSON.parse(r.body); } catch (_) { /* not JSON */ }
      if (!ab || r.status !== 200) {
        add('ads endpoint (lcs-ads) serving', false, `HTTP ${r.status}${protectedHint(r.status)}`);
      } else {
        add('Meta ads', ab.metaConfigured ? !!ab.fb : true,
          ab.fb ? `live · MTD spend £${ab.fb.spend}`
            : (ab.metaConfigured ? (ab.metaError || 'configured but no data') : 'not connected yet (access pending): the page shows NOT CONNECTED'),
          !ab.metaConfigured);
        add('Google ads', ab.googleConfigured ? !!ab.google : true,
          ab.google ? `live · MTD spend £${ab.google.spend}`
            : (ab.googleConfigured ? (ab.googleError || 'configured but no data') : 'not connected yet: the page shows NOT CONNECTED (set GOOGLE_ADS_* to go live)'),
          !ab.googleConfigured);
      }
    } catch (e) { add('ads endpoint (lcs-ads) serving', false, String((e && e.message) || e)); }

    try {
      const r = await get('/api/lcs-calls' + qs); lastLoc = r.location;
      let cb = null; try { cb = JSON.parse(r.body); } catch (_) { /* not JSON */ }
      add('CRM calls live', !!(cb && cb.configured && !cb.error && typeof cb.total === 'number'),
        cb && typeof cb.total === 'number' ? `MTD ${cb.total} calls (${cb.outbound} out / ${cb.inbound} in)`
          : ((cb && (cb.error || cb.hint)) || `HTTP ${r.status}${protectedHint(r.status)}`));
    } catch (e) { add('CRM calls live', false, String((e && e.message) || e)); }
  }

  const failed = checks.filter((c) => !c.ok);
  const warned = checks.filter((c) => c.ok && c.warn);
  res.setHeader('Cache-Control', 'no-store');
  res.status(q.strict === '1' && failed.length ? 503 : 200).json({
    status: failed.length ? 'FAIL' : 'PASS',
    passed: checks.length - failed.length,
    failed: failed.length,
    warnings: warned.length,
    generatedAt: new Date().toISOString(),
    rules: { wonRule: CFG.WON_RULE, historyStart: CFG.HISTORY_START, timezone: CFG.TIMEZONE, revenueSource: CFG.REVENUE_SOURCE, revenueBasis: CFG.REVENUE_BASIS },
    checks,
    note: `Leads count on the UK day the card was created. ${VIA_SM8
      ? `Jobs won and revenue come from ServiceM8 jobs linked to a GHL lead created on or after ${CFG.HISTORY_START}, dated by the ${CFG.REVENUE_BASIS === 'completed' ? 'completion' : 'work order'} date.`
      : `Jobs won and revenue count on the UK day they were won (${STATUS_RULE ? 'GHL status set to Won' : 'card entered a won stage'}; a Won Date field wins if configured).`} Warnings are data-hygiene flags or legs not connected yet; they do not fail the check.`,
  });
};
