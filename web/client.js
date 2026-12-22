const RETRY_DELAY = 2000;

async function request(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Lets the last edit finish when the page is closed. Browsers refuse it for long bodies.
      keepalive: method === 'PATCH' && JSON.stringify(body).length < 20_000,
    });
  } catch {
    throw new Error('The app is not running');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

// The new tab has the focus, so it is the one allowed to write. Other browsers allow this page.
async function copy(tab, text) {
  try {
    await tab.navigator.clipboard.writeText(text);
  } catch {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      throw new Error('Could not copy the text');
    }
  }
}

async function openPost(postId) {
  // Before the first await, while the click still allows a new tab.
  const tab = window.open('', '_blank');
  if (!tab) throw new Error('Allow pop-ups for this page');
  tab.opener = null;
  let reply;
  try {
    reply = await request('POST', `/api/posts/${postId}/open`);
  } catch (error) {
    tab.close();
    throw error;
  }
  try {
    await copy(tab, reply.clipboard);
  } finally {
    tab.location.replace(reply.url);
  }
  return reply;
}

const actions = {
  scan: (dir) => request('GET', `/api/scan?dir=${encodeURIComponent(dir)}`),
  addRepos: (paths) => request('POST', '/api/repos', { paths }),
  removeRepo: (id) => request('DELETE', `/api/repos/${id}`),
  pitch: (repoId, style) => request('POST', `/api/repos/${repoId}/pitch`, style ? { style } : undefined),
  reveal: (repoId, file) => request('POST', `/api/repos/${repoId}/reveal`, { file }),
  keep: (campaignId) => request('POST', `/api/campaigns/${campaignId}/keep`),
  reject: (campaignId, reason) => request('POST', `/api/campaigns/${campaignId}/reject`, { reason }),
  draft: (campaignId) => request('POST', `/api/campaigns/${campaignId}/draft`),
  editPost: (postId, patch) => request('PATCH', `/api/posts/${postId}`, patch),
  openPost,
  markPosted: (postId, url) => request('POST', `/api/posts/${postId}/posted`, { url }),
  getSettings: () => request('GET', '/api/settings'),
  saveSettings: (payload) => request('PUT', '/api/settings', payload),
};

// How long X says a text is. Every link counts as 23 characters.
export function xLength(text) {
  return text.replace(/\r\n/g, '\n').replace(/\b(?:https?:\/\/|www\.)[^\s<>]+/gi, (url) => {
    const end = /[.,;:!?)\]}*_'"]*$/.exec(url)[0];
    return 'x'.repeat(23) + end;
  }).length;
}

export function connect() {
  let state = null;
  let connected = false;
  let loading = false;
  let stale = false;
  let retry;
  const listeners = new Set();

  function tell() {
    if (state === null) return;
    for (const fn of listeners) {
      try {
        fn(state);
      } catch (error) {
        console.error(error);
      }
    }
  }

  function lost() {
    if (!connected) return;
    connected = false;
    tell();
  }

  // One request at a time, so an older reply can never replace a newer one.
  async function load() {
    stale = true;
    if (loading) return;
    loading = true;
    try {
      while (stale) {
        stale = false;
        let next;
        try {
          next = await request('GET', '/api/state');
        } catch (error) {
          console.error(error);
          lost();
          clearTimeout(retry);
          retry = setTimeout(load, RETRY_DELAY);
          return;
        }
        state = next;
        connected = true;
        tell();
      }
    } finally {
      loading = false;
    }
  }

  function listen() {
    const events = new EventSource('/api/events');
    // Fires again after every reconnect.
    events.addEventListener('open', load);
    events.addEventListener('change', load);
    events.addEventListener('error', () => {
      lost();
      // The browser retries a dropped connection itself, but gives up on a refused one.
      if (events.readyState === EventSource.CLOSED) setTimeout(listen, RETRY_DELAY);
    });
  }
  listen();

  return {
    get state() {
      return state;
    },
    // Subscribers run when this changes too.
    get connected() {
      return connected;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    actions,
  };
}
