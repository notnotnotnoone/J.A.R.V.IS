import { h } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { xLength } from '../../web/client.js';
import { useField } from './field.js';

const html = htm.bind(h);

const DAY = 24 * 60 * 60 * 1000;
const SHOWN_CAMPAIGNS = 5;
const X_LIMIT = 280;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const plural = (n, one, few = `${one}s`) => `${n} ${n === 1 ? one : few}`;
const isWeb = (url) => /^https?:\/\//i.test(url ?? '');
const openLink = (url) => window.open(url, '_blank', 'noopener');
const platformName = (state, key) => state.platforms.find((p) => p.key === key).name;

function clock(time) {
  const date = new Date(time);
  const two = (n) => String(n).padStart(2, '0');
  return `${DAYS[date.getDay()]} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

function ago(time, now) {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${plural(Math.floor(minutes / (24 * 60)), 'day')} ago`;
}

function Head({ title, sub, close }) {
  return html`
    <div class="top">
      <h1 tabindex="-1">${title}</h1>
      ${close && html`<button class="x" onClick=${close}>Close</button>`}
    </div>
    <p class="sub">${sub}</p>`;
}

const Tag = ({ kind, children }) => html`<span class=${`tag ${kind}`}>${children}</span>`;

const Row = ({ text, right, onClick }) => html`
  <button class="row" onClick=${onClick}><span>${text}</span>${right}</button>`;

function AddRepos({ actions, run, go, close }) {
  const [dir, setDir] = useState('');
  const [found, setFound] = useState(null);
  const [picked, setPicked] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const here = useRef(true);
  useLayoutEffect(() => () => { here.current = false; }, []);

  const work = async (task) => {
    setBusy(true);
    await run(task);
    setBusy(false);
  };
  const find = (event) => {
    event.preventDefault();
    work(async () => {
      setFound(null);
      setFound(await actions.scan(dir.trim()));
      setPicked(new Set());
    });
  };
  const add = () => work(async () => {
    await actions.addRepos([...picked]);
    if (here.current) go('');
  });
  const toggle = (path) => {
    const next = new Set(picked);
    if (!next.delete(path)) next.add(path);
    setPicked(next);
  };

  return html`
    <${Head} title="Add repos" close=${close} />
    <form class="find" onSubmit=${find}>
      <label for="folder">Projects folder</label>
      <div class="g">
        <input id="folder" value=${dir} onInput=${(e) => setDir(e.currentTarget.value)} spellcheck=${false} />
        <button class=${`btn ${found ? '' : 'dark'}`} type="submit" disabled=${busy}>Find repos</button>
      </div>
    </form>
    ${found?.length === 0 && html`<p class="quiet">No repos in that folder</p>`}
    ${found?.length > 0 && html`
      <div class="rows">${found.map((repo) => html`
        <label class="row check" key=${repo.path}>
          <input type="checkbox" checked=${repo.added || picked.has(repo.path)} disabled=${repo.added}
            onChange=${() => toggle(repo.path)} />
          <span><span>${repo.name}</span><small>${repo.summary}</small></span>
        </label>`)}
      </div>
      <div class="g after">
        <button class="btn dark" disabled=${busy || picked.size === 0} onClick=${add}>
          ${picked.size ? `Add ${plural(picked.size, 'repo')}` : 'Add repos'}
        </button>
      </div>`}`;
}

function Today({ state, actions, run, go }) {
  if (state.repos.length === 0) return html`<${AddRepos} actions=${actions} run=${run} go=${go} />`;
  const count = state.today.length;
  const sub = count === 0 ? 'Nothing needs you' : `${plural(count, 'thing')} ${count === 1 ? 'needs' : 'need'} you`;
  const right = ({ kind, meta }) => {
    if (kind === 'post') return html`<${Tag} kind="ready">${meta}<//>`;
    if (kind === 'failed') return html`<${Tag} kind="failed">${meta}<//>`;
    return html`<small>${meta}</small>`;
  };
  return html`
    <${Head} title="Today" sub=${sub} />
    <div class="rows">${state.today.map((item) => html`
      <${Row} key=${item.id} text=${item.text} right=${right(item)}
        onClick=${() => go(`${item.target.type}/${item.target.id}`)} />`)}
    </div>
    <div class="g after"><button class="x" onClick=${() => go('repos')}>All repos</button></div>`;
}

function counts(repo) {
  const posted = repo.campaigns.flatMap((c) => c.posts).filter((p) => p.status === 'posted').length;
  const parts = [
    repo.campaigns.length && plural(repo.campaigns.length, 'campaign'),
    repo.pitches.length && plural(repo.pitches.length, 'pitch', 'pitches'),
    posted && `${posted} posted`,
  ];
  return parts.filter(Boolean).join(' · ') || 'No campaigns';
}

function AllRepos({ state, actions, run, go, close }) {
  const remove = (repo) => {
    if (window.confirm(`Remove ${repo.name}? Its campaigns, posts and stats are deleted. The folder stays`)) run(() => actions.removeRepo(repo.id));
  };
  return html`
    <${Head} title="All repos" close=${close} />
    <div class="rows">${state.repos.map((repo) => html`
      <div class="row" key=${repo.id}>
        <button class="open" onClick=${() => go(`repo/${repo.id}`)}>
          <span>${repo.name}</span><small>${counts(repo)}</small>
        </button>
        <button class="btn" aria-label=${`Remove ${repo.name}`} onClick=${() => remove(repo)}>Remove</button>
      </div>`)}
    </div>
    <div class="g after"><button class="btn" onClick=${() => go('add')}>Add repos</button></div>`;
}

// Stays until Enter, Escape or leaving the field. Leaving keeps what was typed.
function Why({ done }) {
  const input = useRef(null);
  const finished = useRef(false);
  const finish = (reason) => {
    if (finished.current) return;
    finished.current = true;
    done(reason.trim());
  };
  useLayoutEffect(() => {
    input.current.focus();
    // Being taken away also blurs, but then there is nothing to explain.
    return () => { finished.current = true; };
  }, []);
  const onKeyDown = (event) => {
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    // The next pitch, so the keyboard carries on from there.
    const next = event.currentTarget.closest('.row').nextElementSibling ?? document.querySelector('.panel h1');
    finish(event.key === 'Enter' ? event.currentTarget.value : '');
    next.focus();
  };
  // Switching to another window also blurs, but that is not leaving the field.
  const onBlur = (event) => {
    if (document.activeElement !== event.currentTarget) finish(event.currentTarget.value);
  };
  return html`<input class="why" ref=${input} placeholder="Why? Optional" aria-label="Why? Optional"
    onKeyDown=${onKeyDown} onBlur=${onBlur} />`;
}

function Repo({ repo, actions, run, go, close }) {
  // A rejected pitch leaves the state at once, so its row is held here for the reason.
  const [rejected, setRejected] = useState({});
  const hold = (id, entry) => setRejected((all) => {
    const next = { ...all, [id]: entry };
    if (!entry) delete next[id];
    return next;
  });
  const reject = async (pitch) => {
    hold(pitch.id, { pitch, asking: true });
    if (!(await run(() => actions.reject(pitch.id, '')))) hold(pitch.id, null);
  };
  const explain = (pitch, reason) => {
    hold(pitch.id, { pitch, asking: false });
    if (reason) run(() => actions.reject(pitch.id, reason));
  };

  const pitches = [...repo.pitches.filter((p) => !rejected[p.id]), ...Object.values(rejected).map((r) => r.pitch)]
    .sort((a, b) => a.id - b.id);
  const older = repo.campaigns
    .toSorted((a, b) => Number(a.label.slice(1)) - Number(b.label.slice(1)))
    .slice(0, -SHOWN_CAMPAIGNS);
  const { job } = repo;
  const busy = job && job.status !== 'failed';
  const failed = job?.status === 'failed';
  const retry = () => run(() => (job.kind === 'pitch' ? actions.pitch(repo.id) : actions.draft(job.campaignId)));
  const hasVideo = repo.media.some((f) => f.startsWith('brag-output/') && f.toLowerCase().endsWith('.mp4'));
  const stars = repo.stars === null ? null : plural(repo.stars, 'star');

  return html`
    <${Head} title=${repo.name} close=${close}
      sub=${[repo.summary || 'No summary yet', stars].filter(Boolean).join(' · ')} />
    <div class="rows">${pitches.map((pitch) => {
      const gone = rejected[pitch.id];
      return html`
        <div class=${`row pitch${gone ? ' off' : ''}`} key=${pitch.id} tabindex="-1">
          <span class="name">${pitch.name}${pitch.kind === 'launch' && html` <${Tag} kind="video">video<//>`}</span>
          <span class="acts">
            ${!gone && html`
              <button class="btn" onClick=${() => reject(pitch)}>Reject</button>
              <button class="btn" onClick=${() => run(() => actions.keep(pitch.id))}>Keep</button>`}
            ${gone?.asking && html`<${Why} done=${(reason) => explain(pitch, reason)} />`}
          </span>
          <span class="gist">${pitch.gist}</span>
          <small title=${pitch.evidence}>${pitch.evidence}</small>
        </div>`;
    })}
    </div>
    ${failed && html`<p class="alert">${job.error}</p>`}
    <div class="g after">
      ${failed && html`<button class="btn dark" onClick=${retry}>Try again</button>`}
      ${busy && html`<button class="btn" disabled>${job.kind === 'pitch' ? 'Pitching' : 'Drafting'}</button>`}
      ${!busy && !(failed && job.kind === 'pitch') && html`
        <button class=${`btn ${pitches.length || failed ? '' : 'dark'}`} onClick=${() => run(() => actions.pitch(repo.id))}>
          ${repo.campaigns.length ? 'Pitch more' : 'Pitch campaigns'}
        </button>`}
    </div>
    ${older.length > 0 && html`<div class="rows after">${older.map((campaign) => html`
      <${Row} key=${campaign.id} text=${`${campaign.label} ${campaign.name}`} onClick=${() => go(`campaign/${campaign.id}`)} />`)}
    </div>`}
    ${repo.media.length > 0 && html`<div class="rows after">${repo.media.map((file) => html`
      <${Row} key=${file} text=${file} onClick=${() => run(() => actions.reveal(repo.id, file))} />`)}
    </div>`}
    ${!hasVideo && html`<p class="quiet">Run /brag in this repo for a launch video</p>`}`;
}

function Campaign({ state, campaign, go, close }) {
  return html`
    <${Head} title=${`${campaign.label} ${campaign.name}`} sub=${campaign.gist} close=${close} />
    <p class="quiet">${campaign.evidence}</p>
    <div class="rows">${campaign.posts.map((post) => html`
      <${Row} key=${post.id} text=${platformName(state, post.platform)}
        right=${html`<${Tag} kind=${post.status}>${post.status}<//>`} onClick=${() => go(`post/${post.id}`)} />`)}
    </div>`;
}

function Replies({ replies }) {
  return html`<dl class="replies">${replies.map((reply) => html`
    <dt>${reply.question}</dt><dd>${reply.answer}</dd>`)}
  </dl>`;
}

function Drafting({ campaign, actions, run }) {
  const { job } = campaign;
  if (job?.status !== 'failed') return html`<p>Claude is still on this</p>`;
  return html`
    <p class="alert">${job.error}</p>
    <div class="g"><button class="btn dark" onClick=${() => run(() => actions.draft(campaign.id))}>Try again</button></div>`;
}

function LiveLink({ label, note, post, actions, run, done }) {
  const [link, setLink] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    if (await run(() => actions.markPosted(post.id, link))) done?.();
  };
  return html`
    <form class="after" onSubmit=${submit}>
      <label for="link">${label}</label>
      <div class="g">
        <input id="link" value=${link} onInput=${(e) => setLink(e.currentTarget.value)} spellcheck=${false} />
        <button class="btn" type="submit">Done</button>
      </div>
      ${note && html`<p class="quiet">${note}</p>`}
    </form>`;
}

function Ready({ state, repo, campaign, post, connected, actions, run }) {
  const hn = post.platform === 'hn';
  const reddit = post.platform === 'reddit';
  const name = platformName(state, post.platform);
  const save = (key) => (text) => run(() => actions.editPost(post.id, { [key]: text }));
  const field = (key, value) => useField(`${post.id} ${key}`, value, save(key), connected);
  const title = field('title', post.title || (hn && campaign.kind === 'launch' ? 'Show HN: ' : ''));
  const subreddit = field('subreddit', post.subreddit ?? '');
  const body = field('body', post.body);
  const [shown, setShown] = useState(null);
  const [byHand, setByHand] = useState(null);
  const copyBox = useRef(null);
  useLayoutEffect(() => {
    copyBox.current?.select();
  }, [byHand]);

  const open = async () => {
    setByHand(null);
    // Waited for only when needed, because a browser allows the new tab straight from the click.
    const saving = [title, subreddit, body].map((field) => field.flush()).filter(Boolean);
    if (saving.length && (await Promise.all(saving)).includes(false)) return;
    await run(async () => {
      try {
        await actions.openPost(post.id);
      } catch (error) {
        if (error.message === 'Could not copy the text') setByHand(body.text);
        throw error;
      }
    });
  };
  const video = campaign.kind === 'launch' && repo.media.includes(campaign.evidence);
  const toggle = (what) => () => setShown(shown === what ? null : what);
  const differs = post.agentBody !== '' && (post.agentBody !== body.text || (reddit && post.agentTitle !== title.text));

  return html`
    ${hn && post.facts.length > 0 && html`<ul class="facts">${post.facts.map((fact) => html`<li>${fact}</li>`)}</ul>`}
    ${(reddit || hn) && html`
      <label for="title">Title</label>
      <input id="title" ...${title.props} />`}
    ${reddit && html`
      <label for="subreddit">Subreddit</label>
      <input id="subreddit" spellcheck=${false} ...${subreddit.props} />`}
    <label for="body">${hn ? 'First comment' : 'Body'}</label>
    <textarea id="body" rows=${reddit ? 8 : 4} ...${body.props}></textarea>
    ${post.platform === 'x' && html`<p class="quiet count">${xLength(body.text)} / ${X_LIMIT}</p>`}
    ${post.note && html`<p class="quiet">${post.note}</p>`}
    ${post.cooldownUntil !== null && html`<p class="wait">${name} on cooldown until ${clock(post.cooldownUntil)}. Wait</p>`}
    <div class="g">
      <button class="btn dark" onClick=${open}>Copy and open ${name}</button>
      ${!hn && differs && html`<button class="btn" aria-expanded=${shown === 'draft'} onClick=${toggle('draft')}>Agent draft</button>`}
      ${post.replies.length > 0 && html`
        <button class="btn" aria-expanded=${shown === 'replies'} onClick=${toggle('replies')}>Likely replies</button>`}
      ${video && html`<button class="btn" onClick=${() => run(() => actions.reveal(repo.id, campaign.evidence))}>Show video</button>`}
    </div>
    ${byHand !== null && html`<textarea class="after" rows="6" readonly aria-label="Text to copy" value=${byHand}
      ref=${copyBox}></textarea>`}
    ${shown === 'draft' && differs && html`
      <div class="draft">
        ${reddit && html`<p>${post.agentTitle}</p>`}
        <p>${post.agentBody}</p>
      </div>`}
    ${shown === 'replies' && html`<${Replies} replies=${post.replies} />`}
    ${post.openedAt !== null && html`<${LiveLink} label="Paste the live link" post=${post} actions=${actions} run=${run}
      note="The extension saves this for you if it is installed" />`}`;
}

function Posted({ state, post, actions, run }) {
  const [replies, setReplies] = useState(false);
  const [fixing, setFixing] = useState(false);
  const name = platformName(state, post.platform);
  const numbers = [['Score', post.score], ['Comments', post.comments], ['Views', post.views]];
  return html`
    <div class="rows">
      ${numbers.filter(([, value]) => value !== null).map(([label, value]) => html`
        <div class="row" key=${label}><span>${label}</span><small>${value}</small></div>`)}
      ${post.vsAverage !== null && html`<div class="row"><span>${post.vsAverage}× your ${name} average</span></div>`}
    </div>
    <div class="g after">
      ${isWeb(post.url) && html`<button class="btn" onClick=${() => openLink(post.url)}>Open post</button>`}
      ${post.replies.length > 0 && html`
        <button class="btn" aria-expanded=${replies} onClick=${() => setReplies(!replies)}>Likely replies</button>`}
      <button class="btn" aria-expanded=${fixing} onClick=${() => setFixing(!fixing)}>Change link</button>
    </div>
    ${fixing && html`<${LiveLink} label="Paste the right link" post=${post} actions=${actions} run=${run}
      done=${() => setFixing(false)} />`}
    ${replies && html`<${Replies} replies=${post.replies} />`}`;
}

function Post(props) {
  const { state, repo, campaign, post, close } = props;
  let sub = '';
  if (post.status === 'ready') {
    sub = post.platform === 'hn' ? 'Write this one yourself. HN bans generated text' : 'Ready to post';
  } else if (post.status === 'posted') {
    const days = Math.floor((state.now - post.postedAt) / DAY);
    sub = days < 1 ? 'Posted today' : `Posted ${plural(days, 'day')} ago`;
  }
  const Body = { drafting: Drafting, ready: Ready, posted: Posted }[post.status];
  return html`
    <${Head} title=${`${repo.name} ${campaign.label} on ${platformName(state, post.platform)}`} sub=${sub} close=${close} />
    <${Body} ...${props} />`;
}

function Platform({ state, platform, go, close }) {
  const live = state.repos
    .flatMap((repo) => repo.campaigns.flatMap((campaign) => campaign.posts
      .filter((post) => post.platform === platform.key && post.status === 'posted')
      .map((post) => ({ repo, campaign, post }))))
    .sort((a, b) => b.post.postedAt - a.post.postedAt);

  let sub = live.length ? 'Stats are up to date' : 'Nothing posted yet';
  if (platform.staleSince !== null) {
    sub = `Stats are ${plural(Math.max(1, Math.floor((state.now - platform.staleSince) / DAY)), 'day')} old`;
  }
  const numbers = ({ score, views, vsAverage }) => {
    let number = score === null ? null : plural(score, 'point');
    if (platform.key === 'x' && views !== null) number = plural(views, 'view');
    const compared = vsAverage === null ? null : `${vsAverage}× your average`;
    return [number, compared].filter(Boolean).join(' · ') || 'No numbers yet';
  };

  return html`
    <${Head} title=${platform.name} sub=${sub} close=${close} />
    <div class="rows">${live.map(({ repo, campaign, post }) => html`
      <${Row} key=${post.id} text=${`${repo.name} ${campaign.label}`} right=${html`<small>${numbers(post)}</small>`}
        onClick=${() => go(`post/${post.id}`)} />`)}
    </div>
    ${isWeb(platform.statsUrl) && html`<div class="g after">
      <button class=${`btn ${platform.staleSince === null ? '' : 'dark'}`} onClick=${() => openLink(platform.statsUrl)}>
        Open ${platform.name}
      </button>
    </div>`}`;
}

function Agents({ state, close }) {
  const doing = (agent) => {
    if (agent.status === 'working') return agent.doing;
    if (agent.status === 'idle') return 'idle';
    return `seen ${ago(agent.lastSeen, state.now)}`;
  };
  return html`
    <${Head} title="Agents" sub="Your own subscriptions, no API keys" close=${close} />
    <div class="rows">${state.agents.map((agent) => html`
      <div class="row" key=${agent.name}><span>${agent.name}</span><small>${doing(agent)}</small></div>`)}
    </div>
    <div class="after">
      <label for="mcp">Connect another agent over MCP</label>
      <input id="mcp" readonly value=${`${location.origin}/mcp`} onFocus=${(e) => e.currentTarget.select()} />
    </div>`;
}

const SCREENS = {
  today: Today, add: AddRepos, repos: AllRepos, repo: Repo,
  campaign: Campaign, post: Post, platform: Platform, agents: Agents,
};

export function Panel({ route, found, error, connected, ...props }) {
  const panel = useRef(null);
  const hadFocus = useRef(false);
  const said = useRef(null);
  const key = `${route.k}/${route.id ?? ''}`;
  const Screen = SCREENS[route.k];

  useLayoutEffect(() => {
    panel.current.scrollTop = 0;
    // Tells a screen reader what opened. The first screen needs no telling.
    if (said.current.dataset.ready) said.current.textContent = panel.current.querySelector('h1').textContent;
    said.current.dataset.ready = 'yes';
  }, [key]);
  // Keyboard users keep their place when the thing they used is gone.
  useLayoutEffect(() => {
    if (hadFocus.current && document.activeElement === document.body) {
      panel.current.querySelector('h1')?.focus({ preventScroll: true });
    }
  });

  return html`<aside class="panel" ref=${panel} aria-label="Details"
    onfocusin=${() => { hadFocus.current = true; }}
    onfocusout=${(e) => {
      const { target, relatedTarget } = e;
      if (relatedTarget) hadFocus.current = panel.current.contains(relatedTarget);
      // Clicking on nothing gives the focus up. An element that was removed did not.
      else queueMicrotask(() => { if (target.isConnected && document.hasFocus()) hadFocus.current = false; });
    }}>
    <div class="inner">
      <p class="said" aria-live="polite" ref=${said}></p>
      <div class="alerts" aria-live="polite">
        ${!connected && html`<p class="alert">The app is not running</p>`}
        ${error && (connected || error !== 'The app is not running') && html`<p class="alert">${error}</p>`}
      </div>
      <${Screen} key=${key} ...${props} ...${found} connected=${connected}
        close=${route.k === 'today' ? null : () => props.go('')} />
    </div>
  </aside>`;
}
