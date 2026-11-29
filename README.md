# Latest — Arjun Kanungo

A live feed of everything the internet is saying about Arjun, refreshed every hour, shown as a "swim through the internet" page you embed on the Latest page of the website.

- `crawler/crawl.mjs` searches Bing News, Google News (English + Hindi, plus a once-a-month sweep of every year back to 2014), all of YouTube (Arjun's channel plus reactions, covers and label uploads) and Reddit. It filters out other Arjuns and holds back anything that looks negative. Every outlet that carries a story gets its own card, marked "carried by N sites", so you can see how far a story travelled.
- `.github/workflows/crawl.yml` runs the crawler every hour on GitHub (free) and saves the results.
- `docs/index.html` is the feed page. `docs/feed.json` is the live data it reads.

## One-time setup (about 10 minutes)

1. **Create the repo.** On GitHub, make a new **public** repository called `latest-feed` (public is needed for free GitHub Pages).
2. **Upload the files.** On the new repo page, click *uploading an existing file* and drag in everything from this folder.
   - The `.github` folder is hidden on a Mac. In Finder press **Cmd + Shift + .** to show it before dragging. If it still doesn't upload, use *Add file → Create new file*, name it `.github/workflows/crawl.yml` and paste in the contents of that file.
3. **Turn on the page.** *Settings → Pages → Build and deployment → Source: Deploy from a branch*, branch **main**, folder **/docs**, Save.
4. **Run it once.** *Actions* tab → *Crawl latest news* → *Run workflow*. After that it runs by itself every hour.
   - If the run fails at "Save feed" with a permission error: *Settings → Actions → General → Workflow permissions → Read and write*, Save, and run again.
5. **Embed it.** After a minute or two the feed is live at `https://YOUR-GITHUB-NAME.github.io/latest-feed/`. Paste this on the Latest page:

```html
<iframe src="https://YOUR-GITHUB-NAME.github.io/latest-feed/"
        title="Latest — Arjun Kanungo"
        style="width:100%;height:100vh;border:0;display:block"
        loading="lazy"></iframe>
```

## Switch on YouTube-wide search (free, 5 minutes)

Without this, the Video tab only shows Arjun's own uploads.

1. Go to console.cloud.google.com and sign in. Create a project (any name, e.g. `latest-feed`).
2. Search for **YouTube Data API v3** in the top bar, open it and click **Enable**.
3. Go to **APIs & Services → Credentials → Create credentials → API key**. Copy the key.
4. In the GitHub repo: **Settings → Secrets and variables → Actions → New repository secret**. Name: `YT_API_KEY`, value: the key. Save.

The feed uses well under the free daily allowance (about 4,000 of 10,000 units a day).

## Day-to-day controls (all in `data/config.json`, editable on GitHub)

| Want to… | Do this |
|---|---|
| Hide one story forever | Add its link to `blockedUrls` |
| Never show a site | Add its domain to `blockedDomains` |
| Publish something that was held back | Find it in `data/held.json`, copy its `url` into `approvedUrls` |
| Only let known outlets go live automatically | Change `mode` to `"trusted-only"` and maintain `trustedDomains` |
| Search YouTube for covers of more songs | Add the song title to `songs` |
| Add an Instagram / TikTok post by hand | Add it to `data/manual.json` (see the example there) |

Saving `config.json` or `manual.json` triggers a fresh crawl straight away.

**What gets held back by default:** headlines containing words like *arrest, court, controversy, trolled, hospital, divorce* (full list in `holdKeywords`). Everything else goes live.

## Notes
- Cards show the headline, source and a link out. Articles are never copied, so the outlets get the traffic.
- Instagram isn't connected yet. When it is, the top posts for #ArjunKanungo will drift through the main feed.
- To run locally: `node crawler/crawl.mjs` (Node 20+).

### Manual item example
```json
{ "items": [
  { "type": "social", "title": "Island Vision rehearsals, day 3", "url": "https://www.instagram.com/p/XXXX/",
    "source": "Instagram · @arjunkanungo", "date": "2026-11-25", "image": "" }
] }
```
