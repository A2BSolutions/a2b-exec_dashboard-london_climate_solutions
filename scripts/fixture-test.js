#!/usr/bin/env node
/**
 * Offline test of the LCS adapter, recon and auditor against a FAKE GHL and a
 * FAKE ServiceM8. No network, no secrets: global fetch is replaced by a
 * fixture server (scripts/fixture-ghl.js) that refuses any non-GET.
 *
 *   node scripts/fixture-test.js
 *
 * Scenarios on LCS's live board shape, with the config AS SHIPPED:
 *   A  a stage is added in GHL           → sanity FAILS, and only on stage mapping
 *   E  no ServiceM8 key                  → PASS with warnings; revenue NOT CONNECTED, never £0 as fact
 *   F  ServiceM8 connected               → PASS; every link and edge case lands where it should
 *   G  ServiceM8 errors                  → report still serves leads; revenue NOT CONNECTED; sanity FAILS
 *   H  ServiceM8 refuses the date filter → falls back to the whole list; same numbers, PASS
 * Scenarios on a generic board with the GHL revenue rules (REVENUE_SOURCE 'ghl'):
 *   B  won rule 'status'                 → PASS; GHL edge cases land where they should
 *   C  won rule 'stage'                  → PASS (the auditor's own recompute agrees)
 *   D  GHL repeats a card across pages   → fetched != total is caught and fails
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
const { ukDay, STAGE_MAP, ghlCalls, sm8Calls, metaCalls, state } = fx;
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

/** Load the app fresh (new module instances, empty caches) with config tweaks. */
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
/** Generic board + GHL revenue rules (the VARCI model). */
function genericGhl(CFG) {
  CFG.REVENUE_SOURCE = 'ghl';
  for (const k of Object.keys(CFG.PIPELINES)) delete CFG.PIPELINES[k];
  for (const k of Object.keys(CFG.STAGE_GROUP)) delete CFG.STAGE_GROUP[k];
  Object.assign(CFG.STAGE_GROUP, STAGE_MAP);
  CFG.TEST_OPPORTUNITY_IDS.push('e-test-by-id');
}
const failing = (s) => s.body.checks.filter((c) => !c.ok);
const why = (s) => (failing(s).length ? ' · failing: ' + failing(s).map((c) => c.name + ' → ' + c.detail).join(' | ') : '');

const TODAY = ukDay(NOW);
const RANGE_ALL = { client: TOKEN, start: '2026-12-04', end: TODAY };

(async () => {
  const env = { CLIENT_TOKENS: TOKEN, GHL_PIT: 'fixture-pit', GHL_LOCATION_ID: 'loc-fixture' };
  delete process.env.SERVICEM8_API_KEY;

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

  // ======================= LCS live shape, shipped config ===================
  state.board = 'lcs';
  const L = fx.LCS;
  // Every test card Alex confirmed (15 and 21 Dec), listed here independently of the config.
  const testIds = ['aXFl3B8pNUKlYF8kRGHH', 'd5RzrQeEuXkQ0ulSiiVP', 'xsWmWq5I2g7wW2qWJa3y',
    'RNzQWWXUC6grlELD8WzO', 'm0gNUYZwycW5NBRcVT1k', 'tTMxl6YhE1FjP684isVq', 'yRKwJb3vsaZ5P33wRDpv'];
  const kept = L.cards.filter((o) => !testIds.includes(o.id));
  const sinceLaunch = kept.filter((o) => ukDay(Date.parse(o.createdAt)) >= '2026-12-04');

  console.log('\nA · LCS board, shipped config, a stage added in GHL');
  {
    state.extraStage = true;
    const app = load();
    const s = await run(app.sanity, { client: TOKEN, strict: '1' });
    const failed = failing(s).map((c) => c.name);
    ok(s.statusCode === 503 && s.body.status === 'FAIL', 'sanity FAILS (503 strict) while a stage is unmapped');
    ok(failed.length === 1 && /stage is mapped/.test(failed[0]), 'only the stage-mapping check fails: ' + failed.join(', '));
    const dbg = await run(app.ghl, { ...RANGE_ALL, debug: '1' });
    const st = dbg.body.debug.board[0].stages;
    ok(st.filter((x) => x.mappedTo === null).length === 1 && st.find((x) => x.mappedTo === null).name === 'Survey Booked', 'debug=1 lists every stage id; only the new one is unmapped');
    state.extraStage = false;
  }

  const byIdE = (id, p) => p.recon.rows.find((x) => x.id === id) || {};
  console.log('\nE · LCS board, shipped config, no ServiceM8 key');
  {
    const app = load();
    const r = await run(app.ghl, { ...RANGE_ALL, recon: '1', debug: '1' });
    const p = r.body;
    ok(r.statusCode === 200 && p.revenueSource === 'servicem8' && p.revenueConnected === false, 'payload says revenue is NOT CONNECTED (revenueConnected:false)');
    ok(p.sm8 && p.sm8.configured === false, 'sm8 block says not configured');
    ok(p.totals.completedCount === 0 && p.totals.completedRevenue === 0 && !p.recon.revenueRows.length, 'no revenue invented while ServiceM8 is missing');
    ok(p.debug.testExcluded.length === testIds.length && testIds.every((id) => !p.recon.rows.some((x) => x.id === id)), `the ${testIds.length} test cards are excluded by id`);
    ok(byIdE('m-ffas', p).offer === 'Free first annual service', 'Meta lead form "offer - free first annual service" → its own offer line');
    ok(byIdE('m-newoffer', p).offer === 'Uncategorised' && p.hygiene.unknownOfferTags.some((x) => x.tag === 'offer - boiler swap'), 'an unlisted "offer - …" tag → Uncategorised and named in unknownOfferTags');
    ok(byIdE('q-m8-nojob', p).group === 'survey' && byIdE('q-m8-nojob', p).stage === 'Moved to ServiceM8', '"Moved to ServiceM8" stage → Qualified group');
    ok(p.totals.jobCount === sinceLaunch.length, `since-launch leads ${p.totals.jobCount} == ${sinceLaunch.length}`);
    const byId = Object.fromEntries(p.recon.rows.map((x) => [x.id, x]));
    ok(byId['L0'].channel === 'Meta' && byId['L0'].offer === 'Winter booking, spring slot', 'Meta lead (offer source, meta lead tag) → Meta, offer 3');
    ok(byId['L8'].channel === 'Meta' && byId['L8'].source === 'Facebook', 'Meta lead with source "Facebook" → Meta');
    ok(byId['L1'].channel === 'Google' && byId['L1'].offer === 'Multi-room air con', 'Google lead → Google, offer 1');
    ok(byId['L2'].channel === 'Website' && byId['L2'].offer === 'Website enquiries', '"Contact us form" → Website enquiries');
    ok(byId['L3'].channel === 'Other' && byId['L3'].offer === 'Uncategorised', 'hand-added card (no source, no tags) → Other, Uncategorised');
    ok(byId['L2'].group === 'survey' && byId['L3'].group === 'lost' && byId['L4'].group === 'lost' && byId['L5'].group === 'lost', 'Qualified → Qualified column; Dead Lead, Lost/Nurture, Archived → lost');
    ok(byId['q-ghl-won'].group === 'quoted' && byId['q-ghl-won'].mismatch && p.hygiene.ghlWonWithoutJob === 1, 'Won in GHL with no ServiceM8 job → shown as quoted, flagged, not counted');
    const s = await run(app.sanity, { client: TOKEN, strict: '1' });
    ok(s.statusCode === 200 && s.body.status === 'PASS', `sanity PASS (${s.body.passed} passed, ${s.body.warnings} warnings)` + why(s));
    const c = s.body.checks.find((x) => x.name === 'ServiceM8 connected');
    ok(c && c.ok && c.warn, 'ServiceM8 not connected = warning, named on the check');
  }

  console.log('\nF · LCS board, shipped config, ServiceM8 connected');
  {
    process.env.SERVICEM8_API_KEY = 'fixture-sm8-key';
    ghlCalls.length = 0;
    sm8Calls.length = 0;
    const app = load();
    const r = await run(app.ghl, { ...RANGE_ALL, recon: '1', debug: '1' });
    const p = r.body;
    ok(r.statusCode === 200 && p.revenueConnected === true && p.sm8.ok, 'revenue connected');
    ok(sm8Calls.length >= 4 && sm8Calls.every((c) => c.startsWith('GET ')), `every ServiceM8 request was GET (${sm8Calls.length})`);
    ok(ghlCalls.every((c) => c.startsWith('GET ')), `every GHL request was GET (${ghlCalls.length})`);
    const byId = Object.fromEntries(p.recon.rows.map((x) => [x.id, x]));
    const rev = Object.fromEntries(p.recon.revenueRows.map((x) => [x.leadId + ':' + x.value, x]));
    ok(byId['q-completed'].group === 'won' && rev['q-completed:14200'] && rev['q-completed:14200'].basis === 'work order date', 'email match (case-insensitive) → won, dated by work order date');
    ok(byId['q-workorder'].group === 'won' && byId['q-workorder'].jobs[0].includes('via phone'), '"+44 (0)7700 900002" matches "07700900002" → won via phone');
    ok(byId['q-quoted'].group === 'quoted' && byId['q-quoted'].value === 11800 && byId['q-quoted'].jobs.length === 1, 'quote sent → quoted at the quote value; the deleted job is ignored');
    ok(byId['q-survey'].group === 'survey' && byId['q-survey'].reachedQuote === false, 'Quote job with a quote_date but not sent → still Qualified, not counted as quoted');
    ok(byId['q-quoted'].reachedQuote === true && byId['q-lost'].reachedQuote === true, 'sent quote (open or Unsuccessful) → reached quote');
    ok(byId['q-lost'].group === 'lost', 'Unsuccessful job → lost');
    ok(byId['q-two-jobs'].group === 'won' && rev['q-two-jobs:9800'] && !rev['q-two-jobs:3200'], 'two jobs: the won one is revenue, the open quote is not');
    ok(byId['q-company'].group === 'won', 'matched through the client contact');
    ok(byId['q-dead-but-won'].group === 'won' && p.hygiene.ghlStageBehindServiceM8 === 1, 'Dead Lead in GHL but won in ServiceM8 → won, flagged');
    ok(byId['q-repeat'].group === 'won' && !p.recon.rows.some((x) => x.id === 'pre-repeat' && x.inRevenue), 'repeat enquirer: the job goes to the card created since launch');
    ok(p.hygiene.qualifiedWithoutJob >= 1 && byId['q-nojob'].jobs.length === 0, `Qualified with no job flagged (${p.hygiene.qualifiedWithoutJob})`);
    const jobs = Object.fromEntries(p.recon.sm8Jobs.map((j) => [j.value, j]));
    ok(jobs[7700].bucket === 'pre-launch lead' && jobs[6400].bucket === 'not linked', 'older-lead job and no-lead job are bucketed, not in the headline');
    ok(p.totals.completedCount === 6 && p.totals.completedRevenue === 76200, `sold headline: ${p.totals.completedCount} jobs £${p.totals.completedRevenue} (expected 6, £76,200)`);
    ok(p.sm8.completed.count === 2 && p.sm8.completed.value === 24000, `completed basis alongside: ${p.sm8.completed.count} jobs £${p.sm8.completed.value}`);
    ok(p.sm8.otherWork.count === 2 && p.sm8.otherWork.value === 14100, `other ServiceM8 work: ${p.sm8.otherWork.count} jobs £${p.sm8.otherWork.value}`);
    ok(p.debug.servicem8.deletedJobsExcluded === 1 && /edit_date/.test(p.debug.servicem8.jobFilter), 'deleted job excluded; date filter used');
    const json = JSON.stringify(p);
    ok(!/@example\.test/i.test(json) && !/7700\s?9\d{5}|77009\d{5}/.test(json), 'no email address or phone number anywhere in the payload (recon and debug included)');
    const byOffer = Object.fromEntries(p.byCategory.map((x) => [x.category, x]));
    ok(byOffer['Period home cooling'] && byOffer['Period home cooling'].customers.every((c) => /^\d+$/.test(c.jobId)), 'drill-down rows carry the ServiceM8 job number');
    const nov = (await run(app.ghl, { client: TOKEN, start: '2026-11-01', end: '2026-11-30' })).body;
    ok(nov.totals.completedRevenue === 0 && nov.totals.jobCount === kept.filter((o) => ukDay(Date.parse(o.createdAt)).startsWith('2026-11')).length, 'November (before launch): GHL truth for leads, no A2B revenue');
    const s = await run(app.sanity, { client: TOKEN, strict: '1' });
    ok(s.statusCode === 200 && s.body.status === 'PASS', `sanity PASS (${s.body.passed} passed, ${s.body.warnings} warnings)` + why(s));
    ok(s.body.checks.some((c) => /link to the same GHL leads/.test(c.name) && c.ok), 'auditor relinks every job independently and agrees');
  }

  console.log('\nG · ServiceM8 errors');
  {
    state.sm8Fail = true;
    const app = load();
    const r = await run(app.ghl, RANGE_ALL);
    ok(r.statusCode === 200 && r.body.revenueConnected === false && r.body.sm8.error, 'leads still served; revenue NOT CONNECTED with the error');
    const s = await run(app.sanity, { client: TOKEN });
    ok(s.body.status === 'FAIL' && failing(s).some((c) => c.name === 'ServiceM8 live'), 'sanity FAILS on ServiceM8 live');
    state.sm8Fail = false;
  }

  console.log('\nH · ServiceM8 refuses the date filter');
  {
    state.sm8RejectFilter = true;
    const app = load();
    const r = await run(app.ghl, { ...RANGE_ALL, debug: '1' });
    ok(r.body.totals.completedRevenue === 76200 && /none/.test(r.body.debug.servicem8.jobFilter), 'whole list fetched instead; headline unchanged');
    const s = await run(app.sanity, { client: TOKEN });
    ok(s.body.status === 'PASS', 'sanity PASS' + why(s));
    state.sm8RejectFilter = false;
  }

  console.log('\nI · Meta spend live, Google not connected (LCS today)');
  {
    process.env.META_ACCESS_TOKEN = 'fixture-meta-token';
    process.env.META_AD_ACCOUNT_IDS = '1000001';
    metaCalls.length = 0;
    const app = load();
    const a = (await run(app.ads, RANGE_ALL)).body;
    const want = fx.metaInsights(RANGE_ALL.start, RANGE_ALL.end);
    const wantSpend = Math.round(want.reduce((t, x) => t + parseFloat(x.spend), 0) * 100) / 100;
    ok(a.metaConfigured && a.fb && a.fb.spend === wantSpend && !a.metaError, `Meta spend served: £${a.fb && a.fb.spend} == £${wantSpend} from the fake insights`);
    ok(a.campaigns.length === 2 && a.campaigns.every((c) => c.platform === 'meta'), 'both Meta campaigns listed by name');
    ok(!a.googleConfigured && a.google === null, 'Google stays not connected');
    ok(metaCalls.length > 0 && metaCalls.every((c) => c.startsWith('GET ')), `every Meta request was GET (${metaCalls.length})`);
    const p = (await run(app.ghl, RANGE_ALL)).body;
    const poc = p.leads.paidByOfferChannel;
    ok(Object.keys(p.leads.paidByOffer).every((o) => Object.values(poc[o] || {}).reduce((t, n) => t + n, 0) === p.leads.paidByOffer[o]),
      'paid leads by offer and channel add up to paid leads by offer');
    ok(p.leads.byChannel.Google > 0 && p.leads.byChannel.Meta > 0, `fixture has both: ${p.leads.byChannel.Meta} Meta and ${p.leads.byChannel.Google} Google leads`);
    ok(p.revenueByServiceLine.every((x) => Object.values(x.byChannel).reduce((t, y) => t + y.won, 0) === x.completed), 'jobs won by offer and channel add up');
    const s = await run(app.sanity, { client: TOKEN, strict: '1' });
    const meta = s.body.checks.find((c) => c.name === 'Meta ads');
    const goog = s.body.checks.find((c) => c.name === 'Google ads');
    ok(s.body.status === 'PASS' && meta.ok && !meta.warn && /^live/.test(meta.detail), `sanity PASS, Meta ads live and not a warning ("${meta.detail}")` + why(s));
    ok(goog.ok && goog.warn, 'Google ads still a warning, not a failure');
    ok(['paid jobs won and revenue by channel == paid totals', 'paid leads by offer and channel add up', 'jobs won by offer and channel add up']
      .every((n) => s.body.checks.filter((c) => c.name.endsWith(n)).length === 3 && s.body.checks.filter((c) => c.name.endsWith(n)).every((c) => c.ok)),
      'new per-channel checks run for all three ranges and pass');
    state.metaFail = true;
    const app2 = load();
    const f = await run(app2.sanity, { client: TOKEN, fresh: '1' });
    const mf = f.body.checks.find((c) => c.name === 'Meta ads');
    ok(f.body.status === 'FAIL' && !mf.ok && /expired/.test(mf.detail), `expired Meta token: sanity FAILS and says why ("${mf.detail}")`);
    state.metaFail = false;
    delete process.env.META_ACCESS_TOKEN;
    delete process.env.META_AD_ACCOUNT_IDS;
  }
  delete process.env.SERVICEM8_API_KEY;

  // ======================= generic board, GHL revenue rules ==================
  state.board = 'generic';

  console.log('\nB · generic board, GHL revenue, won rule "status"');
  {
    ghlCalls.length = 0;
    const app = load(genericGhl);
    const r = await run(app.ghl, { ...RANGE_ALL, recon: '1', debug: '1' });
    const p = r.body;
    ok(r.statusCode === 200 && p.configured === true && p.revenueConnected === true, 'GHL endpoint answers 200, revenue from GHL');
    ok(r.headers['cache-control'] === 'private, max-age=300', 'payload is cached privately (client names inside)');
    ok(p.debug.pages === 3 && p.debug.fetched === FIX.length && p.debug.complete, `paginates: ${p.debug.fetched} of ${FIX.length} in ${p.debug.pages} pages`);
    ok(ghlCalls.length > 0 && ghlCalls.every((c) => c.startsWith('GET ')), `every GHL request was GET (${ghlCalls.length})`);
    const byId = Object.fromEntries(p.recon.rows.map((x) => [x.id, x]));
    // third, plain implementation of the headline numbers
    const keptG = FIX.filter((o) => o.id !== 'e-test-by-id');
    const leads = keptG.filter((o) => ukDay(Date.parse(o.createdAt)) >= RANGE_ALL.start).length;
    const wins = keptG.filter((o) => o.status === 'won' && ukDay(Date.parse(o.createdAt)) >= RANGE_ALL.start);
    ok(p.totals.jobCount === leads, `since-launch leads ${p.totals.jobCount} == ${leads}`);
    ok(p.totals.completedCount === wins.length, `jobs won ${p.totals.completedCount} == ${wins.length}`);
    ok(p.recon.rows.filter((x) => x.inLeads).length === p.totals.jobCount && p.recon.revenueJobs === p.totals.completedCount, 'recon rows tie to totals');
    ok(!byId['e-test-by-id'], 'test card listed by ID is excluded');
    ok(p.hygiene.possibleTestCards.some((x) => x.id === 'e-named-test'), 'test-looking card is flagged, not dropped');
    ok(byId['e-multi'].offer === 'Multiple offers', 'two offer tags → Multiple offers');
    ok(byId['e-finance'].offer === 'Uncategorised' && p.hygiene.unknownOfferTags.some((t) => t.tag === 'offer 5 - finance'), 'unknown "offer 5" tag → Uncategorised + listed in hygiene');
    ok(byId['o3'].offer === 'Website enquiries' && byId['o3'].channel === 'Website', 'website Contact Us lead → Website enquiries line, Website channel');
    ok(byId['o0'].offer === 'Multi-room air con' && byId['o0'].channel === 'Google', 'offer 1 tag + google → Multi-room air con, Google');
    ok(byId['o2'].offer === 'Winter booking, spring slot' && byId['o2'].channel === 'Meta', 'offer 3 tag + facebook source → Winter booking, Meta');
    ok(byId['e-open-in-won'].group === 'quoted' && byId['e-open-in-won'].mismatch, 'open card in a won stage → quoted + mismatch flag');
    ok(byId['e-won-in-quoted'].group === 'won' && byId['e-won-in-quoted'].mismatch && byId['e-won-in-quoted'].wonBasis === 'status set to won', 'status Won in a quote stage → won (status rule), mismatch flagged');
    ok(!byId['e-prelaunch-won'], 'pre-launch card won after launch → not A2B revenue (launch leads only)');
    ok(!byId['e-prelaunch-lead'], 'pre-launch open card is outside the since-launch recon');
    ok(byId['e-midnight'].created === '2026-12-04', '00:30 on 4 Dec counts on 4 Dec (UK day)');
    ok(byId['e-aftercare'].pipeline === 'Aftercare' && byId['e-aftercare'].group === 'won', 'second pipeline is included while no PIPELINES filter is set');
    ok(p.hygiene.wonZeroValue >= 1 && p.hygiene.placeholderValues >= 1, 'zero-value win and £1 placeholder are flagged');
    ok(p.totals.paidLeads === (p.leads.byChannel.Meta || 0) + (p.leads.byChannel.Google || 0), 'paid leads = Meta + Google leads');
    const nov = (await run(app.ghl, { client: TOKEN, start: '2026-11-01', end: '2026-11-30' })).body;
    ok(nov.totals.jobCount === 2 && nov.totals.completedCount === 0, 'last month (Nov, pre-launch): GHL truth, 2 old cards, 0 won');

    const s = await run(app.sanity, { client: TOKEN, strict: '1' });
    ok(s.statusCode === 200 && s.body.status === 'PASS', `sanity PASS (${s.body.passed} passed, ${s.body.warnings} warnings)` + why(s));
    const warn = s.body.checks.filter((c) => c.warn).map((c) => c.name);
    ok(warn.includes('Meta ads') && warn.includes('Google ads'), 'ads not connected = warning, not failure');
    ok(s.body.checks.some((c) => c.name === 'CRM calls live' && c.ok), 'calls endpoint live through the fixture');
    ok(s.body.checks.some((c) => c.name === 'report page served' && c.ok), 'report page served and names London Climate Solutions');
    state.ssoWall = true;
    const w = await run(app.sanity, { client: TOKEN });
    const served = w.body.checks.find((c) => c.name === 'report page served');
    ok(w.body.status === 'FAIL' && !served.ok && /login wall/.test(served.detail), 'behind Vercel\'s login wall: FAIL, and the detail names the wall (not "HTTP 200")');
    state.ssoWall = false;
  }

  console.log('\nC · won rule "stage"');
  {
    const app = load((CFG) => { genericGhl(CFG); CFG.WON_RULE = 'stage'; });
    const s = await run(app.sanity, { client: TOKEN });
    ok(s.body.status === 'PASS', 'sanity PASS under the stage rule' + why(s));
    const p = (await run(app.ghl, { ...RANGE_ALL, recon: '1' })).body;
    const byId = Object.fromEntries(p.recon.rows.map((x) => [x.id, x]));
    ok(byId['e-open-in-won'].group === 'won' && byId['e-won-in-quoted'].group === 'quoted', 'stage rule: the two mismatched cards swap sides');
  }

  console.log('\nD · GHL repeats a card across pages');
  {
    state.duplicateAcrossPages = true;
    const app = load(genericGhl);
    const s = await run(app.sanity, { client: TOKEN, fresh: '1' });
    const c = s.body.checks.find((x) => x.name.startsWith('every opportunity fetched'));
    ok(s.body.status === 'FAIL' && c && !c.ok, 'fetched != API total is caught: ' + (c && c.detail));
    state.duplicateAcrossPages = false;
  }

  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
