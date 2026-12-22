import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { resolveTinkerApiKey } from './config.ts';
import { takeDraft } from './drafts.ts';
import { makeHumanizer } from './humanize.ts';
import { compareToAverage, PLATFORM_NAMES } from './platforms.ts';
import { recentCommits } from './repos.ts';
import type { Store } from './store.ts';
import type { Config, Platform, Repo } from './types.ts';

const TASTE_LIMIT = 20;
// Many clients exit without closing their session, so the ones unused for longest are dropped.
const SESSION_LIMIT = 50;

const RULES: Record<Platform, string> = {
  reddit: `${PLATFORM_NAMES.reddit}: a plain title, a body under 250 words, and one subreddit where this is on topic.`,
  hn: `${PLATFORM_NAMES.hn}: facts only. HN bans generated text, so send at least three facts the owner can write from, with no title and no body.`,
  x: `${PLATFORM_NAMES.x}: under 280 characters, no hashtags.`,
};

const Pitches = z.array(z.object({
  name: z.string().trim().min(1).max(24, 'Keep the name to 24 characters'),
  gist: z.string().trim().min(1).max(120, 'Keep the gist to 120 characters'),
  evidence: z.string().trim().min(1),
  platforms: z.array(z.enum(['reddit', 'hn', 'x'])).min(1).max(3),
})).min(1, 'Send 1 to 12 pitches').max(12, 'Send 1 to 12 pitches');

class Refusal extends Error {
  problems: string[];
  constructor(...problems: string[]) {
    super(problems.join('. '));
    this.problems = problems;
  }
}

const text = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

function findRepo(store: Store, name: string): Repo {
  const repo = store.findRepo(name);
  if (repo) return repo;
  const known = store.listRepos().map((r) => r.name).join(', ');
  throw new Refusal(`There is no repo named "${name}". ${known ? `Known repos: ${known}` : 'No repos are added yet'}`);
}

// What the owner turned down, kept, and what did well, newest first.
function taste(store: Store) {
  const campaigns = store.listRepos()
    .flatMap((repo) => store.listCampaigns(repo.id))
    .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  const names = new Map(campaigns.map((c) => [c.id, c.name]));
  const posts = store.listPosts();
  const results: { campaign: string; platform: Platform; vsAverage: number }[] = [];
  for (const post of posts.filter((p) => p.status === 'posted').sort((a, b) => b.postedAt! - a.postedAt! || b.id - a.id)) {
    if (results.length === TASTE_LIMIT) break;
    const vsAverage = compareToAverage(post, posts, (id) => store.latestStat(id));
    if (vsAverage !== null) results.push({ campaign: names.get(post.campaignId)!, platform: post.platform, vsAverage });
  }
  return {
    rejected: campaigns.filter((c) => c.status === 'rejected').slice(0, TASTE_LIMIT)
      .map((c) => ({ name: c.name, gist: c.gist, reason: c.rejectReason })),
    kept: campaigns.filter((c) => c.status === 'kept').slice(0, TASTE_LIMIT)
      .map((c) => ({ name: c.name, gist: c.gist })),
    results,
  };
}

function work(store: Store, only: Repo | null) {
  return store.listPosts()
    .filter((post) => post.status === 'drafting' && !post.agentBody && post.facts.length === 0)
    .flatMap((post) => {
      const campaign = store.getCampaign(post.campaignId)!;
      if (only && campaign.repoId !== only.id) return [];
      const repo = store.getRepo(campaign.repoId)!;
      return [{
        postId: post.id, platform: post.platform, repo: repo.name, path: repo.path,
        label: campaign.label, campaign: campaign.name, gist: campaign.gist, evidence: campaign.evidence, rules: RULES[post.platform],
      }];
    });
}

export function createMcpHandler(
  deps: { store: Store; config: Config },
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { store, config } = deps;
  const getHumanize = () => makeHumanizer(
    config.humanizer,
    undefined,
    () => resolveTinkerApiKey(config.dataDir, config.humanizer.tinker?.apiKeyEnv ?? 'TINKER_API_KEY'),
  );
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  function createServer(): McpServer {
    const server = new McpServer({ name: 'jarvis', version: '1.0.0' });

    const seen = () => {
      const name = server.server.getClientVersion()?.name;
      if (name) store.touchAgent(name === 'claude-code' ? 'Claude' : name);
    };
    server.server.oninitialized = seen;

    // A failed call must reach the agent as a sentence, never as a stack trace.
    const answer = async (make: () => unknown): Promise<CallToolResult> => {
      try {
        seen();
        return text(await make());
      } catch (error) {
        if (error instanceof Refusal) return { ...text({ problems: error.problems }), isError: true };
        console.error(error);
        return { ...text({ problems: [`The app could not do that: ${(error as Error).message}`] }), isError: true };
      }
    };

    server.registerTool('list_repos', {
      description: 'List the repos in the app, with how many pitches are waiting and how many were kept.',
    }, () => answer(() => store.listRepos().map((repo) => {
      const campaigns = store.listCampaigns(repo.id);
      return {
        name: repo.name,
        summary: repo.summary,
        pitches: campaigns.filter((c) => c.status === 'pitched').length,
        kept: campaigns.filter((c) => c.status === 'kept').length,
      };
    })));

    server.registerTool('get_repo', {
      description: 'Get one repo: summary, recent commits, media, existing campaigns, and what the owner rejected, kept and saw do well.',
      inputSchema: { repo: z.string() },
    }, ({ repo: name }) => answer(() => {
      const repo = findRepo(store, name);
      return {
        name: repo.name,
        summary: repo.summary,
        path: repo.path,
        remote: repo.remoteUrl,
        commits: recentCommits(repo.path),
        media: repo.media,
        campaigns: store.listCampaigns(repo.id).map((c) => ({ name: c.name, gist: c.gist, status: c.status })),
        taste: taste(store),
      };
    }));

    server.registerTool('pitch_campaigns', {
      description: 'Add campaign pitches to a repo and replace its summary. A name the repo already has is skipped.',
      inputSchema: { repo: z.string(), summary: z.string().trim().min(1), pitches: Pitches },
    }, ({ repo: name, summary, pitches }) => answer(() => {
      const repo = findRepo(store, name);
      const added = store.addPitches(repo.id, pitches).map((c) => c.name);
      store.updateRepo(repo.id, { summary });
      const unclaimed = [...added];
      const skipped = pitches.map((p) => p.name).filter((wanted) => {
        const index = unclaimed.indexOf(wanted);
        if (index === -1) return true;
        unclaimed.splice(index, 1);
        return false;
      });
      return { added, skipped };
    }));

    server.registerTool('get_work', {
      description: 'List the posts waiting for a draft, with the rules for each platform. HN posts take facts only.',
      inputSchema: { repo: z.string().optional() },
    }, ({ repo: name }) => answer(() => work(store, name === undefined ? null : findRepo(store, name))));

    server.registerTool('submit_draft', {
      description: 'Send the draft for one post, or get back what to fix. HN takes facts and replies only, with no title or body.',
      inputSchema: {
        postId: z.int(),
        title: z.string().optional(),
        body: z.string().optional(),
        subreddit: z.string().optional(),
        facts: z.array(z.string()).optional(),
        replies: z.array(z.object({ question: z.string(), answer: z.string() })).optional(),
      },
    }, ({ postId, title = '', body = '', subreddit = null, facts = [], replies = [] }) => answer(async () => {
      const result = await takeDraft({ store, humanize: getHumanize() }, postId, { title, body, subreddit, facts, replies });
      if (!result.ok) throw new Refusal(...result.problems);
      return { ok: true };
    }));

    return server;
  }

  async function openSession(): Promise<StreamableHTTPServerTransport> {
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => {
        sessions.set(id, transport);
        const [oldest] = sessions.values();
        if (sessions.size > SESSION_LIMIT) oldest.close().catch(console.error);
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await createServer().connect(transport);
    return transport;
  }

  return async (req, res) => {
    const id = req.headers['mcp-session-id'];
    if (id === undefined) return (await openSession()).handleRequest(req, res);
    const transport = sessions.get(String(id));
    if (transport) {
      // Last in the map means used last.
      sessions.delete(String(id));
      sessions.set(String(id), transport);
      return transport.handleRequest(req, res);
    }
    // Clients start a new session when they are told theirs is gone, for example after a restart.
    req.resume();
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }));
  };
}
