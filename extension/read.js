// Reads posts off a page. A classic script, so it only shares `jarvisRead`.
(() => {
  const MAX_TITLE = 500;
  const MAX_TEXT = 1000;
  // Copy of matchText in server/observe.ts. A test holds the two together.
  const LINK = /https?:\/\/\S+|(?<![\p{L}\p{N}.-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*/giu;
  const IDS = [
    ['reddit', /^https:\/\/(?:www\.|old\.)?reddit\.com\/.*?comments\/([a-z0-9]+)/i],
    ['x', /^https:\/\/x\.com\/[^/]+\/status\/(\d+)/],
    ['hn', /^https:\/\/news\.ycombinator\.com\/item\?id=(\d+)/],
  ];

  function matchText(platform, title, text) {
    const raw = platform === 'x' ? text.replace(LINK, ' ') : title;
    const plain = raw.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return platform === 'x' ? [...plain].slice(0, 60).join('').trimEnd() : plain;
  }

  function key(url) {
    for (const [platform, pattern] of IDS) {
      const id = pattern.exec(url)?.[1];
      if (id) return `${platform}:${id.toLowerCase()}`;
    }
    return null;
  }

  // Which of the items the app knows or is waiting for.
  function wanted(items, { known, pending }) {
    return items.filter((item) => {
      const id = key(item.url);
      if (id === null) return false;
      if (known.includes(id)) return true;
      const platform = id.split(':')[0];
      const text = matchText(platform, item.title, item.text);
      return pending.some((post) => post.platform === platform
        && (post.match === text || (platform === 'x' && post.match.length >= 12 && text.startsWith(post.match))));
    });
  }

  // The leading whole number, or null when the page shows none.
  function number(value) {
    const digits = /^\s*(\d[\d,]*)(?:\s|$)/.exec(value ?? '')?.[1];
    return digits === undefined ? null : Number(digits.replaceAll(',', ''));
  }

  const seen = (url, title, text, score, comments, views = null) => ({
    url, title: (title ?? '').slice(0, MAX_TITLE), text: text.slice(0, MAX_TEXT), score, comments, views,
  });

  function reddit(document, location) {
    const link = (path) => new URL(path, location.href).href;
    const posts = [...document.querySelectorAll('shreddit-post[permalink]')].map((post) => seen(
      link(post.getAttribute('permalink')), post.getAttribute('post-title'), '',
      number(post.getAttribute('score')), number(post.getAttribute('comment-count')),
    ));
    const old = [...document.querySelectorAll('.thing[data-permalink]:not(.comment)')].flatMap((thing) => {
      const title = thing.querySelector('a.title');
      if (!title) return [];
      return [seen(
        link(thing.getAttribute('data-permalink')), title.textContent, '',
        number(thing.getAttribute('data-score')), number(thing.getAttribute('data-comments-count')),
      )];
    });
    return [...posts, ...old];
  }

  function x(document, location) {
    return [...document.querySelectorAll('article[data-testid="tweet"]')].flatMap((article) => {
      // A quoted tweet sits inside a div that acts as a link. None of it belongs to this one.
      const own = (selector) => [...article.querySelectorAll(selector)].find((el) => !el.closest('div[role="link"]'));
      const anchor = own('a[href*="/status/"] time')?.closest('a');
      if (!anchor) return [];
      const label = own('[role="group"][aria-label]')?.getAttribute('aria-label') ?? '';
      const count = (word) => number(new RegExp(`(?<![\\d,.])(\\d[\\d,]*) ${word}`, 'i').exec(label)?.[1]);
      return [seen(
        new URL(anchor.getAttribute('href'), location.href).href, '',
        own('[data-testid="tweetText"]')?.textContent ?? '',
        count('likes?'), count('repl(?:y|ies)'), count('views?'),
      )];
    });
  }

  function hn(document) {
    return [...document.querySelectorAll('tr.athing[id]')].flatMap((row) => {
      const title = row.querySelector('.titleline > a');
      if (!title) return [];
      const below = row.nextElementSibling;
      const talk = [...(below?.querySelectorAll('a[href^="item?id="]') ?? [])]
        .map((a) => a.textContent)
        .find((text) => /comment|discuss/.test(text));
      return [seen(
        `https://news.ycombinator.com/item?id=${row.id}`, title.textContent, '',
        number(below?.querySelector('.score')?.textContent),
        talk === 'discuss' ? 0 : number(talk),
      )];
    });
  }

  const READERS = {
    'www.reddit.com': reddit, 'old.reddit.com': reddit, 'x.com': x, 'news.ycombinator.com': hn,
  };

  const page = (document, location) => READERS[location.hostname]?.(document, location) ?? [];

  globalThis.jarvisRead = { page, matchText, key, wanted };
})();
