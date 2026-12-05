import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseFeed } from '../src/feeds/feed.js';
import { child, parseXml, textOf, XmlError } from '../src/feeds/xml.js';
import { fixtureText } from './helpers/fixtures.js';

describe('xml parser', () => {
  test('CDATA is verbatim, entities are decoded, comments/PIs ignored', () => {
    const doc = parseXml('<?xml version="1.0"?><a><!-- <b>no</b> --><b x="1 &amp; 2">T &lt;3 &#x2603;</b><c><![CDATA[<raw> & stuff]]></c></a>');
    const a = child(doc, 'a');
    assert.equal(child(a, 'b').attrs.x, '1 & 2');
    assert.equal(textOf(a, 'b'), 'T <3 ☃');
    assert.equal(textOf(a, 'c'), '<raw> & stuff');
    assert.equal(a.children.length, 2);
  });

  test('DOCTYPE with internal subset is skipped and custom entities are NOT expanded (no XXE)', () => {
    const doc = parseXml('<!DOCTYPE r [<!ENTITY e SYSTEM "file:///etc/passwd"><!ENTITY lol "lol">]><r>&e;&lol;</r>');
    assert.equal(textOf(doc, 'r'), '&e;&lol;');
  });

  test('tolerates unclosed and stray tags; quoted > in attributes', () => {
    const doc = parseXml('<root><item a="x>y"><title>One</item><item><title>Two</title></item></stray></root>');
    const items = child(doc, 'root').children;
    assert.equal(items.length, 2);
    assert.equal(items[0].attrs.a, 'x>y');
    assert.equal(textOf(items[1], 'title'), 'Two');
  });

  test('bounded depth and element count', () => {
    assert.throws(() => parseXml('<a>'.repeat(100)), XmlError);
    assert.throws(() => parseXml('<a/>'.repeat(20), { maxElements: 10 }), XmlError);
  });
});

describe('feed parser', () => {
  test('RSS 2.0', () => {
    const f = parseFeed(fixtureText('rss2.xml'));
    assert.equal(f.format, 'rss');
    assert.equal(f.title, 'City of Example – Bids & RFPs');
    assert.equal(f.items.length, 3);
    assert.equal(f.items[0].id, 'bid-2026-14');
    assert.equal(f.items[0].link, 'https://example.gov/bids/2026-14');
    assert.equal(f.items[0].published, '2026-12-01T15:00:00.000Z');
    assert.match(f.items[0].content, /<b>Cat6<\/b>/);
    assert.deepEqual(f.items[0].categories, ['Technology']);
  });

  test('Atom', () => {
    const f = parseFeed(fixtureText('atom.xml'));
    assert.equal(f.format, 'atom');
    assert.equal(f.link, 'https://jobs.example.org/');
    assert.equal(f.items[0].link, 'https://jobs.example.org/jobs/77');
    assert.equal(f.items[0].author, 'Example DC');
    assert.deepEqual(f.items[0].categories, ['datacenter']);
  });

  test('RSS 1.0 (RDF)', () => {
    const f = parseFeed(fixtureText('rdf.xml'));
    assert.equal(f.format, 'rdf');
    assert.equal(f.items.length, 1);
    assert.equal(f.items[0].link, 'https://old.example.com/bid/9');
    assert.equal(f.items[0].published, '2026-11-30T10:00:00.000Z');
  });

  test('rejects non-feeds', () => {
    assert.throws(() => parseFeed('<html><body>hi</body></html>'), /not an RSS or Atom feed/);
  });
});
