#!/usr/bin/env node
/**
 * Nav-free legal and help pages for the Leta mobile apps (zero dependencies).
 *
 *   node scripts/site/build-app-legal.mjs          # write website/app-legal/{privacy,terms,help}.html
 *   node scripts/site/build-app-legal.mjs --check  # CI: exit 1 if any of them drifted from its source
 *
 * scripts/site/build.mjs runs this after syncing partials (and in its --check mode), so the copies can
 * never drift from the canonical pages.
 *
 * Why: every leta.repair page carries the site header and footer, whose Pricing / Checkout / portal links
 * the store reviewers can read as steering to a non-store payment method. The apps link only to these
 * pages (and to /delete-account.html), which:
 *   - are generated from website/privacy.html and website/terms.html with the header partial, the footer
 *     partial (and the scripts it loads: chat widgets, site nav, auth nav) and the breadcrumb removed;
 *   - keep only links to other app-legal pages, /delete-account.html, in-page #anchors, mailto:, tel: and
 *     external https sites; every other site link (pricing, /app/ portals, /auth/, /staff/, sources, …)
 *     becomes plain text;
 *   - keep the <!-- @partial:head --> markers, so build.mjs keeps the <head> in sync;
 *   - are noindex, with the canonical URL pointing at the main page.
 * help.html is generated from the template below (support email, FAQ, #sources disclaimer).
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const websiteDir = path.join(root, 'website');
const outDir = path.join(websiteDir, 'app-legal');
const headPartialPath = path.join(root, 'scripts/site/partials/head.html');

const GENERATOR = 'scripts/site/build-app-legal.mjs';

/** Pages generated from a canonical site page. */
const FROM_SITE = [
  { source: 'privacy.html', out: 'privacy.html' },
  { source: 'terms.html', out: 'terms.html' },
];

/** Site paths an app-legal page may still link to (everything else is unlinked). */
const LINK_REWRITES = new Map([
  ['/privacy.html', '/app-legal/privacy.html'],
  ['/terms.html', '/app-legal/terms.html'],
  ['/delete-account.html', '/delete-account.html'],
  ['/app-legal/privacy.html', '/app-legal/privacy.html'],
  ['/app-legal/terms.html', '/app-legal/terms.html'],
  ['/app-legal/help.html', '/app-legal/help.html'],
]);

const SITE_HOSTS = new Set(['leta.repair', 'www.leta.repair']);

/** The footer every app-legal page ends with (no site nav, no Pricing). */
export function appLegalFooter(indent = '    ', { includeDelete = true } = {}) {
  const links = [
    ['/app-legal/privacy.html', 'Privacy Policy'],
    ['/app-legal/terms.html', 'Terms of Service'],
    ['/app-legal/help.html', 'Help'],
    ...(includeDelete ? [['/delete-account.html', 'Delete your account']] : []),
  ];
  return [
    '<footer class="site-footer">',
    '  <div class="container">',
    '    <nav class="cluster cluster--lg" aria-label="Legal" style="padding-block: 1.5rem 0">',
    ...links.map(([href, label]) => `      <a href="${href}">${label}</a>`),
    '    </nav>',
    '    <div class="site-footer__bottom" style="border-top: 0">',
    '      <p>&copy; 2026 Leta Technologies LLC &middot; Lynchburg, Virginia</p>',
    '    </div>',
    '  </div>',
    '</footer>',
  ].map((line) => (line ? indent + line : line)).join('\n');
}

/** A brand bar that links nowhere (the home page carries the Pricing nav). */
export function appLegalHeader(indent = '    ') {
  return [
    '<header class="site-header">',
    '  <div class="container site-header__inner">',
    '    <span class="brand" aria-label="Leta">',
    '      <span class="brand__mark" aria-hidden="true"></span>',
    '      <span class="brand__word" aria-hidden="true">Leta<span class="brand__dot">.</span></span>',
    '    </span>',
    '  </div>',
    '</header>',
  ].map((line) => (line ? indent + line : line)).join('\n');
}

function stripBlock(html, name, replacement = '') {
  const re = new RegExp(`([ \\t]*)<!-- @partial:${name} -->[\\s\\S]*?<!-- @end:${name} -->\\n?`);
  if (!re.test(html)) throw new Error(`build-app-legal: missing <!-- @partial:${name} --> block`);
  return html.replace(re, (m, indent) => (replacement ? `${replacement(indent)}\n` : ''));
}

/** Rewrite or unlink one href. Returns the new href, or null to unlink. */
export function rewriteHref(href) {
  const raw = String(href || '').trim();
  if (!raw) return null;
  if (raw.startsWith('#')) return raw;
  if (/^(mailto|tel):/i.test(raw)) return raw;
  let url;
  try {
    url = new URL(raw, 'https://leta.repair/');
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!SITE_HOSTS.has(url.hostname)) return url.protocol === 'https:' ? raw : null; // external site
  const target = LINK_REWRITES.get(url.pathname);
  return target ? `${target}${url.hash}` : null;
}

/** Apply rewriteHref to every <a>; unlinked anchors keep their inner HTML. */
export function rewriteLinks(html) {
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/g, (match, attrs, inner) => {
    const m = attrs.match(/\bhref\s*=\s*"([^"]*)"/);
    if (!m) return inner;
    const next = rewriteHref(m[1]);
    if (next === null) return inner;
    return `<a${attrs.replace(m[0], `href="${next}"`)}>${inner}</a>`;
  });
}

/** Generate an app-legal page from a canonical site page. */
export function appLegalFromSite(html, source) {
  let out = html;
  if (!/^<!doctype html>\n/i.test(out)) throw new Error(`build-app-legal: ${source} must start with <!doctype html>`);
  out = out.replace(/^(<!doctype html>\n)/i, `$1<!-- Generated by ${GENERATOR} from website/${source} — do not edit -->\n`);
  out = stripBlock(out, 'header', (indent) => appLegalHeader(indent));
  out = stripBlock(out, 'footer', (indent) => appLegalFooter(indent));
  out = out.replace(/[ \t]*<nav class="breadcrumb"[\s\S]*?<\/nav>\n/, '');
  // Any script outside <head> (chat widgets, site nav) — the footer block already carried them.
  const headEnd = out.indexOf('</head>');
  out = out.slice(0, headEnd) + out.slice(headEnd).replace(/[ \t]*<script\b[\s\S]*?<\/script>\n?/g, '');
  out = rewriteLinks(out);
  if (!out.includes('name="robots"')) {
    out = out.replace(/([ \t]*)(<link rel="canonical"[^>]*>)/, '$1$2\n$1<meta name="robots" content="noindex" />');
  }
  out = out.replace(/<body([^>]*)data-page="([^"]+)"/, '<body$1data-page="app-legal-$2"');
  return out;
}

function indentBlock(text, indent) {
  return text.split('\n').map((line) => (line ? indent + line : line)).join('\n');
}

/** The help page (support, FAQ, sources disclaimer). */
export function helpPage(headPartial) {
  const head = indentBlock(headPartial.trim(), '    ');
  return `<!doctype html>
<!-- Generated by ${GENERATOR} (help template) — do not edit -->
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <!-- @partial:head -->
${head}
    <!-- @end:head -->
    <title>Help · Leta</title>
    <meta name="description" content="Help for the Leta app: contact support, common questions, deleting your account and where job listings come from." />
    <link rel="canonical" href="https://leta.repair/app-legal/help.html" />
    <meta name="robots" content="noindex" />
  </head>
  <body class="site" data-page="app-legal-help">
${appLegalHeader('    ')}

    <main id="main">
      <header class="page-hero">
        <div class="container page-hero__inner">
          <h1 class="page-hero__title">Help</h1>
          <p class="lede">Answers to common questions about the Leta app, and how to reach us.</p>
        </div>
      </header>

      <div class="container container--narrow section section--flush-top">
        <article class="prose">
          <h2 id="contact">Contact support</h2>
          <p>
            Email <a href="mailto:support@leta.repair">support@leta.repair</a> from the email address on your Leta account. If you're
            signed in to the app, you can also open a support ticket under Account → Support and follow the replies there.
          </p>
          <p>Leta is made by Leta Technologies LLC in Lynchburg, Virginia.</p>

          <h2 id="faq">Common questions</h2>

          <h3 id="sign-in">I can't sign in or I forgot my password</h3>
          <p>
            Leta accounts use an email address and a password. On the sign-in screen, tap <strong>Forgot password</strong> and we'll email
            you a link to set a new one. Make sure you use the email address you signed up with.
          </p>

          <h3 id="notifications">How do notifications work?</h3>
          <p>
            Leta can notify you about your applications, your job posts, job alerts for your saved searches, your account and replies from
            support. Choose which kinds you get under Account → Notifications; Android also lets you turn each kind off in the system
            settings. Notifications are optional: declining them never blocks anything in the app.
          </p>

          <h3 id="job-alerts">Do I get job alerts on the Free plan?</h3>
          <p>
            Yes. Saved searches on every plan, including Free (within your plan's saved-search limit), get in-app and push alerts when new
            matching jobs are found. We check for new jobs several times a day. Email digests are available for Pro and Bid Desk saved
            searches set to email.
          </p>

          <h3 id="contact-after-hire">How do we get in touch after a hire?</h3>
          <p>
            When a client hires a technician through Leta, each side can see the other's contact details on the application: the
            technician's name, account email and phone number (if it's on their profile), and the client's company or display name, account
            email and phone number (if it's on their profile).
          </p>

          <h3 id="plans">How do I change my plan?</h3>
          <p>Plans and billing are managed on the Leta website, not in the app. The app shows the plan your account has.</p>

          <h3 id="delete">How do I delete my account?</h3>
          <p>
            In the app, go to Account → Delete account. On the web, use <a href="/delete-account.html">leta.repair/delete-account.html</a>.
            That page, and our <a href="/app-legal/privacy.html#deletion">Privacy Policy</a>, list exactly what we delete and what we keep.
          </p>

          <h3 id="legal">Privacy and terms</h3>
          <p>
            Read our <a href="/app-legal/privacy.html">Privacy Policy</a> and <a href="/app-legal/terms.html">Terms of Service</a>.
          </p>

          <h2 id="sources">About job sources</h2>
          <p>
            Leta is independent and not affiliated with, endorsed by or sponsored by any job board, marketplace or platform named in the
            app; those names are trademarks of their respective owners. Listings from other boards and platforms come from their official
            APIs, published feeds and public pages, and link back to the source, where you apply under that platform's own terms. Leta never
            signs in to another platform for you.
          </p>
          <p>
            Government opportunities come from public sources such as SAM.gov (<a href="https://sam.gov" rel="noopener">https://sam.gov</a>)
            and Virginia eVA (<a href="https://eva.virginia.gov" rel="noopener">https://eva.virginia.gov</a>). Leta is not a government
            agency and does not represent any government entity.
          </p>
        </article>
      </div>
    </main>

${appLegalFooter('    ')}
  </body>
</html>
`;
}

/**
 * Build (or, with check: true, verify) every app-legal page.
 * @returns {Promise<{ pages: string[], drifted: string[], written: number }>}
 */
export async function buildAppLegal({ check = false } = {}) {
  const outputs = [];
  for (const { source, out } of FROM_SITE) {
    const html = await readFile(path.join(websiteDir, source), 'utf8');
    outputs.push({ file: path.join(outDir, out), html: appLegalFromSite(html, source) });
  }
  const headPartial = await readFile(headPartialPath, 'utf8');
  outputs.push({ file: path.join(outDir, 'help.html'), html: helpPage(headPartial) });

  const drifted = [];
  let written = 0;
  if (!check) await mkdir(outDir, { recursive: true });
  for (const { file, html } of outputs) {
    let current = null;
    try {
      current = await readFile(file, 'utf8');
    } catch {
      /* missing → drift */
    }
    if (current === html) continue;
    drifted.push(path.relative(root, file));
    if (!check) {
      await writeFile(file, html);
      written += 1;
    }
  }
  return { pages: outputs.map((o) => path.relative(root, o.file)), drifted, written };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const check = process.argv.includes('--check');
  const { pages, drifted, written } = await buildAppLegal({ check });
  if (check) {
    if (drifted.length) {
      console.error('App-legal pages drifted from their sources — run `npm run site:build` and commit:\n  ' + drifted.join('\n  '));
      process.exit(1);
    }
    console.log(`app-legal: ${pages.length} pages in sync`);
  } else {
    console.log(`app-legal: ${pages.length} pages, ${written} written`);
  }
}
