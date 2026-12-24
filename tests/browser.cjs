// Drives the real app in a pretend phone. Needs Playwright (and Chromium).
// Set SHOTS=/some/folder to keep screenshots.
const { chromium, devices } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert/strict');
const { execFile } = require('child_process'), { promisify } = require('util');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
const SPOT = { latitude: 51.5, longitude: -0.12, accuracy: 4 };
const north = (m, accuracy = 5) => ({ ...SPOT, latitude: SPOT.latitude + m / 111195, accuracy });

// The pretend website. bump: pretend a newer version has been published.
const makeServer = (site = { bump: 0 }) => http.createServer((q, r) => {
  let f = decodeURIComponent(q.url.split('?')[0]).replace(/^\/ping/, '');
  if (f.endsWith('/')) f += 'index.html';
  fs.readFile(path.join(ROOT, f), (e, d) => {
    if (site.bump && f.endsWith('sw.js')) d = String(d).replace(/VERSION = (\d+)/, (_, n) => `VERSION = ${+n + site.bump}`);
    if (site.bump && f.endsWith('index.html')) d = String(d).replace('<title>Ping', '<title>New Ping');
    r.writeHead(e ? 404 : 200, { 'content-type': TYPES[path.extname(f)] || 'text/plain' });
    r.end(d);
  });
});

const server = makeServer();

const until = async (what, fn, ms = 9000) => {
  const end = Date.now() + ms * Number(process.env.PATIENCE || 1);
  let last;
  while (Date.now() < end) {
    last = await fn().catch((e) => e.message);
    if (last === true) return console.log('ok -', what);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`FAILED: ${what} (last: ${last})`);
};

(async () => {
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/ping/`;
  const browser = await chromium.launch();
  const tile = fs.readFileSync(path.join(__dirname, 'map-tile.pbf')); // a real one, reused everywhere

  async function phone(device, { init, geo = true, dark = false, address = url } = {}) {
    const ctx = await browser.newContext({
      ...devices[device], defaultBrowserType: undefined, colorScheme: dark ? 'dark' : 'light',
      geolocation: SPOT, permissions: [...(geo ? ['geolocation'] : []), 'accelerometer', 'gyroscope', 'magnetometer'],
    });
    const state = { tiles: 0, down: false };
    await ctx.route('https://tiles.openfreemap.org/**', async (route) => {
      if (state.down) return route.abort();
      if (state.broken) return route.fulfill({ status: 503, body: 'busy', headers: { 'access-control-allow-origin': '*' } });
      const where = route.request().url();
      if (where.includes('/planet/')) state.tiles++;
      let body = where.includes('/planet/') ? tile : Buffer.alloc(0);
      if (process.env.REAL_MAP) { // a folder: use the real map, for looking at screenshots
        const file = path.join(process.env.REAL_MAP, where.replace(/\W+/g, '_'));
        if (!fs.existsSync(file)) await promisify(execFile)('curl', ['-sSf', '--compressed', '-o', file, where]).catch(() => {});
        if (fs.existsSync(file)) body = fs.readFileSync(file);
      }
      return route.fulfill({ body, contentType: 'application/x-protobuf', headers: { 'access-control-allow-origin': '*' } });
    });
    // Lets a test pretend time has passed: window.skew = milliseconds.
    await ctx.addInitScript('{ const now = Date.now; window.skew = 0; Date.now = () => now() + window.skew; }');
    if (init) await ctx.addInitScript(init);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => { console.error('PAGE ERROR', e); process.exitCode = 1; });
    await page.goto(address);
    const text = (id) => page.locator(`#${id}`).innerText();
    const shot = (n) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${n}.png` });
    return { ctx, page, state, text, shot, seen: (id) => page.locator(`#${id}`).isVisible() };
  }

  // Two quick taps in the same place, whatever is there by the second one.
  const doubleTap = async (page, selector) => {
    const b = await page.locator(selector).boundingBox();
    for (let i = 0; i < 2; i++) {
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await page.waitForTimeout(80);
    }
  };

  // A drawn map has far more detail than a blank one, so its picture is bigger.
  const mapDrawn = async (page) => (await page.screenshot({
    clip: { x: 0, y: page.viewportSize().height * 0.45, width: page.viewportSize().width, height: 150 },
  })).length > 15000; // blank is about 8,000

  // Two fingers moving together, which zooms the map out.
  const pinchOut = async (ctx, page) => {
    const cdp = await ctx.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    await touch('touchStart', [[120, 450], [300, 600]]);
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', [[120 + i * 8, 450 + i * 6], [300 - i * 8, 600 - i * 6]]);
      await page.waitForTimeout(60);
    }
    await touch('touchEnd', []);
  };

  const turnAndroid = (page, alpha) => page.evaluate((a) => {
    clearInterval(window.fakeCompass);
    window.fakeCompass = setInterval(() => window.dispatchEvent(new DeviceOrientationEvent(
      'deviceorientationabsolute', { alpha: a, beta: 20, gamma: 0, absolute: true })), 50);
  }, alpha);

  const scenarios = [];

  // ---------- Easier to see, hear and use ----------
  const listen = `
    window.said = []; window.buzzes = []; window.beeps = 0;
    window.announced = [];
    addEventListener('DOMContentLoaded', () => { const el = document.querySelector('#spoken'); new MutationObserver(() => { if (el.textContent) window.announced.push(el.textContent); }).observe(el, { childList: true }); });
    // A pretend voice that behaves like a phone's: one thing at a time, it can be slow,
    // fail or be cut off, and it can refuse (without saying so) until there's a real tap.
    window.voice = { delay: 20, length: 50, needsTap: false, error: '', cut: [] };
    {
      let tapping = false, line = [], busy = null;
      addEventListener('click', (e) => { if (e.isTrusted) { tapping = true; setTimeout(() => { tapping = false; }); } }, true);
      const next = () => {
        if (busy || !line.length) return;
        const u = busy = line.shift();
        setTimeout(() => {
          if (busy !== u) return;
          if (window.voice.error) { busy = null; u.onerror?.({ error: window.voice.error }); return next(); }
          if (u.volume !== 0) window.said.push(u.text);
          u.started = true;
          u.onstart?.({});
          setTimeout(() => { if (busy === u) { busy = null; u.onend?.({}); next(); } }, window.voice.length);
        }, window.voice.delay);
      };
      Object.defineProperty(window, 'speechSynthesis', { value: {
        cancel() {
          if (busy?.started) window.voice.cut.push(busy.text);
          for (const u of [busy, ...line]) u && setTimeout(() => u.onerror?.({ error: 'canceled' }));
          busy = null; line = [];
        },
        speak(u) {
          if (window.voice.needsTap && !tapping) return;
          window.voice.needsTap = false;
          line.push(u); next();
        },
      } });
    }
    navigator.vibrate = (p) => { window.buzzes.push(p); return true; };
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...a) { window.beeps++; return start.apply(this, a); };
    if (!localStorage.getItem('ping.spot.v1')) localStorage.setItem('ping.spot.v1', JSON.stringify({ lat: 51.5, lng: -0.12, accuracy: 6, savedAt: Date.now() }));`;
  scenarios.push(async () => {
    const { ctx, page, text, shot } = await phone('Pixel 7', { init: listen });
    await ctx.setGeolocation(north(200));
    await until('listening: on the way', async () => (await text('distance')) === '200 m');
    const said = () => page.evaluate(() => window.said);
    await turnAndroid(page, 270); // facing east, so south is to the right
    await until('screen readers are told the turn', async () => (await text('spoken')).startsWith("It's to your right. 200 metres."));
    assert.deepEqual(await said(), [], 'silent until asked');
    const announced = await page.evaluate(() => window.announced);
    assert.deepEqual(announced.map((t) => t.includes('Ping points in a straight line')), announced.map((t, i) => i === 0), 'warned once, first');
    await page.click('#speak');
    assert.equal(await page.getAttribute('#speak', 'aria-pressed'), 'true');
    await until('speaks the turn', async () => (await said()).at(-1) === "It's to your right. 200 metres.");
    assert.match((await said())[0], /^Speaking directions\. Ping points in a straight line\. It doesn't know about roads/);
    assert.equal(await text('spoken'), '', 'no old direction left for screen readers');
    await page.click('#say-again');
    await until('says it again', async () => (await said()).filter((t) => t === "It's to your right. 200 metres.").length === 2);

    await page.click('#open-help');
    const sofar = (await said()).length;
    await turnAndroid(page, 90); // facing west
    await page.waitForTimeout(5000);
    assert.equal((await said()).length, sofar, 'quiet behind Help');
    await page.click('#close-help');
    await until('and says it afterwards', async () => (await said()).at(-1) === "It's to your left. 200 metres.");
    await page.click('#open-help');
    await page.click('#help-easier summary');
    await page.click('text=facing the right way');
    await page.click('text=Feet and miles');
    await page.click('text=Bigger text');
    await shot('60-settings');
    await page.click('#close-help');
    assert.equal(await text('distance'), '660 ft');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), '24.7px');
    const before = (await page.evaluate(() => window.buzzes)).length;
    await turnAndroid(page, 180); // facing south
    await until('buzzes when facing the right way', async () => (await page.evaluate(() => window.buzzes)).length === before + 1);
    await until('says straight ahead, in feet', async () => (await said()).at(-1) === 'Straight ahead. 660 feet.');
    await until('the map scale follows', async () => (await page.locator('.maplibregl-ctrl-scale').innerText()).includes('ft'));
    await shot('61-bigger');
    await ctx.setGeolocation(north(0));
    await until('says nearly there', async () => /^You're nearly there, within about \d+ feet\. Look around\.$/.test((await said()).at(-1)));
    await ctx.setGeolocation({ ...north(1500), accuracy: 2000 });
    await until('honest about rough GPS', async () => /^It's somewhere within about 1\.2 miles\. GPS isn't exact enough to say more\. Turn on Precise/.test((await said()).at(-1)));
    await ctx.setGeolocation(north(200));
    await ctx.addInitScript('window.voice.needsTap = true;');
    await page.reload();
    await until('says when it needs a tap to speak', () => page.locator('#speak-label').isVisible(), 16000);
    await until('screen readers get it meanwhile', async () => /660 feet/.test(await text('spoken')));
    assert.deepEqual(await said(), []);
    await page.click('#speak');
    await until('a tap starts it again', async () => (await said()).some((t) => t.includes('660 feet')) && !(await page.locator('#speak-label').isVisible()));
    assert.equal(await page.getAttribute('#speak', 'aria-pressed'), 'true', 'that tap did not turn it off');
    await until('remembers the choices', async () => (await page.getAttribute('#speak', 'aria-pressed')) === 'true'
      && (await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)) === '24.7px');
    await ctx.close();
  });
  scenarios.push(async () => {
    const { ctx, page, text, shot } = await phone('iPhone SE (3rd gen)', { init: `${listen}
      setInterval(() => { const e = new Event('deviceorientation'); e.webkitCompassHeading = window.h ?? 90; e.webkitCompassAccuracy = 10; dispatchEvent(e); }, 50);` });
    await page.emulateMedia({ contrast: 'more' });
    await ctx.setGeolocation(north(200));
    await until('iPhone: turn right', async () => (await text('turn')) === 'Turn right');
    await until('contrast follows the phone', () => page.evaluate(() => document.documentElement.classList.contains('contrast')));
    await shot('62-contrast');
    await page.click('#open-help');
    await page.click('#help-easier summary');
    assert.ok((await page.locator('#help-easier').innerText()).includes('circle flashes and your phone beeps (turn'));
    await page.click('text=facing the right way');
    await page.click('#close-help');
    const before = await page.evaluate(() => window.beeps);
    await page.evaluate(() => { window.h = 180; });
    await until('iPhone: beeps when facing the right way', async () => (await page.evaluate(() => window.beeps)) === before + 1);
    await page.click('#go-home');
    await shot('63-contrast-start');
    await ctx.close();
  });

  // ---------- Speech when things go wrong ----------
  const speaking = "localStorage.setItem('ping.settings.v1', JSON.stringify({ speak: true }));";
  const saidOf = (page) => () => page.evaluate(() => window.said);
  scenarios.push(async () => { // a slow voice, hiccups, and long messages
    const { ctx, page, text, seen } = await phone('Pixel 7', { init: listen });
    const said = saidOf(page);
    const voice = (change) => page.evaluate((c) => { Object.assign(window.voice, c); }, change);
    await ctx.setGeolocation(north(200));
    await turnAndroid(page, 270);
    await until('slow voice: on the way', async () => (await text('turn')) === 'Turn right');
    await voice({ delay: 8000, length: 2500 });
    await page.click('#speak');
    await until('a very slow voice looks blocked at first', () => seen('speak-label'), 12000);
    assert.equal(await page.locator('#speak').getAttribute('aria-label'), null, 'its name is what it shows');
    await voice({ delay: 20 });
    await until('but directions follow once it starts', async () => (await said()).at(-1) === "It's to your right. 200 metres.");
    assert.equal(await seen('speak-label'), false);
    assert.equal((await said()).filter((t) => t.startsWith('Speaking directions')).length, 1, 'said once');
    assert.deepEqual(await page.evaluate(() => window.voice.cut), [], 'and the warning was not cut off');

    await voice({ error: 'network', length: 50 });
    await turnAndroid(page, 90);
    await page.waitForTimeout(3000);
    await voice({ error: '' });
    await until('a hiccup is tried again without a tap', async () => (await said()).at(-1) === "It's to your left. 200 metres.");
    assert.equal(await seen('speak-label'), false);

    const buzzes = await page.evaluate(() => window.buzzes.length);
    await voice({ error: 'synthesis-failed' });
    await turnAndroid(page, 270);
    await until('if it keeps failing, it says so on screen', () => seen('speak-label'), 25000);
    assert.equal(await page.evaluate(() => window.buzzes.length), buzzes + 1, 'and buzzes, for people not looking');
    await voice({ error: '' });
    await page.click('#open-help'); // any tap will do
    await page.click('#close-help');
    await until('and any tap brings it back', async () => (await said()).at(-1) === "It's to your right. 200 metres.");
    await ctx.close();
  });
  scenarios.push(async () => { // a message that couldn't be said when Ping opened, then a private note
    const { ctx, page, text, seen } = await phone('Pixel 7', { address: `${url}#party=1,abc`,
      init: `${listen} window.voice.needsTap = true; ${speaking}
        localStorage.setItem('ping.spot.v1', JSON.stringify({ lat: 51.5, lng: -0.12, accuracy: 6, savedAt: Date.now(), note: 'Door code 4821' }));` });
    const said = saidOf(page);
    await until('opens with a message', () => seen('message'));
    assert.deepEqual(await said(), []);
    await page.click('#message-ok');
    await until('the first tap says it, though it was early', async () => (await said())[0]?.includes('newer Ping'));
    if (await seen('to-my-spot')) await page.click('#to-my-spot');
    await until('nearly there', () => seen('near'));
    await until('mentions the note', async () => /Look around\. There's a note\. Tap Say again to hear it\.$/.test((await said()).at(-1)));
    assert.ok(!(await said()).join().includes('4821'), 'but keeps it private');
    await page.click('#say-again');
    await until('reads it when asked', async () => (await said()).at(-1).endsWith('Your note says: Door code 4821.'));
    await page.click('#say-again');
    await ctx.close();
  });
  scenarios.push(async () => { // no compass: left and right from the way they're walking
    const { ctx, page, text, shot } = await phone('Pixel 7', { init: `${listen} ${speaking}
      delete window.DeviceOrientationEvent;
      navigator.geolocation.watchPosition = (ok) => { window.walk = (course, speed) => ok({ timestamp: Date.now(), coords: { latitude: 51.5018, longitude: -0.12, accuracy: 5, heading: course, speed } }); setTimeout(() => window.walk(null, 0), 50); return 1; };
      localStorage.setItem('ping.settings.v1', JSON.stringify({ speak: true, contrast: true }));` });
    const said = saidOf(page);
    await until('says there is no compass', async () => /^Head south\. 200 metres\. This phone has no compass/.test((await said()).at(-1)));
    await page.evaluate(() => { window.walking = setInterval(() => window.walk(90, 1.2), 500); }); // east, so south is right
    await until('walking gives left and right', async () => (await said()).some((t) => t.startsWith("From the way you're walking, it's to your right.")) || (await said()).join(' / '), 15000);
    await page.evaluate(() => { clearInterval(window.walking); });
    await page.waitForTimeout(8500);
    await page.click('#say-again');
    await until('but not after they stop', async () => (await said()).at(-1).startsWith('Head south.'));
    const ring = () => page.evaluate(() => getComputedStyle(document.querySelector('#dial')).boxShadow);
    const plain = await ring();
    await page.evaluate(() => document.querySelector('#dial').classList.add('facing'));
    assert.notEqual(await ring(), plain, 'the flash shows in stronger contrast');
    await ctx.close();
  });
  scenarios.push(async () => { // compass needs a tap; focus when a button goes
    const { ctx, page, text, seen } = await phone('iPhone SE (3rd gen)', { init: `${listen} ${speaking}
      DeviceOrientationEvent.requestPermission = () => window.allow ? Promise.resolve('granted') : Promise.reject(new DOMException('', 'NotAllowedError'));
      window.face = (h) => setInterval(() => { const e = new Event('deviceorientation'); e.webkitCompassHeading = h; e.webkitCompassAccuracy = 10; dispatchEvent(e); }, 50);` });
    await ctx.setGeolocation(north(200));
    await until('says what to tap for the arrow', async () => (await saidOf(page)()).some((t) => t.includes('Tap Turn on the arrow')));
    await page.focus('#turn-on-arrow');
    await page.evaluate(() => { window.allow = true; window.face(180); });
    await page.click('#turn-on-arrow');
    await until('the button goes', async () => !(await seen('turn-on-arrow')));
    await until('screen readers keep their place', () => page.evaluate(() => document.activeElement !== document.body && document.activeElement.closest('[data-screen="finding"]') !== null));
    await ctx.close();
  });

  // ---------- Check my phone ----------
  const checked = async (page) => {
    await until('phone check finishes', async () => (await page.locator('#check-summary').innerText()).startsWith('Finished'), 30000);
    return Object.fromEntries(await page.locator('#check-list li').evaluateAll((rows) => rows.map((row) => {
      const [name, words] = row.querySelector('b').textContent.split(': ');
      return [name, `${words}. ${row.querySelector('p').textContent}`];
    })));
  };
  scenarios.push(async () => {
    const { ctx, page, text, shot, seen } = await phone('Pixel 7', { init: `${listen} navigator.clipboard.writeText = async (t) => { window.copied = t; };` });
    await until('check: map is kept', () => page.evaluate(async () => Boolean(navigator.serviceWorker.controller) || (location.reload(), false)));
    await turnAndroid(page, 180);
    await page.click('#open-help');
    await page.click('#check-phone');
    assert.equal(await seen('help'), false);
    const good = await checked(page);
    assert.equal(await text('check-summary'), 'Finished. Your phone is ready for Ping.');
    assert.deepEqual(Object.values(good).map((t) => t.split('.')[0]), Array(7).fill('works'), JSON.stringify(good));
    assert.ok((await page.evaluate(() => window.said)).includes('This is Ping. Speech works.'));
    assert.equal((await page.evaluate(() => window.buzzes)).length > 0, true);
    await shot('64-check');
    await page.click('#check-copy');
    await until('says it copied', async () => (await text('check-summary')).startsWith('Copied'));
    const copied = await page.evaluate(() => window.copied);
    assert.ok(/^Ping version \d+\n/.test(copied) && !/51\.5|-0\.12/.test(copied), 'version, but not where they are');
    await page.click('#check-close');
    await ctx.close();
  });
  scenarios.push(async () => {
    const { ctx, page, text, shot, seen } = await phone('iPhone SE (3rd gen)', { geo: false, init: `
      DeviceOrientationEvent.requestPermission = () => Promise.resolve('denied');
      Object.defineProperty(window, 'speechSynthesis', { value: { cancel() {}, speak() {} } });
      Storage.prototype.setItem = () => { throw new Error('full'); };` });
    await page.click('#open-help');
    await page.click('#check-phone');
    const bad = await checked(page);
    assert.match(await text('check-summary'), /^Finished\. Needs fixing: Location, Compass, .*Remembering your spot\.$/);
    assert.match(bad.Location, /^needs fixing\. Ping isn't allowed/);
    assert.match(bad.Compass, /^needs fixing\. The arrow is blocked/);
    assert.match(bad.Speech, /can't speak/);
    assert.match(bad.Beep, /silent mode/);
    await shot('65-check-bad');
    await page.click('#check-list button >> nth=0');
    assert.ok((await page.locator('#help-location').getAttribute('open')) !== null && !(await seen('check')), 'shows how to fix it');
    await ctx.close();
  });

  // ---------- Android, whole journey ----------
  scenarios.push(async () => {
    const { ctx, page, state, text, shot, seen } = await phone('Pixel 7');
    await until('says it is ready for offline', () => seen('offline-ready'));
    await until('start screen names the famous street', async () =>
      (await text('place')).startsWith('Just for show: '));
    const pictureLoads = () => page.evaluate(async () => {
      const img = new Image();
      img.src = getComputedStyle(document.querySelector('#picture')).backgroundImage.slice(5, -2);
      await img.decode();
      return img.naturalWidth > 0;
    });
    await until('its picture loads', pictureLoads);
    assert.ok(await page.evaluate(() => document.querySelector('#place').getBoundingClientRect().top
      >= document.querySelector('[data-screen=start] .sheet').getBoundingClientRect().bottom), 'label is below the box');
    assert.equal(state.tiles, 0);
    assert.ok(await page.evaluate(() => document.querySelector('#remember').getBoundingClientRect().top > innerHeight * 0.36), 'button leaves the landmark visible');
    await page.waitForTimeout(500);
    await page.click('#picture a >> nth=0', { trial: true });
    await shot('1-start');
    await page.click('#remember');
    await until('saves and shows accuracy', async () => (await text('saved-accuracy')) === '4 m');
    assert.ok(await page.evaluate(() => {
      const pin = document.querySelector('#backdrop .pin-spot').getBoundingClientRect();
      return pin.top > 70 && pin.bottom < document.querySelector('#saved-sheet').getBoundingClientRect().top;
    }), 'saved spot is visible above the card');
    await page.waitForTimeout(500);
    await shot('2-saved');
    await page.click('#saved-note');
    await shot('2.2-note');
    await page.fill('#note', 'Floor 3, door code 4821 <b>');
    await page.click('#note-save');
    await until('saved screen shows the note', async () => (await text('saved-note')) === 'Floor 3, door code 4821 <b>');
    await shot('2.4-noted');
    await ctx.setGeolocation(north(200));
    await page.click('#guide-me');
    await turnAndroid(page, 0);
    await until('200 m away', async () => (await text('distance')) === '200 m');
    await until('facing north, spot is behind', async () => (await text('turn')) === "It's behind you");
    await turnAndroid(page, 180);
    await until('facing south, spot is ahead', async () => (await text('turn')) === 'Straight ahead');
    await turnAndroid(page, 90);
    await until('facing west, turn left', async () => (await text('turn')) === 'Turn left');
    await until('map is drawn', () => mapDrawn(page));
    assert.equal(await seen('no-signal'), false);
    await page.waitForTimeout(800);
    await shot('3-finding');

    await ctx.setOffline(true);
    state.down = true;
    await until('no-signal symbol appears', () => seen('no-signal'));
    await page.reload();
    await until('reopens offline with spot remembered', () => seen('distance'));
    assert.equal(await text('spot-note'), 'Floor 3, door code 4821 <b>');
    assert.equal(await seen('add-note'), false);
    await turnAndroid(page, 180);
    await ctx.setGeolocation(north(150));
    await until('distance updates offline', async () => (await text('distance')) === '150 m');
    await until('arrow works offline', async () => (await text('turn')) === 'Straight ahead');
    await until('kept map is drawn offline', () => mapDrawn(page));
    await page.waitForTimeout(500);
    await shot('4-offline');
    assert.equal(await seen('recentre'), false);
    await pinchOut(ctx, page);
    await until('Show both is offered', () => seen('recentre'));
    await page.waitForTimeout(600);
    await until('zoomed-out map is kept too', () => mapDrawn(page));
    await shot('5-big-map');
    await page.click('#recentre');
    await until('Show both goes back to following', async () => !(await seen('recentre')));
    assert.ok(await page.evaluate(() => {
      const box = (q) => document.querySelector(q).getBoundingClientRect();
      return ['.pin-here', '.pin-spot'].every((c) =>
        box(`#map ${c}`).top > box('#card').bottom && box(`#map ${c}`).bottom < box('#actions').top);
    }), 'both pins are clear of the card and button');
    await page.click('#directions');
    await until('directions explain they need internet', async () => (await text('message-title')).includes('need internet'));
    await page.click('#message-ok');
    await page.click('#no-signal');
    await shot('6-no-signal-message');
    await page.click('#message-ok');

    await ctx.setGeolocation(north(5));
    await until('says nearly there', async () => (await text('near')).includes('nearly there, look around'));
    assert.ok((await text('spot-note')).includes('Floor 3'));
    await shot('7-near');
    await ctx.setGeolocation(north(60, 120));
    await until('poor GPS makes no nearly-there claim', async () =>
      !(await seen('near')) && (await text('gps-note')).includes("can't be more exact"));
    await ctx.setOffline(false);
    state.down = false;
    await until('no-signal symbol goes away', async () => !(await seen('no-signal')));

    await page.click('#back');
    await page.click('#back-no');
    assert.ok(await seen('distance'));
    assert.equal(await page.getAttribute('#directions', 'href'),
      'https://www.google.com/maps/dir/?api=1&destination=51.500000,-0.120000&travelmode=walking');
    await page.click('#back');
    await shot('8-confirm');
    await page.click('#back-yes');
    await until('back to start', () => seen('remember'));
    await until('offers the last spot', () => seen('bring-back'));
    await page.click('#bring-back');
    await until('brings back the spot and note', async () => (await text('spot-note')) === 'Floor 3, door code 4821 <b>');
    await page.click('#back');
    await page.click('#back-yes');
    await page.reload();
    await until('last spot survives a reload', () => seen('bring-back'));
    await shot('8.5-bring-back');
    await page.click('#forget-last');
    assert.equal(await seen('bring-back'), false);
    await page.reload();
    await ctx.setOffline(true);
    state.down = true;
    await page.reload();
    await until('stays forgotten after reload', async () => (await seen('remember')) && !(await seen('bring-back')));
    await until('famous street shows offline', pictureLoads);
    await ctx.setOffline(false);
    state.down = false;

    await ctx.setGeolocation({ ...SPOT, accuracy: 65 });
    await page.click('#remember');
    await until('shows progress while saving', async () => (await text('saving-progress')).includes('65 m so far'));
    await shot('1.5-saving');
    await until('poor reading offers Try again', () => seen('save-again'), 12000);
    assert.equal(await text('saved-note'), 'Add a note'); // the old note is gone
    await page.click('#saved-note');
    await page.fill('#note', 'Bay 12');
    await page.click('#note-save');
    await ctx.setGeolocation(SPOT);
    await page.click('#save-again');
    await until('Try again keeps the note', async () => (await text('saved-accuracy')) === '4 m' && (await text('saved-note')) === 'Bay 12');
    await ctx.setGeolocation({ ...SPOT, accuracy: 65 });
    await page.click('#guide-me');
    await page.click('#spot-note');
    await page.fill('#note', 'long note '.repeat(20));
    await page.click('#note-save');
    await until('a long note stays small', () => page.evaluate(() => document.querySelector('#spot-note').offsetHeight < 80));
    await page.click('#spot-note');
    assert.equal((await page.inputValue('#note')).length, 199); // nothing lost
    await page.fill('#note', '');
    await page.click('#note-save');
    await until('empty note leaves just the pencil', async () => (await seen('add-note')) && !(await seen('spot-note')));
    await ctx.close();
  });

  // ---------- Compass fooled by metal ----------
  scenarios.push(async () => {
    const { ctx, page, text, shot } = await phone('Pixel 7', {
      init: "localStorage.setItem('ping.spot.v1', JSON.stringify({ lat: 51.5, lng: -0.12, accuracy: 6, savedAt: Date.now() }));" +
        "localStorage.setItem('ping.last.v1', JSON.stringify({ clearedAt: Date.now() - 25 * 3600000, spot: { lat: 1, lng: 1, accuracy: 1, savedAt: 1, note: 'old' } }));",
    });
    assert.equal(await page.evaluate(() => localStorage.getItem('ping.last.v1')), null, 'day-old spot is deleted');
    await ctx.setGeolocation(north(-300));
    await turnAndroid(page, 90); // compass says west...
    let at = -300; // ...but walking north
    const walking = setInterval(() => ctx.setGeolocation(north(at += 1.5)).catch(() => {}), 1000);
    await until('warns that the arrow may be wrong', async () => (await text('turn')).includes('may be wrong'), 25000);
    await shot('17-wrong-arrow');
    await turnAndroid(page, 0); // compass recovers
    await until('warning clears when the compass agrees', async () => (await text('turn')) === 'Straight ahead', 25000);
    clearInterval(walking);
    await ctx.close();
  });

  // ---------- Second review: graphics loss, stale sharing, two tabs, map gaps ----------
  const savedSpot = "if (!localStorage.getItem('ping.spot.v1')) localStorage.setItem('ping.spot.v1', JSON.stringify({ lat: 51.5, lng: -0.12, accuracy: 6, savedAt: Date.now() }));";
  scenarios.push(async () => {
    const { ctx, page, text, seen, state } = await phone('Pixel 7', { init: savedSpot });
    await ctx.setGeolocation(north(200));
    await until('map drawn before losing graphics', () => mapDrawn(page));
    const graphics = (action) => page.evaluate((a) => {
      window.lose ??= document.querySelector('#map canvas').getContext('webgl2').getExtension('WEBGL_lose_context');
      window.lose[a]();
    }, action);
    await graphics('loseContext');
    await page.click('#go-home');
    await page.click('#to-my-spot');
    await ctx.setGeolocation(north(180));
    await until('guides without graphics', async () => (await text('distance')) === '180 m');
    await graphics('restoreContext');
    await until('map comes back', () => mapDrawn(page));

    await page.click('#send-from-map');
    await until('fresh code offered', () => seen('share-code'));
    await page.fill('#share-note', 'Gate 4');
    await page.evaluate(() => { window.skew += 10 * 60000; });
    await until('old code is withdrawn', async () => !(await seen('share-code')) && !(await seen('share-link')) && (await text('share-accuracy')).includes('10 minutes ago'));
    await page.click('#share-again');
    await until('a new one keeps the message', async () => (await seen('share-code')) && (await page.inputValue('#share-note')) === 'Gate 4');
    await page.evaluate(() => { navigator.share = undefined; navigator.clipboard.writeText = async (t) => { window.copied = t; }; });
    await page.click('#share-link');
    await until('copies if there is no share menu', async () => (await text('share-link')).startsWith('Link copied'));
    await page.fill('#share-note', 'Gate 5');
    assert.equal(await text('share-link'), 'Send link', 'editing means it must be copied again');
    await page.click('#share-done');
    await until('back to guiding', () => seen('distance'));
    await ctx.setGeolocation(north(180, 4000));
    await page.click('#send-from-map');
    await until('rough location gets no code', async () => (await seen('share-link')) && !(await seen('share-code')) && (await text('share-accuracy')).includes('Precise Location'), 14000);

    // Another tab clears a friend's spot while this one offers it.
    await page.evaluate(() => localStorage.setItem('ping.friend.v1', JSON.stringify({ lat: 51.5, lng: -0.13, accuracy: 6, savedAt: Date.now(), via: 'link' })));
    await page.reload();
    await until('offers both', () => seen('to-friend'));
    const tab = await ctx.newPage();
    await tab.goto(url);
    await tab.evaluate(() => localStorage.removeItem('ping.friend.v1'));
    await until('the other tab notices', async () => !(await seen('to-friend')));
    await tab.close();
    assert.ok(state.tiles > 0);
    await ctx.close();
  });
  scenarios.push(async () => {
    const { ctx, page, seen, state } = await phone('Pixel 7', {});
    const kept = (which) => page.evaluate(async (w) =>
      (await (await caches.open('ping-map-v1')).keys()).filter((k) => k.url.includes(w)).length, which);
    await until('ready', () => seen('offline-ready'));
    state.broken = true;
    await page.click('#remember');
    await until('saved while the map service is down', () => seen('guide-me'));
    await page.waitForTimeout(1000);
    assert.equal(await kept('/planet/'), 0, 'error pages are not kept as map');
    state.broken = false;
    await until('tries again by itself', async () => (await kept('/14/')) >= 4, 40000);
    await page.evaluate(async () => {
      const cache = await caches.open('ping-map-v1');
      for (let i = 0; i < 230; i++) await cache.put(`https://tiles.openfreemap.org/planet/latest/9/${i}/1.pbf`, new Response('x', { headers: { 'x-saved-at': '1' } }));
    });
    await ctx.setGeolocation(north(9000));
    await page.click('#guide-me');
    await until('old map pieces are cleared out', async () => (await kept('/planet/')) <= 200, 15000);
    await ctx.close();
  });
  scenarios.push(async () => { // the phone hands over an hour-old position while guiding
    const { ctx, page, text, seen } = await phone('Pixel 7', {
      init: savedSpot + `navigator.geolocation.watchPosition = (ok) => {
        const fix = (lat, ago) => ok({ timestamp: Date.now() - ago, coords: { latitude: lat, longitude: -0.12, accuracy: 4, heading: null, speed: null } });
        setTimeout(() => fix(51.5, 3600000), 100);
        window.fresh = () => { fix(51.51, 0); fix(51.5, 3600000); };
        return 1;
      };`,
    });
    await until('old position is called old', async () => (await text('gps-note')).includes('Waiting for GPS'));
    assert.equal(await seen('near'), false);
    await page.evaluate(() => window.fresh());
    await until('and never replaces a new one', async () => (await text('distance')) === '1,110 m');
    await ctx.close();
  });

  // ---------- A new version is published ----------
  scenarios.push(async () => {
    const site = { bump: 0 };
    const other = makeServer(site);
    await new Promise((r) => other.listen(0, r));
    const { ctx, page, text, seen, state } = await phone('Pixel 7', { address: `http://localhost:${other.address().port}/ping/` });
    const isNew = async (n) => (await page.title()) === 'New Ping' &&
      page.evaluate(async (v) => (await caches.keys()).filter((k) => k.startsWith('ping-app-')).length === 1, n);
    await until('first visit is ready', () => seen('offline-ready'));
    site.bump = 1;
    await page.reload();
    await until('updates itself just after opening', isNew);

    // Guided, and touched: must not be interrupted.
    await page.evaluate(() => localStorage.setItem('ping.spot.v1', JSON.stringify({ lat: 51.5, lng: -0.12, accuracy: 6, savedAt: Date.now() })));
    await page.reload();
    await until('guiding', () => seen('distance'));
    await until('map near an older spot is kept', async () => page.evaluate(async () =>
      (await (await caches.open('ping-map-v1')).keys()).filter((k) => k.url.includes('/14/')).length >= 4));
    await page.click('#open-help');
    await page.click('#close-help');
    await page.evaluate(() => { window.sameVisit = true; });
    site.bump = 2;
    await page.evaluate(async () => {
      const changed = new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r));
      await (await navigator.serviceWorker.getRegistration()).update();
      await changed;
    });
    await page.waitForTimeout(500);
    assert.ok(await page.evaluate(() => window.sameVisit), 'not interrupted while guiding');
    // A message must survive, even with an update waiting.
    await ctx.clearPermissions();
    await page.click('#send-from-map');
    await until('explains although an update is waiting', async () => (await text('message-text')).includes("isn't allowed"));
    assert.ok(await page.evaluate(() => window.sameVisit));
    await page.click('#message-ok');
    await page.click('#go-home');
    await until('switches on the way to the main screen', async () => (await page.evaluate(() => !window.sameVisit)) && (await seen('to-my-spot')));
    // A link from a newer version is kept until the update has arrived.
    await page.evaluate(() => { location.hash = '#party=1,abc'; });
    await until('newer link explained', async () => (await text('message-title')).includes('newer Ping'));
    assert.equal(await page.evaluate(() => location.hash), '#party=1,abc');
    await page.click('#message-ok');
    await until('then cleared', async () => (await page.evaluate(() => location.hash)) === '');
    assert.ok(state.tiles > 0);
    await ctx.close();
    other.closeAllConnections();
    other.close();
  });

  // ---------- Sending your location to a friend ----------
  scenarios.push(async () => {
    const a = await phone('Pixel 7', {
      init: `navigator.share = async (d) => { window.shared = d; };
        if (!localStorage.getItem('ping.spot.v1')) localStorage.setItem('ping.spot.v1', JSON.stringify({ lat: 51.6, lng: -0.12, accuracy: 6, savedAt: Date.now(), note: 'SECRET 99' }));`,
    });
    await until('own spot opens straight away', () => a.seen('distance'));
    await a.page.click('#send-from-map');
    await until('can send from the map screen', () => a.seen('share-code'));
    await a.page.click('#share-done');
    await until('then carries on guiding', async () => (await a.seen('distance')) && (await a.text('spot-note')) === 'SECRET 99');
    await a.page.click('#send-from-map');
    await a.page.click('#cancel-saving');
    await until('cancelling carries on too', () => a.seen('distance'));
    await a.page.click('#go-home');
    await until('home offers the way back, not a new spot', async () => (await a.seen('to-my-spot')) && !(await a.seen('remember')));
    await a.page.waitForTimeout(700);
    await a.shot('20-home-with-spot');
    await a.page.click('#send');
    await until('ready to send', () => a.seen('share-code'));
    const code = await a.text('share-code');
    assert.match(code, /^\d{3} \d{3}$/);
    await a.page.fill('#share-note', 'By the <i>blue</i> tent');
    await a.page.waitForTimeout(500);
    await a.shot('21-send');
    await a.page.click('#share-link');
    await until('link is shared', () => a.page.evaluate(() => Boolean(window.shared)));
    const shared = await a.page.evaluate(() => window.shared);
    assert.ok(!JSON.stringify(shared).includes('SECRET'), 'own note is never sent');
    await a.page.click('#share-done');
    assert.ok(await a.seen('to-my-spot'), 'own spot is still there');
    await a.ctx.close();

    const b = await phone('iPhone SE (3rd gen)', {
      init: "if (!localStorage.getItem('ping.spot.v1')) localStorage.setItem('ping.spot.v1', JSON.stringify({ lat: 51.7, lng: -0.12, accuracy: 6, savedAt: Date.now(), note: 'My car' }));",
    });
    const requests = [];
    b.ctx.on('request', (q) => requests.push(q.url()));
    await b.ctx.setGeolocation(north(250));
    await b.page.goto(shared.url); // same page, new link
    await until('link shows the friend and message', async () => (await b.seen('received-go')) && (await b.text('received-note')) === '“By the <i>blue</i> tent”');
    await b.page.waitForTimeout(500);
    await b.shot('22-received');
    await b.page.click('#received-go');
    await until('guides to the friend', async () => (await b.text('distance')) === '250 m' && (await b.text('back')) === 'Found them');
    assert.equal(await b.page.evaluate(() => location.hash), '');
    assert.ok(requests.every((u) => !u.includes('blue')), 'nothing in the link is sent out');
    assert.equal(await b.seen('add-note'), false);
    await b.page.waitForTimeout(500);
    await b.shot('23-to-friend');
    await b.page.reload();
    await until('two spots: asks which', async () => (await b.seen('to-my-spot')) && (await b.seen('to-friend')));
    await until('home still fits a small phone', () => b.page.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
    await b.page.waitForTimeout(700);
    await b.shot('24-both');
    await b.page.click('#to-my-spot');
    await until('own spot is untouched', async () => (await b.text('spot-note')) === 'My car' && (await b.text('back')) === "I'm back");
    await b.page.click('#go-home');
    await b.page.click('#to-friend');
    await b.page.click('#back');
    await b.page.click('#back-yes');
    assert.ok((await b.seen('to-my-spot')) && !(await b.seen('to-friend')));

    await b.ctx.setOffline(true);
    b.state.down = true;
    await b.page.reload();
    await until('opens own spot again', () => b.seen('distance'));
    await b.page.click('#go-home');
    await b.page.click('#enter-code');
    await b.page.fill('#code', '12');
    await b.page.click('#code-go');
    assert.ok((await b.text('code-problem')).includes('6 numbers'));
    await b.page.fill('#code', code);
    await b.shot('25-code');
    await b.page.click('#code-go');
    await until('code works offline', async () => /^About 2[45]\d m south of you/.test(await b.text('received-about')));
    await b.shot('26-code-found');
    await b.page.click('#received-go');
    await until('guides by code', async () => /^2[45]\d m$/.test(await b.text('distance')) && (await b.text('saved-ago')).startsWith('Code entered'));
    await b.ctx.setOffline(false);
    b.state.down = false;
    await b.page.goto(`${url}#party=1,abc`);
    await until('unknown links are explained', async () => (await b.text('message-title')).includes('newer Ping'));
    await b.page.click('#message-ok');
    await b.page.goto(`${url}#spot=1,51.5`);
    await until('broken links are explained', async () => (await b.text('message-title')).includes("doesn't work"));
    await b.ctx.close();
  });

  // ---------- Sideways, old GPS, double taps, storage refused ----------
  scenarios.push(async () => {
    const { ctx, page, text, shot, seen } = await phone('Pixel 7', {
      init: `Storage.prototype.setItem = () => { throw new Error('full'); };
        window.locks = 0;
        Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
          window.locks++;
          return { released: false, async release() { this.released = true; window.locks--; } };
        } } });`,
    });
    await until('start', () => seen('remember'));
    await page.click('#remember');
    await until('warns when the phone refuses to store it', async () => (await text('saved-advice')).includes("wouldn't store"));
    assert.equal(await page.evaluate(() => document.activeElement.id), 'saved-title', 'screen readers land on the heading');
    await page.click('#saved-note');
    await page.fill('#note', 'Row F');
    await page.keyboard.press('Escape');
    assert.equal(await text('saved-note'), 'Row F', 'Back keeps what was typed');
    if (await page.locator('#message').isVisible()) await page.click('#message-ok');
    await page.waitForTimeout(500);
    await doubleTap(page, '#guide-me');
    assert.equal(await page.locator('#confirm-back').isVisible(), false, 'double tap does not press the next button');
    assert.equal(await page.evaluate(() => window.locks), 1, 'screen stays on');
    await page.click('#go-home');
    assert.equal(await page.evaluate(() => window.locks), 0, 'screen may sleep again');
    await page.click('#to-my-spot');
    await until('unstored spot survives going home', async () => (await text('spot-note')) === 'Row F');

    const pinsClear = () => page.evaluate(() => {
      const box = (q) => document.querySelector(q).getBoundingClientRect();
      const card = box('#card');
      return ['.pin-here', '.pin-spot'].every((c) => {
        const p = box(`#map ${c}`);
        const underCard = p.left < card.right && p.right > card.left && p.top < card.bottom && p.bottom > card.top;
        return p.left >= 0 && p.right <= innerWidth && p.top >= 0 && p.bottom <= innerHeight && !underCard;
      });
    });
    await ctx.setGeolocation(north(3000));
    await until('3 km', async () => (await text('distance')) === '3,000 m');
    for (const [width, height] of [[740, 330], [568, 320], [320, 480], [412, 839]]) {
      await page.setViewportSize({ width, height });
      await until(`both pins visible at ${width}x${height}`, pinsClear);
      if (width === 740) { await page.waitForTimeout(600); await shot('30-sideways'); }
    }

    await ctx.setGeolocation(north(3));
    await until('nearly there', () => seen('near'));
    await ctx.setGeolocation(null);
    await page.evaluate(() => { window.skew = 10 * 60000; });
    await until('old GPS drops the nearly-there message', async () =>
      !(await seen('near')) && (await text('gps-note')).includes('Waiting for GPS'));
    await shot('31-old-gps');
    await ctx.close();
  });
  scenarios.push(async () => {
    const { ctx, page, text, shot, seen } = await phone('Pixel 7', {
      init: `navigator.geolocation.watchPosition = (ok) => {
        const fix = (lat, timestamp) => ok({ timestamp, coords: { latitude: lat, longitude: 0, accuracy: timestamp ? 9 : 3, heading: null, speed: null } });
        setTimeout(() => fix(10, 0), 50);
        setTimeout(() => fix(20, 3600000), 1000);
        return 1;
      };
      const at = Date.now();
      localStorage.setItem('ping.last.v1', JSON.stringify({ clearedAt: at, spot: { lat: 1, lng: 1, accuracy: 1, savedAt: 1 } }));`,
    });
    await page.setViewportSize({ width: 320, height: 568 });
    await until('fits the smallest phone', async () => (await seen('bring-back')) &&
      page.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
    await page.waitForTimeout(700);
    await shot('32-smallest');
    await page.click('#remember');
    await until('an hour-old position is not saved', async () => (await text('saved-accuracy')) === '9 m', 12000);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ping.spot.v1')).lat), 20);
    await ctx.close();
  });

  // ---------- Location refused ----------
  scenarios.push(async () => {
    const { ctx, page, text, shot, seen } = await phone('Pixel 7', { geo: false });
    await page.click('#remember');
    await until('explains refused location', async () => (await text('message-text')).includes("isn't allowed"));
    await page.click('#message-how');
    assert.ok(await page.locator('#help-location [data-phone=android]').isVisible());
    assert.equal(await page.locator('#help-location [data-phone=iphone]').isVisible(), false);
    await shot('10-help');
    await page.click('#close-help');
    await until('ready for offline', () => seen('offline-ready'));
    await ctx.setOffline(true);
    await page.reload();
    await until('start screen works offline', () => seen('remember'));
    await ctx.close();
  });

  // ---------- iPhone compass permission (simulated in Chromium) ----------
  const iphone = (answer) => `
    window.asked = 0;
    DeviceOrientationEvent.requestPermission = () => {
      if (!navigator.userActivation.isActive) return Promise.reject(new DOMException('', 'NotAllowedError'));
      window.asked++;
      return Promise.resolve('${answer}');
    };
    localStorage.setItem('ping.spot.v1', JSON.stringify({ lat: 51.5, lng: -0.12, accuracy: 6, savedAt: Date.now() - 25 * 60000 }));`;
  scenarios.push(async () => {
    const { ctx, page, text, shot, seen } = await phone('iPhone SE (3rd gen)', { init: iphone('granted'), dark: true });
    await ctx.setGeolocation(north(-300));
    await until('iPhone shows Turn on the arrow', () => seen('turn-on-arrow'));
    await until('time since saved', async () => (await text('saved-ago')) === 'Saved 25 minutes ago');
    assert.ok((await page.getAttribute('#directions', 'href')).startsWith('https://maps.apple.com/?daddr=51.500000,-0.120000'));
    await until('300 m', async () => (await text('distance')) === '300 m');
    const fits = () => page.evaluate(() => {
      const d = document.querySelector('#distance');
      return d.scrollWidth <= d.clientWidth;
    });
    assert.ok(await page.evaluate(() =>
      document.querySelector('#card').offsetHeight < innerHeight * 0.36), 'card leaves most of the screen to the map');
    assert.ok(await fits(), 'distance fits on the smallest phone');
    await shot('11-iphone-tap');
    await page.click('#turn-on-arrow');
    await page.evaluate(() => setInterval(() => {
      const e = new Event('deviceorientation');
      e.webkitCompassHeading = window.h ?? 270; e.webkitCompassAccuracy = window.acc ?? 10;
      window.dispatchEvent(e);
    }, 50));
    await until('iPhone facing west, turn right', async () => (await text('turn')) === 'Turn right');
    assert.equal(await page.evaluate(() => window.asked), 1);
    await shot('12-iphone-arrow');
    await ctx.setGeolocation(north(-12345));
    await until('long distances fit too', async () => (await text('distance')) === '12,345 m' && (await fits()));
    await shot('14-iphone-far');
    await page.evaluate(() => { window.acc = -1; });
    await until('uncalibrated compass hides the arrow', async () =>
      !(await seen('arrow')) && (await text('turn')).includes('figure of eight'));
    await ctx.close();
  });
  scenarios.push(async () => {
    const { ctx, page, text, shot, seen } = await phone('iPhone SE (3rd gen)', { init: iphone('denied') });
    await ctx.setGeolocation(north(-300));
    await until('button', () => seen('turn-on-arrow'));
    await page.click('#turn-on-arrow');
    await until('explains blocked compass', async () => (await text('turn-on-arrow')).includes('blocked'));
    assert.ok(await seen('distance'));
    assert.equal(await text('turn'), 'Head north');
    await shot('13-iphone-denied');
    await page.click('#turn-on-arrow');
    assert.ok(await page.locator('#help-compass').getAttribute('open') !== null);
    await ctx.close();
  });
  scenarios.push(async () => {
    const { ctx, page, text, shot, seen } = await phone('iPhone SE (3rd gen)', { dark: true, init: iphone('granted').replace(/DeviceOrientationEvent[^]*?};/, '') });
    await ctx.setGeolocation(north(-300));
    await until('no compass: falls back to direction words', async () => (await text('turn')).includes('No compass found'));
    await page.click('#back');
    await page.click('#back-yes');
    await until('start fits a small phone without scrolling', async () => (await text('place')).includes('Just for show') &&
      page.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
    await page.waitForTimeout(600);
    await shot('15-small-start');
    const names = [...fs.readFileSync(path.join(ROOT, 'js/places.js'), 'utf8').matchAll(/name: '([^']+)'/g)].map((m) => m[1]);
    for (const width of [320, 375, 430]) {
      await page.setViewportSize({ width, height: 640 });
      const bad = await page.evaluate((list) => list.filter((n) => {
        const el = document.querySelector('#place');
        el.textContent = `Just for show: ${n}`;
        el.style.setProperty('--letters', el.textContent.length);
        return el.scrollWidth > el.clientWidth || el.offsetHeight > 30 || el.offsetWidth > innerWidth - 38;
      }), names);
      assert.deepEqual(bad, [], `place names fit on one line at ${width}px`);
    }
    await page.setViewportSize({ width: 320, height: 640 });
    await page.evaluate(() => { const el = document.querySelector('#place'); el.textContent = 'Just for show: Transamerica Pyramid, San Francisco'; el.style.setProperty('--letters', el.textContent.length); });
    await shot('16-long-label');
    await ctx.close();
  });

  // Each has its own pretend phone, so they can run side by side.
  // A few at a time, or they slow each other down and fail for no reason.
  const waiting = [...scenarios];
  await Promise.all(Array.from({ length: Number(process.env.AT_ONCE || 5) }, async () => {
    while (waiting.length) await waiting.shift()();
  }));
  await browser.close();
  server.close();
  console.log('All browser checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
