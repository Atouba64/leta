/**
 * RSS 2.0 / RSS 1.0 / Atom feeds that a publisher offers for syndication.
 *
 * Feed config (config/aggregator → env RSS_FEEDS → registry):
 *   "https://example.gov/bids.rss"                       (plain URL)
 *   "eVA Virginia|https://example.gov/bids.rss|bid"      (env form: name|url|kind)
 *   { url, name, kind, titleFilter }                     (Firestore form)
 *
 * Feeds are fetched with the SSRF-safe fetcher (https only, public IPs only, size/time caps)
 * because the list is editable from the Firebase console. Feeds show only the latest N items
 * → snapshot: false (items close after staleAfterDays unseen or when expiresAt passes).
 */
import { fnv1a64 } from '../core.js';
import { parseFeed } from '../feeds/feed.js';
import { asList, compileTitleFilter } from './common.js';

const FEED_TYPES = ['application/rss+xml', 'application/atom+xml', 'application/rdf+xml', 'application/xml', 'text/xml', 'text/plain'];

export function normalizeFeeds(list) {
  return asList(list)
    .map((f) => {
      if (f && typeof f === 'object') return { url: String(f.url || ''), name: f.name || null, kind: f.kind || null, titleFilter: f.titleFilter || null };
      const parts = String(f).split('|').map((s) => s.trim());
      if (parts.length === 1) return { url: parts[0], name: null, kind: null, titleFilter: null };
      return { name: parts[0] || null, url: parts[1] || '', kind: parts[2] || null, titleFilter: null };
    })
    .filter((f) => /^https:\/\//i.test(f.url));
}

export function mapFeedItem(item, feed, channelTitle) {
  const publisher = feed.name || channelTitle || null;
  return {
    externalId: fnv1a64(`${feed.url}|${item.id || item.link || `${item.title}|${item.published}`}`),
    externalUrl: item.link,
    title: item.title,
    description: item.content || item.summary,
    postedAt: item.published || item.updated,
    kind: feed.kind || undefined,
    sourceName: publisher ? `${publisher} (feed)` : undefined,
    poster: { name: publisher, type: feed.kind === 'bid' ? 'agency' : 'company' },
  };
}

export default {
  type: 'rss',
  snapshot: false,
  staleAfterDays: 30,
  defaultDailyRequestBudget: null,

  missingConfig(config) {
    return normalizeFeeds(config.feeds).length ? null : `no feeds configured (config/aggregator or ${config.feedsEnv || 'RSS_FEEDS'})`;
  },

  async fetch(ctx) {
    const items = [];
    const warnings = [];
    let complete = true;
    for (const feed of normalizeFeeds(ctx.config.feeds)) {
      try {
        const res = await ctx.http.safeText(feed.url, { accept: FEED_TYPES, maxBytes: 5 * 1024 * 1024, timeoutMs: 15_000 });
        const parsed = parseFeed(res.text);
        const filter = compileTitleFilter(feed.titleFilter, ctx.log);
        for (const item of parsed.items) {
          if (!item.link || !item.title) continue;
          if (filter && !filter.test(item.title)) continue;
          items.push(mapFeedItem(item, feed, parsed.title));
        }
      } catch (err) {
        warnings.push(`feed ${new URL(feed.url).host}: ${err.message}`);
        complete = false;
      }
    }
    return { items, complete, warnings };
  },
};
