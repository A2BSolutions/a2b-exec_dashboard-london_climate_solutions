/**
 * London Climate Solutions — CRM data for the executive report: GHL for leads,
 * ServiceM8 for quotes, jobs won and revenue (lib/lcs-config.js REVENUE_SOURCE).
 * GET /api/lcs-ghl?client=<token>&start=YYYY-MM-DD&end=YYYY-MM-DD   (end inclusive, UK days)
 *
 * Pulls every opportunity in LCS's GHL sub-account (all pipelines, all
 * statuses), applies the rules in lib/lcs-config.js, and returns the payload
 * contract report.html consumes (totals, funnel, revenueByServiceLine,
 * byCategory, pipeline, velocity …) plus extras (byStage, leads, recent,
 * hygiene).
 *
 * Diagnostics:
 *   &recon=1   every record in range: id, name, pipeline, stage, status, value,
 *              dates, offer, channel, tags — the tool for tying the report out
 *              against GHL's own Opportunities view, card by card
 *   &debug=1   fetch counts (asserts fetched == API total), cache, exclusions,
 *              and EVERY pipeline + stage with its id and current mapping;
 *              ServiceM8 counts by status, category and link (no contact data)
 *   &fresh=1   bypass the 5-minute cache
 *
 * Env vars (Vercel): GHL_PIT (read-only Private Integration Token),
 * GHL_LOCATION_ID, CLIENT_TOKENS (comma-separated allow-list),
 * SERVICEM8_API_KEY (LCS's ServiceM8 API key). Without the ServiceM8 key the
 * payload says revenueConnected:false and the page shows NOT CONNECTED.
 * Read-only: GET requests to GHL and ServiceM8 only, nothing is written back.
 */

'use strict';

const core = require('../lib/lcs-core');
const sm8 = require('../lib/lcs-sm8');
const CFG = require('../lib/lcs-config');

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function allowedTokens() {
  return (process.env.CLIENT_TOKENS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

module.exports = async (req, res) => {
  const q = req.query || {};
  if (req.method && req.method !== 'GET') {
    res.status(405).json({ error: 'GET only' });
    return;
  }
  if (!q.client || !allowedTokens().includes(q.client)) {
    res.status(403).json({ error: 'Invalid client token' });
    return;
  }
  if (!DAY.test(q.start || '') || !DAY.test(q.end || '')) {
    res.status(400).json({ error: 'start and end (YYYY-MM-DD, end inclusive) are required' });
    return;
  }

  const pit = process.env.GHL_PIT;
  const locationId = process.env.GHL_LOCATION_ID;
  if (!pit || !locationId) {
    // No silent degradation: the page raises its demo banner from this.
    res.status(200).json({
      source: 'ghl', configured: false,
      error: 'GHL_PIT / GHL_LOCATION_ID not set in this deployment',
      hint: 'Add both in Vercel → Settings → Environment Variables, then redeploy.',
    });
    return;
  }

  const t0 = Date.now();
  const fresh = q.fresh === '1';
  const sm8Key = process.env.SERVICEM8_API_KEY;
  const wantSm8 = CFG.REVENUE_SOURCE === 'servicem8';
  try {
    const [data, sm8Res] = await Promise.all([
      core.fetchAll(pit, locationId, { fresh }),
      wantSm8 && sm8Key
        ? sm8.fetchAll(sm8Key, CFG.HISTORY_START, { fresh }).then((d) => ({ d }), (e) => ({ e: String((e && e.message) || e) }))
        : Promise.resolve(null),
    ]);
    const { records, excluded, otherPipeline } = core.normalise(data.raw, data.pipelines);
    let sm8State = null;
    if (wantSm8) {
      if (!sm8Key) sm8State = { configured: false, ok: false };
      else if (sm8Res.e) sm8State = { configured: true, ok: false, error: sm8Res.e };
      else sm8State = { configured: true, ok: true, ...core.attachServiceM8(records, sm8Res.d) };
    }
    const payload = core.buildPayload(records, q.start, q.end, { recon: q.recon === '1', sm8: sm8State });
    payload.generatedAt = new Date().toISOString();
    if (q.debug === '1') {
      payload.debug = {
        ...data.meta,
        cacheHit: !!data.cacheHit,
        testExcluded: excluded,
        otherPipelinesExcluded: otherPipeline,
        recordsAfterExclusions: records.length,
        board: core.describeBoard(data.pipelines),
        elapsedMs: Date.now() - t0,
      };
      if (sm8State && sm8State.ok) {
        const jobs = sm8State.jobs;
        const tally = (f) => jobs.reduce((o, j) => { const k = f(j) || '(blank)'; o[k] = (o[k] || 0) + 1; return o; }, {});
        payload.debug.servicem8 = {
          ...sm8Res.d.meta,
          cacheHit: !!sm8Res.d.cacheHit,
          deletedJobsExcluded: sm8State.deleted,
          activeJobs: jobs.length,
          byStatus: tally((j) => j.status),
          byCategory: tally((j) => j.category),
          byLink: tally((j) => j.bucket),
          matchedBy: tally((j) => j.matchedBy),
          ambiguous: jobs.filter((j) => j.ambiguous).length,
          leadsWithEmail: records.filter((r) => r._email).length,
          leadsWithPhone: records.filter((r) => r._phone).length,
          leads: records.length,
        };
      } else if (sm8State) {
        payload.debug.servicem8 = sm8State;
      }
    }
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.status(200).json(payload);
  } catch (e) {
    res.status(502).json({ source: 'ghl', configured: true, error: 'GHL fetch failed', detail: String((e && e.message) || e) });
  }
};
