// Positions are SVG units, taken from docs/mockups/radial-plain.html. Boxes are placed by their centre.
const WIDTH = 712;
const HEIGHT = 424;
const CENTRE = WIDTH / 2;
const CORE = { x: CENTRE, y: 344, r: 38 };
const BOX_HEIGHT = 32;
const BOX_WIDTH = 112;
const PLATFORM_Y = 36;
const PLATFORM_X = { reddit: 170, hn: CENTRE, x: 542 };
const CAMPAIGN_Y = 160;
const CAMPAIGNS = 5;
const FRONT_Y = 248;
const SIDE_X = 92;
// By how many repos one side holds.
const SIDE_Y = [[], [344], [304, 384], [296, 344, 392], [272, 320, 368, 416]];
const OTHERS = 8;
const NAME_LENGTH = 18;
const REPO_MAX_WIDTH = 200;
const PADDING = 20;
const DOT_AT = { drafting: 0.16, ready: 0.5, posted: 0.86 };

// An estimate of the 14px UI font, because nothing here can measure text.
function charWidth(char) {
  if (/[ijl.,:;'!| ]/.test(char)) return 4.5;
  if (/[frt()[\]-]/.test(char)) return 6;
  if (/[mwMW@%]/.test(char)) return 13;
  if (/[A-Z]/.test(char)) return 10;
  if (/[\x21-\x7e]|\p{Script=Latin}/u.test(char)) return 8;
  return 14;
}

const textWidth = (chars) => chars.reduce((total, char) => total + charWidth(char), 0);

function clip(text, maxWidth, maxLength = Infinity) {
  const chars = Array.from(text);
  if (chars.length <= maxLength && textWidth(chars) <= maxWidth) return text;
  const kept = chars.slice(0, maxLength - 1);
  while (textWidth(kept) + charWidth('…') > maxWidth) kept.pop();
  return `${kept.join('').trimEnd()}…`;
}

function box(x, y, label, { maxWidth, maxLength, minWidth = BOX_WIDTH }) {
  const text = clip(label, maxWidth - PADDING, maxLength);
  const width = Math.max(minWidth, Math.ceil(textWidth(Array.from(text))) + PADDING);
  return { x, y, width, height: BOX_HEIGHT, text, label };
}

const hasReady = (repo) => repo.campaigns.some((c) => c.posts.some((p) => p.status === 'ready'));

// The front repo first. Picking another one only swaps those two.
function inOrder(repos, selectedId) {
  const order = [...repos];
  const swap = (i) => {
    if (i > 0) [order[0], order[i]] = [order[i], order[0]];
  };
  const first = order.findIndex(hasReady);
  if (first > 0) order.unshift(...order.splice(first, 1));
  swap(order.findIndex((repo) => repo.id === selectedId));
  return order;
}

function placeRepos(order) {
  if (order.length === 0) return [];
  const named = (repo, x, y) => ({
    id: repo.id, ...box(x, y, repo.name, { maxWidth: REPO_MAX_WIDTH, maxLength: NAME_LENGTH }),
  });
  const [front, ...others] = order;
  const shown = others.slice(0, OTHERS);
  const left = shown.slice(0, Math.ceil(shown.length / 2));
  const column = (repos, side) => {
    const boxes = repos.map((repo, i) => named(repo, 0, SIDE_Y[repos.length][i]));
    // A column of long names moves in so it stays on the canvas.
    const inset = Math.max(SIDE_X, ...boxes.map((b) => b.width / 2 + 8));
    return boxes.map((b) => ({ ...b, x: side === 'left' ? inset : WIDTH - inset }));
  };
  return [named(front, CENTRE, FRONT_Y), ...column(left, 'left'), ...column(shown.slice(left.length), 'right')];
}

function placeCampaigns(repo) {
  if (!repo) return [];
  const shown = repo.campaigns
    .toSorted((a, b) => Number(a.label.slice(1)) - Number(b.label.slice(1)))
    .slice(-CAMPAIGNS);
  const spacing = shown.length > 4 ? 136 : 168;
  return shown.map((campaign, i) => {
    const x = CENTRE + (i - (shown.length - 1) / 2) * spacing;
    return {
      id: campaign.id,
      posts: campaign.posts,
      ...box(x, CAMPAIGN_Y, `${campaign.label} ${campaign.name}`, { maxWidth: spacing - 16 }),
    };
  });
}

const round = (value) => Math.round(value * 100) / 100;

function curve([x0, y0, x1, y1, x2, y2, x3, y3]) {
  return `M${x0} ${y0}C${x1} ${y1} ${x2} ${y2} ${x3} ${y3}`;
}

function pointAt(t, [x0, y0, x1, y1, x2, y2, x3, y3]) {
  const at = (a, b, c, d) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;
  return { x: at(x0, x1, x2, x3), y: at(y0, y1, y2, y3) };
}

export function layout(state, selectedRepoId) {
  const platforms = state.platforms.map(({ key, name }) => ({
    key, ...box(PLATFORM_X[key], PLATFORM_Y, name, { maxWidth: BOX_WIDTH, minWidth: 96 }),
  }));

  const order = inOrder(state.repos, selectedRepoId);
  const repos = placeRepos(order);
  const campaigns = placeCampaigns(order[0]);
  const overflow = order.slice(OTHERS + 1).map((repo) => repo.id);
  const height = Math.max(HEIGHT, ...repos.map((r) => r.y + r.height / 2 + 24));

  const wires = repos.map((r) => ({ key: `repo-${r.id}`, d: `M${CORE.x} ${CORE.y}L${r.x} ${r.y}` }));
  const dots = [];
  for (const campaign of campaigns) {
    const top = CAMPAIGN_Y - BOX_HEIGHT / 2;
    const frontTop = FRONT_Y - BOX_HEIGHT / 2;
    wires.push({
      key: `campaign-${campaign.id}`,
      d: curve([CENTRE, frontTop, CENTRE, frontTop - 28, campaign.x, frontTop - 20, campaign.x, CAMPAIGN_Y + BOX_HEIGHT / 2]),
    });

    const posts = campaign.posts.toSorted((a, b) => PLATFORM_X[a.platform] - PLATFORM_X[b.platform]);
    posts.forEach((post, i) => {
      const from = round(campaign.x + (i - (posts.length - 1) / 2) * 28);
      // Wires to one platform end a little apart, so their dots stay separate.
      const to = round(PLATFORM_X[post.platform] + (campaign.x - CENTRE) / 14);
      const points = [from, top, from, 100, to, 100, to, PLATFORM_Y + BOX_HEIGHT / 2];
      const platform = platforms.find((p) => p.key === post.platform);
      wires.push({ key: `post-${post.id}`, postId: post.id, d: curve(points) });
      dots.push({
        postId: post.id,
        campaignId: campaign.id,
        platform: post.platform,
        status: post.status,
        label: `${campaign.label} on ${platform.label}, ${post.status}`,
        ...pointAt(DOT_AT[post.status], points),
      });
    });
  }

  const more = overflow.length === 0 ? null : {
    x: CENTRE, y: 416, width: 96, height: BOX_HEIGHT,
    text: `${overflow.length} more`,
    label: `${overflow.length} more ${overflow.length === 1 ? 'repo' : 'repos'}`,
  };

  return {
    width: WIDTH,
    height,
    core: CORE,
    platforms,
    campaigns: campaigns.map(({ posts, ...campaign }) => campaign),
    repos,
    wires,
    dots,
    overflow,
    more,
  };
}
