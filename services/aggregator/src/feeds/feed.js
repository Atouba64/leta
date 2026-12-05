/**
 * RSS 2.0, RSS 1.0 (RDF) and Atom 1.0 → a flat, format-neutral item list.
 */
import { child, children, findFirst, parseXml, textOf } from './xml.js';

function atomLink(entry) {
  const links = children(entry, 'link');
  const alt = links.find((l) => !l.attrs.rel || l.attrs.rel === 'alternate') || links[0];
  return alt?.attrs.href || textOf(alt) || '';
}

function isoDate(s) {
  if (!s) return null;
  const d = new Date(s.trim());
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * @returns {{ format: 'rss'|'rdf'|'atom', title: string, link: string, items: Array<{
 *   id: string, title: string, link: string, summary: string, content: string,
 *   published: string|null, updated: string|null, categories: string[], author: string }> }}
 */
export function parseFeed(xmlText) {
  const doc = parseXml(xmlText);
  const atom = findFirst(doc, 'feed');
  if (atom && !findFirst(doc, ['rss', 'rdf:rdf'])) {
    return {
      format: 'atom',
      title: textOf(atom, 'title'),
      link: atomLink(atom),
      items: children(atom, 'entry').map((e) => ({
        id: textOf(e, 'id'),
        title: textOf(e, 'title'),
        link: atomLink(e),
        summary: textOf(e, 'summary'),
        content: textOf(e, 'content'),
        published: isoDate(textOf(e, 'published')),
        updated: isoDate(textOf(e, 'updated')),
        categories: children(e, 'category').map((c) => c.attrs.term || c.attrs.label || textOf(c)).filter(Boolean),
        author: textOf(child(e, 'author'), 'name'),
      })),
    };
  }

  const rdf = findFirst(doc, 'rdf:rdf');
  const rss = findFirst(doc, 'rss');
  const channel = findFirst(rss || rdf || doc, 'channel');
  // RSS 2.0 items live in <channel>; RSS 1.0 items are siblings of <channel>.
  const itemParent = rss ? channel : rdf || channel;
  if (!itemParent) throw new Error('not an RSS or Atom feed');
  const items = children(itemParent, 'item');
  return {
    format: rss ? 'rss' : 'rdf',
    title: textOf(channel, 'title'),
    link: textOf(channel, 'link'),
    items: items.map((it) => {
      const link = textOf(it, 'link') || (child(it, 'guid')?.attrs.ispermalink !== 'false' && /^https?:/i.test(textOf(it, 'guid')) ? textOf(it, 'guid') : '') || it.attrs['rdf:about'] || '';
      return {
        id: textOf(it, 'guid') || it.attrs['rdf:about'] || link,
        title: textOf(it, 'title'),
        link,
        summary: textOf(it, 'description'),
        content: textOf(it, 'content:encoded'),
        published: isoDate(textOf(it, 'pubdate') || textOf(it, 'dc:date')),
        updated: null,
        categories: children(it, 'category').map((c) => textOf(c)).filter(Boolean),
        author: textOf(it, 'author') || textOf(it, 'dc:creator'),
      };
    }),
  };
}
