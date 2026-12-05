/**
 * Firebase Storage rules tests (cross-service rules read staff/{uid} from Firestore).
 */
const { describe, test, before, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { ref, uploadString, getBytes, deleteObject } = require('firebase/storage');
const { doc, setDoc } = require('firebase/firestore');

let env;
const root = path.join(__dirname, '..', '..');
const vetter = { role: 'staff', staffTitle: 'tech_success', perms: ['dashboard.view', 'techs.vet'] };
const storage = (uid, claims) => (uid ? env.authenticatedContext(uid, claims).storage() : env.unauthenticatedContext().storage());
const pdf = { contentType: 'application/pdf' };

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-leta',
    firestore: { rules: fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8') },
    storage: { rules: fs.readFileSync(path.join(root, 'storage.rules'), 'utf8') },
  });
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'staff/vetter1'), { uid: 'vetter1', title: 'tech_success', active: true });
    await uploadString(ref(ctx.storage(), 'users/tech1/vetting/coi.pdf'), 'pdf', 'raw', pdf);
    await uploadString(ref(ctx.storage(), 'users/tech1/public/avatar.png'), 'png', 'raw', { contentType: 'image/png' });
  });
});
after(() => env.cleanup());

describe('storage', () => {
  test('vetting documents are private to the owner and vetting staff', async () => {
    await assertSucceeds(getBytes(ref(storage('tech1'), 'users/tech1/vetting/coi.pdf')));
    await assertSucceeds(getBytes(ref(storage('vetter1', vetter), 'users/tech1/vetting/coi.pdf')));
    await assertFails(getBytes(ref(storage('client1'), 'users/tech1/vetting/coi.pdf')));
    await assertFails(getBytes(ref(storage('forged', vetter), 'users/tech1/vetting/coi.pdf')), 'claims without an active staff record');
    await assertFails(getBytes(ref(storage(), 'users/tech1/vetting/coi.pdf')));
  });

  test('owners upload their own documents only, PDFs/images under 10 MB', async () => {
    await assertSucceeds(uploadString(ref(storage('tech1'), 'users/tech1/vetting/w9.pdf'), 'pdf', 'raw', pdf));
    await assertFails(uploadString(ref(storage('client1'), 'users/tech1/vetting/w9.pdf'), 'pdf', 'raw', pdf));
    await assertFails(uploadString(ref(storage('tech1'), 'users/tech1/vetting/run.sh'), '#!/bin/sh', 'raw', { contentType: 'text/x-sh' }));
    await assertSucceeds(deleteObject(ref(storage('tech1'), 'users/tech1/vetting/w9.pdf')));
  });

  test('public profile media is visible to signed-in users', async () => {
    await assertSucceeds(getBytes(ref(storage('client1'), 'users/tech1/public/avatar.png')));
    await assertFails(getBytes(ref(storage(), 'users/tech1/public/avatar.png')));
    await assertFails(uploadString(ref(storage('tech1'), 'users/tech1/public/doc.pdf'), 'pdf', 'raw', pdf), 'images only');
  });
});
