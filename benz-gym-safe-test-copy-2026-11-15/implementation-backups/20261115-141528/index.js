'use strict';

const { randomUUID } = require('crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');

initializeApp();

const db = getFirestore();

const OWNER_UID = 'd19ZegLqjRS8kD9wA7PaMWRJljG2';
const FIRST_VALID_COUNTER = 581;
const REGION = 'asia-south1';

function fail(code, message) {
  throw new HttpsError(code, message);
}

function requiredString(value, field, maxLength = 200) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    fail('invalid-argument', `Enter a valid ${field}.`);
  }
  return value.trim();
}

function validDate(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    fail('invalid-argument', `Enter a valid ${field} date.`);
  }

  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));

  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    fail('invalid-argument', `Enter a valid ${field} date.`);
  }

  return value;
}

function validFee(value) {
  const fee = Number(value);
  if (!Number.isFinite(fee) || fee < 0 || fee > 10000000) {
    fail('invalid-argument', 'Enter a valid membership fee.');
  }
  return fee;
}

async function authorize(request) {
  if (!request.auth || !request.auth.uid) {
    fail('unauthenticated', 'Please sign in to continue.');
  }

  const uid = request.auth.uid;
  const token = request.auth.token || {};

  if (uid === OWNER_UID) {
    return {
      uid,
      role: 'owner',
      name: String(token.name || token.email || 'Owner').slice(0, 120)
    };
  }

  const staffRef = db.doc(`gymData/staffAccess/items/${uid}`);
  const staffSnap = await staffRef.get();

  if (!staffSnap.exists || staffSnap.data().active !== true) {
    fail('permission-denied', 'Your Staff account is inactive or not authorised.');
  }

  const staff = staffSnap.data();

  return {
    uid,
    role: 'staff',
    name: String(staff.name || token.name || token.email || 'Staff').slice(0, 120)
  };
}

function actorFields(actor, prefix) {
  return {
    [`${prefix}ByUid`]: actor.uid,
    [`${prefix}ByName`]: actor.name,
    [`${prefix}ByRole`]: actor.role
  };
}

async function getPlanReference(planId) {
  return db.doc(`gymData/plans/items/${planId}`);
}

exports.createMember = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data?.member;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('invalid-argument', 'Membership details are missing.');
  }

  const name = requiredString(input.name, 'member name', 120);
  const phone = requiredString(input.phone, 'phone number', 30);
  const planId = requiredString(input.planId, 'membership plan', 100);
  const start = validDate(input.start, 'start');
  const expiry = validDate(input.expiry, 'expiry');
  const fee = validFee(input.fee);

  const email = typeof input.email === 'string'
    ? input.email.trim().slice(0, 254)
    : '';

  const notes = typeof input.notes === 'string'
    ? input.notes.trim().slice(0, 2000)
    : '';

  const photoDriveFileId = typeof input.photoDriveFileId === 'string'
    ? input.photoDriveFileId.trim().slice(0, 500)
    : '';

  const photoDriveName = typeof input.photoDriveName === 'string'
    ? input.photoDriveName.trim().slice(0, 250)
    : '';

  if (Boolean(photoDriveFileId) !== Boolean(photoDriveName)) {
    fail('invalid-argument', 'Both photo reference fields must be supplied together.');
  }

  const planRef = await getPlanReference(planId);
  const planSnap = await planRef.get();

  if (!planSnap.exists) {
    fail('failed-precondition', 'The selected membership plan does not exist.');
  }

  const planName = requiredString(planSnap.data().name, 'plan name', 120);

  const existingPermanentMemberId =
    typeof input.existingPermanentMemberId === 'string'
      ? input.existingPermanentMemberId.trim()
      : '';

  if (existingPermanentMemberId && actor.role !== 'owner') {
    fail('permission-denied', 'Only the Owner can link an existing permanent Member profile.');
  }

  if (
    existingPermanentMemberId &&
    !/^BENZ[1-9]\d{0,8}$/.test(existingPermanentMemberId)
  ) {
    fail('invalid-argument', 'Select a valid existing permanent Member ID.');
  }

  const membershipId = randomUUID();
  const counterRef = db.doc('gymData/memberIdCounter/items/current');
  const membershipRef = db.doc(`gymData/members/items/${membershipId}`);

  const result = await db.runTransaction(async (transaction) => {
    const membershipSnap = await transaction.get(membershipRef);

    if (membershipSnap.exists) {
      fail('already-exists', 'Membership record already exists. No data was overwritten.');
    }

    let permanentMemberId;
    let profileRef;
    let nextNumber = null;
    let membershipName = name;
    let membershipPhone = phone;

    if (existingPermanentMemberId) {
      permanentMemberId = existingPermanentMemberId;
      profileRef = db.doc(`gymData/permanentMembers/items/${permanentMemberId}`);
      const profileSnap = await transaction.get(profileRef);

      if (!profileSnap.exists) {
        fail('not-found', 'The selected permanent Member profile does not exist.');
      }

      const profileData = profileSnap.data();
      membershipName = requiredString(profileData.name, 'saved profile name', 120);
      membershipPhone = typeof profileData.phone === 'string'
        ? profileData.phone
        : '';
    } else {
      const counterSnap = await transaction.get(counterRef);

      if (!counterSnap.exists) {
        fail(
          'failed-precondition',
          'Permanent Member ID counter is missing. Complete and approve the migration first.'
        );
      }

      const lastNumber = Number(counterSnap.data().lastNumber);

      if (!Number.isSafeInteger(lastNumber) || lastNumber < FIRST_VALID_COUNTER) {
        fail(
          'failed-precondition',
          'Permanent Member ID counter is invalid or the migration baseline is incomplete.'
        );
      }

      nextNumber = lastNumber + 1;
      permanentMemberId = `BENZ${nextNumber}`;
      profileRef = db.doc(`gymData/permanentMembers/items/${permanentMemberId}`);
      const profileSnap = await transaction.get(profileRef);

      if (profileSnap.exists) {
        fail('already-exists', 'The next permanent Member ID already exists. Allocation stopped.');
      }
    }

    const now = new Date().toISOString();

    const membership = {
      id: membershipId,
      permanentMemberId,
      name: membershipName,
      phone: membershipPhone,
      email,
      planId,
      planName,
      start,
      expiry,
      fee,
      notes,
      createdAt: now,
      updatedAt: now,
      paidTotal: 0,
      waivedTotal: 0,
      pendingDue: fee,
      ...actorFields(actor, 'created')
    };

    if (photoDriveFileId) {
      membership.photoDriveFileId = photoDriveFileId;
      membership.photoDriveName = photoDriveName;
    }

    if (!existingPermanentMemberId) {
      transaction.create(profileRef, {
        id: permanentMemberId,
        name,
        phone,
        createdAt: now,
        createdByUid: actor.uid
      });

      transaction.set(counterRef, {
        prefix: 'BENZ',
        lastNumber: nextNumber,
        updatedAt: now,
        updatedByUid: actor.uid
      });
    }

    transaction.create(membershipRef, membership);

    return { permanentMemberId, membership };
  });

  return result;
});

exports.renewMember = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data || {};

  const sourceMemberId = requiredString(
    input.sourceMemberId,
    'original membership reference',
    100
  );

  const planId = requiredString(input.planId, 'membership plan', 100);
  const start = validDate(input.start, 'start');
  const expiry = validDate(input.expiry, 'expiry');
  const fee = validFee(input.fee);

  const notes = typeof input.notes === 'string'
    ? input.notes.trim().slice(0, 2000)
    : '';

  const sourceRef = db.doc(`gymData/members/items/${sourceMemberId}`);
  const planRef = await getPlanReference(planId);
  const renewalId = randomUUID();
  const renewalRef = db.doc(`gymData/members/items/${renewalId}`);

  const result = await db.runTransaction(async (transaction) => {
    const [sourceSnap, planSnap, renewalSnap] = await Promise.all([
      transaction.get(sourceRef),
      transaction.get(planRef),
      transaction.get(renewalRef)
    ]);

    if (!sourceSnap.exists) {
      fail('not-found', 'The original membership record was not found.');
    }

    if (!planSnap.exists) {
      fail('failed-precondition', 'The selected membership plan does not exist.');
    }

    if (renewalSnap.exists) {
      fail('already-exists', 'Renewal record already exists. No data was overwritten.');
    }

    const original = sourceSnap.data();

    if (original.permanentMemberId) {
      const permanentProfileRef = db.doc(
        `gymData/permanentMembers/items/${original.permanentMemberId}`
      );
      const permanentProfileSnap = await transaction.get(permanentProfileRef);

      if (!permanentProfileSnap.exists) {
        fail(
          'failed-precondition',
          'The permanent Member profile for this membership is missing. Renewal was not created.'
        );
      }
    }

    const planName = requiredString(planSnap.data().name, 'plan name', 120);
    const now = new Date().toISOString();

    const renewed = {
      id: renewalId,
      permanentMemberId: original.permanentMemberId || '',
      name: original.name,
      phone: original.phone,
      planId,
      planName,
      start,
      expiry,
      fee,
      createdAt: now,
      updatedAt: now,
      paidTotal: 0,
      waivedTotal: 0,
      pendingDue: fee,
      ...actorFields(actor, 'created'),
      ...actorFields(actor, 'renewed'),
      renewedAt: now
    };

    if (original.email) renewed.email = original.email;
    if (notes) renewed.notes = notes;
    else if (original.notes) renewed.notes = original.notes;

    transaction.create(renewalRef, renewed);

    return { membership: renewed };
  });

  return result;
});
