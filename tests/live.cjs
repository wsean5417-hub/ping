// Two pretend phones share live with each other through the real service in
// server/, run on this computer. First: cd server && npm install
// Or REAL=1 node tests/live.cjs  to test the online service instead.
const { chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert/strict');

const ROOT = path.join(__dirname, '..');
const SITE_PORT = 8171, LIVE_PORT = 8791;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };
const REAL = Boolean(process.env.REAL);
// The online service only answers Ping's own address, so pretend to be there.
const url = REAL ? 'https://wsean5417-hub.github.io/ping/' : `http://localhost:${SITE_PORT}/ping/`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 12000) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn().catch((e) => e.message);
    if (last === true) return console.log('ok -', what);
    await wait(100);
  }
  throw new Error(`FAILED: ${what} (last: ${last})`);
};

// The app as it is, but pointed at the service on this computer.
const live = `ws://localhost:${LIVE_PORT}`;
const site = http.createServer((q, r) => {
  let f = decodeURIComponent(q.url.split('?')[0]).replace(/^\/ping/, '');
  if (f.endsWith('/')) f += 'index.html';
  fs.readFile(path.join(ROOT, f), (e, d) => {
    if (!REAL && f.endsWith('live.js')) d = String(d).replace(/LIVE_SERVICE = '[^']*'/, `LIVE_SERVICE = '${live}'`);
    if (!REAL && f.endsWith('index.html')) d = String(d).replace("connect-src 'self'", `connect-src 'self' ${live}`);
    r.writeHead(e ? 404 : 200, { 'content-type': TYPES[path.extname(f)] || 'text/plain' });
    r.end(d);
  });
});

(async () => {
  await new Promise((r) => site.listen(SITE_PORT, r));
  const service = REAL ? null : spawn(path.join(ROOT, 'server/node_modules/.bin/wrangler'),
    ['dev', '--port', String(LIVE_PORT), '--inspector-port', '0', '--var', `ALLOWED_ORIGINS:http://localhost:${SITE_PORT}`],
    { cwd: path.join(ROOT, 'server'), stdio: 'ignore', detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
  const tidyUp = () => { try { process.kill(-service.pid); } catch { /* gone */ } };
  process.on('exit', tidyUp);
  for (let i = 0; !REAL && i < 100 && !(await fetch(`http://localhost:${LIVE_PORT}/`).then((r) => r.ok, () => false)); i++) await wait(250);

  const browser = await chromium.launch(process.env.HTTPS_PROXY && REAL ? { proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost' } } : {});
  const tile = fs.readFileSync(path.join(__dirname, 'map-tile.pbf'));
  const at = (north, accuracy = 4) => ({ latitude: 51.5 + north / 111195, longitude: -0.12, accuracy });
  const sentToService = [];
  async function phone(device, where, { dark = false } = {}) {
    const ctx = await browser.newContext({ ...devices[device], defaultBrowserType: undefined, serviceWorkers: REAL ? 'block' : 'allow', colorScheme: dark ? 'dark' : 'light', geolocation: at(where), permissions: ['geolocation'] });
    await ctx.route('https://tiles.openfreemap.org/**', (route) => route.fulfill({
      body: route.request().url().includes('/planet/') ? tile : Buffer.alloc(0), headers: { 'access-control-allow-origin': '*' } }));
    if (REAL) {
      await ctx.route(`${url}**`, async (route) => {
        const { pathname } = new URL(route.request().url());
        const r = await fetch(`http://localhost:${SITE_PORT}${pathname}`);
        await route.fulfill({ status: r.status, contentType: r.headers.get('content-type'), body: Buffer.from(await r.arrayBuffer()) });
      });
    }
    await ctx.addInitScript(`{ const now = Date.now; window.skew = 0; Date.now = () => now() + window.skew; }
      navigator.share = async (d) => { window.shared = d; };`);
    const open = async (address = url) => {
      const page = await ctx.newPage();
      page.on('pageerror', (e) => { console.error('PAGE ERROR', e); process.exitCode = 1; });
      page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) { console.error(m.text()); process.exitCode = 1; } });
      page.on('websocket', (w) => w.on('framesent', (f) => sentToService.push(String(f.payload))));
      await page.goto(address);
      return page;
    };
    return { ctx, open, page: await open(), move: (n, a) => ctx.setGeolocation(at(n, a)) };
  }
  const text = (p, id) => p.locator(`#${id}`).innerText();
  const seen = (p, id) => p.locator(`#${id}`).isVisible();
  const shot = async (p, n) => { if (process.env.SHOTS) { await wait(700); await p.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); } };

  const anna = await phone('Pixel 7', 0);
  const ben = await phone('iPhone SE (3rd gen)', 300);

  await anna.page.click('#send');
  await until('offers live sharing', () => seen(anna.page, 'share-live'));
  await anna.page.fill('#share-note', 'Red <b>coat</b>');
  await anna.page.click('#share-live');
  await shot(anna.page, '40-setup');
  await anna.page.click('#live-minutes label >> nth=0');
  await anna.page.click('#live-start');
  await until('sharing starts', async () => (await seen(anna.page, 'live-link')) && /Ends in 1[45] minutes/.test(await text(anna.page, 'live-about')));
  await anna.page.click('#live-link');
  const link = await anna.page.evaluate(() => window.shared.url);
  await shot(anna.page, '41-sharing');

  await ben.page.goto(link);
  await until('friend sees who and where before accepting', async () => (await text(ben.page, 'received-note')) === '“Red <b>coat</b>”' && (await text(ben.page, 'received-about')).startsWith('Live now'));
  await shot(ben.page, '42-received');
  await ben.page.click('#received-go');
  await until('friend is guided', async () => (await text(ben.page, 'distance')) === '300 m' && (await text(ben.page, 'saved-ago')) === 'Live now');
  await wait(4000);
  await anna.move(50);
  await until('the arrow follows', async () => (await text(ben.page, 'distance')) === '250 m');
  assert.equal(await ben.page.evaluate(() => location.hash), '');

  assert.equal(await text(ben.page, 'send-label'), 'Share back');
  await shot(ben.page, '43-following');
  assert.equal(await seen(anna.page, 'live-friend'), false, 'the friend is not shown without choosing to be');
  await ben.page.click('#send-from-map');
  await shot(ben.page, '44-share-back');
  await ben.page.click('#share-back-yes');
  await until('friend is live too', () => seen(ben.page, 'live-pill'));
  await until('owner is told', () => seen(anna.page, 'live-friend'));
  await shot(anna.page, '45-both');
  await anna.page.click('#live-friend');
  await until('owner is guided to them', async () => (await text(anna.page, 'distance')) === '250 m');
  await wait(4000);
  await ben.move(150);
  await until('both see each other move', async () => (await text(anna.page, 'distance')) === '100 m' && (await text(ben.page, 'distance')) === '100 m');
  await shot(anna.page, '46-meeting');

  // The owner's phone closes Ping. The friend is told, and it carries on later.
  await anna.page.close();
  await ben.page.evaluate(() => { window.skew = 3 * 60000; });
  await until('says when they were last seen', async () => (await text(ben.page, 'saved-ago')).startsWith('Last seen 3 minutes ago'));
  await ben.page.evaluate(() => { window.skew = 0; });
  await anna.move(100);
  anna.page = await anna.open();
  await until('carries on after reopening', async () => (await seen(anna.page, 'live-pill')) && (await text(ben.page, 'distance')) === '50 m');

  // The friend stops sharing back, but still follows.
  await ben.page.click('#live-pill');
  await until('friend sees their own controls', async () => (await text(ben.page, 'live-title')) === "You're sharing back" && !(await seen(ben.page, 'live-link')));
  await ben.page.click('#live-stop');
  await until('friend still follows', async () => (await seen(ben.page, 'distance')) && !(await seen(ben.page, 'live-pill')));
  await wait(4000);
  await anna.move(130);
  await until('and still sees movement', async () => (await text(ben.page, 'distance')) === '20 m');

  // Their own link just opens the controls. A second person can look and decline.
  const carl = await phone('Pixel 7', 500, { dark: true });
  await carl.page.goto(link);
  await until('another friend can look', async () => (await text(carl.page, 'received-about')).startsWith('Live now'));
  await carl.page.click('#received-no');
  await until('and say no', async () => (await seen(carl.page, 'remember')) && !(await seen(carl.page, 'to-friend')));
  assert.equal(await carl.page.evaluate(() => localStorage.getItem('ping.live.v1')), null);

  // Stop.
  await anna.page.click('#live-pill');
  await until('owner controls', () => seen(anna.page, 'live-stop'));
  await anna.page.click('#live-stop');
  await until('friend is told it ended', async () => (await text(ben.page, 'saved-ago')).startsWith('Sharing ended, last seen'));
  await until('owner is no longer live', async () => !(await seen(anna.page, 'live-pill')));
  assert.equal(await anna.page.evaluate(() => localStorage.getItem('ping.live.v1')), null);
  await anna.page.reload();
  await wait(1500);
  assert.equal(await seen(anna.page, 'live-pill'), false, 'does not start again by itself');
  await carl.page.goto(link);
  await until('the link is dead afterwards', async () => (await text(carl.page, 'received-about')).includes('has ended') && !(await seen(carl.page, 'received-go')));
  await ben.page.click('#back');
  await ben.page.click('#back-yes');
  await until('friend is cleared', async () => (await seen(ben.page, 'remember')) && !(await seen(ben.page, 'to-friend')));

  // Stopping without signal must still get through.
  await anna.page.evaluate(() => localStorage.clear());
  await anna.page.reload();
  await anna.page.click('#send');
  await anna.page.click('#share-live');
  await anna.page.click('#live-start');
  await until('second share starts', () => seen(anna.page, 'live-link'));
  await anna.page.click('#live-link');
  const second = await anna.page.evaluate(() => window.shared.url);
  await carl.page.goto(second);
  await until('second share is seen', async () => (await text(carl.page, 'received-about')).startsWith('Live now'));
  await anna.page.evaluate(() => { const s = JSON.parse(localStorage.getItem('ping.live.v1')); window.keep = JSON.stringify({ ...s, stopping: true }); });
  const stopped = await anna.page.evaluate(() => window.keep);
  await anna.page.close();
  const later = await anna.ctx.newPage();
  await later.addInitScript(`if (!sessionStorage.once) { sessionStorage.once = 1; localStorage.setItem('ping.live.v1', ${JSON.stringify(stopped)}); }`);
  await later.goto(url);
  await until('a stop made offline is delivered later', async () => (await text(carl.page, 'received-about')).includes('has ended'));
  assert.equal(await seen(later, 'live-pill'), false);

  // Nothing readable, and no key, ever went to the service.
  const sent = sentToService.join('\n');
  assert.ok(sentToService.length > 10);
  const key = link.split(',')[2];
  for (const secret of [key, 'coat', '51.5', '-0.12']) assert.ok(!sent.includes(secret), `${secret} was not sent`);

  await browser.close();
  site.close();
  tidyUp();
  console.log('Live sharing works');
  process.exit();
})().catch((e) => { console.error(e); process.exit(1); });
