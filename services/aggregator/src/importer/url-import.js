/**
 * POST /v1/import/url business logic (transport-agnostic, unit-testable).
 *
 * Order matters:
 *   1. Parse the URL (absolute http/https only).
 *   2. Login-walled platform (registry) → 422 login_walled, WITHOUT any network request.
 *   3. Greenhouse / Lever job URLs → their public JSON APIs (fixed hosts, slug-validated paths).
 *   4. Anything else → SSRF-safe fetch (https only) → JSON-LD JobPosting → drafts.
 *
 * Drafts use core's jobPostingToInput + the same toDraft shape as CSV/JSON/paste imports
 * (status 'draft', sourceId 'leta-client', ids scoped to the importing user).
 */
import { mapGreenhouseJob, GREENHOUSE_API } from '../connectors/greenhouse.js';
import { leverApiBase, mapLeverPosting } from '../connectors/lever.js';
import { SLUG } from '../connectors/common.js';
import * as core from '../core.js';
import { SafeFetchError, safeFetch } from '../net/safe-fetch.js';
import { fetchJson } from '../util/http.js';
import { extractJsonLd, extractMeta, findJobPostings } from './jsonld.js';

export const LOGIN_WALLED_MESSAGE = "This platform requires a login, so Leta can't read it. Paste the work-order text instead.";

/** boards.greenhouse.io/{token}/jobs/{id}, job-boards.greenhouse.io/…, embed/job_app?for=&token= */
export function parseGreenhouseUrl(u) {
  const host = u.hostname.toLowerCase();
  if (!['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(host)) return null;
  if (u.pathname.startsWith('/embed/job_app')) {
    const board = u.searchParams.get('for');
    const id = u.searchParams.get('token');
    return board && id && SLUG.test(board) && /^\d+$/.test(id) ? { board, id } : null;
  }
  const m = /^\/([^/]+)\/jobs\/(\d+)/.exec(u.pathname);
  return m && SLUG.test(m[1]) ? { board: m[1], id: m[2] } : null;
}

/** jobs.lever.co/{company}/{uuid}[/apply], jobs.eu.lever.co/… */
export function parseLeverUrl(u) {
  const host = u.hostname.toLowerCase();
  if (host !== 'jobs.lever.co' && host !== 'jobs.eu.lever.co') return null;
  const m = /^\/([^/]+)\/([0-9a-f-]{36})(?:\/apply)?\/?$/i.exec(u.pathname);
  return m && SLUG.test(m[1]) ? { region: host === 'jobs.eu.lever.co' ? 'eu' : 'global', company: m[1], id: m[2] } : null;
}

const err = (status, code, message, extra = {}) => ({ status, body: { code, message, ...extra } });

export function createUrlImporter({
  fetchImpl = globalThis.fetch,
  safeFetchImpl = safeFetch,
  isLoginWalledUrl = core.isLoginWalledUrl,
  sourceForUrl = core.sourceForUrl,
  log,
} = {}) {
  function drafts(inputs, { uid, label }) {
    const warnings = [];
    const out = inputs.map((input) => {
      const draft = core.toDraft(input, { clientId: uid, sourceLabel: label });
      const v = core.validateJob(draft);
      if (!v.ok) warnings.push(...v.errors.map((e) => `${draft.title || 'Draft'}: ${e}`));
      return draft;
    });
    return { drafts: out, warnings };
  }

  return {
    /**
     * @param {string} rawUrl
     * @param {{ uid: string }} ctx
     * @returns {Promise<{ status: number, body: object }>}
     */
    async importUrl(rawUrl, { uid } = {}) {
      if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 2048) return err(400, 'invalid_url', 'Provide an absolute https:// URL (max 2048 characters).');
      let u;
      try {
        u = new URL(rawUrl.trim());
      } catch {
        return err(400, 'invalid_url', 'Provide an absolute https:// URL.');
      }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return err(400, 'invalid_url', 'Only https:// URLs can be imported.');

      // 2. Login wall: answer from the registry alone — no fetch, ever.
      if (isLoginWalledUrl(u.toString())) {
        return err(422, 'login_walled', LOGIN_WALLED_MESSAGE, { sourceId: sourceForUrl(u.toString())?.id || null });
      }

      // 3. Public ATS APIs.
      const gh = parseGreenhouseUrl(u);
      if (gh) {
        try {
          const { json } = await fetchJson(`${GREENHOUSE_API}/${encodeURIComponent(gh.board)}/jobs/${gh.id}?pay_transparency=true`, { timeoutMs: 8000, retries: 1, fetchImpl });
          return { status: 200, body: drafts([mapGreenhouseJob(json, gh.board)], { uid, label: 'Imported from Greenhouse' }) };
        } catch (e) {
          if (e.status === 404) return err(404, 'not_found', 'That Greenhouse job is no longer published.');
          log?.warn('greenhouse import failed', { error: e.message });
          return err(502, 'upstream_failed', 'Greenhouse did not respond. Try again shortly.');
        }
      }
      const lv = parseLeverUrl(u);
      if (lv) {
        try {
          const { json } = await fetchJson(`${leverApiBase(lv.region)}/${encodeURIComponent(lv.company)}/${lv.id}?mode=json`, { timeoutMs: 8000, retries: 1, fetchImpl });
          return { status: 200, body: drafts([mapLeverPosting(json, lv.company)], { uid, label: 'Imported from Lever' }) };
        } catch (e) {
          if (e.status === 404) return err(404, 'not_found', 'That Lever posting is no longer published.');
          log?.warn('lever import failed', { error: e.message });
          return err(502, 'upstream_failed', 'Lever did not respond. Try again shortly.');
        }
      }

      // 4. Generic page: SSRF-safe fetch → JSON-LD.
      if (u.protocol !== 'https:') return err(400, 'https_required', 'Only https:// pages can be imported.');
      let page;
      try {
        page = await safeFetchImpl(u.toString());
      } catch (e) {
        if (e instanceof SafeFetchError) {
          const map = {
            blocked_address: [422, 'blocked_destination', 'That address is not allowed.'],
            blocked_host: [422, 'blocked_destination', 'That address is not allowed.'],
            port_not_allowed: [422, 'blocked_destination', 'Only standard https ports are allowed.'],
            credentials_in_url: [400, 'invalid_url', 'URLs with embedded credentials are not allowed.'],
            protocol_not_allowed: [422, 'blocked_destination', 'Redirected to a non-https URL.'],
            unsupported_content_type: [422, 'unsupported_content', 'That URL is not an HTML page.'],
            too_large: [422, 'too_large', 'That page is larger than 2 MB.'],
            too_many_redirects: [422, 'too_many_redirects', 'That URL redirects too many times.'],
            timeout: [504, 'timeout', 'That page took too long to respond.'],
          };
          const [status, code, message] = map[e.code] || [502, 'fetch_failed', 'Could not fetch that page.'];
          return err(status, code, message);
        }
        log?.warn('url import fetch failed', { error: e.message });
        return err(502, 'fetch_failed', 'Could not fetch that page.');
      }

      const label = `Imported from ${new URL(page.url).hostname}`;
      const postings = findJobPostings(extractJsonLd(page.text));
      if (postings.length) {
        const inputs = postings.map((p) => {
          const input = core.jobPostingToInput(p);
          // Many sites entity-escape the HTML inside JSON-LD descriptions (&lt;p&gt;…).
          const description = /&lt;\/?[a-z]/i.test(input.description || '') ? core.decodeEntities(input.description) : input.description;
          return { ...input, description, externalUrl: input.externalUrl || page.url };
        });
        return { status: 200, body: drafts(inputs, { uid, label }) };
      }
      const meta = extractMeta(page.text);
      if (meta.title && meta.title.length >= 4) {
        const out = drafts([{ title: meta.title, description: meta.description, externalUrl: page.url }], { uid, label });
        out.warnings.unshift('No structured job data (schema.org JobPosting) found — this draft was built from the page title. Review every field.');
        return { status: 200, body: out };
      }
      return { status: 200, body: { drafts: [], warnings: ['No job posting found on that page. Paste the job text instead.'] } };
    },
  };
}
