import { h, render } from 'preact';
import { useEffect, useReducer, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { Graph } from './graph.js';
import { layout } from './layout.js';
import { Panel } from './panel.js';

const html = htm.bind(h);
const VIEW = new URL(import.meta.url).pathname.split('/').at(-2);
const SIMPLE = ['today', 'add', 'repos', 'agents', 'settings'];

function readRoute() {
  const [k, id] = location.hash.slice(1).split('/');
  if (!k) return { k: 'today' };
  return { k, id: k === 'platform' ? id : id && Number(id) };
}

const go = (to) => {
  location.hash = to;
};

// What the address points at, or null when it is gone.
function locate(state, { k, id }) {
  if (SIMPLE.includes(k)) return {};
  if (k === 'platform') {
    const platform = state.platforms.find((p) => p.key === id);
    return platform ? { platform } : null;
  }
  for (const repo of state.repos) {
    if (k === 'repo' && repo.id === id) return { repo };
    for (const campaign of repo.campaigns) {
      if (k === 'campaign' && campaign.id === id) return { repo, campaign };
      const post = k === 'post' && campaign.posts.find((p) => p.id === id);
      if (post) return { repo, campaign, post };
    }
  }
  return null;
}

function switchTo(view) {
  try {
    localStorage.view = view;
  } catch {
    // Storage can be blocked. The address still says which view.
  }
  location.assign(`?view=${encodeURIComponent(view)}${location.hash}`);
}

async function attempt(work, setError) {
  setError(null);
  try {
    await work();
    return true;
  } catch (error) {
    setError(error.message);
    return false;
  }
}

function App({ client }) {
  const [, redraw] = useReducer((n) => n + 1, 0);
  const [route, setRoute] = useState(readRoute);
  const [error, setError] = useState(null);
  const front = useRef(null);
  const { state, connected, actions } = client;

  useEffect(() => {
    const stop = client.subscribe(redraw);
    const onHash = () => {
      setError(null);
      setRoute(readRoute());
    };
    const onKey = (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) go('');
    };
    addEventListener('hashchange', onHash);
    addEventListener('keydown', onKey);
    redraw();
    return () => {
      stop();
      removeEventListener('hashchange', onHash);
      removeEventListener('keydown', onKey);
    };
  }, []);

  const found = locate(state, route);
  const shown = found ? route : { k: 'today' };
  // The last repo looked at stays in front.
  if (found?.repo) front.current = found.repo.id;

  return html`<div class="app">
    <main class="map">
      ${state.views.length > 1 && html`<nav class="views" aria-label="Views">${state.views.map((view) => html`
        <button key=${view} class="x" aria-current=${view === VIEW ? 'true' : undefined} onClick=${() => switchTo(view)}>${view}</button>`)}
      </nav>`}
      <${Graph} state=${state} map=${layout(state, front.current)} route=${shown} go=${go} />
    </main>
    <${Panel} state=${state} connected=${connected} actions=${actions} route=${shown} found=${found} error=${error}
      run=${(work) => attempt(work, setError)} go=${go} />
  </div>`;
}

export function mount(root, client) {
  render(html`<${App} client=${client} />`, root);
  return () => render(null, root);
}
