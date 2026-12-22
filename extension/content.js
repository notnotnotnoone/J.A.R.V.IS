// Watches the page and tells the app about its own posts. It never changes the page.
(() => {
  const READ_EVERY = 2000;
  const ASK_EVERY = 15_000;
  const BATCH = 100;

  const sent = new Map();                              // url to the numbers the app already has
  let watch = null;
  let askedAt = -Infinity;
  let readAt = -Infinity;
  let timer;

  const numbers = (item) => `${item.score},${item.comments},${item.views}`;

  async function ask(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      return null;
    }
  }

  async function read() {
    timer = undefined;
    readAt = Date.now();
    if (!alive()) return;
    if (readAt - askedAt >= ASK_EVERY) {
      askedAt = readAt;
      watch = await ask({ type: 'watch' });
    }
    if (!watch) return;
    const items = jarvisRead.wanted(jarvisRead.page(document, location), watch)
      .filter((item) => sent.get(item.url) !== numbers(item))
      .slice(0, BATCH);
    if (items.length === 0 || !await ask({ type: 'observe', items })) return;
    for (const item of items) sent.set(item.url, numbers(item));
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
