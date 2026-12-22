# Views

A view draws the app. The server owns all data and rules. The page hands a view a snapshot of the state and a list of actions, and the view draws them.

## Files a view needs

A view is a folder under `views/` named after the view, for example `views/example/`.

- `index.js` is required. The server lists a view only when `views/<name>/index.js` exists, and the page imports it. It must export `mount`.
- `theme.css` is loaded by the page from `/views/<name>/theme.css`. Add one, or the view has no styles.
- Other files can sit in the same folder and be imported by relative path.

Views are plain browser ES modules with no build step. The page maps `preact`, `preact/hooks` and `htm` to local copies, so a view can import them by name. `/web/client.js` also exports `xLength(text)`, which counts X characters with every link as 23.

## The mount contract

The page calls `mount(root, client)` once, after the first state arrives.

- `root` is the page element to draw into.
- `client.state` is the latest state snapshot. It is not null when `mount` runs.
- `client.connected` is false while the app cannot be reached.
- `client.subscribe(fn)` calls `fn` when the state or `connected` changes, and returns a function that unsubscribes. Read `client.state` and `client.connected` inside `fn`.
- `client.actions` holds the actions below.

`mount` may return a cleanup function. The page ignores the return value today, and switching views loads a new page.

## State

`Platform` is `reddit`, `hn` or `x`. Times are integer milliseconds since the epoch.

| Field | Type | What it is |
| --- | --- | --- |
| `agents` | `AgentView[]` | Claude first, then other agents seen over MCP. |
| `agents[].name` | `string` | `Claude`, or the client name an agent reported. |
| `agents[].status` | `'working' \| 'idle' \| 'seen'` | Claude is working while a job runs and idle otherwise. Other agents are `seen`. |
| `agents[].doing` | `string \| null` | What Claude is doing now, like `pitching <repo>` or `drafting <repo> <label>`. Else null. |
| `agents[].lastSeen` | `number \| null` | Last MCP contact, or null. |
| `repos` | `RepoView[]` | Tracked repos. |
| `repos[].id` | `number` | Repo id. |
| `repos[].name` | `string` | Repo name. |
| `repos[].path` | `string` | Absolute path of the repo folder. |
| `repos[].summary` | `string` | What the repo does, from the latest pitch or the README. |
| `repos[].remoteUrl` | `string \| null` | Origin remote as an `https://` URL, or null. |
| `repos[].stars` | `number \| null` | GitHub stars from the last poll, or null. |
| `repos[].media` | `string[]` | Paths of image and video files in the repo. |
| `repos[].campaigns` | `CampaignView[]` | Kept campaigns. |
| `repos[].pitches` | `PitchView[]` | Pitches waiting for keep or reject. |
| `repos[].job` | `JobView \| null` | Most urgent job for the repo: running, then queued, then failed. |
| `repos[].campaigns[].id` | `number` | Campaign id. |
| `repos[].campaigns[].label` | `string` | `C1`, `C2` and so on, by keep order in the repo. |
| `repos[].campaigns[].name` | `string` | Campaign name. |
| `repos[].campaigns[].gist` | `string` | Short idea. |
| `repos[].campaigns[].evidence` | `string` | File, commit or number behind the campaign. |
| `repos[].campaigns[].kind` | `'text' \| 'launch'` | `launch` for a pitch made from a `brag-output/` video. |
| `repos[].campaigns[].posts` | `PostView[]` | One post per platform the campaign was pitched for. |
| `repos[].campaigns[].job` | `JobView \| null` | Most urgent job for the campaign. |
| `repos[].pitches[].id` | `number` | Pitch id. Use it for `keep` and `reject`. |
| `repos[].pitches[].name` | `string` | Pitch name. |
| `repos[].pitches[].gist` | `string` | Short idea. |
| `repos[].pitches[].evidence` | `string` | File, commit or number behind the pitch. |
| `repos[].pitches[].kind` | `'text' \| 'launch'` | Kind. |
| `repos[].pitches[].platforms` | `Platform[]` | Platforms the pitch is for. |
| `repos[].campaigns[].posts[].id` | `number` | Post id. |
| `repos[].campaigns[].posts[].campaignId` | `number` | Campaign id. |
| `repos[].campaigns[].posts[].platform` | `Platform` | Platform. |
| `repos[].campaigns[].posts[].status` | `'drafting' \| 'ready' \| 'posted'` | Post status. |
| `repos[].campaigns[].posts[].title` | `string` | Current title. Empty for X, and empty for HN until you type one. |
| `repos[].campaigns[].posts[].body` | `string` | Current body. For HN this is your first comment. |
| `repos[].campaigns[].posts[].subreddit` | `string \| null` | Subreddit for Reddit, else null. |
| `repos[].campaigns[].posts[].agentTitle` | `string` | Title Claude sent. |
| `repos[].campaigns[].posts[].agentBody` | `string` | Body Claude sent before the humanizer ran. Empty for HN. |
| `repos[].campaigns[].posts[].note` | `string \| null` | Note shown under the post, such as a humanizer failure. |
| `repos[].campaigns[].posts[].facts` | `string[]` | HN facts to write from. Empty on other platforms. |
| `repos[].campaigns[].posts[].replies` | `{ question: string; answer: string }[]` | Likely replies and true answers. |
| `repos[].campaigns[].posts[].url` | `string \| null` | Live post link once posted. |
| `repos[].campaigns[].posts[].externalId` | `string \| null` | Platform id parsed from the link. |
| `repos[].campaigns[].posts[].openedAt` | `number \| null` | When copy and open was last clicked. |
| `repos[].campaigns[].posts[].postedAt` | `number \| null` | When the live link was saved. |
| `repos[].campaigns[].posts[].createdAt` | `number` | When the post was created. |
| `repos[].campaigns[].posts[].score` | `number \| null` | Latest points on HN, upvotes on Reddit, likes on X. |
| `repos[].campaigns[].posts[].comments` | `number \| null` | Latest comment or reply count. |
| `repos[].campaigns[].posts[].views` | `number \| null` | Latest views. X only. |
| `repos[].campaigns[].posts[].vsAverage` | `number \| null` | Latest metric (views on X, points or votes elsewhere) as a multiple of your average on that platform, rounded to one decimal. Null without enough data. |
| `repos[].campaigns[].posts[].cooldownUntil` | `number \| null` | End of the cooldown on this platform, or this subreddit on Reddit. Null for posted posts and when no cooldown applies. |
| `repos[].job.kind` | `'pitch' \| 'draft'` | Job kind. Campaign jobs have the same fields. |
| `repos[].job.status` | `'queued' \| 'running' \| 'failed'` | Job status. Finished jobs are left out. |
| `repos[].job.error` | `string \| null` | Why the job failed, else null. |
| `repos[].job.campaignId` | `number \| null` | Campaign for a draft job, else null. |
| `platforms` | `PlatformView[]` | Reddit, HN and X, in that order. |
| `platforms[].key` | `Platform` | Platform key. |
| `platforms[].name` | `string` | `Reddit`, `HN` or `X`. |
| `platforms[].staleSince` | `number \| null` | Time of the oldest Reddit or X stats data when stats are stale, else null. Always null for HN. |
| `platforms[].statsUrl` | `string` | Page to open to refresh stats. |
| `platforms[].posts` | `number` | Number of posted posts on the platform. |
| `today` | `TodayItem[]` | What needs you: ready posts off cooldown, repos with pitches, stale platforms, then failed jobs. |
| `today[].id` | `string` | Stable key. |
| `today[].kind` | `'post' \| 'pitches' \| 'stale' \| 'failed'` | Kind of item. |
| `today[].text` | `string` | Line to show. |
| `today[].meta` | `string` | Short tag: `ready`, `failed`, pitch count or age. |
| `today[].target` | `{ type: 'post' \| 'repo' \| 'platform'; id: number \| Platform }` | What the item points at. |
| `views` | `string[]` | Installed view names, sorted. |
| `humanizer` | `boolean` | True when `humanizer.command` or `humanizer.url` is set. |
| `now` | `number` | Server time when the state was built. |

## Actions

Each action returns a Promise. A failed action rejects with an Error whose `message` is ready to show.

| Action | Arguments | What it does |
| --- | --- | --- |
| `scan(dir)` | `dir: string` | Lists git repos in a folder, up to 3 levels deep, as `{ name, path, summary, hasReadme, added }`. |
| `addRepos(paths)` | `paths: string[]` | Adds git repos by absolute folder path and returns the added repos. A repo with a `brag-output/` `.mp4` also gets a Launch pitch. |
| `removeRepo(id)` | `id: number` | Removes the repo, its campaigns and its posts from the app. The folder stays on disk. |
| `pitch(repoId)` | `repoId: number` | Queues a Claude pitch job for the repo. |
| `reveal(repoId, file)` | `repoId: number, file: string` | Opens the file manager at a media file from `repo.media`. |
| `keep(campaignId)` | `campaignId: number` | Keeps a pitch. It gets the next label and one post per platform, and drafting starts. |
| `reject(campaignId, reason)` | `campaignId: number, reason: string` | Rejects a pitch with an optional reason. Pass `''` for none. |
| `draft(campaignId)` | `campaignId: number` | Queues a draft job for a kept campaign. |
| `editPost(postId, patch)` | `postId: number, patch: { title?, body?, subreddit? }` | Saves the given fields on a post that is not posted. Returns the updated post. |
| `openPost(postId)` | `postId: number` | For a ready post, marks it opened and returns `{ url, clipboard }`. It opens a new tab, copies `clipboard` into it and goes to `url`. Needs pop-ups allowed. For HN the title must be set first. |
| `markPosted(postId, url)` | `postId: number, url: string` | Saves the live link and marks the post posted. The link must match the post's platform. |

## Example view

Save this as `views/example/index.js` and add a `views/example/theme.css` file.

```js
import { h, render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';

const html = htm.bind(h);

function Today({ client }) {
  const [state, setState] = useState(client.state);
  const [connected, setConnected] = useState(client.connected);
  useEffect(() => client.subscribe(() => {
    setState(client.state);
    setConnected(client.connected);
  }), []);
  return html`
    <main>
      <h1>Today</h1>
      ${!connected && html`<p>The app is not running</p>`}
      <ul>
        ${state.today.map((item) => html`<li key=${item.id}>${item.text} (${item.meta})</li>`)}
      </ul>
    </main>`;
}

export function mount(root, client) {
  render(html`<${Today} client=${client} />`, root);
  return () => render(null, root);
}
```

## Switch views

Open `http://localhost:4747/?view=<name>` to pick a view. The port is whatever `port` is set to.

With no `?view`, the page uses `localStorage.view` if it is installed, then `plain` if it is installed, then the first installed view by name. An unknown view name falls back the same way. If no view is installed, the page says so.

The plain view shows a switcher at the top when more than one view is installed. It stores the choice in `localStorage.view` and loads `?view=<name>`. Another view can do the same: set `localStorage.view` and navigate to `?view=<name>`.

The server reads the `views` folder for each state snapshot, so reload the page after adding or removing a view folder.
