'use strict';

const { randomUUID, createHash } = require('crypto');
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

// ============================================================
// BENZ GYM PERSONAL TRAINING - TEST IMPLEMENTATION
// ============================================================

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

function ptRequireOwner(actor) {
  if (actor.role !== 'owner') {
    fail('permission-denied', 'Only the Owner can manage PT enrolments.');
  }
}

exports.createPtEnrolment = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  ptRequireOwner(actor);

  const memberId = requiredString(request.data?.memberId, 'member ID', 180);
  const trainerUid = requiredString(request.data?.trainerUid, 'trainer', 180);
  const planId = requiredString(request.data?.planId, 'PT plan', 60);
  const startDate = validDate(request.data?.startDate, 'PT start');

  const plan = PT_PLANS[planId];
  if (!plan) {
    fail('invalid-argument', 'Select one of the approved PT plans.');
  }

  const memberRef = db.doc(`gymData/members/items/${memberId}`);
  const trainerRef = db.doc(`gymData/staffAccess/items/${trainerUid}`);
  const enrolmentRef = db.collection('gymData/ptMembers/items').doc();

  const result = await db.runTransaction(async (transaction) => {
    const [memberSnap, trainerSnap] = await Promise.all([
      transaction.get(memberRef),
      transaction.get(trainerRef)
    ]);

    if (!memberSnap.exists) {
      fail('not-found', 'The selected gym member was not found.');
    }

    if (!trainerSnap.exists || trainerSnap.data().active !== true) {
      fail('failed-precondition', 'Select an active Staff trainer.');
    }

    const member = memberSnap.data();
    const trainer = trainerSnap.data();
    const endDate = ptAddMonths(startDate, plan.months);
    const permanentMemberId = String(member.permanentMemberId || '').trim();

    // Check both the current membership record and permanent BENZ identity.
    const ptCollection = db.collection('gymData/ptMembers/items');
    const overlapQueries = [
      transaction.get(ptCollection.where('memberId', '==', memberId))
    ];

    if (permanentMemberId) {
      overlapQueries.push(
        transaction.get(
          ptCollection.where('permanentMemberId', '==', permanentMemberId)
        )
      );
    }

    const overlapResults = await Promise.all(overlapQueries);
    const existingEnrolments = new Map();

    for (const snapshot of overlapResults) {
      for (const existingDoc of snapshot.docs) {
        existingEnrolments.set(existingDoc.id, existingDoc.data());
      }
    }

    for (const existing of existingEnrolments.values()) {
      if (
        existing.startDate &&
        existing.endDate &&
        startDate <= existing.endDate &&
        endDate >= existing.startDate
      ) {
        fail(
          'already-exists',
          `This member already has a PT enrolment overlapping ${existing.startDate} to ${existing.endDate}.`
        );
      }
    }

    const enrolment = {
      id: enrolmentRef.id,
      memberId,
      permanentMemberId: member.permanentMemberId || '',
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
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdByUid: actor.uid,
      createdByName: actor.name
    };

    transaction.create(enrolmentRef, enrolment);
    return enrolment;
  });

  return { enrolment: result };
});

exports.recordPtAttendance = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);

  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const attendanceDate = validDate(request.data?.attendanceDate, 'attendance');
  const status = requiredString(request.data?.status, 'attendance status', 20).toLowerCase();

  if (!['completed', 'missed', 'cancelled'].includes(status)) {
    fail('invalid-argument', 'Attendance must be completed, missed or cancelled.');
  }

  if (actor.role === 'staff' && attendanceDate !== ptTodayChennai()) {
    fail('permission-denied', 'Staff can record PT attendance only for today.');
  }

  const enrolmentRef = db.doc(`gymData/ptMembers/items/${enrolmentId}`);

  const result = await db.runTransaction(async (transaction) => {
    const enrolmentSnap = await transaction.get(enrolmentRef);

    if (!enrolmentSnap.exists) {
      fail('not-found', 'PT enrolment was not found.');
    }

    const enrolment = enrolmentSnap.data();

    if (actor.role === 'staff' && enrolment.trainerUid !== actor.uid) {
      fail('permission-denied', 'This PT member is assigned to another trainer.');
    }

    if (attendanceDate < enrolment.startDate || attendanceDate > enrolment.endDate) {
      fail('failed-precondition', 'Attendance date is outside the PT enrolment period.');
    }

    if (enrolment.status === 'Expired' || enrolment.status === 'Completed') {
      fail('failed-precondition', 'This PT enrolment is not active.');
    }

    const memberKey = enrolment.permanentMemberId || enrolment.memberId;
    const attendanceId = `${memberKey}_${attendanceDate}`;
    const attendanceRef = db.doc(`gymData/ptAttendance/items/${attendanceId}`);

    const existingAttendance = await transaction.get(attendanceRef);

    if (existingAttendance.exists) {
      fail('already-exists', 'This member already has a PT attendance record today.');
    }

    const completed = Number(enrolment.completedSessions || 0);
    const total = Number(enrolment.totalSessions || 0);

    if (status === 'completed' && completed >= total) {
      fail('failed-precondition', 'No PT sessions remain in this enrolment.');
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

    transaction.create(attendanceRef, attendance);

    if (status === 'completed') {
      const nextCompleted = completed + 1;
      const nextRemaining = Math.max(0, total - nextCompleted);

      transaction.update(enrolmentRef, {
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

// Owner-only PT attendance correction with a separate audit history.
exports.correctPtAttendance = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  ptRequireOwner(actor);

  const attendanceId = requiredString(
    request.data?.attendanceId, 'attendance ID', 180
  );
  const newStatus = requiredString(
    request.data?.newStatus, 'corrected attendance status', 20
  ).toLowerCase();
  const reason = requiredString(
    request.data?.reason, 'correction reason', 500
  );

  if (!['completed', 'missed', 'cancelled'].includes(newStatus)) {
    fail('invalid-argument', 'Select completed, missed or cancelled.');
  }

  const attendanceRef =
    db.doc(`gymData/ptAttendance/items/${attendanceId}`);
  const auditRef =
    db.collection('gymData/ptAttendanceCorrections/items').doc();

  const result = await db.runTransaction(async (transaction) => {
    const attendanceSnap = await transaction.get(attendanceRef);

    if (!attendanceSnap.exists) {
      fail('not-found', 'PT attendance record was not found.');
    }

    const attendance = attendanceSnap.data();
    const enrolmentId = requiredString(
      attendance.enrolmentId, 'PT enrolment ID', 180
    );
    const enrolmentRef =
      db.doc(`gymData/ptMembers/items/${enrolmentId}`);
    const enrolmentSnap = await transaction.get(enrolmentRef);

    if (!enrolmentSnap.exists) {
      fail('not-found', 'Linked PT enrolment was not found.');
    }

    const enrolment = enrolmentSnap.data();
    const oldStatus = String(attendance.status || '').toLowerCase();

    if (!['completed', 'missed', 'cancelled'].includes(oldStatus)) {
      fail('failed-precondition', 'Existing attendance status is invalid.');
    }

    if (oldStatus === newStatus) {
      fail('failed-precondition', 'The attendance already has this status.');
    }

    const total = Number(enrolment.totalSessions);
    const completed = Number(enrolment.completedSessions || 0);

    if (
      !Number.isInteger(total) ||
      !Number.isInteger(completed) ||
      total < 1 ||
      completed < 0 ||
      completed > total
    ) {
      fail('failed-precondition', 'PT session balance is inconsistent.');
    }

    const nextCompleted =
      completed
      - (oldStatus === 'completed' ? 1 : 0)
      + (newStatus === 'completed' ? 1 : 0);

    if (nextCompleted < 0 || nextCompleted > total) {
      fail('failed-precondition', 'Correction would create an invalid session balance.');
    }

    const nextRemaining = total - nextCompleted;
    const now = new Date().toISOString();
    const today = ptTodayChennai();

    let nextEnrolmentStatus;
    if (nextCompleted === total) {
      nextEnrolmentStatus = 'Completed';
    } else if (today < enrolment.startDate) {
      nextEnrolmentStatus = 'Upcoming';
    } else if (today > enrolment.endDate) {
      nextEnrolmentStatus = 'Expired';
    } else {
      nextEnrolmentStatus = 'Active';
    }

    transaction.update(attendanceRef, {
      status: newStatus,
      correctedAt: now,
      correctedByUid: actor.uid,
      correctedByName: actor.name,
      correctionReason: reason
    });

    transaction.update(enrolmentRef, {
      completedSessions: nextCompleted,
      remainingSessions: nextRemaining,
      status: nextEnrolmentStatus,
      updatedAt: now
    });

    transaction.create(auditRef, {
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

// ============================================================
// BENZ GYM PT ISOLATED TEST BACKEND
// All records use gymDataTest only.
// ============================================================

const PT_TEST_ROOT = 'gymDataTest';
const PT_TEST_PLANS = {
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

function ptTestCollection(name) {
  return db.collection(`${PT_TEST_ROOT}/${name}/items`);
}

async function ptTestAuthorize(request) {
  // Use the same live Owner/Staff authorization as the full app.
  // PT test data remains isolated in gymDataTest.
  return authorize(request);
}

function ptTestRequireOwner(actor) {
  if (actor.role !== 'owner') {
    fail('permission-denied', 'Only the Owner can perform this action.');
  }
}

// Load only isolated test data. No production collection is queried.
exports.getPtTestData = onCall({ region: REGION }, async (request) => {
  const actor = await ptTestAuthorize(request);

  const plansRef = ptTestCollection('ptPlans');

  // Live member and Staff records are read-only lookup sources.
  const membersRef = db.collection('gymDataTest/members/items');
  const staffRef = db.collection('gymData/staffAccess/items');

  // All PT test activity remains isolated in gymDataTest.
  const enrolmentsRef = ptTestCollection('ptMembers');
  const attendanceRef = ptTestCollection('ptAttendance');

  if (actor.role === 'owner') {
    const batch = db.batch();

    for (const [id, plan] of Object.entries(PT_TEST_PLANS)) {
      const ref = plansRef.doc(id);
      const snap = await ref.get();
      if (!snap.exists) {
        batch.set(ref, { id, ...plan, createdAt: new Date().toISOString() });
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

// Owner-only PT enrolment creation in gymDataTest.
exports.createPtEnrolmentTest = onCall({ region: REGION }, async (request) => {
  const actor = await ptTestAuthorize(request);
  ptTestRequireOwner(actor);

  const memberId = requiredString(request.data?.memberId, 'member ID', 180);
  const trainerUid = requiredString(request.data?.trainerUid, 'trainer', 180);
  const planId = requiredString(request.data?.planId, 'PT plan', 60);
  const startDate = validDate(request.data?.startDate, 'PT start');
  const plan = PT_TEST_PLANS[planId];

  if (!plan) fail('invalid-argument', 'Select an approved PT test plan.');

  // Validate against live records; these references are read-only.
  const memberRef = db.doc(`gymDataTest/members/items/${memberId}`);
  const trainerRef = db.doc(`gymData/staffAccess/items/${trainerUid}`);

  // The created PT enrolment remains test-only.
  const enrolmentRef = ptTestCollection('ptMembers').doc();

  const result = await db.runTransaction(async (tx) => {
    const [memberSnap, trainerSnap] = await Promise.all([
      tx.get(memberRef),
      tx.get(trainerRef)
    ]);

    if (!memberSnap.exists) fail('not-found', 'Test member was not found.');
    console.info('PT_TRAINER_DIAGNOSTIC', {
      trainerUid,
      documentExists: trainerSnap.exists,
      active: trainerSnap.exists ? trainerSnap.data().active : null,
      activeType: trainerSnap.exists ? typeof trainerSnap.data().active : null
    });

    if (!trainerSnap.exists || trainerSnap.data().active !== true) {
      fail('failed-precondition', 'Select an active PT test trainer.');
    }

    const member = memberSnap.data();
    const trainer = trainerSnap.data();
    const endDate = ptAddMonths(startDate, plan.months);
    const permanentMemberId = String(member.permanentMemberId || '').trim();
    const existingQuery = ptTestCollection('ptMembers');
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
      if (item.startDate && item.endDate &&
          startDate <= item.endDate && endDate >= item.startDate) {
        fail('already-exists', 'This test member has an overlapping PT enrolment.');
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
exports.recordPtAttendanceTest = onCall({ region: REGION }, async (request) => {
  const actor = await ptTestAuthorize(request);
  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const attendanceDate = validDate(request.data?.attendanceDate, 'attendance');
  const status = requiredString(request.data?.status, 'attendance status', 20).toLowerCase();

  if (!['completed', 'missed', 'cancelled'].includes(status)) {
    fail('invalid-argument', 'Attendance must be completed, missed or cancelled.');
  }

  if (actor.role === 'staff' && attendanceDate !== ptTodayChennai()) {
    fail('permission-denied', 'Staff can record attendance only for today.');
  }

  const enrolmentRef = db.doc(`${PT_TEST_ROOT}/ptMembers/items/${enrolmentId}`);

  const result = await db.runTransaction(async (tx) => {
    const enrolmentSnap = await tx.get(enrolmentRef);
    if (!enrolmentSnap.exists) fail('not-found', 'PT test enrolment was not found.');

    const enrolment = enrolmentSnap.data();

    if (enrolment.archived === true || enrolment.status === 'Archived') {
      fail('failed-precondition', 'This PT enrolment has been archived.');
    }

    if (actor.role === 'staff' && enrolment.trainerUid !== actor.uid) {
      fail('permission-denied', 'This test member is assigned to another trainer.');
    }

    if (attendanceDate < enrolment.startDate || attendanceDate > enrolment.endDate) {
      fail('failed-precondition', 'Attendance date is outside the enrolment period.');
    }

    if (['Expired', 'Completed'].includes(enrolment.status)) {
      fail('failed-precondition', 'This PT test enrolment is not active.');
    }

    const memberKey = enrolment.permanentMemberId || enrolment.memberId;
    const attendanceId = `${memberKey}_${attendanceDate}`;
    const attendanceRef = db.doc(
      `${PT_TEST_ROOT}/ptAttendance/items/${attendanceId}`
    );

    // Check both permanent and legacy member identities across enrolments.
    const duplicateDocs = [];
    if (enrolment.memberId) {
      const byMemberId = await tx.get(
        ptTestCollection('ptAttendance').where('memberId', '==', enrolment.memberId)
      );
      duplicateDocs.push(...byMemberId.docs);
    }
    if (enrolment.permanentMemberId) {
      const byPermanentId = await tx.get(
        ptTestCollection('ptAttendance').where('permanentMemberId', '==', enrolment.permanentMemberId)
      );
      duplicateDocs.push(...byPermanentId.docs);
    }

    if (duplicateDocs.some(doc => doc.data().attendanceDate === attendanceDate)) {
      fail('already-exists', 'This PT member already has attendance for the selected date.');
    }

    const existing = await tx.get(attendanceRef);
    if (existing.exists) {
      fail('already-exists', 'This test member already has attendance for the selected date.');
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

// Owner-only PT attendance date editing. Test data only; session balances are unchanged.
exports.editPtAttendanceDateTest = onCall({ region: REGION }, async (request) => {
  const actor = await ptTestAuthorize(request);
  ptTestRequireOwner(actor);

  const attendanceId = requiredString(request.data?.attendanceId, 'attendance ID', 180);
  const newDate = validDate(request.data?.newDate, 'new attendance');
  const reason = requiredString(request.data?.reason, 'date correction reason', 500);

  if (reason.length < 5) {
    fail('invalid-argument', 'Date correction reason must contain at least 5 characters.');
  }

  const attendanceRef = db.doc(`${PT_TEST_ROOT}/ptAttendance/items/${attendanceId}`);
  const auditRef = ptTestCollection('ptAttendanceDateCorrections').doc();

  const result = await db.runTransaction(async (tx) => {
    const attendanceSnap = await tx.get(attendanceRef);
    if (!attendanceSnap.exists) {
      fail('not-found', 'PT test attendance was not found.');
    }

    const attendance = attendanceSnap.data();
    const enrolmentId = requiredString(attendance.enrolmentId, 'PT enrolment ID', 180);
    const enrolmentRef = db.doc(`${PT_TEST_ROOT}/ptMembers/items/${enrolmentId}`);
    const enrolmentSnap = await tx.get(enrolmentRef);

    if (!enrolmentSnap.exists) {
      fail('not-found', 'Linked PT test enrolment was not found.');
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
        ptTestCollection('ptAttendance').where('memberId', '==', memberId)
      );
      duplicateDocs.push(...byMemberId.docs);
    }
    if (permanentMemberId) {
      const byPermanentId = await tx.get(
        ptTestCollection('ptAttendance').where('permanentMemberId', '==', permanentMemberId)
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

// Owner-only correction and audit trail in gymDataTest.
exports.correctPtAttendanceTest = onCall({ region: REGION }, async (request) => {
  const actor = await ptTestAuthorize(request);
  ptTestRequireOwner(actor);

  const attendanceId = requiredString(request.data?.attendanceId, 'attendance ID', 180);
  const newStatus = requiredString(request.data?.newStatus, 'corrected status', 20).toLowerCase();
  const reason = requiredString(request.data?.reason, 'correction reason', 500);

  if (!['completed', 'missed', 'cancelled'].includes(newStatus)) {
    fail('invalid-argument', 'Select completed, missed or cancelled.');
  }

  const attendanceRef = db.doc(
    `${PT_TEST_ROOT}/ptAttendance/items/${attendanceId}`
  );
  const auditRef = ptTestCollection('ptAttendanceCorrections').doc();

  const result = await db.runTransaction(async (tx) => {
    const attendanceSnap = await tx.get(attendanceRef);
    if (!attendanceSnap.exists) fail('not-found', 'PT test attendance was not found.');

    const attendance = attendanceSnap.data();
    const enrolmentId = requiredString(attendance.enrolmentId, 'PT enrolment ID', 180);
    const enrolmentRef = db.doc(`${PT_TEST_ROOT}/ptMembers/items/${enrolmentId}`);
    const enrolmentSnap = await tx.get(enrolmentRef);

    if (!enrolmentSnap.exists) fail('not-found', 'Linked PT test enrolment was not found.');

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
exports.editPtEnrolmentTest = onCall({ region: REGION }, async (request) => {
  const actor = await ptTestAuthorize(request);
  ptTestRequireOwner(actor);

  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const trainerUid = requiredString(request.data?.trainerUid, 'trainer', 180);
  const planId = requiredString(request.data?.planId, 'PT plan', 60);
  const startDate = validDate(request.data?.startDate, 'PT start');
  const endDate = validDate(request.data?.endDate, 'PT end');
  const completed = Number(request.data?.completedSessions);
  const reason = requiredString(request.data?.reason, 'edit reason', 500);
  const plan = PT_TEST_PLANS[planId];

  if (!plan) fail('invalid-argument', 'Select an approved PT test plan.');
  if (endDate < startDate) {
    fail('invalid-argument', 'PT end date cannot be before the start date.');
  }
  if (!Number.isInteger(completed) || completed < 0 || completed > plan.totalSessions) {
    fail('invalid-argument', 'Completed sessions must be a whole number between 0 and the plan allocation.');
  }

  const enrolmentRef = ptTestCollection('ptMembers').doc(enrolmentId);
  const trainerRef = db.doc(`gymData/staffAccess/items/${trainerUid}`);
  const attendanceQuery = ptTestCollection('ptAttendance')
    .where('enrolmentId', '==', enrolmentId);
  const historyRef = ptTestCollection('ptEnrolmentHistory').doc();

  const result = await db.runTransaction(async (tx) => {
    const enrolmentSnap = await tx.get(enrolmentRef);
    if (!enrolmentSnap.exists) fail('not-found', 'PT enrolment was not found.');

    const current = enrolmentSnap.data();
    if (current.archived === true || current.status === 'Archived') {
      fail('failed-precondition', 'Archived PT enrolments cannot be edited.');
    }

    const [trainerSnap, attendanceSnap] = await Promise.all([
      tx.get(trainerRef),
      tx.get(attendanceQuery)
    ]);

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
    const memberQuery = ptTestCollection('ptMembers');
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
exports.getPtEnrolmentHistoryTest = onCall({ region: REGION }, async (request) => {
  const actor = await ptTestAuthorize(request);
  ptTestRequireOwner(actor);

  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const enrolmentRef = ptTestCollection('ptMembers').doc(enrolmentId);
  const [enrolmentSnap, eventsSnap, attendanceSnap, correctionsSnap] = await Promise.all([
    enrolmentRef.get(),
    ptTestCollection('ptEnrolmentHistory').where('enrolmentId', '==', enrolmentId).get(),
    ptTestCollection('ptAttendance').where('enrolmentId', '==', enrolmentId).get(),
    ptTestCollection('ptAttendanceCorrections').where('enrolmentId', '==', enrolmentId).get()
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

  history.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return {
    enrolment: { ...enrolment, id: enrolmentSnap.id },
    history
  };
});

// Owner-only soft archive. Attendance and history records are deliberately retained.
exports.archivePtEnrolmentTest = onCall({ region: REGION }, async (request) => {
  const actor = await ptTestAuthorize(request);
  ptTestRequireOwner(actor);

  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const reason = requiredString(request.data?.reason, 'archive reason', 500);
  const enrolmentRef = ptTestCollection('ptMembers').doc(enrolmentId);
  const historyRef = ptTestCollection('ptEnrolmentHistory').doc();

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


// Read-only live snapshot for the isolated full-app test website.
// This function reads live gymData only. It never writes to live data
// or to gymDataTest.

exports.copyLivePlansToTest = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  if (actor.role !== 'owner') fail('permission-denied', 'Only the Owner can copy plans.');

  const source = await db.collection('gymData/plans/items').get();
  if (source.empty) fail('failed-precondition', 'No live plans were found.');

  const batch = db.batch();
  const copiedAt = new Date().toISOString();

  for (const docSnap of source.docs) {
    const data = docSnap.data();
    batch.set(testCollection('plans').doc(docSnap.id), {
      ...data,
      id: docSnap.id,
      source: 'live-copy',
      testRecord: true,
      copiedAt
    }, { merge: true });
  }

  await batch.commit();
  return { copied: source.size, copiedAt };
});


exports.getFullAppLiveSnapshotTest = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);

  // Test business data only. Live staffAccess remains a read-only
  // reference for role and staff-profile authorization.
  const readTest = async (name) => {
    const snap = await testCollection(name).get();
    return snap.docs.map(d => ({
      id: d.id,
      ...d.data(),
      source: 'test',
      testRecord: true
    }));
  };

  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

  const [
    testMembers,
    testRenewals,
    overrides,
    plans
  ] = await Promise.all([
    readTest('members'),
    readTest('renewals'),
    readTest('memberOverrides'),
    readTest('plans')
  ]);

  const overrideMap = new Map(
    overrides.map(o => [`${o.source || 'test'}:${o.id}`, o])
  );

  const mergedTestMembers = testMembers.map(m => {
    const override =
      overrideMap.get(`test:${m.id}`) ||
      overrideMap.get(`live:${m.id}`);

    return override
      ? { ...m, ...override, id: m.id, source: 'test', testRecord: true }
      : m;
  });

  const allMembers = [
    ...mergedTestMembers,
    ...testRenewals.map(r => ({
      ...r,
      source: 'test',
      testRecord: true,
      renewalRecord: true,
      permanentMemberId: r.permanentMemberId || ''
    }))
  ];

  if (actor.role === 'owner') {
    const [
      payments,
      expenses,
      duesClosures,
      staffAccess,
      attendance
    ] = await Promise.all([
      readTest('payments'),
      readTest('expenses'),
      readTest('duesClosures'),
      db.collection('gymData/staffAccess/items').get(),
      readTest('attendance')
    ]);

    return {
      source: 'test-only',
      actor: { uid: actor.uid, role: 'owner', name: actor.name },
      staffProfile: null,
      records: {
        members: allMembers,
        plans,
        payments,
        expenses,
        duesClosures,
        staffAccess: staffAccess.docs.map(d => ({
          id: d.id,
          ...d.data(),
          source: 'live-read-only'
        })),
        attendance
      }
    };
  }

  // Keep the live Staff profile as the source of truth for permissions.
  const staffSnap = await db.doc(`gymData/staffAccess/items/${actor.uid}`).get();

  if (!staffSnap.exists || staffSnap.data().active !== true) {
    fail('permission-denied', 'Active Staff profile not found.');
  }

  const liveStaff = staffSnap.data();
  const staffProfile = {
    uid: staffSnap.id,
    name: String(liveStaff.name || actor.name),
    staffType: String(liveStaff.staffType || ''),
    active: liveStaff.active === true
  };

  const cutoffDate = new Date(`${today}T00:00:00Z`);
  cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 30);
  const staffExpiryCutoff = cutoffDate.toISOString().slice(0, 10);

  const visibleMembers = allMembers
    .filter(m =>
      Boolean(m.start) &&
      Boolean(m.expiry) &&
      m.start <= today &&
      m.expiry >= staffExpiryCutoff
    )
    .map(m => ({
      id: m.id,
      permanentMemberId: String(m.permanentMemberId || ''),
      name: String(m.name || ''),
      phone: String(m.phone || ''),
      planId: String(m.planId || ''),
      planName: String(m.planName || ''),
      start: String(m.start || ''),
      expiry: String(m.expiry || ''),
      fee: Number(m.fee || 0),
      pendingDue: Number(m.pendingDue ?? m.fee ?? 0),
      source: 'test',
      testRecord: true,
      renewalRecord: m.renewalRecord === true
    }));

  let attendance = [];

  if (staffProfile.staffType === 'full-time') {
    const testAttendance = await testCollection('attendance')
      .where('staffUid', '==', actor.uid)
      .get();

    attendance = testAttendance.docs.map(d => {
      const data = d.data();
      return {
        id: d.id,
        workDate: String(data.workDate || ''),
        staffUid: actor.uid,
        punchInAt: data.punchInAt || null,
        punchOutAt: data.punchOutAt || null,
        source: 'test',
        testRecord: true
      };
    });
  }

  return {
    source: 'test-only',
    actor: {
      uid: actor.uid,
      role: 'staff',
      name: actor.name,
      staffType: staffProfile.staffType
    },
    staffProfile,
    records: {
      members: visibleMembers,
      plans,
      payments: [],
      expenses: [],
      duesClosures: [],
      staffAccess: [],
      attendance
    }
  };
});

// FULL APP MEMBER MANAGEMENT - ISOLATED TEST IMPLEMENTATION
// Live gymData is read-only. All test writes go to gymDataTest.
// No BENZ IDs, permanent profile writes, phone-index writes,
// or member-counter writes are permitted in these functions.
// ============================================================

function testCollection(name) {
  return db.collection(`gymDataTest/${name}/items`);
}

function testMemberView(docSnap, override = null) {
  const base = { id: docSnap.id, ...docSnap.data() };
  return override ? { ...base, ...override, id: docSnap.id } : base;
}


exports.lookupMemberByPhoneTest = onCall({ region: REGION }, async (request) => {
  await authorize(request);
  const phone = requiredString(request.data?.phone, 'phone number', 30);
  const normalized = normalizeIndianPhone(phone);
  if (!normalized) fail('invalid-argument', 'Enter a valid 10-digit Indian mobile number.');

  const testSnap = await testCollection('members').get();

  const matches = testSnap.docs
    .map(d => ({ id: d.id, ...d.data(), source: 'test', testRecord: true }))
    .filter(m => normalizeIndianPhone(m.phone) === normalized);

  const unique = new Map();
  for (const m of matches) unique.set(`${m.source}:${m.id}`, m);

  if (unique.size > 1) {
    return {
      found: true,
      multipleMatches: true,
      message: 'More than one membership uses this phone number. Please review the records.',
      matches: [...unique.values()].map(m => ({
        id: m.id,
        permanentMemberId: m.permanentMemberId || '',
        name: String(m.name || ''),
        phone: String(m.phone || ''),
        source: m.source
      }))
    };
  }

  if (unique.size === 1) {
    const m = [...unique.values()][0];
    return {
      found: true,
      multipleMatches: false,
      id: m.id,
      permanentMemberId: m.permanentMemberId || '',
      name: String(m.name || ''),
      phone: String(m.phone || ''),
      source: m.source
    };
  }

  return { found: false, multipleMatches: false };
});

exports.createMemberTest = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data?.member;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('invalid-argument', 'Membership details are missing.');
  }

  const name = requiredString(input.name, 'member name', 120);
  const phone = requiredString(input.phone, 'phone number', 30);
  const isTestPlaceholder = /^TEST-\d{3}$/.test(phone);
  const normalized = isTestPlaceholder ? phone : normalizeIndianPhone(phone);
  if (!normalized) {
    fail('invalid-argument', 'Use a valid 10-digit mobile number or a TEST-001 style test placeholder.');
  }

  const planId = requiredString(input.planId, 'membership plan', 100);
  const start = validDate(input.start, 'start');
  const expiry = validDate(input.expiry, 'expiry');
  const fee = validFee(input.fee);

  const [planSnap, testMembers, testPhoneIndex] = await Promise.all([
    testCollection('plans').doc(planId).get(),
    testCollection('members').get(),
    testCollection('memberPhoneIndex').doc(phoneIndexDocumentId(normalized)).get()
  ]);

  if (!planSnap.exists) {
    fail('failed-precondition', 'The selected plan is not copied into the test app yet.');
  }

  const testDuplicate = testPhoneIndex.exists || testMembers.docs.some(d =>
    isTestPlaceholder
      ? String(d.data().phone || '').trim() === phone
      : normalizeIndianPhone(d.data().phone) === normalized
  );

  if (testDuplicate) {
    fail('already-exists', 'This phone number already exists. Use phone lookup and the appropriate renewal workflow.');
  }

  const membershipRef = testCollection('members').doc();
  const profileCounterRef = testCollection('memberIdCounter').doc('current');
  const phoneIndexRef = testCollection('memberPhoneIndex').doc(phoneIndexDocumentId(normalized));
  const now = new Date().toISOString();

  const result = await db.runTransaction(async (tx) => {
    const [counterSnap, indexSnap, membershipSnap] = await Promise.all([
      tx.get(profileCounterRef),
      tx.get(phoneIndexRef),
      tx.get(membershipRef)
    ]);

    if (indexSnap.exists) fail('already-exists', 'This phone number is already registered in the test app.');
    if (membershipSnap.exists) fail('already-exists', 'Test membership ID collision. Please retry.');

    const lastNumber = counterSnap.exists ? Number(counterSnap.data().lastNumber) : 0;
    if (!Number.isSafeInteger(lastNumber) || lastNumber < 0) {
      fail('failed-precondition', 'Test member ID counter is invalid.');
    }

    const nextNumber = lastNumber + 1;
    const permanentMemberId = `BENZ-T${String(nextNumber).padStart(3, '0')}`;
    const profileRef = testCollection('permanentMembers').doc(permanentMemberId);
    const profileSnap = await tx.get(profileRef);
    if (profileSnap.exists) fail('already-exists', 'Next test Member ID already exists. Allocation stopped.');

    const planName = requiredString(planSnap.data().name, 'plan name', 120);
    const membership = {
      id: membershipRef.id,
      permanentMemberId,
      name,
      phone,
      email: typeof input.email === 'string' ? input.email.trim().slice(0, 254) : '',
      planId,
      planName,
      start,
      expiry,
      fee,
      notes: typeof input.notes === 'string' ? input.notes.trim().slice(0, 2000) : '',
      paidTotal: 0,
      waivedTotal: 0,
      pendingDue: fee,
      createdAt: now,
      updatedAt: now,
      source: 'test',
      testRecord: true,
      ...actorFields(actor, 'created')
    };

    tx.create(profileRef, {
      id: permanentMemberId,
      name,
      phone,
      createdAt: now,
      createdByUid: actor.uid,
      source: 'test',
      testRecord: true
    });
    tx.set(profileCounterRef, {
      prefix: 'BENZ-T',
      lastNumber: nextNumber,
      updatedAt: now,
      updatedByUid: actor.uid,
      testRecord: true
    });
    tx.create(phoneIndexRef, {
      normalizedPhone: normalized,
      permanentMemberId,
      createdAt: now,
      updatedAt: now,
      testRecord: true
    });
    tx.create(membershipRef, membership);

    return { permanentMemberId, membership };
  });

  return result;
});

exports.recordTestPayment = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  if (actor.role !== 'owner') {
    fail('permission-denied', 'Only the Owner can record payments.');
  }

  const input = request.data || {};
  const memberId = requiredString(input.memberId, 'member ID', 180);
  const amount = validFee(input.amount);
  if (amount <= 0) fail('invalid-argument', 'Payment amount must be greater than zero.');

  const date = validDate(input.date, 'payment date');
  const method = requiredString(input.method, 'payment method', 60);
  const reference = typeof input.reference === 'string' ? input.reference.trim().slice(0, 160) : '';
  const notes = typeof input.notes === 'string' ? input.notes.trim().slice(0, 1000) : '';

  const isRenewal = input.renewalRecord === true;
  const memberCollection = isRenewal ? 'renewals' : 'members';
  const memberRef = testCollection(memberCollection).doc(memberId);
  const paymentRef = testCollection('payments').doc();

  const result = await db.runTransaction(async (tx) => {
    const memberSnap = await tx.get(memberRef);
    if (!memberSnap.exists) fail('not-found', 'Test membership was not found.');

    const member = memberSnap.data();
    if (member.testRecord !== true) {
      fail('failed-precondition', 'Payments can only be recorded for test memberships.');
    }

    const paymentsQuery = testCollection('payments')
      .where('memberId', '==', memberId);
    const paymentSnaps = await tx.get(paymentsQuery);

    const paidBefore = paymentSnaps.docs.reduce(
      (sum, d) => sum + Number(d.data().amount || 0), 0
    );
    const fee = Number(member.fee || 0);
    const waived = Number(member.waivedTotal || 0);
    const pending = Math.max(0, fee - paidBefore - waived);

    if (amount > pending) {
      fail('failed-precondition', `Payment exceeds pending balance of ₹${pending}.`);
    }

    const paidTotal = paidBefore + amount;
    const pendingDue = Math.max(0, fee - paidTotal - waived);
    const now = new Date().toISOString();

    const payment = {
      id: paymentRef.id,
      memberId,
      permanentMemberId: String(member.permanentMemberId || ''),
      memberName: String(member.name || ''),
      amount,
      date,
      method,
      reference,
      notes,
      createdAt: now,
      updatedAt: now,
      source: 'test',
      testRecord: true,
      ...actorFields(actor, 'created')
    };

    tx.create(paymentRef, payment);
    tx.update(memberRef, {
      paidTotal,
      pendingDue,
      updatedAt: now,
      testRecord: true
    });

    return { payment, paidTotal, pendingDue };
  });

  return result;
});

exports.updateMemberTest = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data || {};
  const memberId = requiredString(input.memberId, 'member ID', 180);
  const source = input.source === 'test' ? 'test' : 'live';
  const changes = input.changes;

  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    fail('invalid-argument', 'Member changes are missing.');
  }

  const allowed = ['name', 'phone', 'email', 'planId', 'start', 'expiry', 'fee', 'notes'];
  const update = {};

  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(changes, key)) {
      update[key] = changes[key];
    }
  }

  if (!Object.keys(update).length) {
    fail('invalid-argument', 'No supported member fields were supplied.');
  }

  if (update.name !== undefined) {
    update.name = requiredString(update.name, 'member name', 120);
  }
  if (update.phone !== undefined) {
    update.phone = requiredString(update.phone, 'phone number', 30);
    if (!normalizeIndianPhone(update.phone)) {
      fail('invalid-argument', 'Enter a valid 10-digit Indian mobile number.');
    }
  }
  if (update.start !== undefined) update.start = validDate(update.start, 'start');
  if (update.expiry !== undefined) update.expiry = validDate(update.expiry, 'expiry');
  if (update.fee !== undefined) update.fee = validFee(update.fee);
  if (update.email !== undefined) {
    update.email = String(update.email || '').trim().slice(0, 254);
  }
  if (update.notes !== undefined) {
    update.notes = String(update.notes || '').trim().slice(0, 2000);
  }

  // Resolve the source explicitly. Live documents are read-only.
  // Staff cannot edit existing membership records.
  if (actor.role === 'staff') {
    fail('permission-denied', 'Staff cannot edit existing member records.');
  }
  const actualSourceRef = source === 'live'
    ? db.doc(`gymData/members/items/${memberId}`)
    : testCollection('members').doc(memberId);

  const sourceSnap = await actualSourceRef.get();
  if (!sourceSnap.exists) fail('not-found', 'Member record was not found.');

  if (update.planId) {
    const planSnap = await testCollection('plans').doc(update.planId).get();
    if (!planSnap.exists) fail('failed-precondition', 'Selected plan was not found.');
    update.planName = requiredString(planSnap.data().name, 'plan name', 120);
  }

  const overrideRef = testCollection('memberOverrides').doc(
    `${source}_${memberId}`
  );
  const existing = await overrideRef.get();
  const now = new Date().toISOString();

  const override = {
    ...(existing.exists ? existing.data() : {}),
    ...update,
    id: memberId,
    source,
    updatedAt: now,
    testRecord: true,
    ...actorFields(actor, 'updated')
  };

  await overrideRef.set(override, { merge: true });
  return { member: { id: memberId, ...sourceSnap.data(), ...override } };
});

exports.renewMemberTest = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data || {};

  const sourceMemberId = requiredString(input.sourceMemberId, 'original member ID', 180);
  const source = input.source === 'test' ? 'test' : 'live';
  const planId = requiredString(input.planId, 'membership plan', 100);
  const start = validDate(input.start, 'start');
  const expiry = validDate(input.expiry, 'expiry');
  const fee = validFee(input.fee);

  const sourceRef = source === 'test'
    ? testCollection('members').doc(sourceMemberId)
    : db.doc(`gymData/members/items/${sourceMemberId}`);

  const [sourceSnap, planSnap] = await Promise.all([
    sourceRef.get(),
    testCollection('plans').doc(planId).get()
  ]);

  if (!sourceSnap.exists) fail('not-found', 'Original membership was not found.');
  if (!planSnap.exists) fail('failed-precondition', 'Selected test plan was not found.');

  const original = sourceSnap.data();
  const overrideSnap = await testCollection('memberOverrides')
    .doc(`${source}_${sourceMemberId}`).get();
  const member = overrideSnap.exists
    ? { ...original, ...overrideSnap.data() }
    : original;

  const ref = testCollection('renewals').doc();
  const now = new Date().toISOString();

  const renewal = {
    id: ref.id,
    sourceMemberId,
    source,
    permanentMemberId: String(member.permanentMemberId || ''),
    renewalRecord: true,
    name: String(member.name || ''),
    phone: String(member.phone || ''),
    email: String(member.email || ''),
    planId,
    planName: requiredString(planSnap.data().name, 'plan name', 120),
    start,
    expiry,
    fee,
    notes: typeof input.notes === 'string' ? input.notes.trim().slice(0, 2000) : '',
    paidTotal: 0,
    waivedTotal: 0,
    pendingDue: fee,
    createdAt: now,
    updatedAt: now,
    renewedAt: now,
    testRecord: true,
    ...actorFields(actor, 'created')
  };

  await ref.create(renewal);
  return { membership: renewal };
});
