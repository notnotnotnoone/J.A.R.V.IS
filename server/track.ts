import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readRepo, type RepoDetails } from './repos.ts';
import type { Store } from './store.ts';
import type { Repo } from './types.ts';

function pitchLaunch(store: Store, repo: Repo, { launchVideo }: RepoDetails): void {
  if (launchVideo === null || store.listCampaigns(repo.id).some((c) => c.kind === 'launch')) return;
  store.addPitches(repo.id, [{
    name: 'Launch', gist: repo.summary || 'Launch video', evidence: launchVideo,
    platforms: ['reddit', 'hn', 'x'], kind: 'launch',
  }]);
}

export function trackRepo(store: Store, path: string): Repo {
  const found = readRepo(path);
  const repo = store.addRepo(found);
  pitchLaunch(store, repo, found);
  return repo;
}

// Picks up a video, media or a remote that came after the repo was added.
export function refreshRepo(store: Store, repo: Repo): void {
  if (!existsSync(join(repo.path, '.git'))) return;
  const found = readRepo(repo.path);
  store.updateRepo(repo.id, {
    // Nothing found can also mean that git failed, so what is known stays.
    media: found.media.length ? found.media : repo.media,
    remoteUrl: found.remoteUrl ?? repo.remoteUrl,
  });
  pitchLaunch(store, repo, found);
}
