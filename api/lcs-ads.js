/**
 * Live ads endpoint for the London Climate Solutions report: Meta AND Google.
 * GET /api/lcs-ads?client=<token>&start=YYYY-MM-DD&end=YYYY-MM-DD   (end inclusive)
 *
 * Meta: campaign-level spend/impressions/clicks from the Graph API, summed
 * across the listed ad accounts (LCS, GBP). LCS: Meta access is PENDING:
 * until META_ACCESS_TOKEN + META_AD_ACCOUNT_IDS are set, the Meta leg returns
 * configured:false and the page shows NOT CONNECTED (never a fallback number).
 * Google: campaign-level metrics from the Google Ads API (GAQL search),
 * through the A2B manager account.
 *
 * Each platform is independent: if one is unconfigured or fails, the other
 * still returns, and the response says which legs are configured/live so the
 * report shows a LIVE / NOT CONNECTED chip per platform. No sheet fallback.
 *
 * Env vars (Vercel):
 *   META_ACCESS_TOKEN             System User token, ads_read
 *   META_AD_ACCOUNT_IDS           LCS ad account id(s), comma-separated, digits only
 *   GOOGLE_ADS_DEVELOPER_TOKEN    from the manager account's API Center
 *   GOOGLE_ADS_CLIENT_ID          GCP OAuth client
 *   GOOGLE_ADS_CLIENT_SECRET      GCP OAuth client secret
 *   GOOGLE_ADS_REFRESH_TOKEN      OAuth refresh token (scope: adwords)
 *   GOOGLE_ADS_CUSTOMER_ID        LCS's Google Ads account, digits only
 *   GOOGLE_ADS_LOGIN_CUSTOMER_ID  the manager (MCC) id, digits only (optional)
 *   GOOGLE_ADS_API_VERSION        optional, default walks v23 → v24 → v21
 *   CLIENT_TOKENS                 same allow-list as the other functions
 *
 * Read-only throughout. Response cached 5 min (private: per-client data).
 */

'use strict';

const GRAPH = 'https://graph.facebook.com/v21.0';

async function fetchMeta(start, end) {
  const token = process.env.META_ACCESS_TOKEN;
  const accountIds = (process.env.META_AD_ACCOUNT_IDS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!token || !accountIds.length) return { configured: false };

  const byName = {};
  let spend = 0, impressions = 0, clicks = 0;
  for (const id of accountIds) {
    let url =
      `${GRAPH}/act_${id}/insights` +
      `?level=campaign&fields=campaign_name,spend,impressions,clicks` +
      `&time_range=${encodeURIComponent(JSON.stringify({ since: start, until: end }))}` +
      `&limit=200&access_token=${encodeURIComponent(token)}`;
    let pages = 0;
    while (url && pages < 20) {
      const r = await fetch(url);
      const body = await r.json();
      if (!r.ok || body.error) {
        throw new Error(`meta act_${id}: ${body.error ? body.error.message : `HTTP ${r.status}`}`);
      }
      for (const row of body.data || []) {
        const s = parseFloat(row.spend) || 0;
        spend += s;
        impressions += parseInt(row.impressions, 10) || 0;
        clicks += parseInt(row.clicks, 10) || 0;
        const name = row.campaign_name || '(unnamed)';
        byName[name] = (byName[name] || 0) + s;
      }
      url = body.paging && body.paging.next ? body.paging.next : null;
      pages += 1;
    }
  }
  return {
    configured: true,
    totals: { spend: round2(spend), impr: impressions, clicks },
    campaigns: Object.keys(byName).map((name) => ({
      name, spend: round2(byName[name]), platform: 'meta',
    })),
  };
}

async function fetchGoogle(start, end) {
  const dev = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  const cid = (process.env.GOOGLE_ADS_CLIENT_ID || '').trim();
  const secret = process.env.GOOGLE_ADS_CLIENT_SECRET;
  const refresh = process.env.GOOGLE_ADS_REFRESH_TOKEN;
  const customer = (process.env.GOOGLE_ADS_CUSTOMER_ID || '').replace(/[^\d]/g, '');
  if (!dev || !cid || !secret || !refresh || !customer) return { configured: false };

  // OAuth: refresh token -> short-lived access token (read-only use).
  const tr = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cid, client_secret: secret,
      refresh_token: refresh, grant_type: 'refresh_token',
    }).toString(),
  });
  const tok = await tr.json();
  if (!tr.ok || !tok.access_token) {
    throw new Error(`google oauth: ${tok.error_description || tok.error || `HTTP ${tr.status}`}`);
  }

  const headers = {
    Authorization: `Bearer ${tok.access_token}`,
    'developer-token': dev,
    'Content-Type': 'application/json',
  };
  const mcc = (process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || '').replace(/[^\d]/g, '');
  if (mcc) headers['login-customer-id'] = mcc;

  const query =
    `SELECT campaign.name, metrics.cost_micros, metrics.impressions, metrics.clicks ` +
    `FROM campaign WHERE segments.date BETWEEN '${start}' AND '${end}'`;

  // Google sunsets API versions roughly yearly — try the configured version,
  // else walk recent ones. v22 went DEPRECATED-AND-BLOCKED in Nov 2026
  // (verified live): newest first, so the walk keeps working as versions die.
  const versions = process.env.GOOGLE_ADS_API_VERSION
    ? [process.env.GOOGLE_ADS_API_VERSION]
    : ['v23', 'v24', 'v21'];
  let lastErr = null;
  for (const version of versions) {
    try {
      return await googleSearch(version, customer, headers, query);
    } catch (e) {
      lastErr = e;
      if (!/404|UNSUPPORTED|deprecated/i.test(String(e && e.message))) throw e;
    }
  }
  throw lastErr || new Error('google ads api: no version answered');
}

async function googleSearch(version, customer, headers, query) {
  const byName = {};
  let spend = 0, impressions = 0, clicks = 0, pageToken = null, pages = 0;
  do {
    const r = await fetch(
      `https://googleads.googleapis.com/${version}/customers/${customer}/googleAds:search`,
      { method: 'POST', headers, body: JSON.stringify(pageToken ? { query, pageToken } : { query }) },
    );
    const body = await r.json();
    if (!r.ok) {
      // Include structured details: a blocked version reports a generic
      // top-level message, with UNSUPPORTED_VERSION only inside details.
      const msg = (body.error && body.error.message ? body.error.message : `HTTP ${r.status}`)
        + ' ' + JSON.stringify((body.error && body.error.details) || '');
      throw new Error(`google ads api (${version}): ${msg}`);
    }
    for (const row of body.results || []) {
      const s = (parseInt(row.metrics && row.metrics.costMicros, 10) || 0) / 1e6;
      spend += s;
      impressions += parseInt(row.metrics && row.metrics.impressions, 10) || 0;
      clicks += parseInt(row.metrics && row.metrics.clicks, 10) || 0;
      const name = (row.campaign && row.campaign.name) || '(unnamed)';
      byName[name] = (byName[name] || 0) + s;
    }
    pageToken = body.nextPageToken || null;
    pages += 1;
  } while (pageToken && pages < 20);

  return {
    configured: true,
    totals: { spend: round2(spend), impr: impressions, clicks },
    campaigns: Object.keys(byName).map((name) => ({
      name, spend: round2(byName[name]), platform: 'google',
    })),
  };
}

function round2(n) { return Math.round(n * 100) / 100; }

module.exports = async (req, res) => {
  const q = req.query || {};
  const allowed = (process.env.CLIENT_TOKENS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (!q.client || !allowed.includes(q.client)) {
    res.status(403).json({ error: 'Invalid client token' });
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.start || '') || !/^\d{4}-\d{2}-\d{2}$/.test(q.end || '')) {
    res.status(400).json({ error: 'start and end (YYYY-MM-DD) are required' });
    return;
  }

  // Each platform independently: one failing must not take the other down.
  const [meta, google] = await Promise.all([
    fetchMeta(q.start, q.end).catch((e) => ({ configured: true, error: String((e && e.message) || e) })),
    fetchGoogle(q.start, q.end).catch((e) => ({ configured: true, error: String((e && e.message) || e) })),
  ]);

  const campaigns = []
    .concat(meta.campaigns || [])
    .concat(google.campaigns || [])
    .sort((a, b) => b.spend - a.spend);

  res.setHeader('Cache-Control', 'private, max-age=300');
  res.status(200).json({
    source: 'ads-api',
    range: { start: q.start, end: q.end },
    fb: meta.totals || null,
    google: google.totals || null,
    campaigns,
    metaConfigured: !!meta.configured,
    googleConfigured: !!google.configured,
    metaError: meta.error || null,
    googleError: google.error || null,
    generatedAt: new Date().toISOString(),
  });
};
