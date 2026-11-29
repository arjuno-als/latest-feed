// Latest-feed crawler for Arjun Kanungo.
// Runs hourly on GitHub Actions. No dependencies: Node 20+ only.
// Reads data/config.json + data/manual.json, writes docs/feed.json (public)
// and data/held.json (items waiting for approval, not public).

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const P = (...p) => join(ROOT, ...p);
const UA = 'Mozilla/5.0 (compatible; ArjunKanungoLatestFeed/1.0; +https://www.arjunkanungo.world)';
const FIXTURES = process.env.FIXTURE_DIR || ''; // offline testing
const NOW = process.env.FAKE_NOW ? new Date(process.env.FAKE_NOW) : new Date();
const log = (...a) => console.log('[crawl]', ...a);

// ---------- helpers ----------
async function readJSON(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; }
}
async function writeJSON(path, obj) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(obj, null, 2) + '\n');
}
async function fetchText(url, { timeout = 15000, key } = {}) {
  if (FIXTURES) {
    const name = key || new URL(url).hostname;
    try { return await readFile(join(FIXTURES, name), 'utf8'); } catch { throw new Error('no fixture ' + name); }
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'user-agent': UA, 'accept-language': 'en-IN,en;q=0.9,hi;q=0.8' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally { clearTimeout(t); }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decode(s = '') {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z#0-9]+);/gi, (m, e) => ENT[e.toLowerCase()] ?? m);
}
const stripTags = (s = '') => decode(decode(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
}
function attr(block, name, a) {
  const m = block.match(new RegExp(`<${name}\\s[^>]*?${a}=["']([^"']+)["']`, 'i'));
  return m ? decode(m[1]) : '';
}
function blocks(xml, name) {
  return [...xml.matchAll(new RegExp(`<${name}[\\s>][\\s\\S]*?</${name}>`, 'gi'))].map(m => m[0]);
}
function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\.|^m\.|^amp\./, ''); } catch { return ''; }
}
function canonicalUrl(url) {
  try {
    const u = new URL(url);
    [...u.searchParams.keys()].forEach(k => { if (/^(utm_|fbclid|gclid|ocid|cmpid|ref$)/i.test(k)) u.searchParams.delete(k); });
    u.hash = '';
    return u.toString().replace(/\/$/, '');
  } catch { return url; }
}
const idOf = s => createHash('sha1').update(s).digest('hex').slice(0, 12);
function toISO(d) {
  const t = d ? new Date(d) : null;
  return t && !isNaN(t) ? t.toISOString() : NOW.toISOString();
}
const tokens = s => new Set(s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 2));
function similarity(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let n = 0; for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}
const domainMatches = (d, list) => list.some(x => d === x || d.endsWith('.' + x));

// ---------- sources ----------
async function bingNews(q) {
  const url = `https://www.bing.com/news/search?q=${encodeURIComponent(`"${q}"`)}&format=rss&setlang=en-IN`;
  const xml = await fetchText(url, { key: 'bing.xml' });
  return blocks(xml, 'item').map(b => {
    let link = decode(tag(b, 'link'));
    try { const u = new URL(link); if (u.searchParams.get('url')) link = u.searchParams.get('url'); } catch {}
    const img = decode(tag(b, 'News:Image'));
    return {
      type: 'news', title: stripTags(tag(b, 'title')), url: link,
      source: stripTags(tag(b, 'News:Source')) || domainOf(link),
      date: toISO(stripTags(tag(b, 'pubDate'))),
      image: img ? img.replace(/&amp;/g, '&') + (img.includes('?') ? '&w=640&h=360&c=7' : '') : '',
      via: 'bing',
    };
  });
}

async function googleNews(q, { hl = 'en-IN', gl = 'IN', ceid = 'IN:en', key = 'gnews.xml', exact = true } = {}) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(exact ? `"${q}"` : q)}&hl=${hl}&gl=${gl}&ceid=${ceid}`;
  const xml = await fetchText(url, { key });
  return blocks(xml, 'item').map(b => {
    const source = stripTags(tag(b, 'source'));
    let title = stripTags(tag(b, 'title'));
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));
    const sourceUrl = attr(b, 'source', 'url');
    return {
      type: 'news', title, url: decode(tag(b, 'link')).trim(),
      source: source || 'Google News', sourceDomain: domainOf(sourceUrl),
      date: toISO(stripTags(tag(b, 'pubDate'))), image: '', via: 'google',
    };
  });
}

async function youtubeChannelId(cfg, state) {
  if (cfg.youtube.channelId) return cfg.youtube.channelId;
  if (state.youtubeChannelId) return state.youtubeChannelId;
  const html = await fetchText(`https://www.youtube.com/${cfg.youtube.handle}`, { key: 'yt-channel.html' });
  const m = html.match(/"(?:channelId|externalId)":"(UC[\w-]{22})"/) || html.match(/channel\/(UC[\w-]{22})/);
  if (!m) throw new Error('could not resolve YouTube channel id');
  state.youtubeChannelId = m[1];
  return m[1];
}
async function youtube(cfg, state) {
  const id = await youtubeChannelId(cfg, state);
  const xml = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, { key: 'yt.xml' });
  return blocks(xml, 'entry').map(b => {
    const vid = stripTags(tag(b, 'yt:videoId'));
    return {
      type: 'video', title: stripTags(tag(b, 'title')),
      url: `https://www.youtube.com/watch?v=${vid}`,
      source: 'YouTube · Arjun Kanungo', date: toISO(stripTags(tag(b, 'published'))),
      image: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`, via: 'youtube', own: true,
    };
  });
}

// Search all of YouTube (reaction videos, covers, label uploads, fan edits).
// Needs a free YouTube Data API key saved as the GitHub secret YT_API_KEY. Skipped without it.
async function youtubeSearch(q, order, key) {
  const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=50&order=${order}` +
    `&regionCode=IN&q=${encodeURIComponent(q)}&key=${key}`;
  const data = JSON.parse(await fetchText(url, { key: `yts-${order}-${idOf(q)}.json` }));
  return (data.items || []).map(({ id, snippet: s }) => ({
    type: 'video', title: decode(s.title), url: `https://www.youtube.com/watch?v=${id.videoId}`,
    source: 'YouTube · ' + decode(s.channelTitle), date: toISO(s.publishedAt),
    image: `https://i.ytimg.com/vi/${id.videoId}/hqdefault.jpg`, via: 'youtube-search',
    channelId: s.channelId, text: decode(s.description || ''), query: q,
  }));
}

async function reddit(q) {
  try { return await redditJson(q); } catch (e) {
    const xml = await fetchText(`https://www.reddit.com/search.rss?q=${encodeURIComponent(`"${q}"`)}&sort=new`, { key: 'reddit.rss' });
    return blocks(xml, 'entry').map(b => ({
      type: 'talk', title: stripTags(tag(b, 'title')), url: attr(b, 'link', 'href'),
      source: attr(b, 'category', 'label') || 'Reddit', date: toISO(stripTags(tag(b, 'updated'))),
      image: '', via: 'reddit', text: stripTags(tag(b, 'content')).slice(0, 400),
    }));
  }
}
async function redditJson(q) {
  const txt = await fetchText(`https://www.reddit.com/search.json?q=${encodeURIComponent(`"${q}"`)}&sort=new&limit=25&raw_json=1`, { key: 'reddit.json' });
  const data = JSON.parse(txt);
  return (data?.data?.children || []).map(({ data: d }) => ({
    type: 'talk', title: d.title, url: 'https://www.reddit.com' + d.permalink,
    source: 'r/' + d.subreddit, date: new Date(d.created_utc * 1000).toISOString(),
    image: d.thumbnail && /^https?:/.test(d.thumbnail) ? d.thumbnail : '',
    via: 'reddit', text: (d.selftext || '').slice(0, 400),
  }));
}

// Anything that states Arjun's age or birth year: "32-year-old", "32 years old", "aged 32", "(32)", "turns 32", "born in 1990"…
const AGE_RE = /\b\d{2}[\s-]*(?:year|yr)s?[\s-]*old\b|\baged?\s*:?\s*\d{2}\b|\bturns?\s+\d{2}\b|\b\d{2}(?:st|nd|rd|th)\s+birthday\b|\bborn\s+(?:on\s+)?(?:in\s+)?(?:\d{1,2}\s+\w+,?\s+)?(?:\w+\s+\d{1,2},?\s+)?(?:19|20)\d{2}\b|\bkanungo\s*\(\d{2}\)|अर्जुन कानूनगो\s*\(\d{2}\)|\d{2}\s*(?:साल|वर्ष)/i;
const mentionsAge = text => AGE_RE.test(text || '');
const RELEASE_RE = /\b(song|single|video|collab\w*|unite|join hands|debut|records?|audio|release[sd]?|duet|feat\.?|ft\.?|sung by|shoot|remo|track|hit)\b/i;
const INTERVIEW_RE = /(?<!In Video):|\bsays\b|interview|\bon (his|performing)\b|\b(I|my|me)\b|knows his|closet|style|mantra|qualms|unlucky|patiently/i;
const isReleaseNews = title => RELEASE_RE.test(title) && !INTERVIEW_RE.test(title);

// Fetch an article once: grab its share image and check its text for an age mention.
async function inspectArticle(url) {
  const html = await fetchText(url, { timeout: 8000, key: 'og-' + idOf(url) + '.html' });
  const body = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
  // only look near Arjun's name, so another person's age in a sidebar doesn't trigger it
  const near = [...body.matchAll(/kanungo|कानूनगो/gi)].map(m => body.slice(Math.max(0, m.index - 160), m.index + 220)).join(' ');
  return { image: await ogImage(url, html), age: mentionsAge(decode(near)) };
}

async function ogImage(url, preloaded) {
  const html = preloaded ?? await fetchText(url, { timeout: 8000, key: 'og-' + idOf(url) + '.html' });
  const m = html.match(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)(?::src)?["'][^>]*>/i);
  if (!m) return '';
  const c = m[0].match(/content=["']([^"']+)["']/i);
  return c ? new URL(decode(c[1]), url).toString() : '';
}

// ---------- pipeline ----------
async function main() {
  const cfg = await readJSON(P('data/config.json'), null);
  if (!cfg) throw new Error('data/config.json missing or invalid');
  const manual = await readJSON(P('data/manual.json'), { items: [] });
  const prevFeed = await readJSON(P('docs/feed.json'), { items: [] });
  const prevHeld = await readJSON(P('data/held.json'), { items: [] });
  const state = await readJSON(P('data/state.json'), {});

  const jobs = [];
  const S = cfg.sources;
  const hoursSince = t => t ? (NOW - new Date(t)) / 36e5 : Infinity;
  for (const n of cfg.names) {
    if (S.bingNews) jobs.push(['bing', () => bingNews(n)]);
    if (S.googleNews) jobs.push(['google', () => googleNews(n)]);
    if (S.reddit) jobs.push(['reddit', () => reddit(n)]);
  }
  // extra angles so nothing slips through (songs, shows, interviews…)
  if (S.googleNews) for (const q of cfg.extraQueries || [])
    jobs.push(['google+' + q, () => googleNews(q, { key: 'gnews-' + idOf(q) + '.xml', exact: false })]);
  if (S.googleNewsHindi) for (const n of cfg.hindiNames || [])
    jobs.push(['google-hi', () => googleNews(n, { hl: 'hi', gl: 'IN', ceid: 'IN:hi', key: 'gnews-hi.xml' })]);
  // history: once a month, sweep every year of coverage so the deep end of the feed fills up
  const doBackfill = S.googleNews && hoursSince(state.lastBackfill) > 24 * 30;
  if (doBackfill) {
    const y0 = cfg.historyFromYear || 2014;
    for (let y = y0; y <= NOW.getUTCFullYear(); y++)
      for (const n of cfg.names)
        jobs.push(['history-' + y, () => googleNews(`"${n}" after:${y}-01-01 before:${y + 1}-01-01`, { key: `gnews-${y}.xml`, exact: false })]);
  }
  if (S.youtube) jobs.push(['youtube', () => youtube(cfg, state)]);
  const ytKey = process.env.YT_API_KEY;
  if (S.youtubeSearch && ytKey) {
    // newest uploads about Arjun every hour; most-viewed + song searches every 6 hours (keeps well inside the free quota)
    for (const n of cfg.names) jobs.push(['yt-new', () => youtubeSearch(n, 'date', ytKey)]);
    if (hoursSince(state.lastYtBroad) >= 6) {
      for (const n of cfg.names) jobs.push(['yt-popular', () => youtubeSearch(n, 'viewCount', ytKey)]);
      for (const song of cfg.songs || []) jobs.push(['yt-song:' + song, () => youtubeSearch(song, 'relevance', ytKey)]);
      state.lastYtBroad = NOW.toISOString();
    }
  } else if (S.youtubeSearch) log('YouTube-wide search skipped: add the YT_API_KEY secret to switch it on');

  const report = {};
  const sleep = ms => new Promise(r => setTimeout(r, FIXTURES ? 0 : ms));
  const results = [];
  for (const [name, fn] of jobs) {
    let r = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      try { r = await fn(); report[name] = (typeof report[name] === 'number' ? report[name] : 0) + r.length; break; }
      catch (e) { report[name] = 'failed: ' + e.message; if (/429/.test(e.message)) await sleep(8000); else break; }
    }
    results.push(r);
    await sleep(name.startsWith('google') || name.startsWith('history') ? 1500 : 300);
  }
  if (doBackfill && !Object.entries(report).some(([k, v]) => k.startsWith('history') && typeof v !== 'number'))
    state.lastBackfill = NOW.toISOString();
  log('sources', JSON.stringify(report));

  const must = cfg.mustMention.map(s => s.toLowerCase());
  const myChannel = state.youtubeChannelId || cfg.youtube.channelId;
  for (const it of results.flat()) if (it.channelId && it.channelId === myChannel) { it.own = true; it.source = 'YouTube · Arjun Kanungo'; }
  const fresh = results.flat()
    .concat((manual.items || []).map(m => ({ ...m, via: 'manual', own: true, date: toISO(m.date) })))
    .filter(it => it.title && it.url)
    .filter(it => it.own
      || must.some(m => (it.title + ' ' + (it.text || '')).toLowerCase().includes(m))
      || (it.query && (cfg.songs || []).includes(it.query) && it.title.toLowerCase().includes(it.query.toLowerCase())))
    .map(it => {
      const url = canonicalUrl(it.url);
      const domain = it.sourceDomain || domainOf(url);
      return { ...it, url, domain, id: idOf(url) };
    });

  // merge with what we already have (keeps history; existing items keep their first-seen date and image)
  const known = new Map();
  for (const it of [...prevFeed.items, ...prevHeld.items]) { const { also, ...rest } = it; known.set(it.id, rest); }
  for (const it of fresh) {
    const old = known.get(it.id);
    known.set(it.id, old ? { ...it, ...old, image: old.image || it.image } : it);
  }

  // Every outlet keeps its own card. Only true duplicates go: the same article reached through
  // Google's redirect and directly, or the same outlet listed twice.
  const all = [...known.values()].sort((a, b) => (a.via === 'google') - (b.via === 'google') || b.date.localeCompare(a.date));
  const kept = [];
  const sameOutlet = (a, b) => (a.source || '').toLowerCase() === (b.source || '').toLowerCase() || (a.domain && a.domain === b.domain);
  for (const it of all) {
    const dupe = kept.some(k => k.url === it.url ||
      (it.type === 'news' && k.type === 'news' && sameOutlet(k, it) && similarity(k.title, it.title) >= 0.8));
    if (!dupe) kept.push(it);
  }
  kept.sort((a, b) => b.date.localeCompare(a.date));

  // Spread: how many separate sites carried the same story (shown on each card).
  // Any two cards with near-identical headlines a few days apart count as the same story.
  const news = kept.filter(i => i.type === 'news');
  const parent = news.map((_, i) => i);
  const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < news.length; i++)
    for (let j = i + 1; j < news.length; j++)
      if (Math.abs(new Date(news[i].date) - new Date(news[j].date)) < 5 * 864e5 && similarity(news[i].title, news[j].title) >= 0.7)
        parent[find(i)] = find(j);
  const groups = new Map();
  news.forEach((it, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(it); });
  for (const members of groups.values()) {
    const outlets = new Set(members.map(m => (m.domain || m.source).toLowerCase())).size;
    const first = members.reduce((a, b) => (a.date <= b.date ? a : b));
    for (const m of members) { m.story = first.id; m.spread = outlets; delete m.also; }
  }
  const clusters = kept;

  // moderation
  const holdRe = new RegExp(`\\b(${cfg.holdKeywords.map(k => k.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
  const approved = new Set((cfg.approvedUrls || []).map(canonicalUrl));
  const blocked = new Set((cfg.blockedUrls || []).map(canonicalUrl));
  const live = [], held = [];
  const minDate = cfg.minDate ? new Date(cfg.minDate).toISOString() : '';
  for (const it of clusters) {
    if (blocked.has(it.url) || domainMatches(it.domain, cfg.blockedDomains || [])) continue;
    if (minDate && it.date < minDate && !approved.has(it.url)) continue;
    // older coverage: only release / collab news, never interviews or profiles (those are where wrong ages turn up)
    if (cfg.releasesOnlyBefore && it.date < new Date(cfg.releasesOnlyBefore).toISOString() && !approved.has(it.url) && !it.own && !isReleaseNews(it.title)) continue;
    if (cfg.hideAgeMentions && !approved.has(it.url) && (it.ageMention || mentionsAge(it.title + ' ' + (it.text || '')))) continue;
    if (approved.has(it.url) || it.own) { live.push(it); continue; }
    const flagged = holdRe.test(it.title + ' ' + (it.text || ''));
    const trusted = domainMatches(it.domain, cfg.trustedDomains || []);
    if (flagged) held.push({ ...it, heldBecause: 'keyword' });
    else if (cfg.mode === 'trusted-only' && !trusted) held.push({ ...it, heldBecause: 'untrusted source' });
    else live.push(it);
  }

  // open new articles (a batch per run): grab the share image and check the text for an age mention
  let budget = cfg.enrichImages ?? 10;
  for (const it of live) {
    if (budget <= 0) break;
    if (it.inspected || it.via === 'google' || it.type !== 'news') continue;
    budget--; it.inspected = true; it.imageTried = true;
    try { const r = await inspectArticle(it.url); if (!it.image) it.image = r.image; it.ageMention = r.age; } catch { /* fine */ }
  }
  const hidden = cfg.hideAgeMentions ? live.filter(it => it.ageMention && !approved.has(it.url)) : [];
  if (hidden.length) log(`hidden for stating an age: ${hidden.length}`);
  for (const h of hidden) live.splice(live.indexOf(h), 1);

  const items = live.slice(0, cfg.maxItems).map(({ text, sourceDomain, query, channelId, ...rest }) => rest);
  await writeJSON(P('docs/feed.json'), { updated: NOW.toISOString(), count: items.length, sources: report, items });
  await writeJSON(P('data/held.json'), { updated: NOW.toISOString(), items: held.slice(0, 100) });
  await writeJSON(P('data/state.json'), state);
  log(`live ${items.length}, held ${held.length}, new this run ${fresh.filter(f => !prevFeed.items.some(p => p.id === f.id)).length}`);
}

main().catch(e => { console.error(e); process.exit(1); });
