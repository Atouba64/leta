import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import ashby from '../src/connectors/ashby.js';
import dcOcp, { cleanDcText, groupDcFeatures } from '../src/connectors/dc-ocp.js';
import { getConnector } from '../src/connectors/index.js';
import montgomeryMd from '../src/connectors/montgomery-md.js';
import smartrecruiters from '../src/connectors/smartrecruiters.js';
import { createJob, getSource, validateJob } from '../src/core.js';
import { resolveSourceConfig } from '../src/ingest/config.js';
import { ctxFor, fakeHttp, httpError } from './helpers/fixtures.js';

const EXTRA_SOURCES = {
  ashby: {
    id: 'ats-ashby',
    name: 'Employer boards (Ashby)',
    category: 'ats_public_board',
    access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' },
    connector: { type: 'ashby', minIntervalMinutes: 120, boards: [], boardsEnv: 'ASHBY_BOARDS' },
  },
  smartrecruiters: {
    id: 'ats-smartrecruiters',
    name: 'Employer boards (SmartRecruiters)',
    category: 'ats_public_board',
    access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' },
    connector: { type: 'smartrecruiters', minIntervalMinutes: 120, companies: [], companiesEnv: 'SMARTRECRUITERS_COMPANIES' },
  },
  dc_ocp: {
    id: 'dc-ocp',
    name: 'DC OCP',
    category: 'state_procurement',
    defaultKind: 'bid',
    access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' },
    connector: { type: 'dc_ocp', minIntervalMinutes: 180, feedUrl: 'https://maps2.dcgis.dc.gov/query?f=json' },
  },
  montgomery_md: {
    id: 'montgomery-county-md-solicitations',
    name: 'Montgomery County MD',
    category: 'local_procurement',
    defaultKind: 'bid',
    access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' },
    connector: { type: 'montgomery_md', minIntervalMinutes: 180, feedUrl: 'https://data.montgomerycountymd.gov/resource/di6a-s568.json' },
  },
};

describe('connector registry', () => {
  test('registers ashby, smartrecruiters, dc_ocp and montgomery_md alongside core sources', () => {
    for (const type of ['sam', 'greenhouse', 'lever', 'ashby', 'smartrecruiters', 'dc_ocp', 'montgomery_md', 'adzuna', 'rss']) {
      assert.ok(getConnector(type), `missing connector ${type}`);
    }
    assert.ok(getSource('south-carolina-scbo'));
    assert.ok(getSource('north-carolina-evp'));
    assert.ok(getSource('dc-ocp')?.connector?.type === 'dc_ocp');
    assert.ok(getSource('montgomery-county-md-solicitations')?.connector?.type === 'montgomery_md');
  });
});

describe('ashby connector', () => {
  test('skips unlisted openings, maps compensation, employmentType, and clean US locations', async () => {
    const config = resolveSourceConfig(EXTRA_SOURCES.ashby, {}, { ASHBY_BOARDS: 'crusoe,missing,bad/slug' }, ashby);
    const http = fakeHttp([
      [
        (u) => u === 'https://api.ashbyhq.com/posting-api/job-board/crusoe?includeCompensation=true',
        {
          jobs: [
            {
              id: 'a1',
              title: '1099 Field Data Center Technician',
              employmentType: 'Contract',
              workplaceType: 'OnSite',
              isListed: true,
              isRemote: false,
              location: 'Atlanta, GA - US',
              secondaryLocations: [{ location: 'Charlotte, NC - US' }],
              publishedAt: '2026-12-04T14:00:00.000Z',
              jobUrl: 'https://jobs.ashbyhq.com/crusoe/a1',
              descriptionPlain: 'Rack servers, fiber patching, smart hands.',
              compensation: {
                compensationTierSummary: '$38 - $46 / hr',
                summaryComponents: [{ compensationType: 'Salary', interval: '1 HOUR', currencyCode: 'USD', minValue: 38, maxValue: 46 }],
              },
            },
            {
              id: 'hidden',
              title: 'Hidden Internal Req',
              isListed: false,
              jobUrl: 'https://jobs.ashbyhq.com/crusoe/hidden',
            },
          ],
        },
      ],
      [(u) => u.includes('/job-board/missing'), httpError(404)],
    ]);

    const out = await ashby.fetch(ctxFor({ source: EXTRA_SOURCES.ashby, config, http }));
    assert.equal(out.complete, true);
    assert.equal(out.items.length, 1);
    const job = createJob(out.items[0], EXTRA_SOURCES.ashby);
    assert.equal(validateJob(job).ok, true, validateJob(job).errors.join(', '));
    assert.equal(job.kind, 'contract');
    assert.equal(job.workType, 'onsite');
    assert.deepEqual([job.location.city, job.location.state], ['Atlanta', 'GA']);
    assert.deepEqual([job.pay.min, job.pay.max, job.pay.period], [38, 46, 'hour']);
    assert.ok(job.skills.includes('servers'));
  });
});

describe('smartrecruiters connector', () => {
  test('maps regional locations, contract type, and handles pagination', async () => {
    const config = resolveSourceConfig(
      EXTRA_SOURCES.smartrecruiters,
      {},
      { SMARTRECRUITERS_COMPANIES: 'FieldCo', SMARTRECRUITERS_MAX_PAGES: '2' },
      smartrecruiters
    );
    const page0 = Array.from({ length: 100 }, (_, i) => ({
      id: `p${i}`,
      name: i === 0 ? 'Low Voltage Installer - 1099' : `Tech ${i}`,
      company: { identifier: 'FieldCo', name: 'FieldCo Services' },
      releasedDate: '2026-12-03T10:00:00Z',
      typeOfEmployment: { id: 'contract', label: 'Contract' },
      function: { label: 'Field Operations' },
      location: { city: 'charlotte', region: 'NC', postalCode: '28202', country: 'us', remote: false, hybrid: false, fullLocation: 'Charlotte, NC, US' },
    }));
    const http = fakeHttp([
      [(u) => u.includes('offset=0'), { offset: 0, limit: 100, totalFound: 101, content: page0 }],
      [(u) => u.includes('offset=100'), { offset: 100, limit: 100, totalFound: 101, content: [
        {
          id: 'p100',
          name: 'POS Support Tech',
          company: { identifier: 'FieldCo', name: 'FieldCo Services' },
          releasedDate: '2026-12-04T10:00:00Z',
          typeOfEmployment: { id: 'permanent', label: 'Full-time' },
          location: { city: 'Columbia', region: 'SC', country: 'us', remote: false, hybrid: true },
        },
      ] }],
    ]);

    const out = await smartrecruiters.fetch(ctxFor({ source: EXTRA_SOURCES.smartrecruiters, config, http }));
    assert.equal(out.complete, true);
    assert.equal(out.items.length, 101);
    const first = createJob(out.items[0], EXTRA_SOURCES.smartrecruiters);
    assert.equal(validateJob(first).ok, true, validateJob(first).errors.join(', '));
    assert.equal(first.externalUrl, 'https://jobs.smartrecruiters.com/FieldCo/p0');
    assert.equal(first.kind, 'contract');
    assert.deepEqual([first.location.city, first.location.state, first.location.zip], ['Charlotte', 'NC', '28202']);
    const last = createJob(out.items[100], EXTRA_SOURCES.smartrecruiters);
    assert.equal(last.workType, 'hybrid');
    assert.equal(last.location.state, 'SC');
  });
});

describe('dc-ocp connector', () => {
  test('cleans control characters, deduplicates by SOLICITATIONNUMBER, merges NIGP codes', async () => {
    const config = resolveSourceConfig(EXTRA_SOURCES.dc_ocp, {}, {}, dcOcp);
    const features = [
      {
        attributes: {
          OBJECT_ID: 1,
          SOLICITATIONNUMBER: 'DCKA\x1A2027\x1AQ\x1A0018 ',
          SOLICITATIONTITLE: 'Structured Cabling & Access Control Upgrades',
          AGENCY_NAME: 'Office of the CTO',
          NIGPCODE: '91500',
          NIGPCODEDESCRIPTION: 'Communication & Media',
          MARKETTYPE: 'Open',
          SUBCONTRACTING_REQ: '35%',
          WORKSITELOCATION: '200 I St SE, Washington, DC',
          PICKUPLOCATION: 'https://contracts.ocp.dc.gov/solicitations/view/18',
          ISSUANCEDATE: 1796428800000,
          CLOSEDATE: 1798070400000,
          SYNOPSIS: 'Install Cat6A\x1Acabling across District buildings.',
        },
      },
      {
        attributes: {
          OBJECT_ID: 2,
          SOLICITATIONNUMBER: 'DCKA\x1A2027\x1AQ\x1A0018 ',
          SOLICITATIONTITLE: 'Structured Cabling & Access Control Upgrades',
          AGENCY_NAME: 'Office of the CTO',
          NIGPCODE: '93600',
          NIGPCODEDESCRIPTION: 'Security & Alarm Systems',
          MARKETTYPE: 'Open',
          SUBCONTRACTING_REQ: '35%',
        },
      },
    ];

    assert.equal(cleanDcText('A\x1AB  C'), 'A B C');
    assert.equal(groupDcFeatures(features).length, 1);

    const out = await dcOcp.fetch(ctxFor({
      source: EXTRA_SOURCES.dc_ocp,
      config,
      http: fakeHttp([[() => true, { exceededTransferLimit: false, features }]]),
    }));
    assert.equal(out.complete, true);
    assert.equal(out.items.length, 1);
    const job = createJob(out.items[0], EXTRA_SOURCES.dc_ocp);
    assert.equal(validateJob(job).ok, true, validateJob(job).errors.join(', '));
    assert.equal(job.kind, 'bid');
    assert.equal(job.applyMode, 'external_guided');
    assert.equal(job.identifiers.solicitationNumber, 'DCKA 2027 Q 0018');
    assert.equal(job.location.state, 'DC');
    assert.match(job.summary, /93600/);
    assert.doesNotMatch(job.summary, /\x1A/);
  });

  test('marks run incomplete when ArcGIS returns error object', async () => {
    const config = resolveSourceConfig(EXTRA_SOURCES.dc_ocp, {}, {}, dcOcp);
    const out = await dcOcp.fetch(ctxFor({
      source: EXTRA_SOURCES.dc_ocp,
      config,
      http: fakeHttp([[() => true, { error: { code: 500, message: 'service busy' } }]]),
    }));
    assert.equal(out.complete, false);
    assert.match(out.warnings[0], /service busy/);
  });
});

describe('montgomery-md connector', () => {
  test('filters cancelled rows, anchors calendar dates, sets MD location', async () => {
    const config = resolveSourceConfig(EXTRA_SOURCES.montgomery_md, {}, {}, montgomeryMd);
    const rows = [
      {
        status: 'Active',
        type: 'RFP',
        number: '1198801',
        description: 'Campus Wi-Fi and Low-Voltage Switch Installation',
        issuancedate: '2026-12-01T00:00:00.000',
        closingdate: '2026-12-22T00:00:00.000',
        cancelledpostponed: 'N',
        lsbrpindicator: 'Y',
        department: 'Technology & Enterprise Business Solutions',
        deptcontact: 'Jane Buyer',
      },
      {
        status: 'Active',
        type: 'IFB',
        number: '1198802',
        description: 'Cancelled Request',
        cancelledpostponed: 'Cancelled',
      },
    ];
    const out = await montgomeryMd.fetch(ctxFor({
      source: EXTRA_SOURCES.montgomery_md,
      config,
      http: fakeHttp([[() => true, rows]]),
    }));
    assert.equal(out.complete, true);
    assert.equal(out.items.length, 1);
    const job = createJob(out.items[0], EXTRA_SOURCES.montgomery_md);
    assert.equal(validateJob(job).ok, true, validateJob(job).errors.join(', '));
    assert.equal(job.location.state, 'MD');
    assert.equal(job.location.city, 'Rockville');
    assert.equal(job.kind, 'bid');
    assert.equal(job.expiresAt, '2026-12-23T04:59:59.000Z');
    assert.ok(job.skills.includes('wireless'));
  });
});
