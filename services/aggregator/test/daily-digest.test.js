import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildDailyDigests, renderDailyDigestEmail, sendDailyTechDigests } from '../src/alerts/daily-digest.js';
import { createJob } from '../src/core.js';
import { FirestoreClient } from '../src/firestore/client.js';
import { silentLogger } from '../src/log.js';
import { createFakeFirestore } from './helpers/fake-firestore.js';

const NOW = new Date('2026-12-05T14:00:00.000Z');
const FUTURE = '2027-12-31T23:59:59.000Z';

function setup() {
  const fake = createFakeFirestore();
  const fs = new FirestoreClient({ projectId: 'test-project', emulatorHost: 'fake:1', fetchImpl: fake.fetch });
  return { fake, fs };
}

describe('daily personalized tech email digest', () => {
  const vaCat6 = createJob({
    id: 'leta__cab1',
    title: 'Low-Voltage Cat6 Tech — Danville',
    applyMode: 'leta',
    sourceId: 'leta',
    sourceName: 'Leta',
    status: 'open',
    visibility: 'public',
    skills: ['cabling'],
    location: { city: 'Danville', state: 'VA', zip: '24541' },
    pay: { min: 180, period: 'job' },
    expiresAt: FUTURE,
  });

  const txPos = createJob({
    id: 'leta__pos_tx',
    title: 'POS Swap in Dallas',
    applyMode: 'leta',
    sourceId: 'leta',
    sourceName: 'Leta',
    status: 'open',
    visibility: 'public',
    skills: ['pos'],
    location: { city: 'Dallas', state: 'TX', zip: '75201' },
    pay: { min: 150, period: 'job' },
    expiresAt: FUTURE,
  });

  test('matches active field_tech profiles by skills/state/ZIP and respects opt-out & suspension', async () => {
    const { fake, fs } = setup();
    fake.set('users/tech1', { role: 'field_tech', displayName: 'Sam Rivera', state: 'VA', zip: '24541', skills: ['cabling'] });
    fake.set('users/techOptOut', { role: 'field_tech', displayName: 'No Email', state: 'VA', skills: ['cabling'], notificationPrefs: { job_alerts: false } });
    fake.set('users/techSuspended', { role: 'field_tech', displayName: 'Suspended', accountStatus: 'suspended', state: 'VA', skills: ['cabling'] });
    fake.set('users/client1', { role: 'customer', displayName: 'Retail Corp' });
    fake.set(`jobs/${vaCat6.id}`, vaCat6);
    fake.set(`jobs/${txPos.id}`, txPos);

    const { digests, techsScanned } = await buildDailyDigests({ fs, now: NOW });
    assert.equal(techsScanned, 3);
    assert.equal(digests.length, 1);
    assert.equal(digests[0].uid, 'tech1');
    assert.equal(digests[0].jobs[0].id, vaCat6.id);
  });

  test('renders 3-way CTA (web/app, reply email, phone/bot) and sends idempotently using Firebase Auth email only', async () => {
    const { fake, fs } = setup();
    fake.set('users/tech1', {
      role: 'field_tech',
      displayName: 'Sam Rivera',
      email: 'attacker-spoofed@evil.example', // must be ignored in favor of Firebase Auth
      state: 'VA',
      skills: ['cabling'],
    });
    fake.set(`jobs/${vaCat6.id}`, vaCat6);

    const rendered = renderDailyDigestEmail({ tech: { displayName: 'Sam Rivera', state: 'VA' }, jobs: [vaCat6], runDate: '2026-12-05' });
    assert.match(rendered.text, /\(470\) 252-6681/);
    assert.match(rendered.text, /support@leta\.repair/);
    assert.match(rendered.html, /bot|support/i);

    const sent = [];
    const fetchImpl = async (_url, init) => {
      sent.push({ headers: init.headers, body: JSON.parse(init.body) });
      return new Response('{"id":"email_digest_1"}', { status: 200 });
    };

    const res = await sendDailyTechDigests({
      fs,
      config: { publicSiteUrl: 'https://leta.repair', alerts: { resendApiKey: 're_test_123', emailFrom: 'Leta <support@leta.repair>' } },
      lookupAuthEmails: async () => new Map([['tech1', 'real-auth@example.com']]),
      fetchImpl,
      now: NOW,
      log: silentLogger,
    });

    assert.equal(res.notificationsWritten, 1);
    assert.equal(res.emailsSent, 1);
    assert.deepEqual(sent[0].body.to, ['real-auth@example.com']);
    assert.equal(sent[0].headers['idempotency-key'], 'daily-digest-2026-12-05-tech1');
    assert.equal(fake.get('users/tech1/notifications/digest-2026-12-05').type, 'daily_digest');
  });
});
