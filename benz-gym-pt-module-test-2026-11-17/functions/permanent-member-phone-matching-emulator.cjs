'use strict';

const crypto = require('crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

const PROJECT = 'demo-benz-gym-permanent-id';
const REGION = 'asia-south1';
const OWNER_UID = 'd19ZegLqjRS8kD9wA7PaMWRJljG2';
const AUTH_HOST = '127.0.0.1:9199';
const FIRESTORE_HOST = '127.0.0.1:8180';
const FUNCTIONS_BASE = `http://127.0.0.1:5001/${PROJECT}/${REGION}`;

process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_HOST;
process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_HOST;

const app = initializeApp({ projectId: PROJECT });
const db = getFirestore(app);
const auth = getAuth(app);

const counterRef = db.doc('gymData/memberIdCounter/items/current');
const profileCollection = db.collection('gymData/permanentMembers/items');
const membershipCollection = db.collection('gymData/members/items');
const indexCollection = db.collection('gymData/memberPhoneIndex/items');

const createdMemberships = [];
const createdProfiles = [];
const createdIndexes = [];
const duplicateFixtureProfiles = [];
let counterCreated = false;
let passed = 0;
let failed = 0;

const runTag = `${Date.now()}${crypto.randomInt(100, 999)}`;
const phoneA = `9${String(crypto.randomInt(100000000, 999999999))}`;
const phoneB = `9${String(crypto.randomInt(100000000, 999999999))}`;
const phoneC = `9${String(crypto.randomInt(100000000, 999999999))}`;
const legacyPhone = `LEGACY-${runTag}`;
const duplicatePhone = `8${String(crypto.randomInt(100000000, 999999999))}`;

function report(label, ok, detail = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${label}${detail ? ' | ' + detail : ''}`);
}

function phoneIndexId(phone) {
  return crypto.createHash('sha256').update(phone).digest('hex');
}

function snapshot(value) {
  return JSON.stringify(value);
}

async function getOwnerToken() {
  const customToken = await auth.createCustomToken(OWNER_UID);
  const response = await fetch(
    `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: customToken,
        returnSecureToken: true
      })
    }
  );

  const body = await response.json();
  if (!response.ok) throw new Error(`Owner emulator sign-in failed: ${JSON.stringify(body)}`);
  return body.idToken;
}

async function callCreateMember(token, name, phone) {
  const response = await fetch(`${FUNCTIONS_BASE}/createMember`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      data: {
        member: {
          name,
          phone,
          planId: 'monthly',
          start: '2026-11-15',
          expiry: '2026-12-15',
          fee: 1200,
          notes: `PHONE_MATCH_TEST_${runTag}`
        }
      }
    })
  });

  const body = await response.json();

  if (!response.ok || body.error) {
    const error = new Error(body.error?.message || `HTTP ${response.status}`);
    error.code = body.error?.status || response.status;
    throw error;
  }

  const result = body.result;
  if (result?.membership?.id) createdMemberships.push(result.membership.id);

  // Track every successful callable result immediately, including partial
  // success when a concurrent Promise.all operation later rejects.
  if (result?.permanentMemberId) {
    createdProfiles.push(result.permanentMemberId);
  }

  const digits = String(phone || '').replace(/\\D/g, '');
  let normalized = digits;
  if (normalized.length === 12 && normalized.startsWith('91')) normalized = normalized.slice(2);
  else if (normalized.length === 11 && normalized.startsWith('0')) normalized = normalized.slice(1);

  if (/^\\d{10}$/.test(normalized)) {
    createdIndexes.push(phoneIndexId(normalized));
  }

  return result;
}

async function expectFailure(label, expectedCode, action) {
  try {
    await action();
    report(label, false, 'Request unexpectedly succeeded');
  } catch (error) {
    report(
      label,
      String(error.code || '').toLowerCase().replace(/_/g, '-').includes(
        String(expectedCode).toLowerCase().replace(/_/g, '-')
      ),
      `Received ${error.code || error.message}`
    );
  }
}

async function assertPhoneUnused(phone) {
  const normalized = phone.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
  if (!/^\d{10}$/.test(normalized)) return;

  const index = await indexCollection.doc(phoneIndexId(normalized)).get();
  const profiles = await profileCollection.get();
  const matches = profiles.docs.filter(
    doc => String(doc.data().phone || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '') === normalized
  );

  if (index.exists || matches.length) {
    throw new Error(`Test phone ${normalized} is already present. Stopping safely.`);
  }
}

(async () => {
  let originalMember;
  let originalPayment;

  try {
    console.log('===== PRE-FLIGHT CHECKS =====');

    const plan = await db.doc('gymData/plans/items/monthly').get();
    if (!plan.exists) throw new Error('Monthly test plan is missing.');

    const counter = await counterRef.get();
    if (counter.exists) {
      throw new Error('Counter already exists. Test stopped without changing it.');
    }

    const profilesBefore = await profileCollection.get();
    if (profilesBefore.size !== 0) {
      throw new Error('Permanent profiles already exist. Test stopped to avoid touching them.');
    }

    originalMember = await db.doc('gymData/members/items/member-1').get();
    originalPayment = await db.doc('gymData/payments/items/payment-1').get();

    if (!originalMember.exists || !originalPayment.exists) {
      throw new Error('Expected legacy member/payment fixtures are missing. Test stopped.');
    }

    const originalMemberData = snapshot(originalMember.data());
    const originalPaymentData = snapshot(originalPayment.data());

    await assertPhoneUnused(phoneA);
    await assertPhoneUnused(phoneB);
    await assertPhoneUnused(phoneC);
    await assertPhoneUnused(duplicatePhone);

    const token = await getOwnerToken();

    await counterRef.create({
      prefix: 'BENZ',
      lastNumber: 581,
      updatedAt: new Date().toISOString(),
      updatedByUid: OWNER_UID
    });
    counterCreated = true;

    console.log('PASS | Pre-flight checks and isolated counter initialization');

    console.log('\n===== TEST 1: NEW PHONE REGISTRATION =====');
    const first = await callCreateMember(token, `PHONE TEST ${runTag}`, phoneA);
    const firstId = first.permanentMemberId;
    const firstProfileRef = profileCollection.doc(firstId);
    const firstIndexRef = indexCollection.doc(phoneIndexId(phoneA));

    createdProfiles.push(firstId);
    createdIndexes.push(firstIndexRef.id);

    report(
      'New phone creates a valid permanent ID',
      /^BENZ[1-9]\d{0,8}$/.test(firstId || ''),
      firstId
    );

    const firstProfile = await firstProfileRef.get();
    const firstIndex = await firstIndexRef.get();

    report('New registration creates permanent profile and phone index',
      firstProfile.exists &&
      firstIndex.exists &&
      firstIndex.data().permanentMemberId === firstId
    );

    console.log('\n===== TEST 2: SAME PHONE REUSES ID =====');
    const second = await callCreateMember(token, `PHONE REPEAT ${runTag}`, phoneA);

    report(
      'Same 10-digit phone reuses permanent ID',
      second.permanentMemberId === firstId &&
      second.membership.id !== first.membership.id
    );

    console.log('\n===== TEST 3: +91 FORMAT MATCH =====');
    const third = await callCreateMember(token, `PHONE PLUS91 ${runTag}`, `+91 ${phoneA}`);

    report(
      '+91 phone format reuses permanent ID',
      third.permanentMemberId === firstId
    );

    console.log('\n===== TEST 4: LEADING ZERO FORMAT MATCH =====');
    const fourth = await callCreateMember(token, `PHONE ZERO ${runTag}`, `0${phoneA}`);

    report(
      'Leading-zero phone format reuses permanent ID',
      fourth.permanentMemberId === firstId
    );

    console.log('\n===== TEST 5: LEGACY PHONE COMPATIBILITY =====');
    const legacy = await callCreateMember(token, `LEGACY PHONE ${runTag}`, legacyPhone);

    createdProfiles.push(legacy.permanentMemberId);

    report(
      'Legacy non-normalizable phone is accepted',
      /^BENZ[1-9]\d{0,8}$/.test(legacy.permanentMemberId || '')
    );

    const legacyProfile = await profileCollection.doc(legacy.permanentMemberId).get();
    const legacyIndexMatches = await indexCollection
      .where('normalizedPhone', '==', legacyPhone)
      .get();

    report(
      'Legacy phone profile is created without a phone index',
      legacyProfile.exists && legacyIndexMatches.empty
    );

    console.log('\n===== TEST 6: DUPLICATE LEGACY PROFILES =====');
    const dupId1 = `BENZ${crypto.randomInt(7000000, 7999999)}`;
    let dupId2 = `BENZ${crypto.randomInt(8000000, 8999999)}`;
    if (dupId1 === dupId2) dupId2 = `BENZ${crypto.randomInt(8000000, 8999999)}`;

    const dupRef1 = profileCollection.doc(dupId1);
    const dupRef2 = profileCollection.doc(dupId2);

    await db.runTransaction(async tx => {
      const a = await tx.get(dupRef1);
      const b = await tx.get(dupRef2);
      if (a.exists || b.exists) throw new Error('Duplicate fixture ID already exists.');
      tx.create(dupRef1, {
        id: dupId1,
        name: `DUPLICATE FIXTURE A ${runTag}`,
        phone: duplicatePhone
      });
      tx.create(dupRef2, {
        id: dupId2,
        name: `DUPLICATE FIXTURE B ${runTag}`,
        phone: duplicatePhone
      });
    });

    duplicateFixtureProfiles.push(dupId1, dupId2);

    await expectFailure(
      'Multiple profiles with same phone stop for manual review',
      'failed-precondition',
      () => callCreateMember(token, `DUPLICATE CHECK ${runTag}`, duplicatePhone)
    );

    console.log('\n===== TEST 7: CONCURRENT SAME-PHONE REGISTRATION =====');
    const concurrent = await Promise.all([
      callCreateMember(token, `CONCURRENT A ${runTag}`, phoneB),
      callCreateMember(token, `CONCURRENT B ${runTag}`, phoneB),
      callCreateMember(token, `CONCURRENT C ${runTag}`, phoneB)
    ]);

    const concurrentIds = concurrent.map(item => item.permanentMemberId);
    const concurrentUniqueIds = new Set(concurrentIds);

    const concurrentProfileId = concurrentIds[0];
    createdProfiles.push(concurrentProfileId);
    createdIndexes.push(phoneIndexId(phoneB));

    report(
      'Concurrent same-phone registrations share one permanent ID',
      concurrentUniqueIds.size === 1 &&
      /^BENZ[1-9]\d{0,8}$/.test(concurrentProfileId || ''),
      concurrentIds.join(', ')
    );

    report(
      'Concurrent registrations create three separate memberships',
      new Set(concurrent.map(item => item.membership.id)).size === 3
    );

    console.log('\n===== TEST 8: DISTINCT PHONE GETS DISTINCT ID =====');
    const distinct = await callCreateMember(token, `DISTINCT PHONE ${runTag}`, phoneC);

    createdProfiles.push(distinct.permanentMemberId);
    createdIndexes.push(phoneIndexId(phoneC));

    report(
      'Different new phone gets a different permanent ID',
      distinct.permanentMemberId !== firstId &&
      distinct.permanentMemberId !== concurrentProfileId
    );

    console.log('\n===== TEST 9: COUNTER CHECK =====');
    const finalCounter = await counterRef.get();
    report(
      'Counter advances only for four new profiles',
      finalCounter.exists && finalCounter.data().lastNumber === 585,
      `lastNumber=${finalCounter.data()?.lastNumber}`
    );

    console.log('\n===== TEST 10: EXISTING HISTORY PRESERVATION =====');
    const memberAfter = await db.doc('gymData/members/items/member-1').get();
    const paymentAfter = await db.doc('gymData/payments/items/payment-1').get();

    report(
      'Legacy member-1 record unchanged',
      memberAfter.exists && snapshot(memberAfter.data()) === originalMemberData
    );

    report(
      'Legacy payment-1 record unchanged',
      paymentAfter.exists && snapshot(paymentAfter.data()) === originalPaymentData
    );

  } catch (error) {
    console.error('\nTEST EXECUTION ERROR:', error);
    failed++;
  } finally {
    console.log('\n===== CLEANUP: TEST RECORDS ONLY =====');

    for (const id of [...new Set(createdMemberships)]) {
      await membershipCollection.doc(id).delete().catch(() => {});
    }

    for (const id of [...new Set(createdProfiles)]) {
      await profileCollection.doc(id).delete().catch(() => {});
    }

    for (const id of [...new Set(duplicateFixtureProfiles)]) {
      await profileCollection.doc(id).delete().catch(() => {});
    }

    // Delete only indexes that point to profiles returned by this test run.
    for (const id of [...new Set(createdIndexes)]) {
      const indexRef = indexCollection.doc(id);
      const indexSnap = await indexRef.get().catch(() => null);

      if (
        indexSnap &&
        indexSnap.exists &&
        [...new Set(createdProfiles)].includes(indexSnap.data().permanentMemberId)
      ) {
        await indexRef.delete().catch(() => {});
      }
    }

    if (counterCreated) {
      await counterRef.delete().catch(() => {});
    }

    console.log('Cleanup attempted only for IDs created by this test run.');
    console.log(`\nPHONE MATCHING TEST: ${passed} passed, ${failed} failed.`);
    console.log('Legacy member-1, payment-1, monthly plan and expense-1 were not targeted.');
    console.log('Production Firebase resources were not accessed.');

    process.exit(failed ? 1 : 0);
  }
})();
