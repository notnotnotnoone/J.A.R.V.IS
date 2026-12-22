import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layout } from '../views/plain/layout.js';

const post = (id, platform, status = 'drafting') => ({ id, platform, status });
const campaign = (id, label, posts = [], name = 'Launch') => ({ id, label, name, posts });
const repo = (id, name = `repo${id}`, campaigns = []) => ({ id, name, campaigns });
const state = (repos) => ({
  repos,
  platforms: [{ key: 'reddit', name: 'Reddit' }, { key: 'hn', name: 'HN' }, { key: 'x', name: 'X' }],
});
const many = (count, make = repo) => Array.from({ length: count }, (_, i) => make(i + 1));

function boxes({ core, platforms, campaigns, repos, more }) {
  const circle = { x: core.x, y: core.y, width: core.r * 2, height: core.r * 2, label: 'core' };
  return [circle, ...platforms, ...campaigns, ...repos, ...(more ? [more] : [])];
}

function assertTidy(result, hint) {
  const all = boxes(result);
  all.forEach((a, i) => {
    assert.ok(
      a.x - a.width / 2 >= 0 && a.x + a.width / 2 <= result.width
      && a.y - a.height / 2 >= 0 && a.y + a.height / 2 <= result.height,
      `${hint}: ${a.label} leaves the canvas`,
    );
    for (const b of all.slice(i + 1)) {
      const apart = Math.abs(a.x - b.x) >= (a.width + b.width) / 2 || Math.abs(a.y - b.y) >= (a.height + b.height) / 2;
      assert.ok(apart, `${hint}: ${a.label} overlaps ${b.label}`);
    }
  });
}

test('the selected repo sits above the agent and the rest are split left and right', () => {
  const { core, repos } = layout(state(many(5)), 3);
  const front = repos.find((r) => r.id === 3);
  assert.equal(front.x, core.x);
  assert.ok(front.y + front.height / 2 < core.y - core.r);
  const rest = repos.filter((r) => r.id !== 3);
  assert.equal(rest.filter((r) => r.x < core.x).length, 2);
  assert.equal(rest.filter((r) => r.x > core.x).length, 2);
});

test('selecting a repo swaps it with the one in front and leaves the others where they were', () => {
  const at = (selected) => new Map(layout(state(many(5)), selected).repos.map((r) => [r.id, `${r.x},${r.y}`]));
  const before = at(null);
  const after = at(4);
  assert.equal(after.get(4), before.get(1));
  assert.equal(after.get(1), before.get(4));
  for (const id of [2, 3, 5]) assert.equal(after.get(id), before.get(id));
});

test('with no selection, the first repo with ready posts is in front, then the first repo', () => {
  const front = (repos, selected = null) => {
    const result = layout(state(repos), selected);
    return result.repos.find((r) => r.x === result.core.x).id;
  };
  const drafting = repo(1, 'a', [campaign(1, 'C1', [post(1, 'x')])]);
  const ready = repo(2, 'b', [campaign(2, 'C1', [post(2, 'x', 'ready')])]);
  const alsoReady = repo(3, 'c', [campaign(3, 'C1', [post(3, 'x', 'ready')])]);
  assert.equal(front([drafting, ready, alsoReady]), 2);
  assert.equal(front([drafting, repo(4)]), 1);
  assert.equal(front([drafting, ready], 99), 2);
});

test('up to eight other repos are shown and the rest are in overflow', () => {
  for (const [count, shown] of [[1, 1], [2, 2], [9, 9], [15, 9]]) {
    const result = layout(state(many(count)), null);
    assert.equal(result.repos.length, shown, `${count} repos`);
    assert.equal(result.overflow.length, count - shown, `${count} repos`);
    assert.deepEqual(
      [...result.repos.map((r) => r.id), ...result.overflow].sort((a, b) => a - b),
      many(count, (id) => id),
    );
  }
  assert.equal(layout(state(many(9)), null).more, null);
  assert.equal(layout(state(many(15)), null).more.text, '6 more');
  const picked = layout(state(many(15)), 14);
  assert.equal(picked.repos.find((r) => r.x === picked.core.x).id, 14);
});

test('no two boxes overlap', () => {
  const names = ['clamshell', 'a-rather-long-name', 'WWWWWWWWWWWWWWWWWW', '收纳盒收纳盒收纳盒收纳盒收纳盒', 'x'];
  for (let count = 1; count <= 15; count++) {
    for (let campaigns = 0; campaigns <= 5; campaigns++) {
      const own = many(campaigns, (n) => campaign(n, `C${n}`, [post(n, 'x')], 'WWWWWWWWWWWWWWWWWW'));
      const repos = many(count, (id) => repo(id, names[id % names.length], own));
      assertTidy(layout(state(repos), null), `${count} repos, ${campaigns} campaigns`);
    }
  }
});

test('a repo box is 112 by 32, or wider for a longer name', () => {
  const { repos } = layout(state([repo(1, 'stash'), repo(2, 'a-rather-long-name')]), null);
  const [short, long] = repos.toSorted((a, b) => a.id - b.id);
  assert.deepEqual([short.width, short.height], [112, 32]);
  assert.ok(long.width > 112);
  assert.equal(long.height, 32);
});

test('at most five campaigns are shown, newest last', () => {
  // Kept out of order, so the ids do not follow the labels.
  const own = [3, 1, 2, 7, 4, 6, 5].map((n, i) => campaign(i + 1, `C${n}`, [], 'Lid'));
  const { campaigns } = layout(state([repo(1, 'a', own)]), null);
  assert.deepEqual(
    campaigns.toSorted((a, b) => a.x - b.x).map((c) => c.label),
    ['C3 Lid', 'C4 Lid', 'C5 Lid', 'C6 Lid', 'C7 Lid'],
  );
});

test('each post has one wire and one dot', () => {
  const posts = [post(1, 'reddit', 'drafting'), post(2, 'hn', 'ready'), post(3, 'x', 'posted')];
  const own = [campaign(1, 'C1', posts), campaign(2, 'C2', [post(4, 'x', 'ready')])];
  const { dots, wires, campaigns, platforms } = layout(state([repo(1, 'a', own)]), null);

  assert.deepEqual(dots.map((d) => d.postId).toSorted(), [1, 2, 3, 4]);
  assert.equal(wires.filter((w) => w.postId !== undefined).length, 4);
  assert.equal(dots.find((d) => d.postId === 2).label, 'C1 Launch on HN, ready');

  for (const dot of dots) {
    const wire = wires.filter((w) => w.postId === dot.postId);
    assert.equal(wire.length, 1);
    const [x0, y0, x1, y1, x2, y2, x3, y3] = wire[0].d.match(/-?\d+(\.\d+)?/g).map(Number);
    const t = { drafting: 0.16, ready: 0.5, posted: 0.86 }[dot.status];
    const at = (a, b, c, d) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;
    assert.ok(Math.abs(dot.x - at(x0, x1, x2, x3)) < 0.01);
    assert.ok(Math.abs(dot.y - at(y0, y1, y2, y3)) < 0.01);

    const from = campaigns.find((c) => c.id === dot.campaignId);
    const to = platforms.find((p) => p.key === dot.platform);
    assert.equal(y0, from.y - from.height / 2);
    assert.equal(y3, to.y + to.height / 2);
  }
});

test('no repos gives an empty layout that still has the core and the platforms', () => {
  const result = layout(state([]), null);
  assert.ok(result.core.r > 0);
  assert.deepEqual(result.platforms.map((p) => p.text), ['Reddit', 'HN', 'X']);
  assert.deepEqual(
    [result.campaigns, result.repos, result.wires, result.dots, result.overflow],
    [[], [], [], [], []],
  );
  assert.equal(result.more, null);
});

test('names longer than 18 characters are cut with an ellipsis and keep the full name as the label', () => {
  const named = (name) => layout(state([repo(1, name)]), null).repos[0];
  assert.equal(named('abcdefghijklmnopqr').text, 'abcdefghijklmnopqr');
  const long = named('abcdefghijklmnopqrs');
  assert.equal(long.text, 'abcdefghijklmnopq…');
  assert.equal(long.label, 'abcdefghijklmnopqrs');
  assert.ok(named('🎒'.repeat(19)).text.isWellFormed());

  const [wide] = layout(state([repo(1, 'a', [campaign(1, 'C1', [], 'A campaign name far too long')])]), null).campaigns;
  assert.ok(wide.text.startsWith('C1 A') && wide.text.endsWith('…'));
  assert.equal(wide.label, 'C1 A campaign name far too long');
});
