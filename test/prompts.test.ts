import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftPrompt, pitchPrompt } from '../server/prompts.ts';
import type { Campaign, Repo } from '../server/types.ts';

const repo: Repo = {
  id: 1, name: 'clamshell', path: '/code/clamshell', summary: 'Shut the lid',
  remoteUrl: null, stars: null, media: [], createdAt: 0,
};

const campaign: Campaign = {
  id: 1, repoId: 1, label: 'C3', name: 'Lid sensor', gist: 'The sensor lies for two seconds',
  evidence: 'src/lid.c', kind: 'text', platforms: ['reddit'], status: 'kept', rejectReason: null, createdAt: 0,
};

test('the pitch prompt names the repo, reads it first and pitches once', () => {
  const prompt = pitchPrompt(repo);
  assert.match(prompt, /things worth posting about in the repo "clamshell"/);
  assert.match(prompt, /1\. Call get_repo with repo "clamshell"/);
  assert.match(prompt, /3\. Call pitch_campaigns once with 12 pitches/);
  assert.match(prompt, /traditional, straightforward launch or promotional post/);
  assert.doesNotMatch(prompt, /[{}]/);
});

test('the pitch prompt supports general, balanced and creative styles', () => {
  assert.match(pitchPrompt(repo, 'general'), /traditional, straightforward launch/);
  assert.match(pitchPrompt(repo, 'balanced'), /Include a mix of pitches/);
  assert.match(pitchPrompt(repo, 'creative'), /bug that took days/);
});

test('the draft prompt names the campaign and asks only for its posts', () => {
  const prompt = draftPrompt(repo, campaign);
  assert.match(prompt, /for campaign C3 "Lid sensor" of the repo "clamshell"/);
  assert.match(prompt, /The idea: The sensor lies for two seconds\nIt is based on: src\/lid\.c/);
  assert.match(prompt, /Call get_work with repo "clamshell"\. Draft only the posts for campaign C3\./);
  assert.match(prompt, /Call submit_draft for each post\. If it comes back with problems, fix them and send it again\./);
  assert.doesNotMatch(prompt, /[{}]/);
});

test('Reddit and X drafts link to the repo when it has an address', () => {
  const prompt = draftPrompt({ ...repo, remoteUrl: 'https://github.com/me/clamshell' }, campaign);
  const lines = prompt.split('\n').filter((line) => line.includes('Include the link https://github.com/me/clamshell once.'));
  assert.deepEqual(lines.map((line) => line.split(':')[0]), ['Reddit', 'X']);
  assert.doesNotMatch(draftPrompt(repo, campaign), /Include the link|null/);
});
