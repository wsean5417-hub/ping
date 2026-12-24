// Is the internet really working? Phones often claim to be online in a
// crowded field when nothing gets through, so we check with a tiny request.

const CHECK_EVERY_MS = 30000;
const GIVE_UP_MS = 6000;

export function watchConnection(onChange) {
  let online = null;
  let checking = false;
  const set = (next) => {
    if (next !== online) onChange((online = next));
  };

  async function check() {
    if (document.visibilityState !== 'visible' || checking) return;
    if (!navigator.onLine) return set(false);
    checking = true;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), GIVE_UP_MS);
    try {
      const reply = await fetch('./online.txt', { cache: 'no-store', signal: abort.signal });
      set(reply.ok && (await reply.text()).startsWith('ping-ok'));
    } catch {
      set(false);
    } finally {
      clearTimeout(timer);
      checking = false;
    }
  }

  addEventListener('online', check);
  addEventListener('offline', () => set(false));
  document.addEventListener('visibilitychange', check);
  setInterval(check, CHECK_EVERY_MS);
  check();
}
