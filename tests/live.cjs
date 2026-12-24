// Pretend phones share live with each other through the real service in
// server/, run on this computer. First: cd server && npm install
// Or REAL=1 node tests/live.cjs  to test the online service instead.
// ENGINE=webkit uses Safari's engine.
const playwright = require('playwright'), { devices } = playwright;
const { spawn } = require('child_process');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert/strict');

const ROOT = path.join(__dirname, '..');
const SITE_PORT = Number(process.env.PORT || 8171), LIVE_PORT = SITE_PORT + 620;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };
const REAL = Boolean(process.env.REAL);
// The online service only answers Ping's own address, so pretend to be there.
const url = REAL ? 'https://wsean5417-hub.github.io/ping/' : `http://localhost:${SITE_PORT}/ping/`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 12000) => {
  const end = Date.now() + ms * Number(process.env.PATIENCE || 1);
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

  const browser = await playwright[process.env.ENGINE || 'chromium'].launch(process.env.HTTPS_PROXY && REAL ? { proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost' } } : {});
  const tile = fs.readFileSync(path.join(__dirname, 'map-tile.pbf'));
  const at = (north, accuracy = 4) => ({ latitude: 51.5 + north / 111195, longitude: -0.12, accuracy });
  const sentToService = [];
  async function phone(device, where, { dark = false } = {}) {
    const net = { dead: false }; // signal lost, though connections still look open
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
      navigator.share = async (d) => { window.shared = d; };
      window.buzzes = 0; navigator.vibrate = () => { window.buzzes++; return true; };`);
    await ctx.routeWebSocket(/v1.room/, (ws) => {
      if (net.dead) return;
      const server = ws.connectToServer();
      ws.onMessage((m) => { if (!net.dead) { sentToService.push(String(m)); server.send(m); } });
      server.onMessage((m) => { if (!net.dead) ws.send(m); });
    });
    const open = async (address = url) => {
      const page = await ctx.newPage();
      page.on('pageerror', (e) => {
        if (REAL && /reading 'update'/.test(e.message)) return; // offline support is switched off for this test
        console.error('PAGE ERROR', e); process.exitCode = 1; });
      // Playwright adds a style of its own for each screenshot, which Ping's rules rightly block.
      let taking = 0;
      const screenshot = page.screenshot.bind(page);
      page.screenshot = async (options) => {
        taking++;
        try { return await screenshot(options); } finally { setTimeout(() => { taking--; }, 300); }
      };
      page.on('console', (m) => { if (/Content Security Policy/.test(m.text()) && !(taking && /stylesheet/.test(m.text()))) { console.error(m.text()); process.exitCode = 1; } });
      await page.goto(address);
      return page;
    };
    return { ctx, net, open, page: await open(), move: (n, a) => ctx.setGeolocation(at(n, a)) };
  }
  const text = (p, id) => p.locator(`#${id}`).innerText();
  const seen = (p, id) => p.locator(`#${id}`).isVisible();
  const shot = async (p, n) => { if (process.env.SHOTS) { await wait(700); await p.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); } };

  const scenarios = [];
  scenarios.push(async () => {
  const anna = await phone('Pixel 7', 0);
  const ben = await phone('iPhone SE (3rd gen)', 300);

  await anna.page.click('#send');
  await until('offers live sharing', () => seen(anna.page, 'share-live'));
  await anna.page.fill('#share-note', 'Red <b>coat</b>');
  await anna.page.click('#share-live');
  await shot(anna.page, '40-setup');
  await anna.page.click('#live-minutes label >> nth=0');
  await anna.page.click('#live-start');
  await until('sharing starts', async () => (await seen(anna.page, 'live-link')) && /Ends in 1[45] minutes/.test(await text(anna.page, 'live-ends')));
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
  assert.equal(await seen(anna.page, 'live-people'), false, 'the friend is not shown without choosing to be');
  await ben.page.click('#send-from-map');
  await shot(ben.page, '44-share-back');
  await ben.page.click('#share-back-yes');
  await until('friend is live too', () => seen(ben.page, 'live-pill'));
  await until('owner is told', () => seen(anna.page, 'live-people'));
  await shot(anna.page, '45-both');
  await anna.page.click('#live-people button');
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
  assert.match(await text(anna.page, 'message-title'), /stopped sharing/);
  await anna.page.click('#message-ok');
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
  await anna.page.evaluate(() => { const s = JSON.parse(localStorage.getItem('ping.live.v1')); window.keep = JSON.stringify([{ room: s.room, token: s.token, endsAt: s.endsAt }]); });
  const stopped = await anna.page.evaluate(() => window.keep);
  await anna.page.close();
  const later = await anna.ctx.newPage();
  await later.addInitScript(`if (!sessionStorage.once) { sessionStorage.once = 1; localStorage.removeItem('ping.live.v1'); localStorage.setItem('ping.stops.v1', ${JSON.stringify(stopped)}); }`);
  await later.goto(url);
  await until('a stop made offline is delivered later', async () => (await text(carl.page, 'received-about')).includes('has ended'));
  assert.equal(await seen(later, 'live-pill'), false);

  // Nothing readable, and no key, ever went to the service.
  const sent = sentToService.join('\n');
  assert.ok(sentToService.length > 10);
  const key = link.split(',')[2];
  for (const secret of [key, 'coat', '51.5', '-0.12']) assert.ok(!sent.includes(secret), `${secret} was not sent`);

  });

  // ---------- Four people and a meeting point ----------
  scenarios.push(async () => {
    const [anna, ben, carl, dan] = await Promise.all([phone('Pixel 7', 0), phone('iPhone SE (3rd gen)', 300), phone('Pixel 7', -200, { dark: true }), phone('Pixel 7', 500)]);
    const says = (p, id, words) => async () => (await text(p.page, id)).includes(words);
    await anna.page.click('#send');
    await until('group: offers live', () => seen(anna.page, 'share-live'));
    await anna.page.click('#share-live');
    await anna.page.fill('#live-name', 'Anna <i>');
    await shot(anna.page, '50-setup');
    await anna.page.click('#live-start');
    await until('group: starts', () => seen(anna.page, 'live-link'));
    await anna.page.click('#live-link');
    const link = await anna.page.evaluate(() => window.shared.url);

    for (const [p, name] of [[ben, 'Ben'], [carl, 'Carl']]) {
      await p.page.goto(link);
      await until(`${name} sees who is sharing`, says(p, 'received-title', 'Anna <i> is sharing'));
      await p.page.click('#received-go');
      await until(`${name} can share back`, async () => (await text(p.page, 'send-label')) === 'Share back');
      await p.page.click('#send-from-map');
      await p.page.fill('#share-back-name', name);
      if (name === 'Ben') await shot(p.page, '51-share-back');
      await p.page.click('#share-back-yes');
    }
    await until('Anna sees both by name', async () => (await anna.page.locator('#live-people button').allInnerTexts()).join() === 'Guide me to Ben,Guide me to Carl');
    await until('Ben sees Carl on his map', async () => (await ben.page.locator('#map .pin-other').allInnerTexts()).join() === 'Carl');
    await shot(anna.page, '52-group');

    // Choose somewhere 100 m north: the middle of Ben (300), Anna (0) and Carl (-200) is 33 m.
    await anna.page.click('#live-meet');
    await until('map to choose on', () => seen(anna.page, 'pick-go'));
    await wait(700);
    await anna.page.click('#pick-middle');
    await wait(700);
    // Without dragging: a friend's place, a tap, or the arrow keys.
    await anna.page.selectOption('#pick-friend', { label: 'Where Ben is' });
    await until('pin goes to Ben, and says where', async () => (await text(anna.page, 'pick-where')) === 'The pin is 300 m north of you.');
    await anna.page.click('#pick-steps summary');
    await anna.page.click('#pick-me');
    await until('small steps: starts at me', async () => (await text(anna.page, 'pick-where')).startsWith('The pin is where you are'));
    await anna.page.click('[data-nudge="0,1"]');
    await anna.page.click('[data-nudge="0,1"]');
    await until('small steps move it', async () => (await text(anna.page, 'pick-where')) === 'The pin is 20 m east of you.');
    await anna.page.click('#pick-steps summary');
    // Whatever the size, the pin is on uncovered map and nothing is on top of the buttons.
    const size = anna.page.viewportSize();
    for (const [width, height, scale] of [[320, 568, 1.3], [320, 568, 2], [375, 667, 2], [667, 375, 1], [667, 375, 2]]) {
      await anna.page.setViewportSize({ width, height });
      await anna.page.evaluate((n) => document.documentElement.style.setProperty('--text', n), scale);
      await wait(500);
      const wrong = await anna.page.evaluate(() => {
        const box = (id) => document.getElementById(id).getBoundingClientRect();
        const pin = box('pick-pin');
        const [x, y] = [pin.x + pin.width / 2, pin.y + pin.height / 2];
        const bad = ['pick-card', 'pick-actions'].filter((id) => { const b = box(id); return x > b.left - 8 && x < b.right + 8 && y > b.top - 8 && y < b.bottom + 8; });
        if (box('pick-card').bottom > box('pick-actions').top && box('pick-card').right > box('pick-actions').left) bad.push('overlap');
        for (const id of ['pick-me', 'pick-middle', 'pick-friend', 'pick-go', 'pick-cancel']) {
          const el = document.getElementById(id);
          if (!el) { bad.push(`no ${id}`); continue; }
          el.scrollIntoView({ block: 'nearest' });
          const b = el.getBoundingClientRect();
          if (!el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))) bad.push(`${id} covered`);
          if (el.scrollWidth > el.clientWidth + 2) bad.push(`${id} cut off`);
        }
        return bad.join();
      });
      assert.equal(wrong, '', `picker at ${width}x${height}, text x${scale}`);
      await shot(anna.page, `59-pick-${width}x${height}-${scale}`);
    }
    await anna.page.evaluate(() => document.documentElement.style.setProperty('--text', 1));
    await anna.page.setViewportSize(size);
    await wait(500);
    assert.ok((await text(anna.page, 'pick-where')).startsWith('The pin is 20 m east'), 'resizing does not move the place');
    await anna.page.click('#pick-map', { position: { x: 100, y: 500 } });
    const untapped = 'The pin is 20 m east of you.';
    await until('tapping moves it', async () => (await text(anna.page, 'pick-where')) !== untapped);
    assert.equal(await anna.page.inputValue('#pick-friend'), '', 'and the pin no longer says it is where Ben is');
    await anna.page.click('#pick-me');
    await until('back to me', async () => (await text(anna.page, 'pick-where')).startsWith('The pin is where you are.'));
    await anna.page.focus('#pick-map canvas');
    await anna.page.keyboard.press('ArrowUp');
    await until('arrow keys move it', async () => (await text(anna.page, 'pick-where')).includes(' north of you'));
    await anna.page.click('#pick-middle');
    await wait(700);
    await anna.page.fill('#pick-note', 'By the <b>gate</b>');
    await anna.page.press('#pick-note', 'Enter');
    await shot(anna.page, '53-pick');
    if (process.env.SHOTS) {
      const was = anna.page.viewportSize();
      await anna.page.setViewportSize({ width: 320, height: 568 }); await shot(anna.page, '53-pick-small');
      await anna.page.setViewportSize({ width: 660, height: 320 }); await shot(anna.page, '53-pick-side');
      await anna.page.setViewportSize(was); await wait(500);
    }
    await anna.page.click('#pick-go');
    await until('Anna is guided to the middle', async () => /^3[34] m$/.test(await text(anna.page, 'distance')));
    await until('Ben is told', says(ben, 'message-text', 'Anna <i> chose a meeting point. “By the <b>gate</b>” Your arrow'));
    assert.equal(await ben.page.evaluate(() => window.buzzes), 1);
    await shot(ben.page, '54-told');
    await ben.page.click('#message-ok');
    await until('Ben has his own distance', async () => /^2(6\d|70) m$/.test(await text(ben.page, 'distance')) && (await text(ben.page, 'saved-ago')) === 'Meeting point');
    await until('Carl has his own distance', async () => /^23\d m$|^2[34]0 m$/.test(await text(carl.page, 'distance')));
    await carl.page.click('#message-ok');
    assert.match(await ben.page.getAttribute('#directions', 'href'), /daddr=51\.500[23]/);
    await until('everyone is on the map', async () => (await ben.page.locator('#map .pin-other').allInnerTexts()).sort().join() === 'Anna <i>,Carl');
    await shot(ben.page, '55-meeting');

    // The person who only follows also gets there, and the point stays put when Anna moves.
    await dan.page.goto(link);
    await until('Dan sees the meeting point first', says(dan, 'received-title', 'Meet Anna <i> here'));
    await shot(dan.page, '56-received');
    assert.equal(await text(dan.page, 'received-note'), '“By the <b>gate</b>”');
    await dan.page.click('#received-go');
    await until('Dan has his own distance', async () => /^4(6\d|70) m$/.test(await text(dan.page, 'distance')));
    const before = await text(ben.page, 'distance');
    await anna.move(-60);
    await wait(5000);
    assert.equal(await text(ben.page, 'distance'), before, 'the point does not follow Anna');
    await ben.move(40);
    await until('Ben arrives', () => seen(ben.page, 'near'));
    for (const p of [anna, carl, dan]) await until('and the others are told', says(p, 'banner', 'Ben has arrived'));
    assert.equal(await text(ben.page, 'banner'), '', 'not to Ben as well');
    assert.equal(await text(ben.page, 'spot-note-text'), 'By the <b>gate</b>');
    await shot(carl.page, '58-arrived');
    await until('the banner goes away', async () => (await text(carl.page, 'banner')) === '', 20000);
    await anna.page.click('#live-pill');
    await until('Anna sees who is there', async () => (await anna.page.locator('#live-people li').allInnerTexts()).some((t) => t === 'Ben: there'));
    await shot(anna.page, '57-progress');
    if (process.env.SHOTS) {
      const was = anna.page.viewportSize();
      await anna.page.setViewportSize({ width: 320, height: 568 }); await shot(anna.page, '57-progress-small');
      await anna.page.setViewportSize(was); await wait(300);
    }

    // Move the point, then remove it.
    await anna.page.click('#live-meet');
    await until('picker opens again', () => seen(anna.page, 'pick-remove'));
    await wait(700);
    assert.equal(await anna.page.inputValue('#pick-note'), 'By the <b>gate</b>');
    await anna.page.fill('#pick-note', '');
    await anna.page.click('#pick-me');
    await wait(700);
    await anna.page.click('#pick-go');
    await until('Ben is sent to the new place', async () => (await text(ben.page, 'message-text')) === 'Anna <i> changed the meeting point. Your arrow now points to the new place.' && (await text(ben.page, 'distance')) === '100 m');
    await ben.page.click('#message-ok');
    await dan.page.click('#message-ok');
    await wait(1600);
    assert.equal(await text(ben.page, 'banner'), '', 'Anna was there already, so has not just arrived');
    await anna.page.click('#live-pill');
    await anna.page.click('#live-meet');
    await anna.page.click('#pick-remove');
    await until('back to following Anna', says(ben, 'message-text', 'Anna <i> removed the meeting point. Your arrow points to Anna <i> again.'));
    await ben.page.click('#message-ok');
    await until('and says so', async () => (await text(ben.page, 'saved-ago')) === 'Live now' && (await text(ben.page, 'back')) === 'Found them');

    // Anyone sharing can choose. Someone only following can't.
    const pick = async (p) => {
      await p.page.click('#live-pill');
      await p.page.click('#live-meet');
      await until('a guest can choose', () => seen(p.page, 'pick-go'));
      await wait(700);
      await p.page.click('#pick-go');
    };
    assert.equal(await seen(dan.page, 'live-pill'), false);
    await pick(ben);
    await until('Anna is told who chose', says(anna, 'message-text', 'Ben chose a meeting point. Tap Go to meeting point'));
    await until('so is Dan, who only follows', says(dan, 'message-text', 'Ben chose a meeting point'));
    await anna.page.click('#message-ok');
    await anna.page.click('#live-go');
    await until('Anna goes to where Ben chose', async () => ((await text(anna.page, 'saved-ago')) === 'Meeting point' && (await text(anna.page, 'distance')) === '100 m')
      || `${await text(anna.page, 'saved-ago')}, ${await text(anna.page, 'distance')}`);
    // Carl chooses last, then stops sharing. His choice stays, for newcomers too.
    await carl.page.click('#message-ok');
    await pick(carl);
    await until('the newest choice wins', says(anna, 'message-text', 'Carl changed the meeting point'));
    await anna.page.click('#message-ok');
    const carls = await text(anna.page, 'distance');
    await wait(2000);
    await carl.page.click('#live-pill');
    await carl.page.click('#live-stop');
    await anna.move(-64);
    await wait(6000);
    const eve = await phone('Pixel 7', 700);
    await eve.page.goto(link);
    await until('a newcomer still sees it', says(eve, 'received-title', 'Meet Anna <i> here'));
    await eve.ctx.close();
    assert.equal(await text(anna.page, 'back'), 'Finish');
    assert.ok(carls);
    await anna.move(-60);
    // Ben removes it. Anna wasn't following anyone, so she chooses again.
    await ben.page.click('#message-ok');
    await ben.page.click('#live-pill');
    await ben.page.click('#live-meet');
    await ben.page.click('#pick-remove');
    await until('Anna is asked who to go to', async () => (await text(anna.page, 'message-text')) === 'Ben removed the meeting point. Choose who to go to, or pick a new place.' && (await seen(anna.page, 'live-meet')));
    await anna.page.click('#message-ok');
    await ben.page.click('#live-close');
    await ben.page.click('#to-friend');

    // The meeting point outlives the share, even with Ping closed and no signal.
    await anna.page.click('#live-meet');
    await wait(700);
    await anna.page.click('#pick-go');
    await until('a third place', async () => (await text(ben.page, 'back')) === 'Finish');
    await ben.page.click('#message-ok');
    await anna.page.click('#back');
    assert.match(await text(anna.page, 'confirm-text'), /ends live sharing for everyone/);
    await anna.page.click('#back-yes');
    await until('Ben is told sharing ended', says(ben, 'message-text', 'still guide you to the meeting point'));
    await ben.page.reload();
    await until('and still has the way there', async () => (await text(ben.page, 'saved-ago')).startsWith('Meeting point, live') && (await text(ben.page, 'distance')) === '100 m');
  });

  // ---------- Stopping always gets through ----------
  const startShare = async (p) => {
    await p.page.click('#send');
    await p.page.locator('#share-live').click({ timeout: 15000 });
    await p.page.click('#live-start');
    await until('a share starts', () => seen(p.page, 'live-link'), 15000);
    await p.page.click('#live-link');
    return p.page.evaluate(() => window.shared.url);
  };
  const followAndShareBack = async (p, link, name) => {
    await p.page.goto(link);
    await p.page.locator('#received-go:enabled').click({ timeout: 15000 });
    await p.page.click('#send-from-map');
    await p.page.fill('#share-back-name', name);
    await p.page.click('#share-back-yes');
  };
  const listed = async (p) => (await p.page.locator('#live-people li').allInnerTexts()).join();
  scenarios.push(async () => {
    const [anna, ben] = await Promise.all([phone('Pixel 7', 0), phone('iPhone SE (3rd gen)', 100)]);
    const link = await startShare(anna);
    await followAndShareBack(ben, link, 'Ben');
    await until('stops: Anna sees Ben', async () => (await listed(anna)) === 'Guide me to Ben');
    ben.net.dead = true;
    await ben.page.click('#live-pill');
    await ben.page.click('#live-stop');
    await until('stops: Ben is told it has not got through', async () => (await text(ben.page, 'message-title')) === 'Stopped on this phone');
    assert.equal(await listed(anna), 'Guide me to Ben');
    await ben.page.click('#message-ok');
    ben.net.dead = false;
    await until('stops: it arrives when signal is back', async () => (await listed(anna)) === '', 25000);
    await until('stops: nothing left waiting', async () => (await ben.page.evaluate(() => localStorage.getItem('ping.stops.v1'))) === null);

    // Two tabs: the newest takes over, and a stop there counts for both.
    await ben.move(100); // a real phone would have a fresh position; Ping won't send an old one
    await ben.page.reload();
    await ben.page.locator('#send-from-map', { hasText: 'Share back' }).click();
    await ben.page.click('#share-back-yes');
    await until('tabs: sharing again', async () => (await listed(anna)) === 'Guide me to Ben');
    const second = await ben.open();
    await until('tabs: the new one takes over', () => seen(second, 'live-pill'));
    await until('tabs: the old one lets go', async () => !(await seen(ben.page, 'live-pill')));
    assert.equal(await listed(anna), 'Guide me to Ben', 'still only once');
    await second.click('#live-pill');
    await second.click('#live-stop');
    await until('tabs: stopped', async () => (await listed(anna)) === '');
    await ben.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await wait(2500);
    assert.equal(await seen(ben.page, 'live-pill'), false, 'the old tab does not start it again');
    assert.equal(await listed(anna), '');
  });

  // ---------- Opening someone else's link while sharing ----------
  scenarios.push(async () => {
    const [anna, carl, dan] = await Promise.all([phone('Pixel 7', 900), phone('Pixel 7', 0), phone('Pixel 7', 100)]);
    const [annas, carls] = await Promise.all([startShare(anna), startShare(carl)]);
    await followAndShareBack(dan, carls, 'Dan');
    await until('switch: Carl sees Dan', async () => (await listed(carl)) === 'Guide me to Dan');
    await carl.page.goto(annas);
    await until('switch: Carl is warned', async () => (await text(carl.page, 'received-about')).includes('this will stop that') && (await text(carl.page, 'received-go')) === 'Stop sharing mine and go');
    await carl.page.click('#received-no');
    await until('switch: saying no changes nothing', () => seen(carl.page, 'live-pill'));
    assert.equal(await seen(dan.page, 'message'), false);
    await carl.page.goto(annas);
    await carl.page.locator('#received-go:enabled').click({ timeout: 15000 });
    await until('switch: guided to the new friend', async () => (await text(carl.page, 'distance')) === '900 m' && !(await seen(carl.page, 'live-pill')));
    await until('switch: the old share ended', async () => (await text(dan.page, 'message-title')) === 'Live sharing has ended');

    // Cancel while starting, then try again.
    await dan.page.click('#message-ok');
    await dan.page.click('#go-home');
    await dan.page.click('#send');
    await dan.page.locator('#share-live').click({ timeout: 15000 });
    dan.net.dead = true;
    await dan.page.click('#live-start');
    await until('cancel: waiting', async () => (await text(dan.page, 'live-start')) === 'Starting…');
    await dan.page.click('#live-cancel');
    dan.net.dead = false;
    await startShare(dan);
    // Says so if nobody can see you.
    await dan.ctx.clearPermissions();
    await dan.page.reload();
    await dan.page.click('#live-pill');
    await until('says when location is not allowed', async () => (await text(dan.page, 'live-about')).includes("Others can't see you"), 15000);
    await dan.page.click('#live-meet');
    assert.equal(await text(dan.page, 'message-title'), "Can't choose a place yet");
  });

  // ---------- Things that happen while a phone is out of touch ----------
  scenarios.push(async () => {
    const [anna, ben] = await Promise.all([phone('Pixel 7', 0), phone('iPhone SE (3rd gen)', 100)]);
    const link = await startShare(anna);
    await followAndShareBack(ben, link, 'Ben');
    await until('away: Anna sees Ben', async () => (await listed(anna)) === 'Guide me to Ben');
    const choose = async (p) => {
      if (await seen(p.page, 'live-pill')) await p.page.click('#live-pill');
      await p.page.click('#live-meet');
      await until('away: choosing', () => seen(p.page, 'pick-go'));
      await wait(700);
      await p.page.click('#pick-go');
    };
    // Signal comes back after the connection has quietly died.
    const reconnect = (p) => p.page.evaluate(() => { window.skew += 50000; dispatchEvent(new Event('online')); window.skew -= 50000; });

    // Ben's clock is wrong, and he chooses before getting signal.
    ben.net.dead = true;
    await ben.move(100);
    await ben.page.reload();
    await ben.page.evaluate(() => { window.skew = 3 * 60000; });
    await ben.move(101);
    await wait(1000);
    await choose(ben);
    anna.net.dead = true;
    ben.net.dead = false;
    await wait(2100);
    await ben.page.evaluate(() => dispatchEvent(new Event('online')));
    await wait(4000);
    assert.equal(await seen(anna.page, 'message'), false);
    anna.net.dead = false;
    await reconnect(anna);
    await until('away: Anna is still told who chose', async () => (await text(anna.page, 'message-text')).startsWith('Ben chose a meeting point.'));
    await anna.page.click('#message-ok');
    await choose(anna);
    await until('away: a wrong clock does not win', async () => (await text(ben.page, 'message-text')).includes('changed the meeting point'));
    await ben.move(130);
    await wait(6500);
    assert.equal(await seen(anna.page, 'message'), false, 'no more messages');
    assert.equal(await text(anna.page, 'near').catch(() => ''), "You're nearly there, look around");

    // Ben stops and closes Ping at once, while Anna is out of touch.
    await ben.page.click('#message-ok');
    await anna.page.click('#live-pill');
    anna.net.dead = true;
    await ben.page.click('#live-pill');
    await ben.page.click('#live-stop');
    await ben.page.close();
    await wait(1500);
    assert.equal((await listed(anna)).startsWith('Ben'), true);
    anna.net.dead = false;
    await reconnect(anna);
    await until('away: Ben is gone', async () => (await listed(anna)) === '');

    // Time runs out while the phone is locked.
    await anna.page.evaluate(() => { window.skew = 61 * 60000; document.dispatchEvent(new Event('visibilitychange')); });
    await until('away: Anna is told it ended', async () => (await text(anna.page, 'message-text')).includes('still guide you to the meeting point'));
    assert.equal(await anna.page.evaluate(() => localStorage.getItem('ping.live.v1')), null);
  });

  // ONLY=2 runs just the third scenario.
  // A few at a time, or they slow each other down and fail for no reason.
  const waiting = scenarios.filter((_, i) => !process.env.ONLY || String(i) === process.env.ONLY);
  await Promise.all(Array.from({ length: Number(process.env.AT_ONCE || 3) }, async () => {
    while (waiting.length) await waiting.shift()();
  }));
  await browser.close();
  site.close();
  tidyUp();
  console.log('Live sharing works');
  process.exit(process.exitCode);
})().catch((e) => { console.error(e); process.exit(1); });
