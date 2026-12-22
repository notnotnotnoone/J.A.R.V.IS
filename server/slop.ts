import type { Platform } from './types.ts';

const BANNED = [
  'seamless', 'seamlessly', 'blazing', 'blazingly', 'game changer', 'game-changer',
  'game-changing', 'revolutionize', 'revolutionary', 'supercharge', 'unleash', 'unlock',
  'elevate', 'empower', 'leverage', 'robust', 'cutting-edge', 'state-of-the-art',
  'next-level', 'effortless', 'effortlessly', 'delve', 'dive into', 'deep dive',
  'harness the power', 'take it to the next level', '10x', 'powerful', 'comprehensive',
  'streamline', 'the best part', "here's the thing", 'let that sink in', "in today's world",
] as const;

const STOCK_OPENER = /^[*_#>\s]*(?:(?:i'm|we're|i am|we are)\s+(?:so\s+)?)?(?:excited to announce|i built this because i was frustrated|ever wondered)\b/;

// "not just X, it is Y" and "not just X but also Y", within one sentence.
const NOT_JUST = /(?:\bnot|n't)\s+just\s(?:(?![.!?](?:\s|$)|\n\s*\n)[\s\S]){1,120}?(?:[,;–—]\s*(?:it|that|they|this)(?:'s|'re|\s+is|\s+are)\b|\bbut\s+also\b)/;

// Pictographs that are plain text unless a variation selector turns them into emoji.
const EMOJI = /(?![©®™‼⁉↔-↪])\p{Extended_Pictographic}|[©®™‼⁉↔-↪]️|\p{Regional_Indicator}/u;

const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>]+/gi;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalize(text: string): string {
  return text.replace(/[\u2018\u2019]/g, "'");
}

/** Punctuation that ends the sentence rather than the link. */
function trailingPunctuation(url: string): string {
  return /[.,;:!?)\]}*_'"]*$/.exec(url)![0];
}

function stripCodeAndLinks(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(URL_PATTERN, (url) => ` ${trailingPunctuation(url)}`);
}

function phrasePattern(phrase: string): RegExp {
  const words = phrase.split(/\s+/).map(escapeRegExp).join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${words}(?![\\p{L}\\p{N}_])`, 'gu');
}

// web/client.js has its own copy, and a test holds the two together.
export function countXChars(body: string): number {
  const shortened = body.replace(/\r\n/g, '\n')
    .replace(URL_PATTERN, (url) => 'x'.repeat(23) + trailingPunctuation(url));
  return shortened.length;
}

export function checkSlop(input: { platform: Platform; title: string; body: string }): string[] {
  const problems: string[] = [];
  const clean = stripCodeAndLinks(normalize(`${input.title}\n${input.body}`));
  const lower = clean.toLowerCase();

  const claimed: Array<[number, number]> = [];
  for (const phrase of BANNED) {
    const matches: Array<[number, number]> = [];
    for (const match of lower.matchAll(phrasePattern(phrase))) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (!claimed.some(([from, to]) => start < to && end > from)) matches.push([start, end]);
    }
    if (matches.length > 0) {
      problems.push(`Remove "${phrase}"`);
      claimed.push(...matches);
    }
  }

  if (EMOJI.test(clean)) problems.push('Remove the emoji');
  if (/!(?!important\b)(?!=)/i.test(clean)) problems.push('Remove the exclamation marks');
  if (/(?<![\p{L}\p{N}_/&)#])#(?!include\b|define\b)[\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*/u.test(clean)) problems.push('Remove the hashtags');
  if ((clean.match(/—/g)?.length ?? 0) > 1) problems.push('Use at most one em dash');
  if (NOT_JUST.test(lower)) problems.push('Rewrite the "not just X, it is Y" sentence');

  const bodyStart = stripCodeAndLinks(normalize(input.body)).trimStart().toLowerCase();
  if (STOCK_OPENER.test(bodyStart)) {
    problems.push('Open with a fact instead of a stock opener');
  }

  if (input.platform === 'x') {
    const chars = countXChars(input.body);
    if (chars > 280) problems.push(`Cut it to 280 characters, it is ${chars}`);
  }
  if (input.platform === 'reddit') {
    const words = input.body.match(/\S+/g)?.length ?? 0;
    if (words > 250) problems.push(`Cut it to 250 words, it is ${words}`);
  }

  return problems;
}
