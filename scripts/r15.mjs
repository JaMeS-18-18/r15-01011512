import { chromium, firefox } from 'playwright';
import fs from 'fs';

const variant = process.argv[2] || 'chromium-headed';
const OOB = process.env.OOB_URL;
const EMAIL = process.env.TEST_EMAIL;
const PASSWORD = process.env.TEST_PASSWORD;
const NAME = process.env.TEST_NAME || 'James Carter';
const t0 = Date.now();

const diag = {
  variant, ua: null, pageErrors: [], console: [], failed: [], cfResp: [], iframes: [],
  widget: null, token: null, token_len: 0, token_src: null, clicks: [],
  status: null, body: null, via: null, me: null, cookies: [], ts: null, elapsed_ms: 0
};

async function sendOOB() {
  diag.ts = new Date().toISOString();
  diag.elapsed_ms = Date.now() - t0;
  try {
    const r = await fetch(OOB, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(diag) });
    console.log('OOB status', r.status);
  } catch (e) { console.log('OOB err', e.message); }
}

async function main() {
  let browser;
  const args = ['--disable-blink-features=AutomationControlled', '--enable-webgl', '--ignore-gpu-blocklist',
    '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox'];
  if (variant.startsWith('firefox')) {
    browser = await firefox.launch({ headless: !variant.endsWith('headed') });
  } else if (variant.startsWith('chrome')) {
    browser = await chromium.launch({ channel: 'chrome', headless: false, args });
  } else if (variant.endsWith('headed')) {
    browser = await chromium.launch({ headless: false, args });
  } else {
    browser = await chromium.launch({ headless: true, channel: 'chromium', args });
  }
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'en-US', timezoneId: 'America/New_York' });
  await ctx.addInitScript(() => {
    try {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    } catch (e) {}
  });
  const page = await ctx.newPage();
  page.on('console', m => { if (diag.console.length < 80) diag.console.push(m.type() + ': ' + m.text().slice(0, 300)); });
  page.on('pageerror', e => { if (diag.pageErrors.length < 25) diag.pageErrors.push(String(e).slice(0, 500)); });
  page.on('requestfailed', r => { if (diag.failed.length < 40) diag.failed.push(r.url().slice(0, 220) + ' :: ' + (r.failure() ? r.failure().errorText : '')); });
  page.on('response', r => { const u = r.url(); if (u.includes('challenges.cloudflare.com') && diag.cfResp.length < 60) diag.cfResp.push(r.status() + ' ' + u.slice(0, 240)); });

  await page.goto('https://bitgolder.com/register', { waitUntil: 'domcontentloaded', timeout: 60000 });
  diag.ua = await page.evaluate(() => navigator.userAgent);

  const readState = () => page.evaluate(() => {
    const i = document.querySelector('input[name="cf-turnstile-response"]');
    let r = null;
    try { r = (window.turnstile && window.turnstile.getResponse) ? window.turnstile.getResponse() : null; } catch (e) {}
    const frames = [...document.querySelectorAll('iframe')].map(f => ({ src: (f.src || '').slice(0, 180), w: f.clientWidth, h: f.clientHeight }));
    const txt = document.body ? document.body.innerText.slice(0, 1200) : '';
    return { v: i ? i.value : null, r, n: document.querySelectorAll('iframe').length, frames, txt,
      hasTS: typeof window.turnstile, title: document.title, ua: navigator.userAgent };
  }).catch(e => ({ err: String(e) }));

  let token = null;
  let last = null;
  const start = Date.now();
  let clicks = 0;
  while (Date.now() - start < 80000) {
    last = await readState();
    diag.widget = { vlen: last.v ? last.v.length : 0, rlen: last.r ? last.r.length : 0, n: last.n, frames: last.frames, hasTS: last.hasTS, txt: last.txt };
    if (last.v && last.v.length > 20) { token = last.v; diag.token_src = 'input.value'; break; }
    if (last.r && last.r.length > 20) { token = last.r; diag.token_src = 'turnstile.getResponse'; break; }
    const el = Date.now() - start;
    // try clicking CF challenge checkbox/iframe a few times
    if (el > 5000 && clicks < 4 && (el % 7000) < 2200) {
      try {
        const cfFrames = page.frames().filter(f => f.url().includes('challenges.cloudflare.com'));
        for (const f of cfFrames) {
          try {
            const cb = await f.$('input[type="checkbox"]');
            if (cb) { await cb.click({ timeout: 2500 }); clicks++; diag.clicks.push('cb@' + el); }
            else { await f.locator('body').click({ position: { x: 24, y: 24 }, timeout: 2500 }); clicks++; diag.clicks.push('body@' + el); }
          } catch (e) { diag.clicks.push('frame-err@' + el + ':' + String(e).slice(0, 80)); }
        }
        if (!cfFrames.length) {
          const ifr = await page.$('iframe[src*="challenges.cloudflare.com"]');
          if (ifr) {
            const bb = await ifr.boundingBox();
            if (bb) {
              await page.mouse.move(bb.x + 10, bb.y + 10); await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 5 });
              await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2); clicks++; diag.clicks.push('pageclick@' + el);
            }
          }
        }
      } catch (e) { diag.clicks.push('clickerr@' + el + ':' + String(e).slice(0, 80)); }
    }
    await page.waitForTimeout(2000);
  }
  if (!last) last = await readState();
  diag.iframes = last.frames || [];

  if (token) {
    diag.token = token; diag.token_len = token.length;
    console.log('GOT TOKEN len=' + token.length + ' src=' + diag.token_src);
    const regBody = { name: NAME, email: EMAIL, password: PASSWORD, turnstile: token };
    let reg = null;
    try {
      reg = await page.evaluate(async (b) => {
        const r = await fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json', 'accept': 'application/json' }, body: JSON.stringify(b), credentials: 'include' });
        const t = await r.text();
        return { status: r.status, body: t.slice(0, 4000), via: 'browser-fetch' };
      }, regBody);
    } catch (e) { reg = { status: null, body: 'ERR ' + e.message, via: 'browser-fetch' }; }
    if (!reg.status) {
      try {
        const resp = await ctx.request.post('https://bitgolder.com/api/auth/register', {
          headers: { 'content-type': 'application/json', 'origin': 'https://bitgolder.com', 'referer': 'https://bitgolder.com/register' }, data: regBody
        });
        reg = { status: resp.status(), body: (await resp.text()).slice(0, 4000), via: 'ctx.request' };
      } catch (e) { diag.reg_err = String(e).slice(0, 300); }
    }
    diag.status = reg.status; diag.body = reg.body; diag.via = reg.via;
    await page.waitForTimeout(1200);
    try {
      diag.me = await page.evaluate(async () => { const r = await fetch('/api/auth/me', { credentials: 'include' }); return { status: r.status, body: (await r.text()).slice(0, 1500) }; });
    } catch (e) { diag.me = { err: String(e) }; }
  } else if (last && last.txt) {
    diag.widget_text = last.txt;
  }
  diag.cookies = await ctx.cookies();
  if (diag.cookies.some(c => c.name === 'av_session' && c.value)) {
    try { fs.writeFileSync('/tmp/r15_ok', variant); } catch (e) {}
    console.log('AV_SESSION_FOUND');
  }
  console.log('SUMMARY ' + JSON.stringify({ variant, hasToken: !!token, token_len: diag.token_len, status: diag.status, via: diag.via, body: diag.body ? String(diag.body).slice(0, 300) : null, cookieNames: diag.cookies.map(c => c.name), clicks: diag.clicks }));
  await browser.close();
}

main().catch(e => { diag.fatal = String(e && e.stack || e).slice(0, 1500); console.log('FATAL ' + diag.fatal); })
  .finally(sendOOB);
