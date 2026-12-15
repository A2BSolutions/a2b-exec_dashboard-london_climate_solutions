#!/usr/bin/env node
/**
 * Offline test of the LCS adapter, recon and auditor against a FAKE GHL.
 * No network, no secrets: global fetch is replaced by a fixture server that
 * answers like GHL's /opportunities/search (paged), /opportunities/pipelines
 * and /conversations/messages/export, and refuses any non-GET to GHL.
 *
 *   node scripts/fixture-test.js
 *
 * Scenarios:
 *   A  config as shipped (stage map empty)   → sanity FAILS, and only on stage mapping
 *   B  fixture stage map, won rule 'status'  → sanity PASS; edge cases land where they should
 *   C  same, won rule 'stage'                → sanity PASS (the auditor's own recompute agrees)
 *   D  GHL repeats a card across pages       → fetched != total is caught and fails
 * Plus endpoint guards: 403 without token, 405 on POST, 400 without dates,
 * configured:false without env.
 */

'use strict';

const path = require('path');

const ROOT = path.join(__dirname, '..');
const TOKEN = 'lcs-test01';
let failures = 0;
function ok(cond, msg) {
  if (cond) console.log('  ok   ' + msg);
  else { failures += 1; console.log('  FAIL ' + msg); }
}

const fx = require('./fixture-ghl');
const { ukDay, STAGE_MAP, ghlCalls, state } = fx;
const FIX = fx.FIX;
const NOW = Date.now();
global.fetch = fx.fakeFetch;

function mockRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end() { return this; },
  };
}
async function run(handler, query, method) {
  const res = mockRes();
  await handler({ method: method || 'GET', query, headers: { host: 'lcs.test' } }, res);
  return res;
}

/** Load the app fresh (new module instances, empty cache) with config tweaks. */
function load(tweak) {
  for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'lib')) || k.startsWith(path.join(ROOT, 'api'))) delete require.cache[k];
  const CFG = require(path.join(ROOT, 'lib/lcs-config'));
  if (tweak) tweak(CFG);
  const app = {
    CFG,
    core: require(path.join(ROOT, 'lib/lcs-core')),
    ghl: require(path.join(ROOT, 'api/lcs-ghl')),
    ads: require(path.join(ROOT, 'api/lcs-ads')),
    calls: require(path.join(ROOT, 'api/lcs-calls')),
    sanity: require(path.join(ROOT, 'api/sanity-check')),
  };
  state.handlers = { '/api/lcs-ghl': app.ghl, '/api/lcs-ads': app.ads, '/api/lcs-calls': app.calls };
  state.run = run;
  return app;
}
function mapStages(CFG) {
  Object.assign(CFG.STAGE_GROUP, STAGE_MAP);
  CFG.TEST_OPPORTUNITY_IDS.push('e-test-by-id');
}

const RANGE_ALL = { client: TOKEN, start: '2026-12-04', end: ukDay(NOW) };

(async () => {
  const env = { CLIENT_TOKENS: TOKEN, GHL_PIT: 'fixture-pit', GHL_LOCATION_ID: 'loc-fixture' };

  console.log('\nGuards');
  {
    for (const k of Object.keys(env)) delete process.env[k];
    process.env.CLIENT_TOKENS = TOKEN;
    const app = load();
    ok((await run(app.ghl, { start: '2026-12-04', end: '2026-12-15' })).statusCode === 403, '403 without a client token');
    ok((await run(app.ghl, RANGE_ALL, 'POST')).statusCode === 405, '405 on POST');
    ok((await run(app.ghl, { client: TOKEN })).statusCode === 400, '400 without start/end');
    const nc = await run(app.ghl, RANGE_ALL);
    ok(nc.statusCode === 200 && nc.body.configured === false, 'configured:false when GHL env is missing (page raises the demo banner)');
    const ncs = await run(app.sanity, { client: TOKEN });
    ok(ncs.body.status === 'FAIL', 'sanity FAILS when GHL env is missing');
  }
  Object.assign(process.env, env);

  console.log('\nA · config as shipped (stage map empty)');
  {
    const app = load();
    const s = await run(app.sanity, { client: TOKEN, strict: '1' });
    const failed = s.body.checks.filter((c) => !c.ok).map((c) => c.name);
    ok(s.statusCode === 503 && s.body.status === 'FAIL', 'sanity FAILS (503 strict) until stages are mapped');
    ok(failed.length > 0 && failed.every((n) => /stage is mapped|no unmapped stages/.test(n)), 'only the stage-mapping checks fail: ' + failed.length + ' of ' + s.body.checks.length);
    const dbg = await run(app.ghl, { ...RANGE_ALL, debug: '1' });
    ok(dbg.body.debug.board.length === 2 && dbg.body.debug.board[0].stages.every((x) => x.mappedTo === null), 'debug=1 lists every pipeline and stage id, all unmapped');
  }

  console.log('\nB · fixture stage map, won rule "status"');
  {
    ghlCalls.length = 0;
    const app = load(mapStages);
    const r = await run(app.ghl, { ...RANGE_ALL, recon: '1', debug: '1' });
    const p = r.body;
    ok(r.statusCode === 200 && p.configured === true, 'GHL endpoint answers 200');
    ok(r.headers['cache-control'] === 'private, max-age=300', 'payload is cached privately (client names inside)');
    ok(p.debug.pages === 3 && p.debug.fetched === FIX.length && p.debug.complete, `paginates: ${p.debug.fetched} of ${FIX.length} in ${p.debug.pages} pages`);
    ok(ghlCalls.length > 0 && ghlCalls.every((c) => c.startsWith('GET ')), `every GHL request was GET (${ghlCalls.length})`);
    const byId = Object.fromEntries(p.recon.rows.map((x) => [x.id, x]));
    // third, plain implementation of the headline numbers
    const kept = FIX.filter((o) => o.id !== 'e-test-by-id');
    const leads = kept.filter((o) => ukDay(Date.parse(o.createdAt)) >= RANGE_ALL.start).length;
    const wins = kept.filter((o) => o.status === 'won');
    ok(p.totals.jobCount === leads, `since-launch leads ${p.totals.jobCount} == ${leads}`);
    ok(p.totals.completedCount === wins.length, `jobs won ${p.totals.completedCount} == ${wins.length}`);
    ok(p.recon.rows.filter((x) => x.inLeads).length === p.totals.jobCount && p.recon.revenueJobs === p.totals.completedCount, 'recon rows tie to totals');
    ok(!byId['e-test-by-id'], 'test card listed by ID is excluded');
    ok(p.hygiene.possibleTestCards.some((x) => x.id === 'e-named-test'), 'test-looking card is flagged, not dropped');
    ok(byId['e-multi'].offer === 'Multiple offers', 'two offer tags → Multiple offers');
    ok(byId['e-finance'].offer === 'Uncategorised' && p.hygiene.unknownOfferTags.some((t) => t.tag === 'offer 4 - finance'), 'unknown "offer 4" tag → Uncategorised + listed in hygiene');
    ok(byId['o3'].offer === 'Website enquiries' && byId['o3'].channel === 'Website', 'website Contact Us lead → Website enquiries line, Website channel');
    ok(byId['o0'].offer === 'Multi-room air con' && byId['o0'].channel === 'Google', 'offer 1 tag + google → Multi-room air con, Google');
    ok(byId['o2'].offer === 'Winter booking, spring slot' && byId['o2'].channel === 'Meta', 'offer 3 tag + facebook source → Winter booking, Meta');
    ok(byId['e-open-in-won'].group === 'quoted' && byId['e-open-in-won'].mismatch, 'open card in a won stage → quoted + mismatch flag');
    ok(byId['e-won-in-quoted'].group === 'won' && byId['e-won-in-quoted'].mismatch && byId['e-won-in-quoted'].wonBasis === 'status set to won', 'status Won in a quote stage → won (status rule), mismatch flagged');
    ok(byId['e-prelaunch-won'].inRevenue && !byId['e-prelaunch-won'].inLeads, 'pre-launch card won after launch → revenue, not leads');
    ok(!byId['e-prelaunch-lead'], 'pre-launch open card is outside the since-launch recon');
    ok(byId['e-midnight'].created === '2026-12-04', '00:30 on 4 Dec counts on 4 Dec (UK day)');
    ok(byId['e-aftercare'].pipeline === 'Aftercare' && byId['e-aftercare'].group === 'won', 'second pipeline is included while no PIPELINES filter is set');
    ok(p.hygiene.wonZeroValue >= 1 && p.hygiene.placeholderValues >= 1, 'zero-value win and £1 placeholder are flagged');
    ok(p.totals.paidLeads === (p.leads.byChannel.Meta || 0) + (p.leads.byChannel.Google || 0), 'paid leads = Meta + Google leads');
    const nov = (await run(app.ghl, { client: TOKEN, start: '2026-11-01', end: '2026-11-30' })).body;
    ok(nov.totals.jobCount === 2 && nov.totals.completedCount === 0, 'last month (Nov, pre-launch): GHL truth, 2 old cards, 0 won');

    const s = await run(app.sanity, { client: TOKEN, strict: '1' });
    const failed = s.body.checks.filter((c) => !c.ok);
    ok(s.statusCode === 200 && s.body.status === 'PASS', `sanity PASS (${s.body.passed} passed, ${s.body.warnings} warnings)` + (failed.length ? ' · failing: ' + failed.map((c) => c.name + ' → ' + c.detail).join(' | ') : ''));
    const warn = s.body.checks.filter((c) => c.warn).map((c) => c.name);
    ok(warn.includes('Meta ads') && warn.includes('Google ads'), 'ads not connected = warning, not failure');
    ok(s.body.checks.some((c) => c.name === 'CRM calls live' && c.ok), 'calls endpoint live through the fixture');
    ok(s.body.checks.some((c) => c.name === 'report page served' && c.ok), 'report page served and names London Climate Solutions');
  }

  console.log('\nC · won rule "stage"');
  {
    const app = load((CFG) => { mapStages(CFG); CFG.WON_RULE = 'stage'; });
    const s = await run(app.sanity, { client: TOKEN });
    const failed = s.body.checks.filter((c) => !c.ok);
    ok(s.body.status === 'PASS', 'sanity PASS under the stage rule' + (failed.length ? ' · failing: ' + failed.map((c) => c.name + ' → ' + c.detail).join(' | ') : ''));
    const p = (await run(app.ghl, { ...RANGE_ALL, recon: '1' })).body;
    const byId = Object.fromEntries(p.recon.rows.map((x) => [x.id, x]));
    ok(byId['e-open-in-won'].group === 'won' && byId['e-won-in-quoted'].group === 'quoted', 'stage rule: the two mismatched cards swap sides');
  }

  console.log('\nD · GHL repeats a card across pages');
  {
    state.duplicateAcrossPages = true;
    const app = load(mapStages);
    const s = await run(app.sanity, { client: TOKEN, fresh: '1' });
    const c = s.body.checks.find((x) => x.name.startsWith('every opportunity fetched'));
    ok(s.body.status === 'FAIL' && c && !c.ok, 'fetched != API total is caught: ' + (c && c.detail));
    state.duplicateAcrossPages = false;
  }

  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
