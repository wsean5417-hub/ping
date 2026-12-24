// An iPhone journey in Safari's engine (WebKit), which GitHub runs after every
// change. To try the script itself in Chromium: ENGINE=chromium node tests/safari.cjs
// It can't check a real compass, GPS, speaker or silent switch.
const playwright = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert/strict');

const ENGINE = process.env.ENGINE || 'webkit';
const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
const north = (m, accuracy = 5) => ({ latitude: 51.5 + m / 111195, longitude: -0.12, accuracy });
const server = http.createServer((q, r) => {
  let f = decodeURIComponent(q.url.split('?')[0]).replace(/^\/ping/, '');
  if (f.endsWith('/')) f += 'index.html';
  fs.readFile(path.join(ROOT, f), (e, d) => {
    r.writeHead(e ? 404 : 200, { 'content-type': TYPES[path.extname(f)] || 'text/plain' });
    r.end(d);
  });
});

const until = async (what, fn, ms = 20000) => {
  const end = Date.now() + ms * Number(process.env.PATIENCE || 1);
  let last;
  while (Date.now() < end) {
    last = await fn().catch((e) => e.message);
    if (last === true) return console.log('ok -', what);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`FAILED: ${what} (last: ${last})`);
};

// Only the parts a computer doesn't have: the compass, and being asked to allow it.
const COMPASS = `
  // Playwright's pretend iPhone can say its screen is turned when it's upright. Real ones say 0.
  window.toldAngle = screen.orientation?.angle;
  if (screen.orientation) Object.defineProperty(ScreenOrientation.prototype, 'angle', { configurable: true, get: () => window.angle ?? 0 });
  window.DeviceOrientationEvent ??= class extends Event {};
  window.asked = 0;
  DeviceOrientationEvent.requestPermission = () => {
    if (navigator.userActivation && !navigator.userActivation.isActive) return Promise.reject(new DOMException('', 'NotAllowedError'));
    window.asked++;
    return Promise.resolve('granted');
  };
  window.face = (degrees) => {
    clearInterval(window.facing);
    window.facing = setInterval(() => {
      const e = new Event('deviceorientation');
      e.webkitCompassHeading = degrees; e.webkitCompassAccuracy = 10;
      dispatchEvent(e);
    }, 50);
  };`;

(async () => {
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/ping/`;
  const browser = await playwright[ENGINE].launch();
  console.log(`# ${ENGINE} ${browser.version()}`);
  const tile = fs.readFileSync(path.join(__dirname, 'map-tile.pbf'));

  async function phone(device, { where = 0, init = '', dark = false, contrast = 'no-preference' } = {}) {
    const ctx = await browser.newContext({ ...playwright.devices[device], defaultBrowserType: undefined, colorScheme: dark ? 'dark' : 'light', contrast, geolocation: north(where), permissions: ['geolocation'] });
    await ctx.route('https://tiles.openfreemap.org/**', (route) => route.fulfill({
      body: route.request().url().includes('/planet/') ? tile : Buffer.alloc(0), contentType: 'application/x-protobuf', headers: { 'access-control-allow-origin': '*' } }));
    await ctx.addInitScript(COMPASS + init);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => { console.error('PAGE ERROR', e.message); process.exitCode = 1; });
    // Playwright adds a style of its own for each screenshot, which Ping's rules rightly block.
    let taking = 0;
    const screenshot = page.screenshot.bind(page);
    page.screenshot = async (options) => {
      taking++;
      try { return await screenshot(options); } finally { setTimeout(() => { taking--; }, 300); }
    };
    page.on('console', (m) => { if (/Content Security Policy/.test(m.text()) && !(taking && /stylesheet/.test(m.text()))) { console.error('BLOCKED', m.text()); process.exitCode = 1; } });
    await page.goto(url);
    return {
      ctx, page,
      text: (id) => page.locator(`#${id}`).innerText(),
      seen: (id) => page.locator(`#${id}`).isVisible(),
      shot: async (n) => { if (process.env.SHOTS) { await page.waitForTimeout(600); await page.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); } },
      fits: () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    };
  }
  // A drawn map has many colours, a blank one hardly any.
  const mapDrawn = async (page) => {
    const { width, height } = page.viewportSize();
    return (await page.screenshot({ clip: { x: 0, y: height * 0.45, width, height: 150 } })).length > 15000;
  };
  const saved = "if (!localStorage.getItem('ping.spot.v1')) localStorage.setItem('ping.spot.v1', JSON.stringify({ lat: 51.5, lng: -0.12, accuracy: 6, savedAt: Date.now() }));";

  const scenarios = {
    async 'save a spot and be guided back'() {
      const { ctx, page, text, seen, shot, fits } = await phone('iPhone 15');
      await until('picture behind the start screen loads', () => page.evaluate(async () => {
        const img = new Image();
        img.src = getComputedStyle(document.querySelector('#picture')).backgroundImage.slice(5, -2);
        await img.decode();
        return img.naturalWidth > 0;
      }));
      assert.ok(await fits(), 'start screen fits');
      await shot('safari-1-start');
      await page.click('#remember');
      await until('spot is saved', async () => (await text('saved-accuracy')) === '5 m');
      await page.click('#saved-note');
      await page.fill('#note', 'Floor 3, by the lift');
      await page.click('#note-save');
      await until('note is saved', async () => (await text('saved-note')) === 'Floor 3, by the lift');
      await ctx.setGeolocation(north(200));
      await page.click('#guide-me');
      await until('200 m away', async () => (await text('distance')) === '200 m');
      if (await seen('turn-on-arrow')) await page.click('#turn-on-arrow');
      await page.evaluate(() => window.face(90));
      await until('facing east: turn right', async () => (await text('turn')) === 'Turn right'
        || `${await text('turn')}, button ${await seen('turn-on-arrow')}, asked ${await page.evaluate(() => `${window.asked}, active ${navigator.userActivation?.isActive}, told ${window.toldAngle}, now ${screen.orientation?.angle}, old way ${window.orientation}, needle ${document.querySelector('#arrow').style.transform}`)}`);
      assert.ok((await page.evaluate(() => window.asked)) >= 1, 'asked to use the compass');
      await page.evaluate(() => window.face(180));
      await until('facing south: straight ahead', async () => (await text('turn')) === 'Straight ahead');
      console.log('# upright, this browser said the screen was turned by', await page.evaluate(() => `${window.toldAngle}, or ${window.orientation}; ${screen.orientation?.type}`));
      await page.evaluate(() => { window.angle = 90; });
      await until('allows for the screen being turned sideways', async () => (await text('turn')) === 'Turn left');
      await page.evaluate(() => { window.angle = 0; });
      await until('and back upright', async () => (await text('turn')) === 'Straight ahead');
      await until('map is drawn', () => mapDrawn(page));
      await shot('safari-2-finding');
      await page.reload();
      await until('remembered after reopening', async () => (await seen('distance')) && (await text('spot-note')) === 'Floor 3, by the lift');
      await ctx.setGeolocation(north(2));
      await until('says nearly there', () => seen('near'));
      await page.click('#back');
      await page.click('#back-yes');
      await until('back at the start', () => seen('remember'));
      await ctx.close();
    },
    async 'works without signal'() {
      const { ctx, page, text, seen } = await phone('iPhone 15', { where: 150, init: saved });
      await until('found by GPS', async () => (await text('distance')) === '150 m');
      await until('offline copy is kept', () => page.evaluate(async () => {
        await navigator.serviceWorker.ready;
        const app = (await caches.keys()).find((k) => k.startsWith('ping-app-'));
        return Boolean(app) && (await (await caches.open(app)).keys()).length > 20;
      }));
      await ctx.setOffline(true);
      await until('no-signal symbol appears', () => seen('no-signal'));
      await ctx.setGeolocation(north(120));
      await until('distance still updates', async () => (await text('distance')) === '120 m');
      await ctx.close();
    },
    async 'easier to use'() {
      const { ctx, page, text, seen, shot, fits } = await phone('iPhone SE (3rd gen)', { where: 200, dark: true, init: saved });
      await until('found by GPS', async () => (await text('distance')) === '200 m');
      const size = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
      assert.equal(await size(), 19, 'normal text size');
      console.log('# iPhone text size font:', await page.evaluate(() => CSS.supports('font', '-apple-system-body')), '- speech:', await page.evaluate(() => 'speechSynthesis' in window));
      if (await seen('speak')) {
        await page.click('#speak');
        assert.equal(await page.getAttribute('#speak', 'aria-pressed'), 'true');
      }
      await page.click('#open-help');
      await page.click('#help-easier summary');
      for (const name of ['Tell me when', 'Bigger text', 'Stronger contrast', 'Feet and miles']) await page.click(`#help-easier label:has-text("${name}")`);
      await shot('safari-3-settings');
      assert.ok(await page.evaluate(() => { const d = document.querySelector('#help'); return d.scrollWidth <= d.clientWidth; }), 'settings fit');
      await page.click('#close-help');
      assert.ok(Math.abs((await size()) - 24.7) < 0.1, 'bigger text');
      assert.equal(await text('distance'), '660 ft');
      assert.ok(await page.evaluate(() => document.documentElement.classList.contains('contrast')));
      assert.ok(await fits(), 'still fits');
      await shot('safari-4-bigger');
      await page.click('#open-help');
      await page.evaluate(() => window.face(180));
      await page.click('#check-phone');
      await until('phone check finishes', async () => (await text('check-summary')).startsWith('Finished'), 30000);
      const found = await page.locator('#check-list li').allInnerTexts();
      console.log('#', found.map((t) => t.replace(/\s+/g, ' ')).join('\n# '));
      assert.ok(found.some((t) => t.includes('Location: works')) && found.some((t) => t.includes('Compass: works')), found.join());
      await shot('safari-6-check');
      await page.click('#check-close');
      await page.click('#open-help');
      await page.keyboard.press('Escape');
      await until('Escape closes Help', async () => !(await seen('help')));
      await ctx.close();
    },
    async 'send a spot and open it'() {
      const a = await phone('iPhone 15', { init: 'navigator.share = async (d) => { window.shared = d; };' });
      await a.page.click('#send');
      await until('code is shown', async () => /^\d{3}\s?\d{3}$/.test((await a.text('share-code')).trim()));
      const code = (await a.text('share-code')).replace(/\D/g, '');
      await a.shot('safari-5-share');
      await a.page.click('#share-link');
      await until('link is shared', () => a.page.evaluate(() => Boolean(window.shared?.url)));
      const { url: link } = await a.page.evaluate(() => window.shared);
      await a.ctx.close();
      const b = await phone('iPhone SE (3rd gen)', { where: 250 });
      await b.page.click('#enter-code');
      await b.page.fill('#code', code);
      await b.page.click('#code-go');
      await until('code finds the place', async () => /^About 2[45]\d m south of you/.test(await b.text('received-about')));
      await b.page.goto(link);
      await until('link opens the place', () => b.seen('received-go'));
      await b.page.click('#received-go');
      await until('and guides there', async () => (await b.text('distance')) === '250 m');
      await b.ctx.close();
    },
  };

  const results = await Promise.allSettled(Object.entries(scenarios).map(([name, run]) => run().catch((e) => { throw new Error(`${name}: ${e.message}`); })));
  await browser.close();
  server.close();
  for (const { reason } of results) if (reason) { console.error(reason.message); process.exitCode = 1; }
  if (!process.exitCode) console.log(`All ${ENGINE} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
