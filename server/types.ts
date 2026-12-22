export type Platform = 'reddit' | 'hn' | 'x';
export type PostStatus = 'drafting' | 'ready' | 'posted';
export type CampaignStatus = 'pitched' | 'kept' | 'rejected';
export type CampaignKind = 'text' | 'launch';
export type JobKind = 'pitch' | 'draft';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed';
export type PitchStyle = 'general' | 'balanced' | 'creative';

export interface TinkerHumanizerConfig {
  model: string;
  baseUrl: string;
  apiKeyEnv: string;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
}

export interface Config {
  port: number;
  dataDir: string;
  claudeModel: string | null;
  cooldownHours: Record<Platform, number>;
  staleHours: number;
  humanizer: { command: string | null; url: string | null; tinker: TinkerHumanizerConfig | null };
}

export interface Repo {
  id: number; name: string; path: string; summary: string;
  remoteUrl: string | null; stars: number | null; media: string[]; createdAt: number;
}
export interface Pitch {
  name: string; gist: string; evidence: string; platforms: Platform[]; kind?: CampaignKind;
}
export interface Campaign {
  id: number; repoId: number; label: string | null; name: string; gist: string;
  evidence: string; kind: CampaignKind; platforms: Platform[]; status: CampaignStatus;
  rejectReason: string | null; createdAt: number;
}
export interface Reply { question: string; answer: string }
export interface Draft {
  title: string; body: string; subreddit: string | null; facts: string[]; replies: Reply[];
}
export interface Post {
  id: number; campaignId: number; platform: Platform; status: PostStatus;
  title: string; body: string; subreddit: string | null;
  agentTitle: string; agentBody: string; note: string | null;
  facts: string[]; replies: Reply[];
  url: string | null; externalId: string | null;
  openedAt: number | null; postedAt: number | null; createdAt: number;
}
export interface Stat {
  postId: number; takenAt: number; score: number | null; comments: number | null;
  views: number | null; source: 'extension' | 'api';
}
export interface Job {
  id: number; kind: JobKind; repoId: number; campaignId: number | null;
  pitchStyle: PitchStyle | null;
  status: JobStatus; error: string | null; createdAt: number; finishedAt: number | null;
}
export interface AgentSeen { name: string; lastSeen: number }
export type ActivityKind = 'status' | 'tool' | 'text' | 'error';
export interface ActivityEntry { at: number; kind: ActivityKind; text: string }
export interface JobActivity {
  jobId: number;
  doing: string;
  startedAt: number;
  finishedAt: number | null;
  status: 'running' | 'done' | 'failed';
  entries: ActivityEntry[];
}
