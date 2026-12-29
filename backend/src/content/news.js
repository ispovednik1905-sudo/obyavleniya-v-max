const DEFAULT_NEWS_FEEDS = [
  'https://vc.ru/rss',
  'https://habr.com/ru/rss/news/',
  'https://www.cnews.ru/inc/rss/news.xml',
  'https://rssexport.rbc.ru/rbcnews/news/30/full.rss',
  'https://3dnews.ru/news/rss/',
  'https://www.ixbt.com/rss/',
];

const AI_NEWS_PATTERN =
  /(?:^|[^a-zа-яё])(?:ии|искусственн|нейросет|нейронн|llm|gpt|chatgpt|claude|gemini|openai|anthropic|deepmind|агент|промпт|вайбкод|vibe.?cod|машинн[а-яё]* обучен|ml|ai|artificial intelligence)(?:[^a-zа-яё]|$)/i;

function stripMarkup(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block, names) {
  for (const name of names) {
    const match = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
    if (match) return stripMarkup(match[1]);
  }
  return '';
}

function extractLink(block) {
  const direct = extractTag(block, ['link']);
  if (direct) return direct;
  const href = block.match(/<link[^>]*href=["']([^"']+)["']/i);
  return href ? href[1] : '';
}

function parseFeed(xml, source) {
  const blocks = xml.match(/<(item|entry)[^>]*>[\s\S]*?<\/\1>/gi) || [];
  const items = [];
  for (const block of blocks) {
    const title = extractTag(block, ['title']);
    const link = extractLink(block);
    if (!title || !link) continue;
    const description = extractTag(block, ['description', 'summary', 'content']);
    const dateText = extractTag(block, ['pubDate', 'published', 'updated']);
    const published = dateText ? new Date(dateText) : null;
    items.push({
      source,
      title: title.slice(0, 220),
      link,
      summary: description.slice(0, 500),
      publishedAt: published && !Number.isNaN(published.getTime()) ? published.toISOString() : null,
    });
  }
  return items;
}

export function newsFeeds(env = process.env) {
  const raw = String(env.NEWS_FEEDS || '').trim();
  return (raw ? raw.split(/[\n,;]+/) : DEFAULT_NEWS_FEEDS).map((item) => item.trim()).filter(Boolean);
}

export async function fetchNewsItems({ env = process.env, fetchImpl = fetch, limit = 30, days, timeoutMs = 12000 } = {}) {
  const feeds = newsFeeds(env);
  const lookbackDays = Number.isFinite(Number(days))
    ? Number(days)
    : Number(env.NEWS_LOOKBACK_DAYS) || 31;
  const since = lookbackDays > 0 ? Date.now() - lookbackDays * 24 * 3600 * 1000 : 0;
  const responses = await Promise.allSettled(
    feeds.map(async (feed) => {
      const response = await fetchImpl(feed, {
        redirect: 'error',
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; obyavleniya-max-news/1.0)' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const xml = await response.text();
      return parseFeed(xml, new URL(feed).hostname.replace(/^www\./, ''));
    })
  );
  const seen = new Set();
  const items = [];
  for (const result of responses) {
    if (result.status !== 'fulfilled') continue;
    for (const item of result.value) {
      if (seen.has(item.link)) continue;
      if (!AI_NEWS_PATTERN.test(`${item.title} ${item.summary}`)) continue;
      if (since && item.publishedAt && new Date(item.publishedAt).getTime() < since) continue;
      seen.add(item.link);
      items.push(item);
    }
  }
  items.sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')));
  return items.slice(0, Math.max(1, Number(limit) || 30));
}
