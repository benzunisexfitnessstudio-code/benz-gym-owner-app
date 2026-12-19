'use strict';

const crypto = require('crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

const PROJECT = 'demo-benz-gym-permanent-id';
const OWNER_UID = 'd19ZegLqjRS8kD9wA7PaMWRJljG2';
const AUTH_HOST = '127.0.0.1:9199';
const FUNCTIONS_BASE = `http://127.0.0.1:5001/${PROJECT}/asia-south1`;

process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST;
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8180';

const app = initializeApp({ projectId: PROJECT });
const db = getFirestore(app);
const auth = getAuth(app);

const profiles = db.collection('gymData/permanentMembers/items');
const indexes = db.collection('gymData/memberPhoneIndex/items');
const memberships = db.collection('gymData/members/items');
const payments = db.collection('gymData/payments/items');
const counter = db.doc('gymData/memberIdCounter/items/current');

const tag = `PHONE_CHANGE_${Date.now()}`;
const phone = () => `9${String(crypto.randomInt(100000000, 999999999))}`;
const phones = [phone(), phone(), phone(), phone()];

const createdProfiles = new Set();
const createdMemberships = new Set();
const createdIndexes = new Set();
const createdPayments = new Set();

let counterCreated = false;
let passed = 0;
let failed = 0;

function indexId(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function report(label, ok, detail = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${label}${detail ? ' | ' + detail : ''}`);
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function getOwnerToken() {
  const customToken = await auth.createCustomToken(OWNER_UID);
  const response = await fetch(
    `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: customToken, returnSecureToken: true })
    }
  );
  const body = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(body));
  return body.idToken;
}

async function callFunction(token, name, data) {
  const response = await fetch(`${FUNCTIONS_BASE}/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ data })
  });

  const body = await response.json();

  if (!response.ok || body.error) {
    const error = new Error(body.error?.message || `HTTP ${response.status}`);
    error.code = body.error?.status || response.status;
    throw error;
  }

  return body.result;
}

async function expectFailure(label, expected, action) {
  try {
    await action();
    report(label, false, 'Unexpected success');
  } catch (error) {
    const actual = String(error.code || '').toLowerCase().replace(/_/g, '-');
    const wanted = expected.toLowerCase().replace(/_/g, '-');
    report(label, actual.includes(wanted), `Received ${actual || error.message}`);
  }
}

(async () => {
  try {
    console.log('===== PHONE CHANGE TEST PRE-FLIGHT =====');

    const [profileSnap, indexSnap, counterSnap, planSnap] = await Promise.all([
      profiles.get(),
      indexes.get(),
      counter.get(),
      db.doc('gymData/plans/items/monthly').get()
    ]);

    if (profileSnap.size || indexSnap.size || counterSnap.exists) {
      throw new Error('Emulator is not clean. Test stopped without changing data.');
    }
    if (!planSnap.exists) throw new Error('Monthly plan missing.');

    for (const p of phones) {
      const id = indexId(p);
      const indexSnap = await indexes.doc(id).get();
      const existing = await profiles.get();
      if (indexSnap.exists || existing.docs.some(d => d.data().phone === p)) {
        throw new Error('Generated test phone already exists. Stopped safely.');
      }
    }

    const token = await getOwnerToken();

    await counter.create({
      prefix: 'BENZ',
      lastNumber: 581,
      updatedAt: new Date().toISOString(),
      updatedByUid: OWNER_UID
    });
    counterCreated = true;

    console.log('\n===== TEST SETUP: CREATE TWO PROFILES =====');

    const first = await callFunction(token, 'createMember', {
      member: {
        name: `${tag} MEMBER A`,
        phone: phones[0],
        planId: 'monthly',
        start: '2026-11-15',
        expiry: '2026-12-15',
        fee: 1200,
        notes: tag
      }
    });

    createdProfiles.add(first.permanentMemberId);
    createdMemberships.add(first.membership.id);
    createdIndexes.add(indexId(phones[0]));

    const second = await callFunction(token, 'createMember', {
      member: {
        name: `${tag} MEMBER B`,
        phone: phones[1],
        planId: 'monthly',
        start: '2026-11-15',
        expiry: '2026-12-15',
        fee: 1200,
        notes: tag
      }
    });

    createdProfiles.add(second.permanentMemberId);
    createdMemberships.add(second.membership.id);
    createdIndexes.add(indexId(phones[1]));

    report(
      'Two isolated permanent profiles created',
      first.permanentMemberId !== second.permanentMemberId
    );

    const profileId = first.permanentMemberId;
    const profileRef = profiles.doc(profileId);
    const membershipRef = memberships.doc(first.membership.id);

    const paymentId = `phone-change-test-${Date.now()}`;
    const paymentRef = payments.doc(paymentId);
    const paymentFixture = {
      memberId: first.membership.id,
      amount: 250,
      date: '2026-11-15',
      method: 'Cash',
      reference: tag,
      notes: 'Phone change preservation test'
    };
    await paymentRef.create(paymentFixture);
    createdPayments.add(paymentId);

    const membershipBefore = (await membershipRef.get()).data();
    const paymentBefore = (await paymentRef.get()).data();

    console.log('\n===== TEST 1: CHANGE TO UNUSED PHONE =====');

    const changed = await callFunction(token, 'updatePermanentMemberPhone', {
      permanentMemberId: profileId,
      newPhone: phones[2]
    });

    createdIndexes.add(indexId(phones[2]));

    const [profileAfter, oldIndex, newIndex] = await Promise.all([
      profileRef.get(),
      indexes.doc(indexId(phones[0])).get(),
      indexes.doc(indexId(phones[2])).get()
    ]);

    report(
      'Phone change retains the original Permanent Member ID',
      changed.permanentMemberId === profileId &&
      profileAfter.data().id === profileId
    );

    report(
      'Profile now stores the new phone number',
      profileAfter.data().phone === phones[2]
    );

    report(
      'Old index deleted and new index points to same ID',
      !oldIndex.exists &&
      newIndex.exists &&
      newIndex.data().permanentMemberId === profileId &&
      newIndex.data().normalizedPhone === phones[2]
    );

    console.log('\n===== TEST 2: SAME NORMALIZED PHONE =====');

    const formatted = await callFunction(token, 'updatePermanentMemberPhone', {
      permanentMemberId: profileId,
      newPhone: `+91 ${phones[2]}`
    });

    const formattedIndex = await indexes.doc(indexId(phones[2])).get();

    report(
      'Same normalized number does not replace the index',
      formatted.indexChanged === false &&
      formattedIndex.exists &&
      formattedIndex.data().permanentMemberId === profileId
    );

    console.log('\n===== TEST 3: NUMBER OWNED BY ANOTHER PROFILE =====');

    await expectFailure(
      'Changing to another profile phone is rejected',
      'already-exists',
      () => callFunction(token, 'updatePermanentMemberPhone', {
        permanentMemberId: profileId,
        newPhone: phones[1]
      })
    );

    const afterDuplicateAttempt = (await profileRef.get()).data();

    report(
      'Rejected duplicate leaves original profile unchanged',
      afterDuplicateAttempt.phone === `+91 ${phones[2]}` &&
      afterDuplicateAttempt.id === profileId
    );

    console.log('\n===== TEST 4: MISSING OLD INDEX =====');

    await indexes.doc(indexId(phones[2])).delete();

    await expectFailure(
      'Missing old index stops phone change safely',
      'failed-precondition',
      () => callFunction(token, 'updatePermanentMemberPhone', {
        permanentMemberId: profileId,
        newPhone: phones[3]
      })
    );

    const afterMissingIndexAttempt = (await profileRef.get()).data();
    const unintendedNewIndex = await indexes.doc(indexId(phones[3])).get();

    report(
      'Missing-index failure changes neither profile nor new index',
      afterMissingIndexAttempt.phone === `+91 ${phones[2]}` &&
      !unintendedNewIndex.exists
    );

    console.log('\n===== TEST 5: FUTURE REGISTRATION MATCH =====');

    // Restore the test index so the next lookup checks the normal happy path.
    await indexes.doc(indexId(phones[2])).create({
      normalizedPhone: phones[2],
      permanentMemberId: profileId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    const future = await callFunction(token, 'createMember', {
      member: {
        name: `${tag} FUTURE REGISTRATION`,
        phone: phones[2],
        planId: 'monthly',
        start: '2026-11-15',
        expiry: '2026-12-15',
        fee: 1200,
        notes: tag
      }
    });

    createdMemberships.add(future.membership.id);

    report(
      'Future registration with new phone reuses same Permanent Member ID',
      future.permanentMemberId === profileId
    );

    console.log('\n===== TEST 6: MEMBERSHIP AND PAYMENT HISTORY =====');

    const [membershipAfter, paymentAfter] = await Promise.all([
      membershipRef.get(),
      paymentRef.get()
    ]);

    report(
      'Existing membership record remains unchanged',
      membershipAfter.exists && same(membershipAfter.data(), membershipBefore)
    );

    report(
      'Existing payment record remains unchanged',
      paymentAfter.exists && same(paymentAfter.data(), paymentBefore)
    );

  } catch (error) {
    console.error('\nTEST EXECUTION ERROR:', error);
    failed++;
  } finally {
    console.log('\n===== CLEANUP: TEST RECORDS ONLY =====');

    for (const id of createdPayments) {
      await payments.doc(id).delete().catch(() => {});
    }

    for (const id of createdMemberships) {
      await memberships.doc(id).delete().catch(() => {});
    }

    for (const id of createdIndexes) {
      const ref = indexes.doc(id);
      const snap = await ref.get().catch(() => null);
      if (snap?.exists && createdProfiles.has(snap.data().permanentMemberId)) {
        await ref.delete().catch(() => {});
      }
    }

    for (const id of createdProfiles) {
      await profiles.doc(id).delete().catch(() => {});
    }

    if (counterCreated) await counter.delete().catch(() => {});

    console.log(`PHONE CHANGE TEST: ${passed} passed, ${failed} failed.`);
    console.log('Only test-created profiles, indexes, memberships, payment and counter were targeted.');
    console.log('Legacy member-1 and payment-1 were not targeted.');
    console.log('Production Firebase resources were not accessed.');

    await app.delete().catch(() => {});
    process.exit(failed ? 1 : 0);
  }
})();
