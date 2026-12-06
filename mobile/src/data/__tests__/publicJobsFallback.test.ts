import {
  fetchPublicJobsFallback,
  mapAshbyResponse,
  mapDcOcpResponse,
  mapGreenhouseResponse,
  mapMontgomeryResponse,
  mapSmartRecruitersResponse,
} from '@/data/publicJobsFallback';

jest.mock('@/lib/storage', () => ({
  kv: {
    getJSON: jest.fn().mockResolvedValue(null),
    setJSON: jest.fn().mockResolvedValue(undefined),
  },
}));

describe('publicJobsFallback', () => {
  it('groups DC OCP features by solicitation number and keeps IT solicitations only', () => {
    const jobs = mapDcOcpResponse({
      features: [
        {
          attributes: {
            OBJECT_ID: 1,
            SOLICITATIONNUMBER: 'DCPO\x1A2027\x1A001',
            SOLICITATIONTITLE: 'Structured Cat6 Cabling & Switch Installation',
            AGENCY_NAME: 'OCTO',
            NIGPCODE: '915',
            NIGPCODEDESCRIPTION: 'Information Technology Cabling',
            SYNOPSIS: 'Install Cat6 drops across DC municipal building.',
          },
        },
        {
          attributes: {
            OBJECT_ID: 2,
            SOLICITATIONNUMBER: 'DCPO\x1A2027\x1A001',
            SOLICITATIONTITLE: 'Structured Cat6 Cabling & Switch Installation',
            NIGPCODE: '920',
            NIGPCODEDESCRIPTION: 'Network Hardware Support',
          },
        },
        {
          attributes: {
            OBJECT_ID: 3,
            SOLICITATIONNUMBER: 'DCKA-999',
            SOLICITATIONTITLE: 'Snow Plowing & Salt Spreading Services',
            NIGPCODEDESCRIPTION: 'Road Maintenance',
          },
        },
      ],
    });

    expect(jobs).toHaveLength(1);
    expect(jobs[0].kind).toBe('bid');
    expect(jobs[0].applyMode).toBe('external_guided');
    expect(jobs[0].location.state).toBe('DC');
    expect(jobs[0].title).toContain('Cat6 Cabling');
  });

  it('skips cancelled Montgomery County MD solicitations and maps open IT rows', () => {
    const jobs = mapMontgomeryResponse([
      {
        number: '112233',
        description: 'Enterprise Wi-Fi & Network Support Contract',
        department: 'Technology Services',
        status: 'Open',
        cancelledpostponed: '',
        issuancedate: '2026-12-01T00:00:00',
      },
      {
        number: '445566',
        description: 'Network Support Cancelled Notice',
        department: 'Technology Services',
        status: 'Open',
        cancelledpostponed: 'Cancelled',
      },
    ]);

    expect(jobs).toHaveLength(1);
    expect(jobs[0].location.state).toBe('MD');
    expect(jobs[0].kind).toBe('bid');
  });

  it('filters US IT/field roles across Greenhouse, Ashby, and SmartRecruiters', () => {
    const gh = mapGreenhouseResponse(
      {
        jobs: [
          {
            id: 101,
            title: 'Field Service Technician (Contract)',
            location: { name: 'Atlanta, GA' },
            absolute_url: 'https://boards.greenhouse.io/acme/jobs/101',
          },
          {
            id: 102,
            title: 'Field Support Specialist',
            location: { name: 'London, UK' },
            absolute_url: 'https://boards.greenhouse.io/acme/jobs/102',
          },
        ],
      },
      'acme'
    );
    expect(gh).toHaveLength(1);
    expect(gh[0].kind).toBe('contract');
    expect(gh[0].location.state).toBe('GA');

    const ash = mapAshbyResponse(
      {
        jobs: [
          {
            id: 'a1',
            title: 'Data Center Network Technician',
            location: 'Ashburn, VA - US',
            employmentType: 'Contract',
            workplaceType: 'Onsite',
            jobUrl: 'https://jobs.ashbyhq.com/crusoe/a1',
            compensation: { compensationTierSummary: '$42/hr' },
          },
          {
            id: 'a2',
            title: 'VP, Data Center Power & Site Development',
            location: 'Atlanta, GA - US',
            employmentType: 'FullTime',
            jobUrl: 'https://jobs.ashbyhq.com/crusoe/a2',
          },
          {
            id: 'a3',
            title: 'Senior Technical Program Manager, Data Center',
            location: 'Ashburn, VA - US',
            employmentType: 'FullTime',
            jobUrl: 'https://jobs.ashbyhq.com/crusoe/a3',
          },
        ],
      },
      'crusoe'
    );
    expect(ash).toHaveLength(1);
    expect(ash[0].location.state).toBe('VA');
    expect(ash[0].kind).toBe('contract');

    const sr = mapSmartRecruitersResponse(
      {
        content: [
          {
            id: 's1',
            name: 'Smart Home Security Installer Technician',
            location: { city: 'Charlotte', region: 'NC', remote: false },
            typeOfEmployment: { id: 'contract', label: 'Contractor' },
          },
          {
            id: 's2',
            name: 'Enterprise Account Executive',
            location: { city: 'Provo', region: 'UT' },
          },
        ],
      },
      'Vivint'
    );
    expect(sr).toHaveLength(1);
    expect(sr[0].location.state).toBe('NC');
    expect(sr[0].kind).toBe('contract');
  });

  it('survives partial endpoint failures and prioritizes regional & contract/bid opportunities', async () => {
    const mockFetch = jest.fn(async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s.includes('dcgis')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            features: [
              {
                attributes: {
                  OBJECT_ID: 1,
                  SOLICITATIONNUMBER: 'DC-IT-1',
                  SOLICITATIONTITLE: 'Campus Fiber & Network Upgrade',
                },
              },
            ],
          }),
        } as Response;
      }
      if (s.includes('smartrecruiters')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            content: [
              {
                id: 'sr-wa',
                name: 'IT Field Technician',
                location: { city: 'Seattle', region: 'WA' },
                typeOfEmployment: { id: 'permanent', label: 'Full-time' },
              },
            ],
          }),
        } as Response;
      }
      throw new Error('upstream timeout');
    });

    const jobs = await fetchPublicJobsFallback({ fetchImpl: mockFetch, persistCache: false });
    expect(jobs.length).toBeGreaterThanOrEqual(2);
    expect(jobs[0].sourceId).toBe('dc-ocp');
  });
});
