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
 *      the headline numbers INDEPENDENTLY from the raw GHL opportunities (its
 *      own won rule and date logic, restated here, not imported) and diffs them
 *      against the payload; then checks every breakdown sums back to its total
 *      (offers, drill-downs, stages, channels, paid leads, recon, chart series).
 *   3. SERVING — the page, and the GHL / ads / calls endpoints, respond. An ad
 *      platform that is not connected yet (Meta: access pending) is a warning,
 *      not a failure; a connected platform that errors is a failure.
 *
 * Any mismatch names the exact figure, so a failure is actionable in one read.
 * Deterministic on purpose: reconciliation is arithmetic.
 * Read-only: GET requests to GHL only.
 */

'use strict';

const core = require('../lib/lcs-core');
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

    for (const r of ranges()) {
      const p = core.buildPayload(records, r.start, r.end, { recon: true });
      const L = `${r.label} (${r.start} → ${r.end})`;
      const inR = (d) => d && d >= r.start && d <= r.end;

      // independent recompute from the raw opportunities
      const leads = raw.filter((o) => inR(ukDay(o.createdAt)));
      const wins = raw.filter((o) => isWon(o) && inR(wonDay(o)));
      const rev = sum(wins, (o) => Number(o.monetaryValue) || 0);
      add(`${L}: leads == raw recompute`, p.totals.jobCount === leads.length, `${p.totals.jobCount} vs ${leads.length}`);
      add(`${L}: jobs won == raw recompute`, p.totals.completedCount === wins.length, `${p.totals.completedCount} vs ${wins.length}`);
      add(`${L}: revenue won == raw recompute`, near(p.totals.completedRevenue, rev), `£${p.totals.completedRevenue} vs £${rev.toFixed(2)}`);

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
          preLaunch ? `${preLaunch} card(s) created before ${r.start}: not counted as leads in any period (a win on one still counts on its won day)` : 'none',
          preLaunch > 0);

        // Data-hygiene flags over the whole launch period (the report shows them).
        const h = p.hygiene;
        const weakDate = (p.recon.rows || []).filter((x) => x.inRevenue && /last (stage change|update)/.test(x.wonBasis)).length;
        add('won cards carry a reliable won date', true,
          weakDate ? `${weakDate} won card(s) dated from their last stage change or update (no won-status time)` : `date basis: ${STATUS_RULE ? 'day status set to Won' : 'day card entered a won stage'}`, weakDate > 0);
        add('won cards carry a value', true,
          h.wonZeroValue ? `${h.wonZeroValue} won card(s) at £0: revenue understated until filled in` : 'all have a value', h.wonZeroValue > 0);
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
    const get = async (path) => { const r = await fetch(base + path, { headers }); return { status: r.status, body: await r.text() }; };
    const protectedHint = (s) => (s === 401 || s === 403 ? ' · Vercel Deployment Protection is blocking it' : '');

    try {
      const r = await get('/report.html');
      add('report page served', r.status === 200 && r.body.includes('London Climate Solutions'), `HTTP ${r.status}${protectedHint(r.status)}`);
    } catch (e) { add('report page served', false, String((e && e.message) || e)); }

    try {
      const r = await get('/api/lcs-ghl' + qs);
      let j = null; try { j = JSON.parse(r.body); } catch (_) { /* not JSON */ }
      add('GHL endpoint (lcs-ghl) serving', r.status === 200 && j && j.totals, `HTTP ${r.status}${protectedHint(r.status)}${j && j.error ? ' · ' + j.error : ''}`);
    } catch (e) { add('GHL endpoint (lcs-ghl) serving', false, String((e && e.message) || e)); }

    try {
      const r = await get('/api/lcs-ads' + qs);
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
      const r = await get('/api/lcs-calls' + qs);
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
    rules: { wonRule: CFG.WON_RULE, historyStart: CFG.HISTORY_START, timezone: CFG.TIMEZONE },
    checks,
    note: `Leads count on the UK day the card was created. Jobs won and revenue count on the UK day they were won (${STATUS_RULE ? 'GHL status set to Won' : 'card entered a won stage'}; a Won Date field wins if configured). Warnings are data-hygiene flags or legs not connected yet; they do not fail the check.`,
  });
};
