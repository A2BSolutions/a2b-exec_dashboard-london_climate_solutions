/**
 * London Climate Solutions — GHL data for the executive report.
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
 *              and EVERY pipeline + stage with its id and current mapping
 *   &fresh=1   bypass the 5-minute cache
 *
 * Env vars (Vercel): GHL_PIT (read-only Private Integration Token),
 * GHL_LOCATION_ID, CLIENT_TOKENS (comma-separated allow-list).
 * Read-only: GET requests to GHL only, nothing is ever written back.
 */

'use strict';

const core = require('../lib/lcs-core');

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
  try {
    const data = await core.fetchAll(pit, locationId, { fresh: q.fresh === '1' });
    const { records, excluded, otherPipeline } = core.normalise(data.raw, data.pipelines);
    const payload = core.buildPayload(records, q.start, q.end, { recon: q.recon === '1' });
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
    }
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.status(200).json(payload);
  } catch (e) {
    res.status(502).json({ source: 'ghl', configured: true, error: 'GHL fetch failed', detail: String((e && e.message) || e) });
  }
};
