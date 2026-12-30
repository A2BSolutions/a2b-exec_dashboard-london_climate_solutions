#!/usr/bin/env node
/**
 * Local preview of the report. Never deployed (scripts/ is in .vercelignore).
 *
 *   node scripts/dev-server.js             demo mode: GHL not configured, so the
 *                                          page must show its demo banner
 *   node scripts/dev-server.js --fixture   fake GHL + fake ServiceM8 (scripts/fixture-ghl.js),
 *                                          LCS's live board shape and the config as
 *                                          shipped: the live-data path, on invented records
 *   --fixture --no-sm8                     same, with ServiceM8 not connected
 *   --fixture --meta                       same, with fake Meta spend live and Google
 *                                          not connected (LCS's live set-up)
 *   --port 8787
 *
 * Client token for both modes: lcs-local1  →  http://localhost:8787/report.html?client=lcs-local1
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const FIXTURE = args.includes('--fixture');
const PORT = Number((args[args.indexOf('--port') + 1]) || 8787) || 8787;
const TOKEN = 'lcs-local1';

for (const k of Object.keys(process.env)) if (/^(GHL_|META_|GOOGLE_ADS_|SERVICEM8_)/.test(k)) delete process.env[k];
process.env.CLIENT_TOKENS = TOKEN;

let fx = null;
if (FIXTURE) {
  fx = require('./fixture-ghl');
  global.fetch = fx.fakeFetch;
  process.env.GHL_PIT = 'fixture-pit';
  process.env.GHL_LOCATION_ID = 'loc-fixture';
  fx.state.board = 'lcs';
  if (!args.includes('--no-sm8')) process.env.SERVICEM8_API_KEY = 'fixture-sm8-key';
  if (args.includes('--meta')) {
    process.env.META_ACCESS_TOKEN = 'fixture-meta-token';
    process.env.META_AD_ACCOUNT_IDS = '1000001';
  }
}
const handlers = {
  '/api/lcs-ghl': require('../api/lcs-ghl'),
  '/api/lcs-ads': require('../api/lcs-ads'),
  '/api/lcs-calls': require('../api/lcs-calls'),
  '/api/sanity-check': require('../api/sanity-check'),
};

function runHandler(h, query, headers) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {}, body: undefined,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; resolve(this); return this; },
      send(b) { this.body = b; resolve(this); return this; },
      setHeader(k, v) { this.headers[k] = v; },
      end() { resolve(this); return this; },
    };
    Promise.resolve(h({ method: 'GET', query, headers }, res)).then(() => resolve(res));
  });
}
if (fx) {
  fx.state.handlers = handlers;
  fx.state.run = (h, q) => runHandler(h, q, { host: 'lcs.test' });
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const h = handlers[u.pathname];
  if (h) {
    const out = await runHandler(h, Object.fromEntries(u.searchParams), { host: FIXTURE ? 'lcs.test' : undefined });
    res.writeHead(out.statusCode, { 'Content-Type': 'application/json', ...out.headers });
    res.end(JSON.stringify(out.body));
    return;
  }
  const rel = u.pathname === '/' ? '/index.html' : u.pathname;
  const file = path.join(ROOT, path.normalize(rel));
  if (!file.startsWith(ROOT + path.sep) || /\/(lib|api|scripts|docs|\.git)\//.test(file.slice(ROOT.length)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => {
  console.log(`LCS report preview (${FIXTURE ? 'FAKE GHL fixture' : 'demo mode'}): http://localhost:${PORT}/report.html?client=${TOKEN}`);
});
