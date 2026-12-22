# J.A.R.V.I.S. browser extension

It notices when a post you opened from the app goes live, and keeps its numbers current. It never posts, clicks or changes a page.

## Load it

1. Open `chrome://extensions` (or `edge://extensions`)
2. Turn on developer mode
3. Choose "Load unpacked"
4. Pick this `extension` folder
5. Start the app and reload any open Reddit, X or HN tabs

## What it reads

Only pages on `www.reddit.com`, `old.reddit.com`, `x.com` and `news.ycombinator.com`: each post's link, title, text (X only) and its points or likes, comment or reply count and views. X counts are read in English only.

## What it sends

Only to the app on this computer, at `http://127.0.0.1:4747`, and only for posts the app already tracks or is waiting for (opened in the last 24 hours). Nothing else leaves the page, and nothing goes to any other server.

## Changing the port

If the app runs on another port, change it in both `manifest.json` and `background.js`, then reload the extension.
