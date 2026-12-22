import { h } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

function Node({ label, selected, kind = '', style, run, children }) {
  const onKeyDown = (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    run();
  };
  return html`<g class=${`n ${kind}${selected ? ' sel' : ''}`} style=${style} tabindex="0" role="button"
    aria-label=${label} aria-current=${selected ? 'true' : undefined} onClick=${run} onKeyDown=${onKeyDown}>${children}</g>`;
}

function Pill({ x, y, width, height, text, label, muted }) {
  return html`
    ${text !== label && html`<title>${label}</title>`}
    <rect x=${x - width / 2} y=${y - height / 2} width=${width} height=${height} rx="6" />
    <text class=${muted ? 'm' : undefined} x=${x} y=${y + 5}>${text}</text>`;
}

export function Graph({ state, map, route, go }) {
  const scroller = useRef(null);

  // A narrow window scrolls the graph sideways, starting from the middle.
  useEffect(() => {
    const element = scroller.current;
    const observer = new ResizeObserver(() => {
      element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2;
    });
    observer.observe(element);
    observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);

  const selected = (k, id) => route.k === k && route.id === id;
  const { core, platforms, campaigns, repos, wires, dots, more } = map;
  const [agent] = state.agents;

  return html`<div class="scroll" ref=${scroller}>
    <svg viewBox=${`0 0 ${map.width} ${map.height}`} role="group" aria-label="Agents, repos, campaigns and platforms">
      <g>${wires.map((wire) => html`<path key=${wire.key} class="w" d=${wire.d} />`)}</g>
      <g>${platforms.map((platform) => html`
        <${Node} key=${platform.key} label=${platform.label} selected=${selected('platform', platform.key)}
          run=${() => go(`platform/${platform.key}`)}>
          <${Pill} ...${platform} />
        <//>`)}
      </g>
      <g>${campaigns.map((campaign) => html`
        <g key=${campaign.id}>
          <${Node} label=${campaign.label} selected=${selected('campaign', campaign.id)}
            run=${() => go(`campaign/${campaign.id}`)}>
            <${Pill} ...${campaign} />
          <//>
          ${dots.filter((dot) => dot.campaignId === campaign.id).map((dot) => html`
            <${Node} key=${dot.postId} label=${dot.label} run=${() => go(`post/${dot.postId}`)}>
              <circle class="hit" cx=${dot.x} cy=${dot.y} r="14" />
              <circle class=${`b ${dot.status}`} cx=${dot.x} cy=${dot.y} r="5.5" />
            <//>`)}
        </g>`)}
      </g>
      ${campaigns.length === 0 && repos.length > 0 && html`<text class="m" x=${core.x} y="164">No campaigns yet</text>`}
      <g>${repos.toSorted((a, b) => a.id - b.id).map((repo) => html`
        <${Node} key=${repo.id} kind="repo" label=${repo.label} selected=${selected('repo', repo.id)}
          style=${`transform:translate(${repo.x}px,${repo.y}px)`} run=${() => go(`repo/${repo.id}`)}>
          <${Pill} ...${repo} x=${0} y=${0} />
        <//>`)}
      </g>
      ${more && html`<${Node} label=${more.label} selected=${route.k === 'repos'} run=${() => go('repos')}>
        <${Pill} ...${more} label=${more.text} muted />
      <//>`}
      <${Node} label="Agents" selected=${route.k === 'agents'} run=${() => go('agents')}>
        <circle class="c" cx=${core.x} cy=${core.y} r=${core.r} />
        <text x=${core.x} y=${core.y}>${agent.name}</text>
        <text class="m" x=${core.x} y=${core.y + 16}>${agent.status === 'working' ? agent.doing.split(' ')[0] : 'idle'}</text>
      <//>
    </svg>
  </div>`;
}
