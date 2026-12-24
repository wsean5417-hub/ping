// Step 2 of making the 3D pictures in places/. Turns the JSON from
// places_data.py into pictures, using three.js in a hidden browser.
//   npm pack three@0.170.0, unpack it, then:
//   THREE=.../build/three.module.js DATA=folder node tools/render_places.cjs [place ...]
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const out = process.env.OUT || path.join(__dirname, '..', 'places');
const scale = process.env.SCALE || '1';
const files = {
  '/': path.join(__dirname, 'render_places.html'),
  '/render_places.js': path.join(__dirname, 'render_places.js'),
  '/landmarks.js': path.join(__dirname, 'landmarks.js'),
  '/three.module.js': process.env.THREE,
};
const server = http.createServer((q, r) => {
  const url = q.url.split('?')[0];
  const file = files[url] || path.join(process.env.DATA, path.basename(url));
  const type = url === '/' ? 'text/html' : url.endsWith('.js') ? 'text/javascript' : 'application/json';
  fs.readFile(file, (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': type }); r.end(d); });
});
server.listen(0, async () => {
  const names = process.argv.slice(2);
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const name of names) {
    const started = Date.now();
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.error(name, 'ERROR', e.message));
    page.on('console', (m) => m.type() === 'error' && console.error(name, m.text()));
    await page.goto(`http://localhost:${server.address().port}/?place=${name}&scale=${scale}`);
    await page.waitForFunction('window.picture', null, { timeout: 100000 });
    const data = await page.evaluate('window.picture');
    fs.writeFileSync(path.join(out, `${name}.webp`), Buffer.from(data.split(',')[1], 'base64'));
    console.log(name, Math.round(data.length * 0.75 / 1024), 'KB', (Date.now() - started) / 1000, 's');
    await page.close();
  }
  await browser.close();
  server.close();
});
