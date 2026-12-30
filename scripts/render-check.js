#!/usr/bin/env node
/**
 * Renders the report headless in every period preset plus a custom range, in
 * demo mode, on the fixture with ServiceM8 connected, on the fixture with
 * ServiceM8 missing, and on the fixture with Meta spend live but Google not
 * connected (cost per lead must then divide Meta spend by Meta leads only). Fails on any page error, a missing banner, a NaN or
 * undefined on the page, or a revenue figure shown while ServiceM8 is missing.
 *   node scripts/render-check.js [outDir]
 */
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const OUT = process.argv[2] || '';
const PRESETS = ['last3', 'last7', 'last14', 'last28', 'last30', 'last90', 'thisWeek', 'mtd', 'lastMonth', 'thisYear', 'allTime'];
let failures = 0;
const num = (t) => parseFloat(String(t).replace(/[£,×]/g, ''));
const ok = (c, m) => { console.log((c ? '  ok   ' : '  FAIL ') + m); if (!c) failures += 1; };

function startServer(port, fixture, noSm8, meta) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(__dirname, 'dev-server.js'), '--port', String(port)].concat(fixture ? ['--fixture'] : [], noSm8 ? ['--no-sm8'] : [], meta ? ['--meta'] : []),
      { env: { ...process.env }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', (d) => { if (/preview/.test(String(d))) resolve(p); });
  });
}

async function checkMode(browser, port, fixture, noSm8, meta) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|jsdelivr|ERR_|net::/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(`http://localhost:${port}/report.html?client=lcs-local1`, { waitUntil: 'domcontentloaded' });
  const label = fixture ? (noSm8 ? 'no-sm8' : meta ? 'meta-live' : 'fixture') : 'demo';
  for (const key of PRESETS.concat(['custom'])) {
    await page.waitForSelector('#rangeSelect');
    if (key === 'custom') {
      await page.selectOption('#rangeSelect', 'custom');
      await page.fill('#cFrom', '2026-11-20');
      await page.fill('#cTo', '2026-12-10');
      await page.click('#cApply');
    } else {
      await page.selectOption('#rangeSelect', key);
    }
    await page.waitForFunction((k) => { const s = document.getElementById('rangeSelect'); return s && s.value === k; }, key);
    await page.waitForTimeout(150);
    const st = await page.evaluate(() => {
      const flag = document.querySelector('.demoflag');
      const txt = document.getElementById('page').innerText;
      return {
        demo: !!(flag && flag.classList.contains('on') && flag.offsetHeight > 0),
        info: [...document.querySelectorAll('.infoflag')].map((x) => x.innerText.split('.')[0]),
        stamp: (document.querySelector('.stamp') || {}).innerText,
        period: (document.querySelector('.sb-period') || {}).innerText,
        bad: /NaN|undefined|Infinity|\[object/.test(txt),
        varci: /varci|kayden/i.test(txt),
        meta: (txt.match(/Meta[^\n]*NOT CONNECTED/) || [])[0] || '',
        kpi: [...document.querySelectorAll('.kpis .kpi')].slice(0, 3).map((k) => k.querySelector('.v').innerText + ' | ' + k.querySelector('.d').innerText),
        logo: [...document.querySelectorAll('img.sb-logo, img.tb-logo')].map((i) => i.complete && i.naturalWidth > 0),
      };
    });
    ok(fixture ? !st.demo : st.demo, `${label} · ${key}: ${st.period} · stamp "${st.stamp}" · ${fixture ? 'no demo banner' : 'demo banner on'}${st.info.length ? ' · info: ' + st.info.join(' / ') : ''}`);
    ok(!st.bad && !st.varci, `${label} · ${key}: no NaN/undefined and no other client's name on the page`);
    if (key === 'lastMonth') ok(/^before launch$/i.test(st.stamp || ''), `${label} · lastMonth reads "Before launch"`);
    if (key === 'mtd' && fixture && !meta) ok(/NOT CONNECTED/.test(st.meta), `${label} · Meta shows NOT CONNECTED`);
    if (meta && (key === 'mtd' || key === 'allTime')) {
      const r = await page.evaluate(() => {
        const num = (t) => parseFloat(String(t).replace(/[£,×]/g, ''));
        const tables = [...document.querySelectorAll('table')];
        const head = (t) => (t.querySelector('thead') || {}).innerText || '';
        const ch = tables.find((t) => /lead channel/i.test(head(t)));
        const po = tables.find((t) => /meta ads/i.test(head(t)));
        const row = (t, re) => [...t.querySelectorAll('tbody tr')].find((x) => re.test(x.cells[0].innerText.trim()));
        const m = row(ch, /^Meta/i), g = row(ch, /^Google/i), poT = row(po, /^Total/i);
        const kpi = [...document.querySelectorAll('.kpi')].find((k) => /cost per paid lead/i.test(k.querySelector('.k').innerText));
        return {
          mLive: /LIVE/.test(m.cells[0].innerText), gOff: /NOT CONNECTED/.test(g.cells[0].innerText), gLeads: num(g.cells[2].innerText),
          mSpend: num(m.cells[1].innerText), mLeads: num(m.cells[2].innerText), mCpl: m.cells[3].innerText.trim(),
          kpiV: kpi.querySelector('.v').innerText.trim(), kpiD: kpi.querySelector('.d').innerText.trim(),
          poLeads: num(poT.cells[4].innerText), poCpl: poT.cells[5].innerText.trim(),
        };
      });
      ok(r.mLive && r.gOff && r.gLeads > 0, `${label} · ${key}: Meta LIVE, Google NOT CONNECTED with ${r.gLeads} Google leads in GHL`);
      // The spend cell is rounded to whole pounds, so allow for that rounding.
      ok(r.kpiV === r.mCpl && Math.abs(num(r.kpiV) - r.mSpend / r.mLeads) <= 0.5 / r.mLeads + 0.006,
        `${label} · ${key}: cost per paid lead ${r.kpiV} == Meta spend £${r.mSpend} ÷ ${r.mLeads} Meta leads (Google leads left out)`);
      ok(/google not connected/i.test(r.kpiD), `${label} · ${key}: tile says why: "${r.kpiD}"`);
      ok(r.poLeads === r.mLeads && r.poCpl === r.kpiV, `${label} · ${key}: spend-by-offer total ${r.poLeads} leads, ${r.poCpl} matches`);
    }
    if (key === 'custom') ok(/04 Dec 2026/.test(st.period), `${label} · custom range starting before launch is clamped to 4 Dec`);
    if (key === 'mtd') ok(st.logo.length === 2 && st.logo.every(Boolean), `${label} · logo loaded in the top bar and the masthead`);
    if (noSm8) ok(st.kpi.every((k) => /^—/.test(k) && /NOT CONNECTED/.test(k)), `${label} · ${key}: revenue, jobs won and quotes read — / NOT CONNECTED, never £0`);
    if (fixture && !noSm8 && key === 'allTime') ok(/£76,200/.test(st.kpi[0]), `${label} · since launch: revenue won £76,200 from the ServiceM8 fixture (${st.kpi[0]})`);
    if (OUT && (key === 'mtd' || key === 'lastMonth' || key === 'allTime')) await page.screenshot({ path: path.join(OUT, `${label}-${key}.png`), fullPage: true });
  }
  ok(errors.length === 0, `${label}: no page errors${errors.length ? ' · ' + errors.join(' | ') : ''}`);
  await page.close();
}

(async () => {
  const demo = await startServer(8791, false);
  const fix = await startServer(8792, true);
  const nos = await startServer(8793, true, true);
  const met = await startServer(8794, true, false, true);
  const browser = await chromium.launch();
  try {
    console.log('\nDemo mode (GHL not configured)');
    await checkMode(browser, 8791, false);
    console.log('\nFixture mode (fake GHL + ServiceM8, shipped config)');
    await checkMode(browser, 8792, true);
    console.log('\nFixture mode, ServiceM8 not connected');
    await checkMode(browser, 8793, true, true);
    console.log('\nFixture mode, Meta spend live, Google not connected');
    await checkMode(browser, 8794, true, false, true);
  } finally {
    await browser.close(); demo.kill(); fix.kill(); nos.kill(); met.kill();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
