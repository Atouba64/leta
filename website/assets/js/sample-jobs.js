/**
 * SAMPLE listings — shown only when the live jobs feed is empty or unreachable
 * (APP_CONFIG.useSampleJobsWhenEmpty), always with a visible "Sample listings" notice and a
 * "Sample" badge on every card.
 *
 * Rules: only auto-ingest sources (sam-gov, ats-greenhouse, ats-lever, adzuna, rss-feeds) and
 * Leta. Never attribute sample listings to launchpad-only platforms. Employer/agency names
 * and solicitation numbers are visibly fictional. External links point to the source's
 * public search page (or nowhere), never to a made-up posting.
 */
import { createJob, getSource } from './core/index.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const samSearch = (keywords) => `https://sam.gov/search/?index=opp&keywords=${encodeURIComponent(keywords)}`;
const adzunaSearch = (q, where) => `https://www.adzuna.com/search?q=${encodeURIComponent(q)}&w=${encodeURIComponent(where)}`;

/** [sourceId, input, postedHoursAgo, expiresInDays?] */
const SEEDS = [
  ['leta', {
    externalId: 'sample-pos-lynchburg',
    title: 'POS terminal swap — 3 checkout lanes',
    description: 'Swap three Verifone payment terminals at a grocery store, test card + tap transactions with the store manager, and photo-document serial numbers. Equipment is shipped to site. Bring a laptop and console cable.',
    location: { city: 'Lynchburg', state: 'VA', zip: '24502' },
    pay: { min: 240, period: 'job' },
    schedule: { estHours: 3, durationLabel: 'Same week' },
    kind: 'gig',
    skills: ['pos'],
    requirements: ['Background check (within 12 months)', 'Laptop with console cable', 'Photo documentation via the Leta app'],
    poster: { name: 'Leta Dispatch', type: 'leta' },
    featured: true,
  }, 3],
  ['leta', {
    externalId: 'sample-wifi-roanoke',
    title: 'Install 6 Wi-Fi access points at a medical office',
    description: 'Mount and connect six ceiling access points (cabling already run), verify PoE, and run a quick walk-through coverage check with the office manager.',
    location: { city: 'Roanoke', state: 'VA', zip: '24011' },
    pay: { min: 45, period: 'hour' },
    schedule: { estHours: 5 },
    kind: 'gig',
    skills: ['wireless', 'networking'],
    requirements: ['Ladder (10 ft)', 'PoE tester'],
    poster: { name: 'Sample client — Valley Family Practice', type: 'client' },
  }, 9],
  ['leta', {
    externalId: 'sample-refresh-cville',
    title: 'Deskside tech refresh — 40 laptops over 2 weeks',
    description: 'Image, deploy and data-migrate 40 Windows 11 laptops for a law office. Daytime hours, coordinate with the office IT lead.',
    location: { city: 'Charlottesville', state: 'VA', zip: '22902' },
    pay: { min: 32, max: 38, period: 'hour' },
    schedule: { estHours: 70, durationLabel: '2 weeks' },
    kind: 'contract',
    skills: ['desktop'],
    requirements: ['Windows imaging experience', 'Business-casual dress'],
    poster: { name: 'Leta Dispatch', type: 'leta' },
  }, 20],
  ['leta', {
    externalId: 'sample-smarthands-richmond',
    title: 'Smart hands — rack and stack, Richmond colocation',
    description: 'Rack two servers and a switch, cable to the existing patch panel, label everything and provide photos. Remote engineer on the phone.',
    location: { city: 'Richmond', state: 'VA', zip: '23219' },
    pay: { min: 55, period: 'hour' },
    schedule: { estHours: 4 },
    kind: 'gig',
    skills: ['servers', 'cabling'],
    requirements: ['Data-center access badge issued on arrival', 'Steel-toe shoes'],
    poster: { name: 'Leta Dispatch', type: 'leta' },
  }, 30],
  ['leta', {
    externalId: 'sample-cameras-danville',
    title: 'Camera system service call — 8 cameras + NVR',
    description: 'Diagnose two offline cameras, replace one PoE injector, update NVR firmware and confirm 30-day retention.',
    location: { city: 'Danville', state: 'VA', zip: '24541' },
    pay: { min: 180, period: 'job' },
    schedule: { estHours: 2.5 },
    kind: 'gig',
    skills: ['security'],
    requirements: ['Own hand tools', 'Ladder'],
    poster: { name: 'Sample client — Dan River Storage', type: 'client' },
  }, 44],
  ['leta', {
    externalId: 'sample-helpdesk-remote',
    title: 'Remote help desk overflow — weekday evenings',
    description: 'Tier 1 phone + ticket support for a 60-seat MSP client, 5–9 pm ET weekdays. Microsoft 365 password resets, Teams and Outlook issues.',
    location: { remote: true },
    workType: 'remote',
    pay: { min: 24, period: 'hour' },
    schedule: { durationLabel: '3 months, renewable' },
    kind: 'contract',
    skills: ['helpdesk', 'cloud'],
    requirements: ['Quiet workspace and headset', 'Microsoft 365 admin experience'],
    poster: { name: 'Leta Dispatch', type: 'leta' },
  }, 60],
  ['leta', {
    externalId: 'sample-cabling-columbia',
    title: 'Low-voltage cabling — 24 Cat6 drops for a new branch',
    description: 'Pull, terminate, label and certify 24 Cat6 drops to an existing IDF. Lift on site. Results report required.',
    location: { city: 'Columbia', state: 'MD', zip: '21044' },
    pay: { min: 1450, period: 'job' },
    schedule: { estHours: 16, durationLabel: '2 days' },
    kind: 'gig',
    skills: ['cabling'],
    requirements: ['Cable certifier (Fluke DSX or similar)', 'BICSI Installer 1 preferred'],
    poster: { name: 'Leta Dispatch', type: 'leta' },
  }, 72],

  ['sam-gov', {
    externalId: 'SAMPLE-0001',
    title: 'Structured cabling upgrade — VA medical center (sample solicitation)',
    summary: 'Sources-sought notice for Cat6A structured cabling and fiber backbone upgrades. Small-business set-aside. NAICS 238210.',
    externalUrl: samSearch('structured cabling'),
    location: { city: 'Roanoke', state: 'VA' },
    kind: 'bid',
    skills: ['cabling'],
    identifiers: { solicitationNumber: 'SAMPLE-0001', naics: ['238210'] },
    poster: { name: 'Sample federal agency', type: 'agency' },
  }, 14, 12],
  ['sam-gov', {
    externalId: 'SAMPLE-0002',
    title: 'Network infrastructure maintenance (RFQ) — Maryland installation',
    summary: 'Request for quotation: preventive maintenance and break-fix for switches and wireless across 14 buildings. 12-month base + 2 option years.',
    externalUrl: samSearch('network maintenance'),
    location: { city: 'Fort Meade', state: 'MD' },
    kind: 'bid',
    skills: ['networking', 'wireless'],
    identifiers: { solicitationNumber: 'SAMPLE-0002', naics: ['541512'] },
    poster: { name: 'Sample federal agency', type: 'agency' },
  }, 26, 21],
  ['sam-gov', {
    externalId: 'SAMPLE-0003',
    title: 'IT field support services — Washington, DC field offices',
    summary: 'Combined synopsis/solicitation for on-call deskside and printer support at three DC field offices.',
    externalUrl: samSearch('IT field support'),
    location: { city: 'Washington', state: 'DC' },
    kind: 'bid',
    skills: ['desktop', 'printers'],
    identifiers: { solicitationNumber: 'SAMPLE-0003', naics: ['541519'] },
    poster: { name: 'Sample federal agency', type: 'agency' },
  }, 50, 9],
  ['sam-gov', {
    externalId: 'SAMPLE-0004',
    title: 'Audio-visual equipment install — federal courthouse (sample)',
    summary: 'Install and commission courtroom displays, microphones and a control system. Site visit scheduled; questions due in 7 days.',
    externalUrl: samSearch('audio visual installation'),
    location: { city: 'Atlanta', state: 'GA' },
    kind: 'bid',
    skills: ['av'],
    identifiers: { solicitationNumber: 'SAMPLE-0004', naics: ['238210'] },
    poster: { name: 'Sample federal agency', type: 'agency' },
  }, 80, 25],

  ['ats-greenhouse', {
    externalId: 'sample-gh-fst-richmond',
    title: 'Field Service Technician — Richmond, VA',
    summary: 'Travel to client sites across central Virginia for break-fix on desktops, printers and network gear. Company vehicle and fuel card.',
    location: { city: 'Richmond', state: 'VA' },
    pay: { min: 24, max: 30, period: 'hour' },
    kind: 'job',
    skills: ['desktop', 'printers', 'networking'],
    poster: { name: 'Sample employer — Riverbend Managed IT', type: 'company' },
  }, 6],
  ['ats-greenhouse', {
    externalId: 'sample-gh-travel-atlanta',
    title: 'IT Field Technician (travel) — Atlanta, GA',
    summary: 'Regional travel role supporting retail rollouts across the Southeast. Per diem plus overtime.',
    location: { city: 'Atlanta', state: 'GA' },
    pay: { min: 55000, max: 65000, period: 'year' },
    kind: 'job',
    skills: ['pos', 'networking'],
    poster: { name: 'Sample employer — Peachtree Field Services', type: 'company' },
  }, 18],
  ['ats-greenhouse', {
    externalId: 'sample-gh-nfe-baltimore',
    title: 'Network Field Engineer — Baltimore, MD',
    summary: 'Install and troubleshoot SD-WAN and Meraki deployments for healthcare clients. CCNA preferred.',
    location: { city: 'Baltimore', state: 'MD' },
    pay: { min: 70000, max: 85000, period: 'year' },
    kind: 'job',
    skills: ['networking', 'wireless'],
    poster: { name: 'Sample employer — Harborline Networks', type: 'company' },
  }, 40],

  ['ats-lever', {
    externalId: 'sample-lever-desktop-rockville',
    title: 'Desktop Support Technician — 6 month contract, Rockville, MD',
    summary: '6 month contract supporting a Windows 11 migration for a biotech campus. W-2 or C2C.',
    location: { city: 'Rockville', state: 'MD' },
    pay: { min: 28, period: 'hour' },
    kind: 'contract',
    skills: ['desktop', 'cloud'],
    poster: { name: 'Sample employer — Potomac Tech Staffing', type: 'company' },
  }, 11],
  ['ats-lever', {
    externalId: 'sample-lever-lv-dc',
    title: 'Low Voltage Technician — Washington, DC',
    summary: 'Commercial low-voltage installs: access control, cameras and structured cabling. Full-time with benefits.',
    location: { city: 'Washington', state: 'DC' },
    pay: { min: 26, max: 32, period: 'hour' },
    kind: 'job',
    skills: ['cabling', 'security'],
    poster: { name: 'Sample employer — Capitol Low Voltage', type: 'company' },
  }, 36],

  ['adzuna', {
    externalId: 'sample-adz-pos-savannah',
    title: 'POS Field Technician — Savannah, GA',
    summary: 'Contract field role installing and servicing restaurant POS systems across coastal Georgia.',
    externalUrl: adzunaSearch('POS field technician', 'Savannah, GA'),
    location: { city: 'Savannah', state: 'GA' },
    pay: { min: 27, period: 'hour' },
    kind: 'contract',
    skills: ['pos'],
    poster: { name: 'Sample employer — Coastal POS Partners', type: 'company' },
  }, 8],
  ['adzuna', {
    externalId: 'sample-adz-helpdesk-remote',
    title: 'Help Desk Technician — remote (US)',
    summary: 'Remote tier 1/2 support for a multi-site retailer. Rotating weekends.',
    externalUrl: adzunaSearch('help desk technician remote', 'United States'),
    location: { remote: true },
    workType: 'remote',
    pay: { min: 20, max: 24, period: 'hour' },
    kind: 'job',
    skills: ['helpdesk'],
    poster: { name: 'Sample employer — Brightline Retail IT', type: 'company' },
  }, 28],
  ['adzuna', {
    externalId: 'sample-adz-smarthands-cville',
    title: 'Smart Hands Technician — Charlottesville, VA (contract)',
    summary: 'On-call smart hands for a regional data center: reseats, cabling, swaps. Long-term contract.',
    externalUrl: adzunaSearch('smart hands technician', 'Charlottesville, VA'),
    location: { city: 'Charlottesville', state: 'VA' },
    pay: { min: 40, period: 'hour' },
    kind: 'contract',
    skills: ['servers'],
    poster: { name: 'Sample employer — Blue Ridge Data Centers', type: 'company' },
  }, 55],

  ['rss-feeds', {
    externalId: 'sample-rss-ifb-danville',
    title: 'Invitation for Bid: wireless network upgrade — sample school division',
    summary: 'Public school division seeks bids to replace 120 access points and controllers. Mandatory pre-bid meeting.',
    location: { city: 'Danville', state: 'VA' },
    kind: 'bid',
    skills: ['wireless', 'networking'],
    poster: { name: 'Sample public schools', type: 'agency' },
  }, 22, 16],
  ['rss-feeds', {
    externalId: 'sample-rss-rfp-savannah',
    title: 'RFP: security camera replacement — sample county government',
    summary: 'County seeks proposals to replace analog CCTV at 9 facilities with IP cameras and a central VMS.',
    location: { city: 'Savannah', state: 'GA' },
    kind: 'bid',
    skills: ['security'],
    poster: { name: 'Sample county government', type: 'agency' },
  }, 64, 30],
];

let cached = null;

/** Build the sample listings (postedAt relative to now so they look current). */
export function sampleJobs() {
  if (cached) return cached;
  const now = Date.now();
  cached = SEEDS.map(([sourceId, input, hoursAgo, expiresInDays]) => {
    const source = getSource(sourceId);
    const job = createJob(
      {
        ...input,
        location: { remote: false, ...input.location },
        sourceId,
        status: 'open',
        visibility: 'public',
        postedAt: new Date(now - hoursAgo * HOUR).toISOString(),
        expiresAt: expiresInDays ? new Date(now + expiresInDays * DAY).toISOString() : null,
      },
      source,
    );
    job.sample = true;
    return job;
  });
  return cached;
}

export const SAMPLE_NOTICE = 'Sample listings — live jobs from public feeds and Leta clients will appear here as they are published.';
