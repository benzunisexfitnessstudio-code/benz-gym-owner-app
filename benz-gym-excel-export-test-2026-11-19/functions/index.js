'use strict';

const { randomUUID, createHash } = require('crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldPath } = require('firebase-admin/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');

initializeApp();

const db = getFirestore();

const OWNER_UID = 'jQiyDLqai1mtDDP2xQyhnzmysMqw';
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


// Normalize Indian mobile numbers for duplicate-member matching.
function normalizeIndianPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');

  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  return /^\d{10}$/.test(digits) ? digits : '';
}

function phoneIndexDocumentId(normalizedPhone) {
  return createHash('sha256')
    .update(normalizedPhone)
    .digest('hex');
}

// Read-only lookup for an existing permanent Member profile.
// Does not create IDs, indexes, memberships, or modify records.
exports.lookupMemberByPhone = onCall({ region: REGION }, async (request) => {
  await authorize(request);

  const phone = requiredString(request.data?.phone, 'phone number', 30);
  const normalizedPhone = normalizeIndianPhone(phone);

  if (!normalizedPhone) {
    fail('invalid-argument', 'Enter a valid 10-digit Indian mobile number.');
  }

  const phoneIndexRef = db.doc(
    `gymData/memberPhoneIndex/items/${phoneIndexDocumentId(normalizedPhone)}`
  );
  const phoneIndexSnap = await phoneIndexRef.get();

  let matchedProfile = null;

  if (phoneIndexSnap.exists) {
    const permanentMemberId = phoneIndexSnap.data().permanentMemberId;

    if (!/^BENZ[1-9]\d{0,8}$/.test(permanentMemberId || '')) {
      fail('failed-precondition', 'Phone index contains an invalid Permanent Member ID.');
    }

    const profileSnap = await db.doc(
      `gymData/permanentMembers/items/${permanentMemberId}`
    ).get();

    if (!profileSnap.exists) {
      fail('failed-precondition', 'Phone index points to a missing permanent profile.');
    }

    const profile = profileSnap.data();

    if (normalizeIndianPhone(profile.phone) !== normalizedPhone) {
      fail('failed-precondition', 'Phone index does not match the saved member profile.');
    }

    matchedProfile = {
      permanentMemberId,
      name: String(profile.name || ''),
      phone: String(profile.phone || '')
    };
  } else {
    const profilesSnap = await db.collection('gymData/permanentMembers/items').get();
    const matches = profilesSnap.docs.filter(doc =>
      normalizeIndianPhone(doc.data().phone) === normalizedPhone
    );

    if (matches.length > 1) {
      fail('failed-precondition', 'Multiple permanent profiles have this mobile number. Manual review is required.');
    }

    if (matches.length === 1) {
      const profile = matches[0].data();
      matchedProfile = {
        permanentMemberId: matches[0].id,
        name: String(profile.name || ''),
        phone: String(profile.phone || '')
      };
    }
  }

  return matchedProfile
    ? { found: true, ...matchedProfile }
    : { found: false };
});

exports.createMember = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data?.member;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('invalid-argument', 'Membership details are missing.');
  }

  const name = requiredString(input.name, 'member name', 120);
  const phone = requiredString(input.phone, 'phone number', 30);
  // Keep legacy phone values valid; only normalized Indian mobile numbers
  // participate in automatic duplicate matching.
  const normalizedPhone = normalizeIndianPhone(phone);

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
    let matchedExistingProfile = false;

    const phoneIndexRef = normalizedPhone
      ? db.doc(`gymData/memberPhoneIndex/items/${phoneIndexDocumentId(normalizedPhone)}`)
      : null;

    const phoneIndexSnap = normalizedPhone
      ? await transaction.get(phoneIndexRef)
      : { exists: false };

    // Only scan profiles when a valid normalized mobile number is available.
    // All transaction reads happen before writes.
    // Read the full profile collection only when no phone index exists.
    // An indexed phone reads only its referenced permanent profile.
    const profilesQuerySnap = normalizedPhone && !existingPermanentMemberId && !phoneIndexSnap.exists
      ? await transaction.get(db.collection('gymData/permanentMembers/items'))
      : { docs: [] };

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
      let matchedProfile = null;

      if (phoneIndexSnap.exists) {
        const indexedId = phoneIndexSnap.data().permanentMemberId;

        if (!/^BENZ[1-9]\d{0,8}$/.test(indexedId || '')) {
          fail('failed-precondition', 'Phone index contains an invalid Permanent Member ID.');
        }

        const indexedProfileRef = db.doc(
          `gymData/permanentMembers/items/${indexedId}`
        );
        const indexedProfileSnap = await transaction.get(indexedProfileRef);

        if (!indexedProfileSnap.exists) {
          fail('failed-precondition', 'Phone index points to a missing permanent profile.');
        }

        const indexedProfileData = indexedProfileSnap.data();

        if (normalizeIndianPhone(indexedProfileData.phone) !== normalizedPhone) {
          fail('failed-precondition', 'Phone index does not match the saved member profile.');
        }

        matchedProfile = {
          id: indexedId,
          ref: indexedProfileRef,
          data: () => indexedProfileData
        };
      } else {
        const matches = profilesQuerySnap.docs.filter(doc =>
          normalizeIndianPhone(doc.data().phone) === normalizedPhone
        );

        if (matches.length > 1) {
          fail(
            'failed-precondition',
            'Multiple permanent profiles have this mobile number. Manual review is required.'
          );
        }

        if (matches.length === 1) {
          matchedProfile = matches[0];
        }
      }

      if (matchedProfile) {
        permanentMemberId = matchedProfile.id;
        profileRef = matchedProfile.ref;
        const profileData = matchedProfile.data();

        membershipName = requiredString(profileData.name, 'saved profile name', 120);
        membershipPhone = typeof profileData.phone === 'string'
          ? profileData.phone
          : phone;
        matchedExistingProfile = true;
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

    if (!existingPermanentMemberId && !matchedExistingProfile) {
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

    // Create the index only if this transaction found no prior index.
    // Concurrent registrations for the same phone will conflict and retry.
    if (normalizedPhone && !existingPermanentMemberId && !phoneIndexSnap.exists) {
      transaction.create(phoneIndexRef, {
        normalizedPhone,
        permanentMemberId,
        createdAt: now,
        updatedAt: now
      });
    }

    transaction.create(membershipRef, membership);

    return { permanentMemberId, membership };
  });

  return result;
});


// Owner-only permanent profile phone change.
// The profile ID remains unchanged; phone indexes change atomically.
exports.updatePermanentMemberPhone = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);

  if (actor.role !== 'owner') {
    fail('permission-denied', 'Only the Owner can change a permanent member phone number.');
  }

  const input = request.data || {};
  const permanentMemberId = requiredString(
    input.permanentMemberId,
    'Permanent Member ID',
    100
  );
  const newPhone = requiredString(input.newPhone, 'new phone number', 30);
  const newNormalizedPhone = normalizeIndianPhone(newPhone);

  if (!/^BENZ[1-9]\d{0,8}$/.test(permanentMemberId)) {
    fail('invalid-argument', 'Enter a valid Permanent Member ID.');
  }

  if (!newNormalizedPhone) {
    fail('invalid-argument', 'Enter a valid 10-digit Indian mobile number.');
  }

  const profileRef = db.doc(
    `gymData/permanentMembers/items/${permanentMemberId}`
  );
  const newIndexRef = db.doc(
    `gymData/memberPhoneIndex/items/${phoneIndexDocumentId(newNormalizedPhone)}`
  );

  return db.runTransaction(async (transaction) => {
    const profileSnap = await transaction.get(profileRef);

    if (!profileSnap.exists) {
      fail('not-found', 'The permanent Member profile was not found.');
    }

    const profile = profileSnap.data();
    const oldNormalizedPhone = normalizeIndianPhone(profile.phone);

    const oldIndexRef = oldNormalizedPhone
      ? db.doc(`gymData/memberPhoneIndex/items/${phoneIndexDocumentId(oldNormalizedPhone)}`)
      : null;

    const oldIndexSnap = oldIndexRef
      ? await transaction.get(oldIndexRef)
      : null;

    const sameNormalizedPhone =
      oldNormalizedPhone === newNormalizedPhone && Boolean(oldNormalizedPhone);

    const newIndexSnap = sameNormalizedPhone
      ? oldIndexSnap
      : await transaction.get(newIndexRef);

    const profilesSnap = await transaction.get(
      db.collection('gymData/permanentMembers/items')
    );

    // A valid existing phone must have a correct old index.
    if (oldNormalizedPhone) {
      if (
        !oldIndexSnap ||
        !oldIndexSnap.exists ||
        oldIndexSnap.data().permanentMemberId !== permanentMemberId ||
        oldIndexSnap.data().normalizedPhone !== oldNormalizedPhone
      ) {
        fail(
          'failed-precondition',
          'The existing phone index is missing or inconsistent. Phone change stopped; manual review is required.'
        );
      }
    }

    // If the normalized number is unchanged, verify consistency and do not
    // alter either phone index.
    if (sameNormalizedPhone) {
      transaction.update(profileRef, {
        phone: newPhone,
        updatedAt: new Date().toISOString(),
        ...actorFields(actor, 'updated')
      });

      return {
        permanentMemberId,
        phone: newPhone,
        indexChanged: false
      };
    }

    // Never take a number already indexed to any profile.
    if (newIndexSnap.exists) {
      const indexed = newIndexSnap.data();

      if (
        indexed.permanentMemberId !== permanentMemberId ||
        indexed.normalizedPhone !== newNormalizedPhone
      ) {
        fail(
          'already-exists',
          'This phone number is already linked to another profile. No changes were made.'
        );
      }

      fail(
        'failed-precondition',
        'The new phone index already exists unexpectedly. Manual review is required.'
      );
    }

    // Also check profiles directly to detect legacy records without indexes.
    const otherMatches = profilesSnap.docs.filter((docSnap) =>
      docSnap.id !== permanentMemberId &&
      normalizeIndianPhone(docSnap.data().phone) === newNormalizedPhone
    );

    if (otherMatches.length > 1) {
      fail(
        'failed-precondition',
        'Multiple other permanent profiles match this phone number. Manual review is required.'
      );
    }

    if (otherMatches.length === 1) {
      fail(
        'already-exists',
        'This phone number belongs to another permanent Member ID. No changes were made.'
      );
    }

    const now = new Date().toISOString();

    // All reads are complete. Profile and index changes are atomic.
    if (oldIndexRef) {
      transaction.delete(oldIndexRef);
    }

    transaction.create(newIndexRef, {
      normalizedPhone: newNormalizedPhone,
      permanentMemberId,
      createdAt: now,
      updatedAt: now
    });

    transaction.update(profileRef, {
      phone: newPhone,
      updatedAt: now,
      ...actorFields(actor, 'updated')
    });

    return {
      permanentMemberId,
      phone: newPhone,
      indexChanged: true
    };
  });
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

    let permanentProfileData = null;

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

      permanentProfileData = permanentProfileSnap.data();
    }

    const planName = requiredString(planSnap.data().name, 'plan name', 120);
    const now = new Date().toISOString();

    const renewed = {
      id: renewalId,
      permanentMemberId: original.permanentMemberId || '',
      name: permanentProfileData?.name || original.name,
      phone: permanentProfileData?.phone || original.phone,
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

// BENZ GYM PERSONAL TRAINING PRODUCTION MODULE
function ptAddMonths(dateString, months) {
  const [year, month, day] = dateString.split('-').map(Number);
  const targetMonth = month - 1 + months;
  const targetYear = year + Math.floor(targetMonth / 12);
  const finalMonth = targetMonth % 12;
  const lastDay = new Date(Date.UTC(targetYear, finalMonth + 1, 0)).getUTCDate();
  const finalDay = Math.min(day, lastDay);

  return [
    targetYear,
    String(finalMonth + 1).padStart(2, '0'),
    String(finalDay).padStart(2, '0')
  ].join('-');
}

function ptTodayChennai() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

const PT_ROOT = 'gymData';
const PT_PLANS = {
  pt_1m_24: {
    name: 'Personal Training - 1 Month - 24 Sessions',
    months: 1,
    totalSessions: 24
  },
  pt_1m_12: {
    name: 'Personal Training - 1 Month - 12 Sessions',
    months: 1,
    totalSessions: 12
  },
  pt_3m_72: {
    name: 'Personal Training - 3 Months - 72 Sessions',
    months: 3,
    totalSessions: 72
  }
};

function ptCollection(name) {
  return db.collection(`${PT_ROOT}/${name}/items`);
}

async function ptAuthorize(request) {
  // Use the same live Owner/Staff authorization as the full app.
  // PT PT data remains isolated in gymData.
  return authorize(request);
}

function ptRequireOwner(actor) {
  if (actor.role !== 'owner') {
    fail('permission-denied', 'Only the Owner can perform this action.');
  }
}


function ptPlanInput(data) {
  const name = requiredString(data?.name, 'PT plan name', 120);
  const months = Number(data?.months);
  const totalSessions = Number(data?.totalSessions);
  if (!Number.isInteger(months) || months < 1 || months > 60) {
    fail('invalid-argument', 'PT duration must be a whole number from 1 to 60 months.');
  }
  if (!Number.isInteger(totalSessions) || totalSessions < 1 || totalSessions > 1000) {
    fail('invalid-argument', 'Allocated sessions must be a whole number from 1 to 1000.');
  }
  return { name, months, totalSessions };
}

// Owner-only: create a custom PT plan or derive its name/duration from a membership plan.
exports.createPtPlan = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);

  const input = ptPlanInput(request.data);
  const sourceMembershipPlanId = String(request.data?.sourceMembershipPlanId || '').trim();
  let planFields = { ...input, source: 'custom' };

  if (sourceMembershipPlanId) {
    const sourceRef = db.doc(`gymData/plans/items/${sourceMembershipPlanId}`);
    const sourceSnap = await sourceRef.get();
    if (!sourceSnap.exists) fail('not-found', 'Selected membership plan was not found.');
    const source = sourceSnap.data();
    const sourceName = requiredString(source.name, 'membership plan name', 120);
    const sourceMonths = Number(source.months);
    if (!Number.isInteger(sourceMonths) || sourceMonths < 1 || sourceMonths > 60) {
      fail('failed-precondition', 'The selected membership plan has an invalid duration.');
    }
    planFields = {
      name: sourceName,
      months: sourceMonths,
      totalSessions: input.totalSessions,
      source: 'membership',
      sourceMembershipPlanId
    };
  }

  const counterRef = ptCollection('ptPlanCounters').doc('sequence');
  const plansRef = ptCollection('ptPlans');
  const now = new Date().toISOString();

  const created = await db.runTransaction(async (tx) => {
    const counterSnap = await tx.get(counterRef);
    let next = counterSnap.exists ? Number(counterSnap.data().lastNumber) + 1 : 1;
    if (!Number.isSafeInteger(next) || next < 1) {
      fail('failed-precondition', 'PT plan ID counter is invalid.');
    }

    let planId = '';
    let planRef;
    let planSnap;
    for (let attempts = 0; attempts < 100; attempts++, next++) {
      planId = `BENZ-PT-${String(next).padStart(4, '0')}`;
      planRef = plansRef.doc(planId);
      planSnap = await tx.get(planRef);
      if (!planSnap.exists) break;
      planId = '';
    }
    if (!planId) fail('resource-exhausted', 'Unable to allocate a unique PT plan ID.');

    tx.set(counterRef, { lastNumber: next, updatedAt: now });
    tx.create(planRef, {
      id: planId,
      ...planFields,
      active: true,
      createdAt: now,
      updatedAt: now,
      createdByUid: actor.uid,
      createdByName: actor.name
    });
    return { id: planId, ...planFields, active: true };
  });

  return { plan: created };
});

// Owner-only: edit a plan definition. Existing enrolment snapshots are not changed.
exports.updatePtPlan = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);
  const planId = requiredString(request.data?.planId, 'PT plan ID', 60);
  const input = ptPlanInput(request.data);
  const ref = ptCollection('ptPlans').doc(planId);

  const updated = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) fail('not-found', 'PT plan was not found.');
    const current = snap.data();
    if (current.active === false) {
      fail('failed-precondition', 'This PT plan is inactive. It cannot be edited.');
    }
    const now = new Date().toISOString();
    tx.update(ref, { ...input, updatedAt: now, updatedByUid: actor.uid, updatedByName: actor.name });
    return { id: planId, ...current, ...input, updatedAt: now };
  });

  return { plan: updated };
});

// Owner-only soft deactivation. Plan documents and enrolment history are retained.
exports.deactivatePtPlan = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);
  const planId = requiredString(request.data?.planId, 'PT plan ID', 60);
  const ref = ptCollection('ptPlans').doc(planId);

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) fail('not-found', 'PT plan was not found.');
    if (snap.data().active === false) {
      fail('failed-precondition', 'This PT plan is already inactive.');
    }
    const now = new Date().toISOString();
    tx.update(ref, {
      active: false,
      deactivatedAt: now,
      deactivatedByUid: actor.uid,
      deactivatedByName: actor.name,
      updatedAt: now
    });
    return { planId, active: false, deactivatedAt: now };
  });

  return { result };
});

// Load only isolated PT data. No production collection is queried.
exports.getPtData = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);

  const plansRef = ptCollection('ptPlans');

  // Live member and Staff records are read-only lookup sources.
  const membersRef = db.collection('gymData/members/items');
  const staffRef = db.collection('gymData/staffAccess/items');

  // All PT test activity remains isolated in gymData.
  const enrolmentsRef = ptCollection('ptMembers');
  const attendanceRef = ptCollection('ptAttendance');

  if (actor.role === 'owner') {
    const batch = db.batch();

    for (const [id, plan] of Object.entries(PT_PLANS)) {
      const ref = plansRef.doc(id);
      const snap = await ref.get();
      if (!snap.exists) {
        batch.set(ref, { id, ...plan, active: true, source: 'legacy', createdAt: new Date().toISOString() });
      }
    }

    await batch.commit();
  }

  const [plansSnap, membersSnap, staffSnap, enrolmentsSnap, attendanceSnap] =
    await Promise.all([
      plansRef.get(),
      actor.role === 'owner' ? membersRef.get() : Promise.resolve(null),
      actor.role === 'owner' ? staffRef.get() : Promise.resolve(null),
      actor.role === 'owner'
        ? enrolmentsRef.get()
        : enrolmentsRef.where('trainerUid', '==', actor.uid).get(),
      actor.role === 'owner'
        ? attendanceRef.get()
        : attendanceRef.where('trainerUid', '==', actor.uid).get()
    ]);

  return {
    actor,
    plans: plansSnap.docs.map(d => ({ id: d.id, ...d.data() })),
    members: membersSnap ? membersSnap.docs.map(d => ({ id: d.id, ...d.data() })) : [],
    staff: staffSnap ? staffSnap.docs.map(d => ({ uid: d.id, ...d.data() })) : [],
    enrolments: enrolmentsSnap.docs.map(d => ({ ...d.data(), id: d.id })),
    attendance: attendanceSnap.docs.map(d => ({ id: d.id, ...d.data() }))
  };
});

// Owner-only PT enrolment creation in gymData.
exports.createPtEnrolment = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);

  const memberId = requiredString(request.data?.memberId, 'member ID', 180);
  const trainerUid = requiredString(request.data?.trainerUid, 'trainer', 180);
  const planId = requiredString(request.data?.planId, 'PT plan', 60);
  const startDate = validDate(request.data?.startDate, 'PT start');
  const planRef = ptCollection('ptPlans').doc(planId);

  // Validate against live records; these references are read-only.
  const memberRef = db.doc(`gymData/members/items/${memberId}`);
  const trainerRef = db.doc(`gymData/staffAccess/items/${trainerUid}`);

  // The created PT enrolment remains production.
  const enrolmentRef = ptCollection('ptMembers').doc();

  const result = await db.runTransaction(async (tx) => {
    const [memberSnap, trainerSnap, planSnap] = await Promise.all([
      tx.get(memberRef),
      tx.get(trainerRef),
      tx.get(planRef)
    ]);

    if (!planSnap.exists || planSnap.data().active === false) {
      fail('failed-precondition', 'Select an active PT plan.');
    }
    const savedPlan = planSnap.data();
    const plan = {
      name: requiredString(savedPlan.name, 'PT plan name', 120),
      months: Number(savedPlan.months),
      totalSessions: Number(savedPlan.totalSessions)
    };
    if (!Number.isInteger(plan.months) || plan.months < 1 ||
        !Number.isInteger(plan.totalSessions) || plan.totalSessions < 1) {
      fail('failed-precondition', 'The selected PT plan has invalid settings.');
    }

    if (!memberSnap.exists) fail('not-found', 'Member was not found.');

    if (!trainerSnap.exists || trainerSnap.data().active !== true) {
      fail('failed-precondition', 'Select an active PT trainer.');
    }

    const member = memberSnap.data();
    const trainer = trainerSnap.data();

    const ptToday = ptTodayChennai();
    if (!member.start || !member.expiry ||
        member.start > ptToday || member.expiry < ptToday) {
      fail('failed-precondition',
        'Only a currently active gym member can be enrolled in Personal Training.');
    }
    const endDate = ptAddMonths(startDate, plan.months);
    const permanentMemberId = String(member.permanentMemberId || '').trim();
    const existingQuery = ptCollection('ptMembers');
    const queries = [tx.get(existingQuery.where('memberId', '==', memberId))];

    if (permanentMemberId) {
      queries.push(tx.get(existingQuery.where(
        'permanentMemberId', '==', permanentMemberId
      )));
    }

    const snapshots = await Promise.all(queries);
    const existing = new Map();

    for (const snap of snapshots) {
      for (const docSnap of snap.docs) existing.set(docSnap.id, docSnap.data());
    }

    for (const item of existing.values()) {
      if (item.archived === true || item.status === 'Archived') continue;
      if (item.startDate && item.endDate &&
          startDate <= item.endDate && endDate >= item.startDate) {
        fail('already-exists', 'This member has an overlapping PT enrolment.');
      }
    }

    const now = new Date().toISOString();
    const enrolment = {
      id: enrolmentRef.id,
      memberId,
      permanentMemberId,
      memberName: String(member.name || '').trim(),
      memberPhone: String(member.phone || '').trim(),
      trainerUid,
      trainerName: String(trainer.name || trainer.email || 'Trainer').trim(),
      planId,
      planName: plan.name,
      durationMonths: plan.months,
      totalSessions: plan.totalSessions,
      completedSessions: 0,
      remainingSessions: plan.totalSessions,
      startDate,
      endDate,
      status: startDate > ptTodayChennai() ? 'Upcoming' : 'Active',
      createdAt: now,
      updatedAt: now,
      createdByUid: actor.uid,
      createdByName: actor.name
    };

    tx.create(enrolmentRef, enrolment);
    return enrolment;
  });

  return { enrolment: result };
});

// Staff can record only today's attendance for their own test enrolments.
exports.recordPtAttendance = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const attendanceDate = validDate(request.data?.attendanceDate, 'attendance');
  const status = requiredString(request.data?.status, 'attendance status', 20).toLowerCase();

  if (!['completed', 'missed', 'cancelled'].includes(status)) {
    fail('invalid-argument', 'Attendance must be completed, missed or cancelled.');
  }

  if (actor.role === 'staff' && attendanceDate !== ptTodayChennai()) {
    fail('permission-denied', 'Staff can record attendance only for today.');
  }

  const enrolmentRef = db.doc(`${PT_ROOT}/ptMembers/items/${enrolmentId}`);

  const result = await db.runTransaction(async (tx) => {
    const enrolmentSnap = await tx.get(enrolmentRef);
    if (!enrolmentSnap.exists) fail('not-found', 'PT enrolment was not found.');

    const enrolment = enrolmentSnap.data();

    if (enrolment.archived === true || enrolment.status === 'Archived') {
      fail('failed-precondition', 'This PT enrolment has been archived.');
    }

    if (actor.role === 'staff' && enrolment.trainerUid !== actor.uid) {
      fail('permission-denied', 'This member is assigned to another trainer.');
    }

    if (attendanceDate < enrolment.startDate || attendanceDate > enrolment.endDate) {
      fail('failed-precondition', 'Attendance date is outside the enrolment period.');
    }

    if (['Expired', 'Completed'].includes(enrolment.status)) {
      fail('failed-precondition', 'This PT enrolment is not active.');
    }

    const memberKey = enrolment.permanentMemberId || enrolment.memberId;
    const attendanceId = `${memberKey}_${attendanceDate}`;
    const attendanceRef = db.doc(
      `${PT_ROOT}/ptAttendance/items/${attendanceId}`
    );

    // Check both permanent and legacy member identities across enrolments.
    const duplicateDocs = [];
    if (enrolment.memberId) {
      const byMemberId = await tx.get(
        ptCollection('ptAttendance').where('memberId', '==', enrolment.memberId)
      );
      duplicateDocs.push(...byMemberId.docs);
    }
    if (enrolment.permanentMemberId) {
      const byPermanentId = await tx.get(
        ptCollection('ptAttendance').where('permanentMemberId', '==', enrolment.permanentMemberId)
      );
      duplicateDocs.push(...byPermanentId.docs);
    }

    if (duplicateDocs.some(doc => doc.data().attendanceDate === attendanceDate)) {
      fail('already-exists', 'This PT member already has attendance for the selected date.');
    }

    const existing = await tx.get(attendanceRef);
    if (existing.exists) {
      fail('already-exists', 'This member already has attendance for the selected date.');
    }

    const completed = Number(enrolment.completedSessions || 0);
    const total = Number(enrolment.totalSessions || 0);

    if (status === 'completed' && completed >= total) {
      fail('failed-precondition', 'No PT sessions remain.');
    }

    const now = new Date().toISOString();
    const attendance = {
      id: attendanceId,
      enrolmentId,
      memberId: enrolment.memberId,
      permanentMemberId: enrolment.permanentMemberId || '',
      memberName: enrolment.memberName || '',
      trainerUid: enrolment.trainerUid,
      trainerName: enrolment.trainerName || '',
      attendanceDate,
      checkInAt: now,
      status,
      createdAt: now,
      createdByUid: actor.uid,
      createdByName: actor.name
    };

    tx.create(attendanceRef, attendance);

    if (status === 'completed') {
      const nextCompleted = completed + 1;
      const nextRemaining = Math.max(0, total - nextCompleted);
      tx.update(enrolmentRef, {
        completedSessions: nextCompleted,
        remainingSessions: nextRemaining,
        status: nextRemaining === 0 ? 'Completed' : 'Active',
        updatedAt: now
      });
    }

    return attendance;
  });

  return { attendance: result };
});

// Owner-only PT attendance date editing. PT data only; session balances are unchanged.
exports.editPtAttendanceDate = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);

  const attendanceId = requiredString(request.data?.attendanceId, 'attendance ID', 180);
  const newDate = validDate(request.data?.newDate, 'new attendance');
  const reason = requiredString(request.data?.reason, 'date correction reason', 500);

  if (reason.length < 5) {
    fail('invalid-argument', 'Date correction reason must contain at least 5 characters.');
  }

  const attendanceRef = db.doc(`${PT_ROOT}/ptAttendance/items/${attendanceId}`);
  const auditRef = ptCollection('ptAttendanceDateCorrections').doc();

  const result = await db.runTransaction(async (tx) => {
    const attendanceSnap = await tx.get(attendanceRef);
    if (!attendanceSnap.exists) {
      fail('not-found', 'PT attendance was not found.');
    }

    const attendance = attendanceSnap.data();
    const enrolmentId = requiredString(attendance.enrolmentId, 'PT enrolment ID', 180);
    const enrolmentRef = db.doc(`${PT_ROOT}/ptMembers/items/${enrolmentId}`);
    const enrolmentSnap = await tx.get(enrolmentRef);

    if (!enrolmentSnap.exists) {
      fail('not-found', 'Linked PT enrolment was not found.');
    }

    const enrolment = enrolmentSnap.data();
    if (enrolment.archived === true || enrolment.status === 'Archived') {
      fail('failed-precondition', 'Archived PT enrolments cannot have attendance dates edited.');
    }

    if (newDate < enrolment.startDate || newDate > enrolment.endDate) {
      fail('failed-precondition', 'New attendance date must be within the PT enrolment period.');
    }

    const oldDate = String(attendance.attendanceDate || '');
    if (newDate === oldDate) {
      fail('failed-precondition', 'The new date is the same as the existing attendance date.');
    }

    // Check both permanent and legacy identities; exclude this record.
    const memberId = attendance.memberId || enrolment.memberId;
    const permanentMemberId = attendance.permanentMemberId || enrolment.permanentMemberId;
    const duplicateDocs = [];

    if (memberId) {
      const byMemberId = await tx.get(
        ptCollection('ptAttendance').where('memberId', '==', memberId)
      );
      duplicateDocs.push(...byMemberId.docs);
    }
    if (permanentMemberId) {
      const byPermanentId = await tx.get(
        ptCollection('ptAttendance').where('permanentMemberId', '==', permanentMemberId)
      );
      duplicateDocs.push(...byPermanentId.docs);
    }

    if (duplicateDocs.some(doc =>
      doc.id !== attendanceId && doc.data().attendanceDate === newDate
    )) {
      fail('already-exists', 'This PT member already has an attendance record for the selected date.');
    }

    const now = new Date().toISOString();

    tx.update(attendanceRef, {
      attendanceDate: newDate,
      dateEditedAt: now,
      dateEditedByUid: actor.uid,
      dateEditedByName: actor.name,
      dateEditReason: reason
    });

    tx.create(auditRef, {
      id: auditRef.id,
      attendanceId,
      enrolmentId,
      memberId: attendance.memberId || '',
      permanentMemberId: attendance.permanentMemberId || '',
      memberName: attendance.memberName || '',
      trainerUid: attendance.trainerUid || '',
      previousDate: oldDate,
      newDate,
      statusUnchanged: String(attendance.status || ''),
      reason,
      editedAt: now,
      editedByUid: actor.uid,
      editedByName: actor.name
    });

    return { attendanceId, previousDate: oldDate, newDate };
  });

  return { correction: result };
});

// Owner-only correction and audit trail in gymData.
exports.correctPtAttendance = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);

  const attendanceId = requiredString(request.data?.attendanceId, 'attendance ID', 180);
  const newStatus = requiredString(request.data?.newStatus, 'corrected status', 20).toLowerCase();
  const reason = requiredString(request.data?.reason, 'correction reason', 500);

  if (!['completed', 'missed', 'cancelled'].includes(newStatus)) {
    fail('invalid-argument', 'Select completed, missed or cancelled.');
  }

  const attendanceRef = db.doc(
    `${PT_ROOT}/ptAttendance/items/${attendanceId}`
  );
  const auditRef = ptCollection('ptAttendanceCorrections').doc();

  const result = await db.runTransaction(async (tx) => {
    const attendanceSnap = await tx.get(attendanceRef);
    if (!attendanceSnap.exists) fail('not-found', 'PT attendance was not found.');

    const attendance = attendanceSnap.data();
    const enrolmentId = requiredString(attendance.enrolmentId, 'PT enrolment ID', 180);
    const enrolmentRef = db.doc(`${PT_ROOT}/ptMembers/items/${enrolmentId}`);
    const enrolmentSnap = await tx.get(enrolmentRef);

    if (!enrolmentSnap.exists) fail('not-found', 'Linked PT enrolment was not found.');

    const enrolment = enrolmentSnap.data();
    const oldStatus = String(attendance.status || '').toLowerCase();

    if (!['completed', 'missed', 'cancelled'].includes(oldStatus) || oldStatus === newStatus) {
      fail('failed-precondition', 'Attendance status cannot be corrected to that value.');
    }

    const total = Number(enrolment.totalSessions);
    const completed = Number(enrolment.completedSessions || 0);
    if (!Number.isInteger(total) || !Number.isInteger(completed) ||
        total < 1 || completed < 0 || completed > total) {
      fail('failed-precondition', 'PT test session balance is inconsistent.');
    }

    const nextCompleted = completed
      - (oldStatus === 'completed' ? 1 : 0)
      + (newStatus === 'completed' ? 1 : 0);

    if (nextCompleted < 0 || nextCompleted > total) {
      fail('failed-precondition', 'Correction would create an invalid session balance.');
    }

    const nextRemaining = total - nextCompleted;
    const now = new Date().toISOString();
    const today = ptTodayChennai();

    const nextStatus = nextCompleted === total ? 'Completed'
      : today < enrolment.startDate ? 'Upcoming'
      : today > enrolment.endDate ? 'Expired' : 'Active';

    tx.update(attendanceRef, {
      status: newStatus,
      correctedAt: now,
      correctedByUid: actor.uid,
      correctedByName: actor.name,
      correctionReason: reason
    });

    tx.update(enrolmentRef, {
      completedSessions: nextCompleted,
      remainingSessions: nextRemaining,
      status: nextStatus,
      updatedAt: now
    });

    tx.create(auditRef, {
      id: auditRef.id,
      attendanceId,
      enrolmentId,
      memberId: attendance.memberId || '',
      permanentMemberId: attendance.permanentMemberId || '',
      memberName: attendance.memberName || '',
      trainerUid: attendance.trainerUid || '',
      attendanceDate: attendance.attendanceDate,
      previousStatus: oldStatus,
      correctedStatus: newStatus,
      reason,
      correctedAt: now,
      correctedByUid: actor.uid,
      correctedByName: actor.name
    });

    return {
      attendanceId,
      previousStatus: oldStatus,
      correctedStatus: newStatus,
      completedSessions: nextCompleted,
      remainingSessions: nextRemaining
    };
  });

  return { correction: result };
});


// Owner-only PT enrolment editing. Member identity and attendance records are preserved.
exports.editPtEnrolment = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);

  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const trainerUid = requiredString(request.data?.trainerUid, 'trainer', 180);
  const planId = requiredString(request.data?.planId, 'PT plan', 60);
  const startDate = validDate(request.data?.startDate, 'PT start');
  const endDate = validDate(request.data?.endDate, 'PT end');
  const completed = Number(request.data?.completedSessions);
  const reason = requiredString(request.data?.reason, 'edit reason', 500);
  const planRef = ptCollection('ptPlans').doc(planId);

  if (endDate < startDate) {
    fail('invalid-argument', 'PT end date cannot be before the start date.');
  }
  const enrolmentRef = ptCollection('ptMembers').doc(enrolmentId);
  const trainerRef = db.doc(`gymData/staffAccess/items/${trainerUid}`);
  const attendanceQuery = ptCollection('ptAttendance')
    .where('enrolmentId', '==', enrolmentId);
  const historyRef = ptCollection('ptEnrolmentHistory').doc();

  const result = await db.runTransaction(async (tx) => {
    const enrolmentSnap = await tx.get(enrolmentRef);
    if (!enrolmentSnap.exists) fail('not-found', 'PT enrolment was not found.');

    const current = enrolmentSnap.data();
    if (current.archived === true || current.status === 'Archived') {
      fail('failed-precondition', 'Archived PT enrolments cannot be edited.');
    }

    const [trainerSnap, attendanceSnap, planSnap] = await Promise.all([
      tx.get(trainerRef),
      tx.get(attendanceQuery),
      tx.get(planRef)
    ]);
    if (!planSnap.exists) fail('not-found', 'Selected PT plan was not found.');

    const savedPlan = planSnap.data();
    const samePlan = current.planId === planId;
    if (!samePlan && savedPlan.active === false) {
      fail('failed-precondition', 'Select an active PT plan.');
    }
    const plan = samePlan ? {
      name: String(current.planName || savedPlan.name || ''),
      months: Number(current.durationMonths || savedPlan.months),
      totalSessions: Number(current.totalSessions || savedPlan.totalSessions)
    } : {
      name: requiredString(savedPlan.name, 'PT plan name', 120),
      months: Number(savedPlan.months),
      totalSessions: Number(savedPlan.totalSessions)
    };
    if (!Number.isInteger(plan.months) || plan.months < 1 ||
        !Number.isInteger(plan.totalSessions) || plan.totalSessions < 1) {
      fail('failed-precondition', 'The selected PT plan has invalid settings.');
    }
    if (!Number.isInteger(completed) || completed < 0 || completed > plan.totalSessions) {
      fail('invalid-argument', 'Completed sessions must be a whole number between 0 and the plan allocation.');
    }

    if (!trainerSnap.exists || trainerSnap.data().active !== true) {
      fail('failed-precondition', 'Select an active PT trainer.');
    }

    // Preserve every attendance record and prevent moving its date outside the enrolment.
    for (const attendanceDoc of attendanceSnap.docs) {
      const attendanceDate = attendanceDoc.data().attendanceDate;
      if (attendanceDate && (attendanceDate < startDate || attendanceDate > endDate)) {
        fail('failed-precondition',
          `Cannot change the dates: attendance exists on ${attendanceDate}.`);
      }
    }

    const permanentMemberId = String(current.permanentMemberId || '').trim();
    const memberQuery = ptCollection('ptMembers');
    const overlapQueries = [
      tx.get(memberQuery.where('memberId', '==', current.memberId))
    ];
    if (permanentMemberId) {
      overlapQueries.push(tx.get(memberQuery.where(
        'permanentMemberId', '==', permanentMemberId
      )));
    }

    const overlapSnaps = await Promise.all(overlapQueries);
    const otherRecords = new Map();
    for (const snap of overlapSnaps) {
      for (const doc of snap.docs) {
        if (doc.id !== enrolmentId) otherRecords.set(doc.id, doc.data());
      }
    }

    for (const other of otherRecords.values()) {
      if (other.archived === true || other.status === 'Archived') continue;
      if (other.startDate && other.endDate &&
          startDate <= other.endDate && endDate >= other.startDate) {
        fail('already-exists', 'This member has another overlapping PT enrolment.');
      }
    }

    const trainer = trainerSnap.data();
    const now = new Date().toISOString();
    const remaining = plan.totalSessions - completed;
    const today = ptTodayChennai();
    const status = remaining === 0 ? 'Completed'
      : today < startDate ? 'Upcoming'
      : today > endDate ? 'Expired' : 'Active';

    const before = {
      trainerUid: current.trainerUid || '',
      trainerName: current.trainerName || '',
      planId: current.planId || '',
      planName: current.planName || '',
      durationMonths: current.durationMonths || 0,
      totalSessions: current.totalSessions || 0,
      startDate: current.startDate || '',
      endDate: current.endDate || '',
      completedSessions: Number(current.completedSessions || 0),
      remainingSessions: Number(current.remainingSessions || 0),
      status: current.status || ''
    };

    const after = {
      trainerUid,
      trainerName: String(trainer.name || trainer.email || 'Trainer').trim(),
      planId,
      planName: plan.name,
      durationMonths: plan.months,
      totalSessions: plan.totalSessions,
      startDate,
      endDate,
      completedSessions: completed,
      remainingSessions: remaining,
      status
    };

    tx.update(enrolmentRef, {
      ...after,
      updatedAt: now,
      updatedByUid: actor.uid,
      updatedByName: actor.name
    });

    tx.create(historyRef, {
      id: historyRef.id,
      enrolmentId,
      eventType: 'edited',
      reason,
      before,
      after,
      actorUid: actor.uid,
      actorName: actor.name,
      createdAt: now
    });

    return { enrolmentId, ...after };
  });

  return { enrolment: result };
});

// Owner-only combined PT history. Includes enrolment, attendance and correction history.
exports.getPtEnrolmentHistory = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);

  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const enrolmentRef = ptCollection('ptMembers').doc(enrolmentId);
  const [enrolmentSnap, eventsSnap, attendanceSnap, correctionsSnap, dateCorrectionsSnap] = await Promise.all([
    enrolmentRef.get(),
    ptCollection('ptEnrolmentHistory').where('enrolmentId', '==', enrolmentId).get(),
    ptCollection('ptAttendance').where('enrolmentId', '==', enrolmentId).get(),
    ptCollection('ptAttendanceCorrections').where('enrolmentId', '==', enrolmentId).get(),
    ptCollection('ptAttendanceDateCorrections').where('enrolmentId', '==', enrolmentId).get()
  ]);

  if (!enrolmentSnap.exists) fail('not-found', 'PT enrolment was not found.');

  const enrolment = enrolmentSnap.data();
  const history = [{
    eventType: 'created',
    createdAt: enrolment.createdAt || '',
    actorUid: enrolment.createdByUid || '',
    actorName: enrolment.createdByName || '',
    summary: 'PT enrolment created',
    details: {
      planName: enrolment.planName || '',
      trainerName: enrolment.trainerName || '',
      startDate: enrolment.startDate || '',
      endDate: enrolment.endDate || '',
      totalSessions: enrolment.totalSessions || 0
    }
  }];

  for (const doc of eventsSnap.docs) {
    const item = doc.data();
    history.push({
      ...item,
      summary: item.eventType === 'archived' ? 'PT enrolment archived'
        : item.eventType === 'edited' ? 'PT enrolment edited' : 'PT enrolment event'
    });
  }

  for (const doc of attendanceSnap.docs) {
    const item = doc.data();
    history.push({
      eventType: 'attendance',
      createdAt: item.createdAt || item.checkInAt || '',
      actorUid: item.createdByUid || '',
      actorName: item.createdByName || '',
      summary: `Attendance: ${item.status || 'unknown'}`,
      details: {
        attendanceDate: item.attendanceDate || '',
        status: item.status || '',
        trainerName: item.trainerName || ''
      }
    });
  }

  for (const doc of correctionsSnap.docs) {
    const item = doc.data();
    history.push({
      eventType: 'attendance-correction',
      createdAt: item.correctedAt || '',
      actorUid: item.correctedByUid || '',
      actorName: item.correctedByName || '',
      summary: `Attendance corrected: ${item.previousStatus || ''} → ${item.correctedStatus || ''}`,
      reason: item.reason || '',
      details: {
        attendanceDate: item.attendanceDate || '',
        attendanceId: item.attendanceId || ''
      }
    });
  }

  for (const doc of dateCorrectionsSnap.docs) {
    const item = doc.data();
    history.push({
      eventType: 'attendance-date-correction',
      createdAt: item.editedAt || '',
      actorUid: item.editedByUid || '',
      actorName: item.editedByName || '',
      summary: `Attendance date corrected: ${item.previousDate || ''} → ${item.newDate || ''}`,
      reason: item.reason || '',
      details: {
        attendanceId: item.attendanceId || '',
        previousDate: item.previousDate || '',
        newDate: item.newDate || '',
        statusUnchanged: item.statusUnchanged || ''
      }
    });
  }

  history.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return {
    enrolment: { ...enrolment, id: enrolmentSnap.id },
    history
  };
});

// Owner-only soft archive. Attendance and history records are deliberately retained.
exports.archivePtEnrolment = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);

  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const reason = requiredString(request.data?.reason, 'archive reason', 500);
  const enrolmentRef = ptCollection('ptMembers').doc(enrolmentId);
  const historyRef = ptCollection('ptEnrolmentHistory').doc();

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(enrolmentRef);
    if (!snap.exists) fail('not-found', 'PT enrolment was not found.');

    const current = snap.data();
    if (current.archived === true || current.status === 'Archived') {
      fail('failed-precondition', 'This PT enrolment is already archived.');
    }

    const now = new Date().toISOString();
    tx.update(enrolmentRef, {
      archived: true,
      archivedAt: now,
      archivedByUid: actor.uid,
      archivedByName: actor.name,
      archiveReason: reason,
      status: 'Archived',
      updatedAt: now
    });

    tx.create(historyRef, {
      id: historyRef.id,
      enrolmentId,
      eventType: 'archived',
      reason,
      actorUid: actor.uid,
      actorName: actor.name,
      createdAt: now
    });

    return { enrolmentId, archived: true, archivedAt: now };
  });

  return { archive: result };
});


// Owner-only, read-only, paginated PT audit export.
// Only the allowlisted PT collections can be read through this endpoint.
exports.exportPtCollectionPage = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);

  const allowedCollections = new Set([
    'ptPlans',
    'ptMembers',
    'ptEnrolmentHistory',
    'ptAttendanceCorrections',
    'ptAttendanceDateCorrections',
    'ptAttendance'
  ]);

  const collectionName = requiredString(
    request.data?.collectionName,
    'PT export collection',
    80
  );

  if (!allowedCollections.has(collectionName)) {
    fail('invalid-argument', 'This PT export collection is not allowed.');
  }

  const afterId = request.data?.afterId || '';
  if (typeof afterId !== 'string' || afterId.length > 180) {
    fail('invalid-argument', 'Invalid PT export page cursor.');
  }

  const pageSize = 300;
  let query = ptCollection(collectionName)
    .orderBy(FieldPath.documentId())
    .limit(pageSize);

  if (afterId) {
    query = query.startAfter(afterId);
  }

  const snapshot = await query.get();
  const rows = snapshot.docs.map(doc => ({
    id: doc.id,
    ...doc.data()
  }));

  return {
    collectionName,
    rows,
    nextAfterId: snapshot.docs.length === pageSize
      ? snapshot.docs[snapshot.docs.length - 1].id
      : null,
    hasMore: snapshot.docs.length === pageSize
  };
});
