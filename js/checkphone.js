// "Check my phone": tries everything Ping needs, and says how to fix what
// doesn't work. Results stay on this phone unless they're copied.
import { formatDistance } from './geo.js';
import { isIphone, openHelp } from './help.js';
import { ROUGH_M, STALE_MS, WEAK_GPS_M, watchLocation } from './location.js';
import { canRemember, loadSpot } from './storage.js';
import { countKeptMap } from './tiles.js';
import { buzz, prepareSound, signalFacing, trySpeaking } from './voice.js';

const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const LOCATION_MS = 20000;
const COMPASS_MS = 6000;

// Each check answers [state, what to say, help topic].
const WORDS = { ok: 'Works', note: 'Good to know', bad: 'Needs fixing' };
const SYMBOLS = { ok: '✓', note: 'i', bad: '!' };

function checkLocation() {
  return new Promise((done) => {
    let best = null;
    const finish = (answer) => {
      clearTimeout(timer);
      stop();
      done(answer);
    };
    const describe = () => {
      const about = `Accurate to about ${formatDistance(best.accuracy)}.`;
      if (best.accuracy > ROUGH_M) return ['bad', `${about} That's too rough. Turn on Precise Location for your browser.`, 'location'];
      if (best.accuracy > WEAK_GPS_M) return ['note', `${about} It should get better outdoors.`];
      return ['ok', about];
    };
    let stop = () => {};
    const timer = setTimeout(() => finish(best ? describe()
      : ['bad', "Your phone can't find where it is. Check Location is turned on, then try outdoors.", 'location']), LOCATION_MS);
    stop = watchLocation({
      startWithLatest: true,
      onReading(reading) {
        if (Date.now() - reading.at > STALE_MS) return; // want to see it working now
        if (!best || reading.accuracy < best.accuracy) best = reading;
        if (best.accuracy <= WEAK_GPS_M) finish(describe());
      },
      onProblem(problem) {
        if (problem === 'unavailable') return; // often temporary
        // Can be told so straight away, before there's anything to stop.
        queueMicrotask(() => finish(problem === 'denied'
          ? ['bad', "Ping isn't allowed to see your location.", 'location']
          : ['bad', "This browser can't find your location. Try Safari on iPhone or Chrome on Android."]));
      },
    });
  });
}

async function checkCompass(started, compassStatus) {
  await started;
  for (let t = 0; t < COMPASS_MS && [null, 'starting'].includes(compassStatus()); t += 200) await wait(200);
  switch (compassStatus()) {
    case 'on': return ['ok', 'The arrow can point the way.'];
    case 'shaky': return ['note', 'The compass is unsure. Move your phone in a figure of eight, away from metal.', 'compass'];
    case 'denied':
    case 'needs-tap': return ['bad', "The arrow is blocked, because your phone didn't allow it.", 'compass'];
    default: return ['note', "Ping can't find a compass, so there's no arrow. The distance and map still work.", 'compass'];
  }
}

async function checkSpeech(speaking) {
  return (await speaking)
    ? ['ok', 'Ping just said a few words. Heard nothing? Turn up the volume.']
    : ['note', "This browser can't speak. A screen reader can still read out directions."];
}

function checkSignal() {
  signalFacing();
  if (isIphone) return ['ok', "iPhones don't let websites buzz, so Ping beeps instead. Heard nothing? Turn up the volume, and turn off silent mode."];
  if (!buzz([120, 100, 120])) return ['note', "This browser can't buzz. Ping beeps instead."];
  return ['ok', 'Your phone should have just buzzed. Felt nothing? Turn on vibration in your phone settings.'];
}

async function appVersion() {
  const names = 'caches' in window ? await caches.keys().catch(() => []) : [];
  return names.find((name) => name.startsWith('ping-app-'))?.replace('ping-app-', '') ?? null;
}

async function checkOffline() {
  if (!(await appVersion()) || !navigator.serviceWorker?.controller) {
    return ['bad', "Ping isn't kept on this phone yet. Close it and open it again while you have internet. Private browsing can stop this.", 'offline'];
  }
  const spot = loadSpot();
  if (!spot) return ['ok', 'Ping opens without signal. It keeps the map when you save a spot.'];
  const { kept, wanted } = await countKeptMap(spot);
  if (kept < wanted) return ['note', "Ping opens without signal, but some of the map around your spot isn't kept yet. Leave the map open while you have internet."];
  return ['ok', 'Ping and the map around your spot are kept on this phone.'];
}

const checkMemory = () => (canRemember()
  ? ['ok', 'Your spot is kept when you close Ping.']
  : ['bad', "This browser won't let Ping keep your spot. Turn off private browsing."]);

async function checkInternet() {
  try {
    const reply = await fetch('./online.txt', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    if (reply.ok && (await reply.text()).startsWith('ping-ok')) return ['ok', 'You need it for sharing live and seeing new parts of the map.'];
  } catch { /* no signal */ }
  return ['note', 'No signal right now. The arrow and distance still work.'];
}

let results = [];
let run = 0;

/** Call directly in a tap: phones only allow the compass, speech and sound in one. */
async function start({ startCompass, compassStatus }) {
  const mine = ++run;
  const compassStarted = startCompass();
  const speaking = trySpeaking('This is Ping. Speech works.');
  prepareSound();

  const checks = [
    ['Location', checkLocation()],
    ['Compass', checkCompass(compassStarted, compassStatus)],
    ['Speech', checkSpeech(speaking)],
    [isIphone ? 'Beep' : 'Buzz', speaking.then(() => wait(1500)).then(checkSignal)], // so they don't overlap
    ['Without signal', checkOffline()],
    ['Remembering your spot', checkMemory()],
    ['Internet', checkInternet()],
  ];
  results = [];
  $('check-again').disabled = true;
  $('check-copy').hidden = true;
  $('check-summary').textContent = 'Checking. If your phone asks, tap Allow.';
  $('check-list').replaceChildren(...checks.map(([name]) => makeRow(name)));

  await Promise.all(checks.map(async ([name, check], i) => {
    const [state, text, topic] = await Promise.resolve(check).catch(() => ['note', "Ping couldn't check this."]);
    if (mine !== run) return;
    results[i] = { name, state, text };
    fillRow($('check-list').children[i], { state, text, topic });
  }));
  if (mine !== run) return;
  const broken = results.filter(({ state }) => state === 'bad').map(({ name }) => name);
  $('check-summary').textContent = broken.length
    ? `Finished. Needs fixing: ${broken.join(', ')}.` : 'Finished. Your phone is ready for Ping.';
  $('check-again').disabled = false;
  $('check-copy').hidden = false;
}

function makeRow(name) {
  const row = document.createElement('li');
  const symbol = document.createElement('span');
  symbol.className = 'symbol';
  symbol.setAttribute('aria-hidden', 'true');
  symbol.textContent = '…';
  const words = document.createElement('div');
  const title = document.createElement('b');
  title.textContent = name;
  const text = document.createElement('p');
  text.textContent = 'Checking…';
  words.append(title, text);
  row.append(symbol, words);
  return row;
}
function fillRow(row, { state, text, topic }) {
  row.dataset.state = state;
  row.querySelector('.symbol').textContent = SYMBOLS[state];
  row.querySelector('b').textContent += `: ${WORDS[state].toLowerCase()}`;
  row.querySelector('p').textContent = text;
  if (!topic) return;
  const how = document.createElement('button');
  how.textContent = 'Show me how';
  how.setAttribute('aria-label', `Show me how: ${row.querySelector('b').textContent}`);
  how.onclick = () => { $('check').close(); openHelp(topic); };
  row.lastChild.append(how);
}

async function copyResults() {
  const version = await appVersion();
  const text = [
    `Ping version ${version ?? 'unknown'}`,
    ...results.map(({ name, state, text }) => `${name}: ${WORDS[state].toLowerCase()}. ${text}`),
    navigator.userAgent,
  ].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    $('check-summary').textContent = "Copied. It doesn't include where you are.";
  } catch {
    $('check-summary').textContent = "Couldn't copy. Take a screenshot instead.";
  }
}

/** startCompass() returns a promise. compassStatus() is one of those in compass.js. */
export function setUpCheck(compass) {
  $('check-phone').onclick = () => {
    $('help').close();
    $('check').showModal();
    start(compass);
  };
  $('check-again').onclick = () => start(compass);
  $('check-copy').onclick = copyResults;
  $('check-close').onclick = () => $('check').close();
  $('check').addEventListener('close', () => { run++; });
}
