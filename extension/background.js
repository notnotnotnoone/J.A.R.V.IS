// The only part that talks to the app. A content script cannot, so it asks this one.
const APP = 'http://127.0.0.1:4747';

async function watch() {
  const response = await fetch(`${APP}/api/watch`);
  return response.ok ? response.json() : null;
}

async function observe(items) {
  const response = await fetch(`${APP}/api/observe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  return response.ok;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  const work = message.type === 'observe' ? observe(message.items) : watch();
  // The app not running is normal, so say nothing about it.
  work.then(reply, () => reply(null));
  return true;
});
