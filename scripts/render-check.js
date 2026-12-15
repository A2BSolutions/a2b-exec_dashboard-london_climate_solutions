#!/usr/bin/env node
/**
 * Renders the report headless in every period preset plus a custom range, in
 * demo mode and on the fake-GHL fixture, and fails on any page error, a missing
 * banner, or a NaN/undefined on the page.   node scripts/render-check.js [outDir]
 */
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const OUT = process.argv[2] || '';
const PRESETS = ['last3', 'last7', 'last14', 'last28', 'last30', 'last90', 'thisWeek', 'mtd', 'lastMonth', 'thisYear', 'allTime'];
let failures = 0;
const ok = (c, m) => { console.log((c ? '  ok   ' : '  FAIL ') + m); if (!c) failures += 1; };

function startServer(port, fixture) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(__dirname, 'dev-server.js'), '--port', String(port)].concat(fixture ? ['--fixture'] : []),
      { env: { ...process.env, FIXTURE_CARDS: '24' }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', (d) => { if (/preview/.test(String(d))) resolve(p); });
  });
}

async function checkMode(browser, port, fixture) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|jsdelivr|ERR_|net::/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(`http://localhost:${port}/report.html?client=lcs-local1`, { waitUntil: 'domcontentloaded' });
  const label = fixture ? 'fixture' : 'demo';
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
      };
    });
    ok(fixture ? !st.demo : st.demo, `${label} · ${key}: ${st.period} · stamp "${st.stamp}" · ${fixture ? 'no demo banner' : 'demo banner on'}${st.info.length ? ' · info: ' + st.info.join(' / ') : ''}`);
    ok(!st.bad && !st.varci, `${label} · ${key}: no NaN/undefined and no other client's name on the page`);
    if (key === 'lastMonth') ok(/^before launch$/i.test(st.stamp || ''), `${label} · lastMonth reads "Before launch"`);
    if (key === 'mtd' && fixture) ok(/NOT CONNECTED/.test(st.meta), `${label} · Meta shows NOT CONNECTED`);
    if (key === 'custom') ok(/04 Dec 2026/.test(st.period), `${label} · custom range starting before launch is clamped to 4 Dec`);
    if (OUT && (key === 'mtd' || key === 'lastMonth')) await page.screenshot({ path: path.join(OUT, `${label}-${key}.png`), fullPage: true });
  }
  ok(errors.length === 0, `${label}: no page errors${errors.length ? ' · ' + errors.join(' | ') : ''}`);
  await page.close();
}

(async () => {
  const demo = await startServer(8791, false);
  const fix = await startServer(8792, true);
  const browser = await chromium.launch();
  try {
    console.log('\nDemo mode (GHL not configured)');
    await checkMode(browser, 8791, false);
    console.log('\nFixture mode (fake GHL, live-data path)');
    await checkMode(browser, 8792, true);
  } finally {
    await browser.close(); demo.kill(); fix.kill();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
