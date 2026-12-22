// Watches the page and tells the app about its own posts. It never changes the page.
(() => {
  const READ_EVERY = 2000;
  const ASK_EVERY = 15_000;
  const RETRY_AFTER = 30_000;                          // when the app did not answer
  const RESEND_AFTER = 60_000;                         // for numbers that keep changing
  const REFRESH_AFTER = 6 * 60 * 60 * 1000;            // for numbers that do not, so they stay fresh
  const BATCH = 100;

  const sent = new Map();                              // url to the numbers the app has, and since when
  let watch = null;
  let askedAt = -Infinity;
  let readAt = -Infinity;
  let timer;
  let retry;

  const numbers = (item) => `${item.score},${item.comments},${item.views}`;

  function due(item) {
    const last = sent.get(item.url);
    if (!last) return true;
    return Date.now() - last.at >= (last.numbers === numbers(item) ? REFRESH_AFTER : RESEND_AFTER);
  }

  async function ask(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      return null;
    }
  }

  // False when the app did not answer.
  async function send() {
    if (!watch || readAt - askedAt >= ASK_EVERY) {
      askedAt = readAt;
      watch = await ask({ type: 'watch' });
    }
    if (!watch) return false;
    const items = jarvisRead.wanted(jarvisRead.page(document, location), watch).filter(due).slice(0, BATCH);
    if (items.length === 0) return true;
    if (!await ask({ type: 'observe', items })) return false;
    for (const item of items) sent.set(item.url, { numbers: numbers(item), at: Date.now() });
    return true;
  }

  async function read() {
    clearTimeout(retry);
    timer = undefined;
    readAt = Date.now();
    if (!alive() || await send()) return;
    // A page that has finished loading may never change again, so do not wait for that.
    clearTimeout(retry);
    retry = setTimeout(read, RETRY_AFTER);
  }

  // Also covers moving around a single-page app, where the address changes without a load.
  const observer = new MutationObserver(() => {
    if (alive()) timer ??= setTimeout(read, Math.max(0, readAt + READ_EVERY - Date.now()));
  });

  // Reloading the extension cuts this copy off for good, so it goes quiet.
  function alive() {
    if (chrome.runtime?.id) return true;
    observer.disconnect();
    return false;
  }

  observer.observe(document.documentElement, {
    subtree: true, childList: true, attributes: true, characterData: true,
  });
  read();
})();
