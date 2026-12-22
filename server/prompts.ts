import type { Campaign, PitchStyle, Repo } from './types.ts';

const PITCH_GUIDANCE: Record<PitchStyle, string> = {
  general: `Each pitch is a traditional, straightforward launch or promotional post—such as "I built X, a tool that does Y", launch announcements, "why I built this", feature highlights, use cases, comparisons to alternatives, Show HN / launch posts, or simple demos. Put the file, README section, commit or number it is grounded in into "evidence".

Do not pitch anything the owner has rejected before. Do not invent facts. Choose only the platforms where that post fits.`,
  balanced: `Include a mix of pitches: about half traditional launch or promotional posts ("I built X, a tool that does Y", launch announcements, feature highlights, use cases, comparisons, Show HN) and about half sharper, specific engineering angles (a tricky bug, a real number, a limit that shaped the design, a failed approach, or a known flaw). Put the file, README section, commit or number it comes from in "evidence".

Do not pitch anything the owner has rejected before. Do not invent facts. Choose only the platforms where that post fits.`,
  creative: `Each pitch is one specific thing a developer would stop scrolling for: a bug that took days, a number you can point to, a limit that forced an odd design, an approach that failed, a flaw the tool still has. Put the file, commit or number it comes from in "evidence". If the pitch would still make sense with another project's name in it, drop it.

Do not pitch launch announcements, feature lists, comparisons, "why I built this" or anything the owner has rejected before. Do not invent facts. Choose only the platforms where that story fits.`,
};

export function pitchPrompt(repo: Repo, style: PitchStyle = 'general'): string {
  return `You are finding things worth posting about in the repo "${repo.name}". You are in its folder and can only read files.

1. Call get_repo with repo "${repo.name}". Read "taste" closely. It shows what the owner rejected and why, and which posts did well.
2. Read the README, then the code and docs behind the most unusual parts.
3. Call pitch_campaigns once with 12 pitches and a one-sentence summary that says what the tool does for its user.

${PITCH_GUIDANCE[style]}
`;
}

export function draftPrompt(repo: Repo, campaign: Campaign): string {
  const link = repo.remoteUrl ? ` Include the link ${repo.remoteUrl} once.` : '';
  return `You are drafting posts for campaign ${campaign.label} "${campaign.name}" of the repo "${repo.name}". You are in its folder and can only read files.

The idea: ${campaign.gist}
It is based on: ${campaign.evidence}

1. Call get_work with repo "${repo.name}". Draft only the posts for campaign ${campaign.label}.
2. Read the evidence and the code around it. Every claim must be true in this repo. Do not say the owner did, tried or felt anything the repo does not show.
3. Call submit_draft for each post. If it comes back with problems, fix them and send it again.

Write like a developer telling another developer what happened. Start with the fact, not with yourself. Short sentences, plain words, no hype, no emoji. Say what does not work yet if it matters.

Reddit: a plain title, a body under 250 words, and one subreddit where this is on topic.${link}
X: under 280 characters, no hashtags.${link}
HN: facts only. HN bans generated text, so send at least three facts the owner can write from, with no title and no body.

For every post, add up to three replies: the hardest question a reader would ask, and the true answer from the code.
`;
}
