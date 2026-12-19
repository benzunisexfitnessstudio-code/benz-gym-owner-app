const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');

const PROJECT = 'demo-benz-gym-permanent-id';
const REGION = 'asia-south1';
const OWNER_UID = 'd19ZegLqjRS8kD9wA7PaMWRJljG2';
const STAFF_UID = 'benz-rules-active-staff-test-20261115';
const INACTIVE_UID = 'benz-inactive-staff-audit-test';

process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9199';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8180';

initializeApp({ projectId: PROJECT });

const db = getFirestore();
const auth = getAuth();

const base = `http://127.0.0.1:5001/${PROJECT}/${REGION}`;
const createdMemberships = [];
const createdProfiles = [];
const createdUsers = [];

let counterCreated = false;
let inactiveStaffDocCreated = false;
let passed = 0;
let failed = 0;

function report(name, ok, detail = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);
}

async function ensureUser(uid, email) {
  try {
    await auth.getUser(uid);
  } catch (e) {
    if (e.code !== 'auth/user-not-found') throw e;
    await auth.createUser({
      uid,
      email,
      password: 'EmulatorOnly-Test-2026!'
    });
    createdUsers.push(uid);
  }

  const response = await fetch(
    'http://127.0.0.1:9199/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password: 'EmulatorOnly-Test-2026!',
        returnSecureToken: true
      })
    }
  );

  const body = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(body));
  return body.idToken;
}

async function callFunction(name, token, data) {
  const response = await fetch(`${base}/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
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

function memberInput(name, phone) {
  return {
    member: {
      name,
      phone,
      planId: 'monthly',
      start: '2026-11-15',
      expiry: '2026-12-15',
      fee: 1200,
      notes: 'AUTOTEST_DO_NOT_USE'
    }
  };
}

async function createTestMember(label, token) {
  const result = await callFunction(
    'createMember',
    token,
    memberInput(`AUTOTEST ${label}`, '9000000000')
  );

  const membership = result.membership;
  if (membership?.id) createdMemberships.push(membership.id);
  if (result.permanentMemberId) createdProfiles.push(result.permanentMemberId);
  return result;
}

async function expectDenied(label, action) {
  try {
    await action();
    report(label, false, 'Request unexpectedly succeeded');
  } catch (e) {
    report(label, true, `Rejected: ${e.code || e.message}`);
  }
}

(async () => {
  try {
    // Confirm the demo fixtures and safe test preconditions.
    const plan = await db.doc('gymData/plans/items/monthly').get();
    if (!plan.exists) throw new Error('Test plan monthly is missing.');

    const counterRef = db.doc('gymData/memberIdCounter/items/current');
    const counter = await counterRef.get();
    if (counter.exists) {
      throw new Error('Counter already exists. Stopping to avoid changing existing emulator data.');
    }

    const ownerToken = await ensureUser(
      OWNER_UID,
      'benz-owner-audit@example.test'
    );

    const staffToken = await ensureUser(
      STAFF_UID,
      'benz-active-staff-audit@example.test'
    );

    const inactiveToken = await ensureUser(
      INACTIVE_UID,
      'benz-inactive-staff-audit@example.test'
    );

    // Ensure the existing staff fixture is active; do not modify it.
    const activeStaff = await db.doc(
      `gymData/staffAccess/items/${STAFF_UID}`
    ).get();

    if (!activeStaff.exists || activeStaff.data().active !== true) {
      throw new Error('Existing active staff fixture is missing or inactive.');
    }

    await db.doc(`gymData/staffAccess/items/${INACTIVE_UID}`).set({
      uid: INACTIVE_UID,
      active: false,
      name: 'AUTOTEST Inactive Staff'
    });
    inactiveStaffDocCreated = true;

    // Emulator-only counter initialization.
    await counterRef.create({ lastNumber: 581 });
    counterCreated = true;

    // 1. Owner can register a new member.
    const ownerResult = await createTestMember('OWNER', ownerToken);
    report(
      'Owner can register new member',
      /^BENZ\d+$/.test(ownerResult.permanentMemberId || ''),
      ownerResult.permanentMemberId
    );

    // 2. Active staff can register a new member.
    const staffResult = await createTestMember('STAFF', staffToken);
    report(
      'Active staff can register new member',
      /^BENZ\d+$/.test(staffResult.permanentMemberId || ''),
      staffResult.permanentMemberId
    );

    // 3. Active staff cannot link an existing permanent profile.
    await expectDenied('Active staff cannot link existing profile', () =>
      callFunction('createMember', staffToken, {
        ...memberInput('AUTOTEST STAFF LINK DENIAL', '9000000000'),
        member: {
          ...memberInput('AUTOTEST STAFF LINK DENIAL', '9000000000').member,
          existingPermanentMemberId: ownerResult.permanentMemberId
        }
      })
    );

    // 4. Owner can link an existing permanent profile.
    const linkedResult = await callFunction(
      'createMember',
      ownerToken,
      {
        member: {
          ...memberInput('AUTOTEST OWNER LINK', '9000000000').member,
          existingPermanentMemberId: ownerResult.permanentMemberId
        }
      }
    );

    if (linkedResult.membership?.id) {
      createdMemberships.push(linkedResult.membership.id);
    }

    report(
      'Owner can link existing permanent profile',
      linkedResult.permanentMemberId === ownerResult.permanentMemberId,
      linkedResult.permanentMemberId
    );

    // 5. Renewal preserves permanent Member ID.
    const renewal = await callFunction('renewMember', staffToken, {
      sourceMemberId: ownerResult.membership.id,
      planId: 'monthly',
      start: '2026-12-16',
      expiry: '2027-01-16',
      fee: 1200,
      notes: 'AUTOTEST renewal'
    });

    const renewalMembership = renewal.membership;
    if (renewalMembership?.id) {
      createdMemberships.push(renewalMembership.id);
    }

    report(
      'Renewal preserves permanent Member ID',
      renewalMembership?.permanentMemberId === ownerResult.permanentMemberId,
      renewalMembership?.permanentMemberId
    );

    // 6. Inactive staff cannot register.
    await expectDenied('Inactive staff cannot register', () =>
      callFunction(
        'createMember',
        inactiveToken,
        memberInput('AUTOTEST INACTIVE', '9000000000')
      )
    );

    // 7. Concurrent allocation must return distinct permanent IDs.
    const concurrent = await Promise.all(
      [1, 2, 3].map(i => createTestMember(`CONCURRENT_${i}`, staffToken))
    );

    const ids = concurrent.map(x => x.permanentMemberId);
    const uniqueIds = new Set(ids);

    report(
      'Concurrent allocation returns unique IDs',
      uniqueIds.size === 3 && ids.every(id => /^BENZ\d+$/.test(id)),
      ids.join(', ')
    );

    // 8. Confirm counter advanced by the six successful new allocations:
    // owner + staff + three concurrent + (no extra allocation for linking).
    const finalCounter = await counterRef.get();
    report(
      'Counter matches successful new allocations',
      finalCounter.exists && finalCounter.data().lastNumber === 586,
      `lastNumber=${finalCounter.data()?.lastNumber}`
    );

  } catch (e) {
    console.error('\nAUDIT SETUP/EXECUTION ERROR:', e);
    failed++;
  } finally {
    console.log('\nCleaning up emulator-only test records...');

    for (const id of [...new Set(createdMemberships)]) {
      await db.doc(`gymData/members/items/${id}`).delete().catch(() => {});
    }

    for (const id of [...new Set(createdProfiles)]) {
      await db.doc(`gymData/permanentMembers/items/${id}`).delete().catch(() => {});
    }

    if (counterCreated) {
      await db.doc('gymData/memberIdCounter/items/current').delete().catch(() => {});
    }

    if (inactiveStaffDocCreated) {
      await db.doc(`gymData/staffAccess/items/${INACTIVE_UID}`).delete().catch(() => {});
    }

    for (const uid of createdUsers) {
      await auth.deleteUser(uid).catch(() => {});
    }

    console.log(`\nCALLABLE AUDIT: ${passed} passed, ${failed} failed.`);
    console.log('Existing member-1, monthly plan and active staff fixture were preserved.');
    console.log('No production Firebase resources were accessed by this script.');
    process.exit(failed ? 1 : 0);
  }
})();
