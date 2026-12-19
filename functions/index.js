'use strict';

const { randomUUID, createHash } = require('crypto');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldPath, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { getStorage } = require('firebase-admin/storage');
const { GoogleAuth } = require('google-auth-library');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');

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

  const role = staff.role === 'manager' ? 'manager' : 'staff';

  return {
    uid,
    role,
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

  // All authorized roles may link a permanent profile only when its ID
  // is explicitly supplied. Enquiry conversion must never rely on phone
  // matching alone to select an existing profile.
  if (
    existingPermanentMemberId &&
    !/^BENZ[1-9]\d{0,8}$/.test(existingPermanentMemberId)
  ) {
    fail('invalid-argument', 'Select a valid existing permanent Member ID.');
  }

  const conversionEnquiryId = input.enquiryConversion === true
    ? requiredString(input.enquiryId, 'enquiry ID', 80)
    : '';
  const membershipId = conversionEnquiryId
    ? 'ENQCONV-' + createHash('sha256').update(conversionEnquiryId).digest('hex').slice(0, 32).toUpperCase()
    : randomUUID();

  const counterRef = db.doc('gymData/memberIdCounter/items/current');
  const membershipRef = db.doc(`gymData/members/items/${membershipId}`);
  const conversionEnquiryRef = conversionEnquiryId
    ? db.doc(`${ENQUIRY_ROOT}/${conversionEnquiryId}`)
    : null;

  const result = await db.runTransaction(async (transaction) => {
    const membershipSnap = await transaction.get(membershipRef);
    const conversionEnquirySnap = conversionEnquiryRef
      ? await transaction.get(conversionEnquiryRef)
      : null;

    if (conversionEnquiryId) {
      if (!conversionEnquirySnap || !conversionEnquirySnap.exists) {
        fail('not-found', 'The enquiry for this conversion was not found.');
      }

      const enquiryData = conversionEnquirySnap.data();
      if (
        enquiryData.archived === true ||
        (enquiryData.status === 'Converted' &&
         enquiryData.convertedPermanentMemberId !== membershipSnap.data()?.permanentMemberId)
      ) {
        fail('failed-precondition', 'This enquiry is archived or already linked to another member.');
      }

      if (normalizeIndianPhone(enquiryData.phone) !== normalizedPhone) {
        fail('failed-precondition', 'The conversion phone does not match the enquiry.');
      }
    }

    if (membershipSnap.exists) {
      const existing = membershipSnap.data();
      // Reuse the original membership for this enquiry even if the
      // conversion form is reopened with different default plan/date values.
      // Never overwrite the original membership or allocate another ID.
      const sameConversion =
        Boolean(conversionEnquiryId) &&
        existing.enquiryConversion === true &&
        existing.enquiryId === conversionEnquiryId &&
        normalizeIndianPhone(existing.phone) === normalizedPhone &&
        Boolean(existing.permanentMemberId) &&
        (
          existing.conversionUsedExistingProfile === true
            ? Boolean(existingPermanentMemberId) &&
              existing.permanentMemberId === existingPermanentMemberId
            : (
                (!existingPermanentMemberId &&
                 input.requireNoExistingProfile === true) ||
                (Boolean(existingPermanentMemberId) &&
                 existing.permanentMemberId === existingPermanentMemberId)
              )
        );

      if (!sameConversion) {
        fail('already-exists', 'A membership already exists for this conversion with different details. No additional membership was created.');
      }

      return {
        permanentMemberId: existing.permanentMemberId,
        membership: existing,
        alreadyCreated: true
      };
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

      // If a phone index exists, it must point to the explicitly selected profile.
      if (
        phoneIndexSnap.exists &&
        phoneIndexSnap.data().permanentMemberId !== permanentMemberId
      ) {
        fail(
          'failed-precondition',
          'This phone number is indexed to a different Permanent Member ID. Manual review is required.'
        );
      }

      // Every explicitly selected profile must match the submitted phone.
      // Normalize valid Indian mobile numbers; allow legacy values only
      // when the submitted value exactly matches the saved profile value.
      const savedProfilePhone = typeof profileData.phone === 'string'
        ? profileData.phone
        : '';
      const selectedProfilePhoneMatches = normalizedPhone
        ? normalizeIndianPhone(savedProfilePhone) === normalizedPhone
        : savedProfilePhone === phone;

      if (!selectedProfilePhoneMatches) {
        fail(
          'failed-precondition',
          'The selected permanent profile phone does not match the submitted phone. No membership was created.'
        );
      }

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
        const allowExistingMatch =
          input.allowExistingProfileUpdate === true ||
          input.forceDuplicateProfile === true;

        // Allowed: reuse matchedProfile instead of throwing already-exists

        if (
          actor.role === 'manager' &&
          !allowExistingMatch &&
          !existingPermanentMemberId
        ) {
          fail(
            'failed-precondition',
            'An existing Member profile was found. Select that permanent profile explicitly before registering.'
          );
        }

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
      ...(conversionEnquiryId
        ? {
            enquiryConversion: true,
            enquiryId: conversionEnquiryId,
            conversionUsedExistingProfile: Boolean(existingPermanentMemberId)
          }
        : {}),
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

    const _openEnqSnap = await db.collection(ENQUIRY_ROOT).where('archived', '==', false).get();
  await autoConvertEnquiriesMatchingMembers(_openEnqSnap.docs.map(d => ({ id: d.id, ...d.data() })));
  return { permanentMemberId, membership };
  });

  return result;
});


// Owner-only permanent profile phone change.
// The profile ID remains unchanged; phone indexes change atomically.
exports.updatePermanentMemberPhone = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);

  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Owner or Manager access is required to change a permanent member phone number.');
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

    if (original.archived === true) {
      fail('failed-precondition', 'This membership is archived. Restore it before creating a renewal.');
    }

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


// Edit only the selected membership period. Permanent profile and linked
// financial, PT and assessment records are deliberately left untouched.
exports.editMembership = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);

  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Owner or Manager access is required.');
  }

  const input = request.data || {};
  const membershipId = requiredString(input.membershipId, 'membership ID', 100);
  const permanentMemberId = typeof input.permanentMemberId === 'string'
    ? input.permanentMemberId.trim()
    : '';

  if (permanentMemberId && !/^BENZ[1-9]\d{0,8}$/.test(permanentMemberId)) {
    fail('invalid-argument', 'The permanent BENZ Member ID is invalid.');
  }

  const planId = requiredString(input.planId, 'membership plan', 100);
  const start = validDate(input.start, 'start');
  const expiry = validDate(input.expiry, 'expiry');
  const fee = validFee(input.fee);
  const notes = typeof input.notes === 'string'
    ? input.notes.trim().slice(0, 2000)
    : '';

  if (expiry < start) {
    fail('invalid-argument', 'Membership expiry cannot be earlier than its start date.');
  }

  const membershipRef = db.doc(`gymData/members/items/${membershipId}`);
  const planRef = await getPlanReference(planId);

  return db.runTransaction(async (transaction) => {
    const [membershipSnap, planSnap] = await Promise.all([
      transaction.get(membershipRef),
      transaction.get(planRef)
    ]);

    if (!membershipSnap.exists) {
      fail('not-found', 'The selected membership record was not found.');
    }

    if (!planSnap.exists) {
      fail('failed-precondition', 'The selected membership plan does not exist.');
    }

    const current = membershipSnap.data();

    if (String(current.permanentMemberId || '').trim() !== permanentMemberId) {
      fail('failed-precondition', 'The membership does not match the supplied permanent BENZ Member ID.');
    }

    if (current.archived === true) {
      fail('failed-precondition', 'Restore this archived membership before editing it.');
    }

    const now = new Date().toISOString();
    const planName = requiredString(planSnap.data().name, 'plan name', 120);

    transaction.update(membershipRef, {
      planId,
      planName,
      start,
      expiry,
      fee,
      notes,
      updatedAt: now,
      ...actorFields(actor, 'updated')
    });

    return {
      membershipId,
      permanentMemberId,
      planId,
      planName,
      start,
      expiry,
      fee,
      notes,
      updatedAt: now
    };
  });
});

exports.setMembershipArchived = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);

  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Owner or Manager access is required.');
  }

  const input = request.data || {};
  const membershipId = requiredString(input.membershipId, 'membership ID', 100);
  const permanentMemberId = typeof input.permanentMemberId === 'string'
    ? input.permanentMemberId.trim()
    : '';
  const archived = input.archived;

  if (typeof archived !== 'boolean') {
    fail('invalid-argument', 'Choose whether to archive or restore this membership.');
  }

  if (permanentMemberId && !/^BENZ[1-9]\d{0,8}$/.test(permanentMemberId)) {
    fail('invalid-argument', 'The permanent BENZ Member ID is invalid.');
  }

  const reason = typeof input.reason === 'string'
    ? input.reason.trim().slice(0, 500)
    : '';

  const membershipRef = db.doc(`gymData/members/items/${membershipId}`);

  return db.runTransaction(async (transaction) => {
    const membershipSnap = await transaction.get(membershipRef);

    if (!membershipSnap.exists) {
      fail('not-found', 'The selected membership record was not found.');
    }

    const current = membershipSnap.data();

    if (String(current.permanentMemberId || '').trim() !== permanentMemberId) {
      fail('failed-precondition', 'The membership does not match the supplied permanent BENZ Member ID.');
    }

    if ((current.archived === true) === archived) {
      return {
        membershipId,
        archived,
        unchanged: true
      };
    }

    const now = new Date().toISOString();
    const update = {
      archived,
      updatedAt: now,
      ...actorFields(actor, archived ? 'archived' : 'restored')
    };

    if (archived) {
      update.archivedAt = now;
      update.archiveReason = reason;
    } else {
      update.restoredAt = now;
    }

    transaction.update(membershipRef, update);

    return {
      membershipId,
      archived,
      updatedAt: now
    };
  });
});


// Permanently delete one membership and only its directly linked financial records.
// Permanent member profile, other memberships, assessments and PT records are preserved.
exports.deleteMembership = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);

  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Owner or Manager access is required.');
  }

  const input = request.data || {};
  const membershipId = requiredString(
    input.membershipId, 'membership ID', 180
  );
  const permanentMemberId = typeof input.permanentMemberId === 'string'
    ? input.permanentMemberId.trim()
    : '';

  if (permanentMemberId && !/^BENZ[1-9]\d{0,8}$/.test(permanentMemberId)) {
    fail('invalid-argument', 'The permanent BENZ Member ID is invalid.');
  }

  const membershipRef = db.doc(`gymData/members/items/${membershipId}`);
  const paymentsQuery = db.collection('gymData/payments/items')
    .where('memberId', '==', membershipId);
  const closuresQuery = db.collection('gymData/duesClosures/items')
    .where('memberId', '==', membershipId);
  const auditRef = db.collection('gymData/membershipDeletionAudit/items').doc();

  const result = await db.runTransaction(async (tx) => {
    const [membershipSnap, paymentSnap, closureSnap] = await Promise.all([
      tx.get(membershipRef),
      tx.get(paymentsQuery),
      tx.get(closuresQuery)
    ]);

    if (!membershipSnap.exists) {
      fail('not-found', 'The selected membership record was not found.');
    }

    const membership = membershipSnap.data();
    const actualPermanentId = String(
      membership.permanentMemberId || ''
    ).trim();

    if (actualPermanentId !== permanentMemberId) {
      fail(
        'failed-precondition',
        'The selected membership does not match the supplied permanent BENZ Member ID.'
      );
    }

    const linkedCount = paymentSnap.size + closureSnap.size;

    if (linkedCount > 400) {
      fail(
        'failed-precondition',
        'This membership has more than 400 linked financial records. No records were deleted. Contact the system administrator for a controlled deletion.'
      );
    }

    const paymentTotal = paymentSnap.docs.reduce(
      (sum, doc) => sum + Number(doc.data().amount || 0), 0
    );
    const closureTotal = closureSnap.docs.reduce(
      (sum, doc) => sum + Number(doc.data().amount || 0), 0
    );

    const now = new Date().toISOString();

    // Metadata-only audit: no payment or closure documents are copied.
    tx.create(auditRef, {
      id: auditRef.id,
      eventType: 'membership_and_linked_records_permanently_deleted',
      membershipId,
      permanentMemberId: actualPermanentId,
      memberName: String(membership.name || '').slice(0, 120),
      planName: String(membership.planName || '').slice(0, 120),
      membershipStart: String(membership.start || ''),
      membershipExpiry: String(membership.expiry || ''),
      membershipFee: Number(membership.fee || 0),
      paymentsDeleted: paymentSnap.size,
      paymentAmountDeleted: paymentTotal,
      duesClosuresDeleted: closureSnap.size,
      duesClosureAmountDeleted: closureTotal,
      actorUid: actor.uid,
      actorName: actor.name,
      actorRole: actor.role,
      createdAt: now
    });

    for (const doc of paymentSnap.docs) {
      tx.delete(doc.ref);
    }

    for (const doc of closureSnap.docs) {
      tx.delete(doc.ref);
    }

    tx.delete(membershipRef);

    return {
      membershipId,
      permanentMemberId: actualPermanentId,
      paymentsDeleted: paymentSnap.size,
      paymentAmountDeleted: paymentTotal,
      duesClosuresDeleted: closureSnap.size,
      duesClosureAmountDeleted: closureTotal,
      permanentlyDeleted: true,
      deletedAt: now
    };
  });

  return { deletion: result };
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
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Owner or Manager access is required.');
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

  if (actor.role === 'owner' || actor.role === 'manager') {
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
      actor.role === 'owner' || actor.role === 'manager' ? membersRef.get() : Promise.resolve(null),
      actor.role === 'owner' || actor.role === 'manager' ? staffRef.get() : Promise.resolve(null),
      actor.role === 'owner' || actor.role === 'manager'
        ? enrolmentsRef.get()
        : enrolmentsRef.where('trainerUid', '==', actor.uid).get(),
      actor.role === 'owner' || actor.role === 'manager'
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

  const deletionEvent = eventsSnap.docs
    .map(doc => doc.data())
    .find(item => item.eventType === 'permanently_deleted');

  if (!enrolmentSnap.exists && !deletionEvent) {
    fail('not-found', 'PT enrolment was not found.');
  }

  // A deleted enrolment is represented by its metadata-only deletion audit.
  const enrolment = enrolmentSnap.exists
    ? enrolmentSnap.data()
    : {
        memberName: deletionEvent.memberName || 'Deleted PT enrolment',
        permanentMemberId: deletionEvent.permanentMemberId || '',
        planName: deletionEvent.planName || '',
        startDate: deletionEvent.startDate || '',
        endDate: deletionEvent.endDate || '',
        deleted: true
      };

  const history = [];
  if (enrolmentSnap.exists) {
    history.push({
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
    });
  }

  for (const doc of eventsSnap.docs) {
    const item = doc.data();
    history.push({
      ...item,
      summary: item.eventType === 'archived' ? 'PT enrolment archived'
        : item.eventType === 'edited' ? 'PT enrolment edited'
        : item.eventType === 'permanently_deleted' ? 'PT enrolment permanently deleted'
        : 'PT enrolment event'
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

// Owner-only permanent deletion. Only the selected PT enrolment document is deleted.
// Attendance, corrections, existing history and all other records are retained.
exports.deletePtEnrolment = onCall({ region: REGION }, async (request) => {
  const actor = await ptAuthorize(request);
  ptRequireOwner(actor);

  const enrolmentId = requiredString(request.data?.enrolmentId, 'PT enrolment ID', 180);
  const reason = requiredString(request.data?.reason, 'deletion reason', 500);
  const enrolmentRef = ptCollection('ptMembers').doc(enrolmentId);
  const historyRef = ptCollection('ptEnrolmentHistory').doc();

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(enrolmentRef);
    if (!snap.exists) fail('not-found', 'PT enrolment was not found.');

    const current = snap.data();
    const now = new Date().toISOString();

    // Retain metadata only; do not copy assessment, attendance or payment details.
    tx.create(historyRef, {
      id: historyRef.id,
      enrolmentId,
      eventType: 'permanently_deleted',
      memberName: current.memberName || '',
      permanentMemberId: current.permanentMemberId || '',
      planName: current.planName || '',
      startDate: current.startDate || '',
      endDate: current.endDate || '',
      reason,
      actorUid: actor.uid,
      actorName: actor.name,
      createdAt: now
    });

    // Deliberately delete only this one PT enrolment document.
    tx.delete(enrolmentRef);

    return { enrolmentId, deleted: true, deletedAt: now };
  });

  return { deletion: result };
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


// BENZ GYM ASSESSMENT MODULE
// Assessment documents are separate from membership documents.
// Document ID = membership ID, ensuring one assessment per membership period.

function assessmentDueDate(startDate) {
  const [year, month, day] = validDate(startDate, 'membership start').split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + 3));
  return date.toISOString().slice(0, 10);
}

function assessmentSectionsInput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('invalid-argument', 'Assessment sections are required.');
  }

  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    fail('invalid-argument', 'Assessment sections contain invalid data.');
  }

  if (!serialized || serialized.length > 60000) {
    fail('invalid-argument', 'Assessment data is too large.');
  }

  return JSON.parse(serialized);
}

// Owner and active Staff can retrieve assessments and missing requirements.
exports.getGymAssessments = onCall({ region: REGION }, async (request) => {
  await authorize(request);

  const [membersSnap, assessmentsSnap] = await Promise.all([
    db.collection('gymData/members/items').get(),
    db.collection('gymData/assessments/items').get()
  ]);

  const today = ptTodayChennai();
  const assessmentMap = new Map(
    assessmentsSnap.docs.map(doc => [doc.id, { id: doc.id, ...doc.data() }])
  );

  const assessments = [...assessmentMap.values()]
    .sort((a, b) => String(b.membershipStart || '').localeCompare(String(a.membershipStart || '')));

  const requirements = [];

  for (const memberDoc of membersSnap.docs) {
    const member = memberDoc.data();
    if (assessmentMap.has(memberDoc.id)) continue;

    if (typeof member.start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(member.start)) {
      continue;
    }

    // Assessment rollout cutoff: only membership periods starting
    // on or after 10 December 2026 are eligible.
    if (member.start < '2026-12-10') continue;

    // Expired membership periods do not create new requirements.
    if (typeof member.expiry === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(member.expiry) &&
        member.expiry < today) {
      continue;
    }

    const dueDate = assessmentDueDate(member.start);

    requirements.push({
      membershipId: memberDoc.id,
      permanentMemberId: String(member.permanentMemberId || ''),
      memberName: String(member.name || ''),
      memberPhone: String(member.phone || ''),
      membershipStart: member.start,
      membershipExpiry: String(member.expiry || ''),
      dueDate,
      status: today > dueDate ? 'overdue' : 'pending'
    });
  }

  requirements.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  return { today, assessments, requirements };
});

// Owner and active Staff can create a completed assessment for a membership period.
exports.createGymAssessment = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);

  const membershipId = requiredString(
    request.data?.membershipId, 'membership reference', 180
  );
  const assessmentDate = validDate(request.data?.assessmentDate, 'assessment');
  const sections = assessmentSectionsInput(request.data?.sections);

  const membershipRef = db.doc(`gymData/members/items/${membershipId}`);
  const assessmentRef = db.doc(`gymData/assessments/items/${membershipId}`);

  const result = await db.runTransaction(async (tx) => {
    const [membershipSnap, existingSnap] = await Promise.all([
      tx.get(membershipRef),
      tx.get(assessmentRef)
    ]);

    if (!membershipSnap.exists) {
      fail('not-found', 'The selected membership period was not found.');
    }

    if (existingSnap.exists) {
      fail('already-exists', 'An assessment already exists for this membership period.');
    }

    const member = membershipSnap.data();
    const start = validDate(member.start, 'membership start');
    const expiry = validDate(member.expiry, 'membership expiry');
    const today = ptTodayChennai();

    if (start < '2026-11-21') {
      fail('failed-precondition',
        'Assessments are available only for membership periods starting on or after 21 November 2026.');
    }

    // Match the existing eligibility rule: expiry date itself remains valid.
    if (expiry < today) {
      fail('failed-precondition',
        'An assessment cannot be created for an expired membership period.');
    }

    const now = new Date().toISOString();

    const assessment = {
      id: membershipId,
      membershipId,
      permanentMemberId: String(member.permanentMemberId || ''),
      memberName: String(member.name || ''),
      memberPhone: String(member.phone || ''),
      membershipStart: start,
      membershipExpiry: expiry,
      dueDate: assessmentDueDate(start),
      assessmentDate,
      status: 'completed',
      sections,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
      createdByUid: actor.uid,
      createdByName: actor.name,
      createdByRole: actor.role,
      updatedByUid: actor.uid,
      updatedByName: actor.name
    };

    tx.create(assessmentRef, assessment);
    return assessment;
  });

  return { assessment: result };
});

// Owner-only editing. Every edit creates a permanent audit entry.
exports.editGymAssessment = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  ptRequireOwner(actor);

  const assessmentId = requiredString(
    request.data?.assessmentId, 'assessment ID', 180
  );
  const reason = requiredString(request.data?.reason, 'edit reason', 500);
  const assessmentDate = validDate(request.data?.assessmentDate, 'assessment');
  const sections = assessmentSectionsInput(request.data?.sections);

  const assessmentRef = db.doc(`gymData/assessments/items/${assessmentId}`);
  const auditRef = db.collection('gymData/assessmentAudit/items').doc();

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(assessmentRef);

    if (!snap.exists) fail('not-found', 'Assessment was not found.');

    const current = snap.data();
    if (current.status === 'archived' || current.archived === true) {
      fail('failed-precondition', 'Archived assessments cannot be edited.');
    }

    // Preserve legacy assessment values for fields removed from the UI.
    const sectionsToSave = JSON.parse(JSON.stringify(sections));
    const hiddenFieldsBySection = {
      section2: ['injuries', 'healthNotes'],
      section3: [
        'primaryGoal', 'goalReason', 'motivation',
        'fitnessPriority', 'workoutFrequency',
        'barriers', 'readiness'
      ],
      section4: [
        'bpSystolic', 'bpDiastolic',
        'leftArm', 'rightArm', 'leftLeg', 'rightLeg',
        'leftCalf', 'rightCalf'
      ]
    };

    for (const [sectionKey, fieldNames] of Object.entries(hiddenFieldsBySection)) {
      const oldFields = current.sections?.[sectionKey]?.fields || {};
      const nextSection = sectionsToSave[sectionKey];
      if (!nextSection) continue;

      const nextFields = nextSection.fields || {};
      for (const fieldName of fieldNames) {
        if (
          Object.prototype.hasOwnProperty.call(oldFields, fieldName) &&
          !Object.prototype.hasOwnProperty.call(nextFields, fieldName)
        ) {
          nextFields[fieldName] = oldFields[fieldName];
        }
      }
      nextSection.fields = nextFields;
    }

    const now = new Date().toISOString();

    tx.update(assessmentRef, {
      assessmentDate,
      sections: sectionsToSave,
      updatedAt: now,
      updatedByUid: actor.uid,
      updatedByName: actor.name
    });

    tx.create(auditRef, {
      id: auditRef.id,
      assessmentId,
      membershipId: current.membershipId || assessmentId,
      permanentMemberId: current.permanentMemberId || '',
      eventType: 'edited',
      reason,
      before: {
        assessmentDate: current.assessmentDate || '',
        sections: current.sections || {}
      },
      after: { assessmentDate, sections: sectionsToSave },
      actorUid: actor.uid,
      actorName: actor.name,
      createdAt: now
    });

    return { assessmentId, assessmentDate, updatedAt: now };
  });

  return { assessment: result };
});

// Owner-only soft archive. Assessment history is never physically deleted.
exports.archiveGymAssessment = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  ptRequireOwner(actor);

  const assessmentId = requiredString(
    request.data?.assessmentId, 'assessment ID', 180
  );
  const reason = requiredString(request.data?.reason, 'archive reason', 500);

  const assessmentRef = db.doc(`gymData/assessments/items/${assessmentId}`);
  const auditRef = db.collection('gymData/assessmentAudit/items').doc();

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(assessmentRef);

    if (!snap.exists) fail('not-found', 'Assessment was not found.');

    const current = snap.data();
    if (current.status === 'archived' || current.archived === true) {
      fail('failed-precondition', 'This assessment is already archived.');
    }

    const now = new Date().toISOString();

    tx.update(assessmentRef, {
      archived: true,
      status: 'archived',
      archivedAt: now,
      archivedByUid: actor.uid,
      archivedByName: actor.name,
      archiveReason: reason,
      updatedAt: now
    });

    tx.create(auditRef, {
      id: auditRef.id,
      assessmentId,
      membershipId: current.membershipId || assessmentId,
      permanentMemberId: current.permanentMemberId || '',
      eventType: 'archived',
      reason,
      actorUid: actor.uid,
      actorName: actor.name,
      createdAt: now
    });

    return { assessmentId, archived: true, archivedAt: now };
  });

  return { archive: result };
});




// Owner-only permanent payment deletion.
// Deletes only the selected payment and records metadata-only audit history.
exports.deletePayment = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  ptRequireOwner(actor);

  const paymentId = requiredString(
    request.data?.paymentId, 'payment ID', 180
  );
  const reason = requiredString(
    request.data?.reason, 'deletion reason', 500
  );

  const paymentRef = db.doc(`gymData/payments/items/${paymentId}`);
  const auditRef = db.collection('gymData/paymentAudit/items').doc();

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(paymentRef);
    if (!snap.exists) {
      fail('not-found', 'Payment was not found.');
    }

    const current = snap.data();
    const now = new Date().toISOString();

    tx.create(auditRef, {
      id: auditRef.id,
      paymentId,
      memberId: current.memberId || '',
      paymentDate: current.date || '',
      amount: Number(current.amount || 0),
      method: String(current.method || '').slice(0, 100),
      reference: String(current.reference || '').slice(0, 180),
      eventType: 'permanently_deleted',
      reason,
      actorUid: actor.uid,
      actorName: actor.name,
      createdAt: now
    });

    // Do not delete or modify member, dues, or other payment documents.
    tx.delete(paymentRef);

    return {
      paymentId,
      permanentlyDeleted: true,
      deletedAt: now
    };
  });

  return { deletion: result };
});

// Owner-only permanent assessment deletion.
// Only the assessment document is deleted; the audit stores metadata only.
exports.deleteGymAssessment = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  ptRequireOwner(actor);

  const assessmentId = requiredString(
    request.data?.assessmentId, 'assessment ID', 180
  );
  const reason = requiredString(
    request.data?.reason, 'deletion reason', 500
  );

  const assessmentRef = db.doc(`gymData/assessments/items/${assessmentId}`);
  const auditRef = db.collection('gymData/assessmentAudit/items').doc();

  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(assessmentRef);

    if (!snap.exists) {
      fail('not-found', 'Assessment was not found.');
    }

    const current = snap.data();
    const now = new Date().toISOString();

    // Retain identification and deletion metadata only.
    // Do not copy assessment sections, measurements, or answers.
    tx.create(auditRef, {
      id: auditRef.id,
      assessmentId,
      membershipId: current.membershipId || assessmentId,
      permanentMemberId: current.permanentMemberId || '',
      memberName: current.memberName || '',
      assessmentDate: current.assessmentDate || '',
      eventType: 'permanently_deleted',
      reason,
      actorUid: actor.uid,
      actorName: actor.name,
      createdAt: now
    });

    tx.delete(assessmentRef);

    return {
      assessmentId,
      permanentlyDeleted: true,
      deletedAt: now
    };
  });

  return { deletion: result };
});

// BENZ GYM: read-only Staff Performance summary for Owner and active Staff.
// Returns active staff names/types and period counts only; never returns
// staff emails, credentials, or staff account-management fields.
exports.getStaffPerformance = onCall({ region: REGION }, async (request) => {
  await authorize(request);

  const inputPeriod = String(request.data?.period || '').trim();
  const today = ptTodayChennai();

  let periodStart;
  let periodEnd;

  if (/^\d{4}-\d{2}$/.test(inputPeriod)) {
    const [year, month] = inputPeriod.split('-').map(Number);
    if (month < 1 || month > 12) {
      fail('invalid-argument', 'Invalid Staff Performance month.');
    }
    periodStart = `${inputPeriod}-01`;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    periodEnd = `${inputPeriod}-${String(lastDay).padStart(2, '0')}`;
  } else if (/^\d{4}$/.test(inputPeriod)) {
    periodStart = `${inputPeriod}-01-01`;
    periodEnd = `${inputPeriod}-12-31`;
  } else if (!inputPeriod) {
    periodStart = `${today.slice(0, 7)}-01`;
    const [year, month] = today.split('-').map(Number);
    periodEnd = `${today.slice(0, 7)}-${String(
      new Date(Date.UTC(year, month, 0)).getUTCDate()
    ).padStart(2, '0')}`;
  } else {
    fail('invalid-argument', 'Period must be YYYY-MM or YYYY.');
  }

  const [staffSnap, membersSnap, assessmentsSnap] = await Promise.all([
    db.collection('gymData/staffAccess/items').get(),
    db.collection('gymData/members/items').get(),
    db.collection('gymData/assessments/items').get()
  ]);

  const activeStaff = staffSnap.docs
    .map(doc => ({ uid: doc.id, ...doc.data() }))
    .filter(staff => staff.active === true)
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  const rows = new Map(activeStaff.map(staff => [staff.uid, {
    uid: staff.uid,
    name: String(staff.name || 'Staff'),
    staffType: staff.staffType === 'full-time' ? 'Full-time'
      : staff.staffType === 'part-time' ? 'Part-time' : 'Not set',
    newMembers: 0,
    renewals: 0,
    assessments: 0
  }]));

  const inPeriod = value => {
    const date = String(value || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(date)
      && date >= periodStart && date <= periodEnd;
  };

  for (const doc of membersSnap.docs) {
    const member = doc.data();

    // New registrations only: renewal records carry renewedByUid.
    if (!member.renewedByUid &&
        member.createdByUid &&
        inPeriod(member.createdAt)) {
      const row = rows.get(member.createdByUid);
      if (row) row.newMembers++;
    }

    if (member.renewedByUid && inPeriod(member.renewedAt)) {
      const row = rows.get(member.renewedByUid);
      if (row) row.renewals++;
    }
  }

  for (const doc of assessmentsSnap.docs) {
    const assessment = doc.data();
    if (assessment.status !== 'completed' ||
        assessment.archived === true ||
        !assessment.createdByUid ||
        !inPeriod(assessment.assessmentDate)) {
      continue;
    }

    const row = rows.get(assessment.createdByUid);
    if (row) row.assessments++;
  }

  return {
    period: { start: periodStart, end: periodEnd },
    staff: [...rows.values()]
  };
});


// ============================================================
// BENZ GYM DEVICE AND USAGE MONITORING
// Separate server-managed collections; no attendance dependency.
// ============================================================

const MONITORING_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
const MONITORING_SETTINGS_PATH = 'gymSettings/deviceMonitoring';
const MONITORING_TABS = new Set([
  'dashboard', 'members', 'enquiries', 'plans', 'payments', 'pending',
  'renewals', 'expenses', 'reports', 'backup', 'staff',
  'attendance', 'member-attendance', 'pt', 'assessment', 'monitoring', 'face-id'
]);

function monitoringDate(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    fail('invalid-argument', `Enter a valid ${field} date.`);
  }
  const [year, month, day] = value.split('-').map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(check.getTime()) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    fail('invalid-argument', `Enter a valid ${field} date.`);
  }

  // BENZ GYM report dates use Asia/Kolkata (UTC+05:30).
  return new Date(Date.UTC(year, month - 1, day) - 330 * 60 * 1000);
}

function monitoringSafeText(value, max = 100) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}


// Owner-controlled global Device Monitoring setting.
// Missing setting document defaults to enabled for backward compatibility.
exports.getDeviceMonitoringStatus = onCall({ region: REGION }, async (request) => {
  await authorize(request);
  const snap = await db.doc(MONITORING_SETTINGS_PATH).get();
  return { enabled: snap.exists ? snap.data().enabled !== false : true };
});

exports.getDeviceMonitoringSettings = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Owner or Manager access is required to view monitoring settings.');
  }

  const snap = await db.doc(MONITORING_SETTINGS_PATH).get();
  const data = snap.exists ? snap.data() : {};

  return {
    enabled: data.enabled !== false,
    updatedAt: data.updatedAt?.toDate?.()?.toISOString?.() || null,
    updatedByName: data.updatedByName || null
  };
});

exports.setDeviceMonitoringEnabled = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Owner or Manager access is required to change Device Monitoring.');
  }

  const enabled = request.data?.enabled;
  if (typeof enabled !== 'boolean') {
    fail('invalid-argument', 'Monitoring enabled must be true or false.');
  }

  const settingsRef = db.doc(MONITORING_SETTINGS_PATH);
  const now = new Date();

  await db.runTransaction(async (transaction) => {
    transaction.set(settingsRef, {
      enabled,
      updatedAt: now,
      updatedByUid: actor.uid,
      updatedByName: actor.name
    }, { merge: true });
  });

  let closedSessions = 0;

  if (!enabled) {
    const active = await db.collection('gymMonitoring/sessions/items')
      .where('status', '==', 'active')
      .get();

    for (let offset = 0; offset < active.docs.length; offset += 450) {
      const batch = db.batch();
      const group = active.docs.slice(offset, offset + 450);

      for (const session of group) {
        batch.update(session.ref, {
          status: 'ended',
          endReason: 'monitoring_disabled',
          endedAt: now,
          lastHeartbeatAt: now,
          expireAt: new Date(now.getTime() + MONITORING_RETENTION_MS)
        });
      }

      await batch.commit();
      closedSessions += group.length;
    }
  }

  return { enabled, closedSessions };
});

exports.startMonitoringSession = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data || {};
  const deviceId = requiredString(input.deviceId, 'device ID', 100);

  if (!/^[A-Za-z0-9_-]+$/.test(deviceId)) {
    fail('invalid-argument', 'Invalid device ID.');
  }

  const deviceHash = createHash('sha256')
    .update(`${actor.uid}:${deviceId}`)
    .digest('hex');

  const deviceRef = db.doc(`gymMonitoring/devices/items/${deviceHash}`);
  const sessionId = randomUUID();
  const sessionRef = db.doc(`gymMonitoring/sessions/items/${sessionId}`);
  // IP is obtained from the server request, never from browser input.
  const rawRequest = request.rawRequest;
  const ipAddress = monitoringSafeText(rawRequest?.ip, 80) || 'Unavailable';
  const userAgent = monitoringSafeText(rawRequest?.get?.('user-agent'), 500);

  const now = new Date();
  const settingsRef = db.doc(MONITORING_SETTINGS_PATH);
  let isNewDevice = false;
  let isNewIp = false;

  await db.runTransaction(async (transaction) => {
    const settingsSnap = await transaction.get(settingsRef);
    if (settingsSnap.exists && settingsSnap.data().enabled === false) {
      fail('failed-precondition', 'Device Monitoring is currently disabled by the Owner.');
    }

    const deviceSnap = await transaction.get(deviceRef);
    const previous = deviceSnap.exists ? deviceSnap.data() : {};
    isNewDevice = !deviceSnap.exists;
    isNewIp = Boolean(
      !isNewDevice &&
      previous.lastIp &&
      ipAddress !== 'Unavailable' &&
      previous.lastIp !== ipAddress
    );

    const device = {
      uid: actor.uid,
      userName: actor.name,
      role: actor.role,
      deviceId,
      deviceType: monitoringSafeText(input.deviceType, 40) || 'unknown',
      deviceModel: monitoringSafeText(input.deviceModel, 100),
      operatingSystem: monitoringSafeText(input.operatingSystem, 100),
      browser: monitoringSafeText(input.browser, 100),
      appPlatform: monitoringSafeText(input.appPlatform, 40) || 'web',
      appVersion: monitoringSafeText(input.appVersion, 40),
      userAgent,
      lastIp: ipAddress,
      lastSeenAt: now,
      expireAt: new Date(now.getTime() + MONITORING_RETENTION_MS)
    };

    transaction.set(deviceRef, device, { merge: true });

    transaction.set(sessionRef, {
      sessionId,
      uid: actor.uid,
      userName: actor.name,
      role: actor.role,
      deviceId,
      deviceType: device.deviceType,
      deviceModel: device.deviceModel,
      operatingSystem: device.operatingSystem,
      browser: device.browser,
      appPlatform: device.appPlatform,
      appVersion: device.appVersion,
      userAgent,
      ipAddress,
      isNewDevice,
      isNewIp,
      startedAt: now,
      lastHeartbeatAt: now,
      endedAt: null,
      status: 'active',
      endReason: null,
      activeSeconds: 0,
      tabUsage: {},
      tabVisits: {},
      expireAt: new Date(now.getTime() + MONITORING_RETENTION_MS)
    });
  });

  return {
    sessionId,
    isNewDevice,
    isNewIp,
    serverTime: now.toISOString()
  };
});

exports.recordMonitoringHeartbeat = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data || {};
  const sessionId = requiredString(input.sessionId, 'session ID', 100);

  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) {
    fail('invalid-argument', 'Invalid session ID.');
  }

  const heartbeatId = requiredString(input.heartbeatId, 'heartbeat ID', 100);
  if (!/^[A-Za-z0-9_-]+$/.test(heartbeatId)) {
    fail('invalid-argument', 'Invalid heartbeat ID.');
  }

  const activeSeconds = Math.max(
    0,
    Math.min(120, Math.floor(Number(input.activeSeconds) || 0))
  );
  const tab = monitoringSafeText(input.activeTab, 40);

  if (tab && !MONITORING_TABS.has(tab)) {
    fail('invalid-argument', 'Invalid application tab.');
  }

  const ref = db.doc(`gymMonitoring/sessions/items/${sessionId}`);

  const settingsRef = db.doc(MONITORING_SETTINGS_PATH);

  await db.runTransaction(async (transaction) => {
    const settingsSnap = await transaction.get(settingsRef);
    if (settingsSnap.exists && settingsSnap.data().enabled === false) {
      fail('failed-precondition', 'Device Monitoring is currently disabled by the Owner.');
    }

    const snap = await transaction.get(ref);
    if (!snap.exists || snap.data().uid !== actor.uid) {
      fail('not-found', 'Monitoring session not found.');
    }

    const current = snap.data();
    if (current.status !== 'active') {
      fail('failed-precondition', 'Monitoring session is already closed.');
    }

    // A retry of an already committed heartbeat must not add time twice.
    if (current.lastHeartbeatId === heartbeatId) return;

    const tabUsage = { ...(current.tabUsage || {}) };
    const tabVisits = { ...(current.tabVisits || {}) };

    if (tab && activeSeconds > 0) {
      tabUsage[tab] = Math.max(0, Number(tabUsage[tab]) || 0) + activeSeconds;
    }
    if (tab && input.tabChanged === true) {
      tabVisits[tab] = Math.max(0, Number(tabVisits[tab]) || 0) + 1;
    }

    const now = new Date();
    transaction.update(ref, {
      lastHeartbeatAt: now,
      lastHeartbeatId: heartbeatId,
      activeSeconds: Math.max(0, Number(current.activeSeconds) || 0) + activeSeconds,
      activeTab: tab || current.activeTab || '',
      tabUsage,
      tabVisits,
      expireAt: new Date(now.getTime() + MONITORING_RETENTION_MS)
    });
  });

  return { ok: true };
});

exports.endMonitoringSession = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data || {};
  const sessionId = requiredString(input.sessionId, 'session ID', 100);

  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) {
    fail('invalid-argument', 'Invalid session ID.');
  }

  const allowedReasons = new Set([
    'manual_signout', 'inactivity_timeout', 'page_closed',
    'auth_revoked', 'session_interrupted'
  ]);
  const reason = allowedReasons.has(input.endReason)
    ? input.endReason
    : 'manual_signout';

  const ref = db.doc(`gymMonitoring/sessions/items/${sessionId}`);
  const snap = await ref.get();

  if (!snap.exists || snap.data().uid !== actor.uid) {
    fail('not-found', 'Monitoring session not found.');
  }

  if (snap.data().status === 'active') {
    const now = new Date();
    await ref.update({
      status: 'ended',
      endReason: reason,
      endedAt: now,
      lastHeartbeatAt: now,
      expireAt: new Date(now.getTime() + MONITORING_RETENTION_MS)
    });
  }

  return { ok: true };
});


exports.updateStaffName = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  if (actor.role !== 'owner' || actor.uid !== OWNER_UID) {
    fail('permission-denied', 'Only the Owner can edit Staff names.');
  }

  const input = request.data || {};
  const uid = requiredString(input.uid, 'Staff UID', 128);
  const name = requiredString(input.name, 'Staff name', 120);

  if (uid === OWNER_UID || uid === actor.uid) {
    fail('permission-denied', 'This account cannot be edited here.');
  }

  const ref = db.doc(`gymData/staffAccess/items/${uid}`);
  const snap = await ref.get();

  if (!snap.exists) fail('not-found', 'Staff account not found.');
  const staff = snap.data();

  if (staff.role === 'owner') {
    fail('permission-denied', 'The Owner account cannot be edited here.');
  }

  await ref.update({
    name,
    updatedAt: new Date().toISOString()
  });

  return { ok: true };
});

exports.deleteStaffAccount = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  if (actor.role !== 'owner' || actor.uid !== OWNER_UID) {
    fail('permission-denied', 'Only the Owner can delete Staff accounts.');
  }

  const input = request.data || {};
  const uid = requiredString(input.uid, 'Staff UID', 128);

  if (uid === OWNER_UID || uid === actor.uid) {
    fail('permission-denied', 'The Owner account cannot be deleted here.');
  }

  const ref = db.doc(`gymData/staffAccess/items/${uid}`);
  const snap = await ref.get();

  if (!snap.exists) fail('not-found', 'Staff account not found.');
  const staff = snap.data();

  if (staff.role === 'owner' || staff.role === 'manager') {
    fail('permission-denied', 'Only ordinary Staff accounts can be deleted here.');
  }

  const adminAuth = getAuth();

  // Confirm the Firebase Authentication account exists before changing its profile.
  try {
    await adminAuth.getUser(uid);
  } catch (error) {
    if (error.code === 'auth/user-not-found') {
      fail('not-found', 'Firebase login was not found. The Staff profile was not deleted.');
    }
    throw error;
  }

  // Disable access first. If a later operation fails, the profile remains inactive.
  await ref.update({
    active: false,
    updatedAt: new Date().toISOString()
  });

  try {
    await adminAuth.deleteUser(uid);
  } catch (error) {
    fail('internal', 'Staff access was disabled, but Firebase login deletion failed. Retry after checking the account. ' + error.message);
  }

  // Remove only the Staff access profile. Attendance and business history are retained.
  await ref.delete();

  return { ok: true, historyPreserved: true };
});

exports.getDeviceUsageAnalytics = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Owner or Manager access is required to view device and usage analytics.');
  }

  const input = request.data || {};
  const start = monitoringDate(input.startDate, 'start');
  const end = monitoringDate(input.endDate, 'end');
  end.setTime(end.getTime() + 24 * 60 * 60 * 1000 - 1);

  if (end < start || end.getTime() - start.getTime() > 366 * 24 * 60 * 60 * 1000) {
    fail('invalid-argument', 'Select a valid reporting period of up to 366 days.');
  }

  const snapshot = await db.collection('gymMonitoring/sessions/items')
    .where('startedAt', '>=', start)
    .where('startedAt', '<=', end)
    .orderBy('startedAt', 'desc')
    .limit(500)
    .get();

  const sessions = snapshot.docs.map(docSnap => {
    const d = docSnap.data();
    return {
      sessionId: d.sessionId,
      uid: d.uid,
      userName: d.userName,
      role: d.role,
      deviceId: d.deviceId,
      deviceType: d.deviceType,
      deviceModel: d.deviceModel,
      operatingSystem: d.operatingSystem,
      browser: d.browser,
      appPlatform: d.appPlatform,
      appVersion: d.appVersion,
      ipAddress: d.ipAddress,
      isNewDevice: d.isNewDevice === true,
      isNewIp: d.isNewIp === true,
      startedAt: d.startedAt?.toDate?.()?.toISOString?.() || null,
      lastHeartbeatAt: d.lastHeartbeatAt?.toDate?.()?.toISOString?.() || null,
      endedAt: d.endedAt?.toDate?.()?.toISOString?.() || null,
      status: d.status,
      endReason: d.endReason,
      activeSeconds: Number(d.activeSeconds) || 0,
      tabUsage: d.tabUsage || {},
      tabVisits: d.tabVisits || {}
    };
  });

  return {
    period: {
      startDate: input.startDate,
      endDate: input.endDate
    },
    truncated: snapshot.size === 500,
    sessions
  };
});


// BENZ GYM ENQUIRIES MODULE - LOCAL IMPLEMENTATION
const ENQUIRY_ROOT = 'gymData/enquiries/items';
const ENQUIRY_FOLLOWUP_ROOT = 'gymData/enquiryFollowups/items';

const ENQUIRY_STATUSES = [
  'New', 'Contacted', 'Follow-up',
  'Interested', 'Converted', 'Not Interested'
];

function enquiryPhone(value, field = 'mobile number') {
  const phone = normalizeIndianPhone(value);
  if (!phone) fail('invalid-argument', `Enter a valid Indian ${field}.`);
  return phone;
}

function enquiryText(value, field, max = 300, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return '';
  return requiredString(value, field, max);
}

function enquiryAge(value) {
  if (value === undefined || value === null || value === '') return null;
  const age = Number(value);
  if (!Number.isInteger(age) || age < 1 || age > 100) {
    fail('invalid-argument', 'Age must be a whole number between 1 and 100.');
  }
  return age;
}

function enquiryDob(value) {
  if (value === undefined || value === null || value === '') return '';
  const dob = validDate(value, 'date of birth');
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
  if (dob > today) fail('invalid-argument', 'Date of birth cannot be in the future.');
  return dob;
}

function enquiryGender(value) {
  if (value === undefined || value === null || value === '') return '';
  const gender = String(value);
  if (!['Male', 'Female', 'Other', 'Prefer not to say'].includes(gender)) {
    fail('invalid-argument', 'Select a valid gender.');
  }
  return gender;
}

function enquiryFollowupDate(value) {
  if (value === undefined || value === null || value === '') return '';
  return validDate(value, 'follow-up');
}

function enquiryFollowupTime(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    fail('invalid-argument', 'Enter a valid follow-up time.');
  }
  return value;
}

function enquiryNotes(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > 2000) {
    fail('invalid-argument', 'Notes must be text with a maximum of 2,000 characters.');
  }
  return value.trim();
}

async function validateEnquiryAssignment(uid) {
  if (!uid) return null;
  const snap = await db.doc(`gymData/staffAccess/items/${uid}`).get();
  if (!snap.exists || snap.data().active !== true) {
    fail('invalid-argument', 'Select an active staff member for assignment.');
  }
  return { uid, name: String(snap.data().name || 'Staff').slice(0, 120) };
}

function normalizeEnquiryDigits(value) {
  const digits = String(value || '').replace(/\D+/g, '');
  if (!digits) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
}

async function assertNoDuplicateEnquiryPhone({ phone, alternatePhone = '', excludeEnquiryId = '' }) {
  const primaryDigits = normalizeEnquiryDigits(phone);
  const altDigits = normalizeEnquiryDigits(alternatePhone);
  if (primaryDigits && altDigits && primaryDigits === altDigits) {
    fail('invalid-argument', 'Primary and alternate mobile numbers cannot be the same.');
  }
  const targetSet = new Set([primaryDigits, altDigits].filter(Boolean));
  if (!targetSet.size) return;

  const [enqSnap, memSnap] = await Promise.all([
    db.collection(ENQUIRY_ROOT).get(),
    db.collection('gymData/members/items').get()
  ]);

  for (const docSnap of enqSnap.docs) {
    if (excludeEnquiryId && docSnap.id === excludeEnquiryId) continue;
    const d = docSnap.data() || {};
    const existingDigits = [
      normalizeEnquiryDigits(d.phone),
      normalizeEnquiryDigits(d.alternatePhone)
    ].filter(Boolean);
    if (existingDigits.some(num => targetSet.has(num))) {
      const stateLabel = d.archived === true ? 'Archived' : (d.status || 'Active');
      const existingName = String(d.name || 'Unknown').trim();
      fail(
        'already-exists',
        `Duplicate mobile number not allowed: already recorded in Enquiries under "${existingName}" (Status: ${stateLabel}).`
      );
    }
  }

  for (const docSnap of memSnap.docs) {
    const m = docSnap.data() || {};
    const memDigits = normalizeEnquiryDigits(m.phone);
    if (memDigits && targetSet.has(memDigits)) {
      const memberName = String(m.name || 'Existing Member').trim();
      fail(
        'already-exists',
        `Duplicate mobile number not allowed: already registered as a gym member ("${memberName}").`
      );
    }
  }
}

async function validateEnquiryPlan(planId) {
  if (!planId) return { planId: '', planName: '' };
  const ref = await getPlanReference(planId);
  const snap = await ref.get();
  if (!snap.exists || snap.data().active === false) {
    fail('invalid-argument', 'The selected membership plan is unavailable.');
  }
  return {
    planId,
    planName: requiredString(snap.data().name, 'plan name', 120)
  };
}

exports.getEnquiryStaffOptions = onCall({ region: REGION }, async (request) => {
  await authorize(request);
  const snap = await db.collection('gymData/staffAccess/items').get();
  const staff = snap.docs
    .filter(doc => doc.data().active === true)
    .map(doc => ({
      uid: doc.id,
      name: String(doc.data().name || 'Staff').slice(0, 120),
      role: doc.data().role === 'manager' ? 'manager' : 'staff'
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { staff };
});

exports.createEnquiry = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data || {};
  const name = requiredString(input.name, 'customer name', 120);
  const phone = enquiryPhone(input.phone);
  const alternatePhone = input.alternatePhone
    ? enquiryPhone(input.alternatePhone, 'alternate mobile number') : '';
  const shift = String(input.shift || '').trim();
  if (!['Morning', 'Afternoon', 'Evening'].includes(shift)) fail('invalid-argument', 'Shift is compulsory (select Morning, Afternoon, or Evening).');
  const source = String(input.source || 'Other');
  const allowedSources = ['Walk-in', 'Phone', 'Instagram', 'Google', 'Referral', 'Other'];
  if (!allowedSources.includes(source)) fail('invalid-argument', 'Select a valid enquiry source.');

  const [plan, assignedStaff] = await Promise.all([
    validateEnquiryPlan(String(input.planId || '').trim()),
    validateEnquiryAssignment(String(input.assignedStaffUid || '').trim())
  ]);

  await assertNoDuplicateEnquiryPhone({ phone, alternatePhone });

  const now = new Date().toISOString();
  const id = 'ENQ-' + randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase();
  const ref = db.doc(`${ENQUIRY_ROOT}/${id}`);
  const data = {
    id, name, phone, alternatePhone, shift,
    age: enquiryAge(input.age),
    dob: enquiryDob(input.dob),
    gender: enquiryGender(input.gender),
    ...plan,
    source,
    assignedStaffUid: assignedStaff?.uid || '',
    assignedStaffName: assignedStaff?.name || '',
    enquiryDate: now.slice(0, 10),
    nextFollowupDate: enquiryFollowupDate(input.nextFollowupDate),
    nextFollowupTime: enquiryFollowupTime(input.nextFollowupTime),
    notes: enquiryNotes(input.notes),
    status: 'New',
    archived: false,
    convertedPermanentMemberId: '',
    createdAt: now,
    updatedAt: now,
    ...actorFields(actor, 'created'),
    ...actorFields(actor, 'updated')
  };
  await ref.create(data);
  return { success: true, enquiry: data };
});


// BENZ_AUTO_ENQUIRY_CONVERT_BACKEND
async function autoConvertEnquiriesMatchingMembers(enquiries) {
  if (!Array.isArray(enquiries) || !enquiries.length) return enquiries;
  const pending = enquiries.filter(
    e => e && e.archived !== true && String(e.status || '').trim().toLowerCase() !== 'converted'
  );
  if (!pending.length) return enquiries;

  const [membersSnap, permSnap] = await Promise.all([
    db.collection('gymData/members/items').get(),
    db.collection('gymData/permanentMembers/items').get()
  ]);

  const byPhone = new Map();
  const byName = new Map();

  const registerProfile = (data) => {
    if (!data || data.archived === true) return;
    const ph = normalizeEnquiryDigits(data.phone || data.mobile || data.contact || '');
    const nm = String(data.name || data.memberName || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const permId = String(data.permanentMemberId || '').trim();
    if (ph.length === 10 && !byPhone.has(ph)) byPhone.set(ph, permId);
    if (nm && nm.length > 1 && !byName.has(nm)) byName.set(nm, permId);
  };

  permSnap.forEach(doc => registerProfile(doc.data()));
  membersSnap.forEach(doc => registerProfile(doc.data()));

  const batch = db.batch();
  let updates = 0;
  const nowIso = new Date().toISOString();

  for (const e of pending) {
    const ep = normalizeEnquiryDigits(e.phone || e.mobile || e.alternatePhone || '');
    const en = String(e.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const matched = (ep.length === 10 && byPhone.has(ep)) || (en && byName.has(en));
    if (matched) {
      const permId = (ep.length === 10 && byPhone.get(ep)) || (en && byName.get(en)) || '';
      e.status = 'Converted';
      if (permId) e.convertedPermanentMemberId = permId;
      e.convertedAt = e.convertedAt || nowIso;
      const ref = db.doc(`${ENQUIRY_ROOT}/${e.id}`);
      batch.update(ref, {
        status: 'Converted',
        ...(permId ? { convertedPermanentMemberId: permId } : {}),
        convertedAt: e.convertedAt,
        updatedAt: nowIso
      });
      updates++;
    }
  }

  if (updates > 0) {
    await batch.commit();
  }
  return enquiries;
}

exports.getEnquiries = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data || {};
  const canManageEnquiries = actor.role === 'owner' || actor.role === 'manager';
  const includeArchived = canManageEnquiries && input.includeArchived === true;
  const snap = await db.collection(ENQUIRY_ROOT).limit(1000).get();
  const enquiries = snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(d => includeArchived || d.archived !== true)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

  const followupsSnap = await db.collection(ENQUIRY_FOLLOWUP_ROOT).limit(3000).get();
  const followups = followupsSnap.docs.map(d => d.data());
  for (const enquiry of enquiries) {
    enquiry.followups = followups
      .filter(f => f.enquiryId === enquiry.id)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  await autoConvertEnquiriesMatchingMembers(enquiries);
  return {
    enquiries,
    truncated: snap.size === 1000 || followupsSnap.size === 3000
  };
});

exports.updateEnquiry = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Only the Owner or Manager can edit enquiries.');
  }
  const input = request.data || {};
  const id = requiredString(input.enquiryId, 'enquiry ID', 80);
  const ref = db.doc(`${ENQUIRY_ROOT}/${id}`);
  const snap = await ref.get();
  if (!snap.exists) fail('not-found', 'Enquiry not found.');
  const current = snap.data();
  if (current.archived === true) fail('failed-precondition', 'Restore this enquiry before editing.');
  if (current.status === 'Converted') fail('failed-precondition', 'A converted enquiry cannot be edited.');

  const allowed = ['New', 'Contacted', 'Follow-up', 'Interested', 'Not Interested'];
  const status = input.status === undefined ? current.status : String(input.status);
  if (!allowed.includes(status)) fail('invalid-argument', 'Select a valid enquiry status.');

  const patch = {
    status,
    updatedAt: new Date().toISOString(),
    ...actorFields(actor, 'updated')
  };

  if (input.name !== undefined) patch.name = requiredString(input.name, 'customer name', 120);
  if (input.phone !== undefined) {
    patch.phone = enquiryPhone(input.phone);
  }
  if (input.alternatePhone !== undefined) {
    patch.alternatePhone = input.alternatePhone ? enquiryPhone(input.alternatePhone, 'alternate mobile number') : '';
  }
  if (input.shift !== undefined) {
    const s = String(input.shift || '').trim();
    if (!['Morning', 'Afternoon', 'Evening'].includes(s)) fail('invalid-argument', 'Shift is compulsory (select Morning, Afternoon, or Evening).');
    patch.shift = s;
  }
  if (input.phone !== undefined || input.alternatePhone !== undefined) {
    await assertNoDuplicateEnquiryPhone({
      phone: patch.phone !== undefined ? patch.phone : current.phone,
      alternatePhone: patch.alternatePhone !== undefined ? patch.alternatePhone : (current.alternatePhone || ''),
      excludeEnquiryId: id
    });
  }
  if (input.source !== undefined) {
    const sources = ['Walk-in', 'Phone', 'Instagram', 'Google', 'Referral', 'Other'];
    if (!sources.includes(input.source)) fail('invalid-argument', 'Select a valid enquiry source.');
    patch.source = input.source;
  }
  if (input.planId !== undefined) Object.assign(patch, await validateEnquiryPlan(String(input.planId || '').trim()));
  if (input.assignedStaffUid !== undefined) {
    const assigned = await validateEnquiryAssignment(String(input.assignedStaffUid || '').trim());
    patch.assignedStaffUid = assigned?.uid || '';
    patch.assignedStaffName = assigned?.name || '';
  }
  if (input.age !== undefined) patch.age = enquiryAge(input.age);
  if (input.dob !== undefined) patch.dob = enquiryDob(input.dob);
  if (input.gender !== undefined) patch.gender = enquiryGender(input.gender);
  if (input.nextFollowupDate !== undefined) {
    patch.nextFollowupDate = enquiryFollowupDate(input.nextFollowupDate);
  }
  if (input.nextFollowupTime !== undefined) {
    patch.nextFollowupTime = enquiryFollowupTime(input.nextFollowupTime);
  }
  if (input.notes !== undefined) patch.notes = enquiryNotes(input.notes);

  await ref.update(patch);
  return { success: true, enquiryId: id };
});

exports.addEnquiryFollowup = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const input = request.data || {};
  const id = requiredString(input.enquiryId, 'enquiry ID', 80);
  const outcome = requiredString(input.outcome, 'follow-up outcome', 1000);
  const ref = db.doc(`${ENQUIRY_ROOT}/${id}`);
  const followupRef = db.doc(`${ENQUIRY_FOLLOWUP_ROOT}/FOLLOWUP-${randomUUID()}`);
  const now = new Date().toISOString();

  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) fail('not-found', 'Enquiry not found.');
    if (snap.data().archived === true || snap.data().status === 'Converted') {
      fail('failed-precondition', 'This enquiry cannot receive follow-ups.');
    }
    const nextDate = enquiryFollowupDate(input.nextFollowupDate);
    const nextTime = enquiryFollowupTime(input.nextFollowupTime);
    const nextStatus = input.status ? String(input.status) : 'Follow-up';
    if (!['New', 'Contacted', 'Follow-up', 'Interested', 'Not Interested'].includes(nextStatus)) {
      fail('invalid-argument', 'Select a valid follow-up status.');
    }
    tx.create(followupRef, {
      id: followupRef.id,
      enquiryId: id,
      outcome,
      nextFollowupDate: nextDate,
      nextFollowupTime: nextTime,
      createdAt: now,
      ...actorFields(actor, 'created')
    });
    tx.update(ref, {
      status: nextStatus,
      nextFollowupDate: nextDate,
      nextFollowupTime: nextTime,
      updatedAt: now,
      ...actorFields(actor, 'updated')
    });
  });
  return { success: true, followupId: followupRef.id };
});

exports.setEnquiryArchived = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  if (actor.role !== 'owner' && actor.role !== 'manager') {
    fail('permission-denied', 'Only the Owner or Manager can delete or restore enquiries.');
  }
  const id = requiredString(request.data?.enquiryId, 'enquiry ID', 80);
  const archived = request.data?.archived;
  if (typeof archived !== 'boolean') fail('invalid-argument', 'Delete state must be true or false.');
  const ref = db.doc(`${ENQUIRY_ROOT}/${id}`);
  const snap = await ref.get();
  if (!snap.exists) fail('not-found', 'Enquiry not found.');
  if (snap.data().status === 'Converted' && archived) {
    fail('failed-precondition', 'Converted enquiries cannot be deleted.');
  }
  await ref.update({
    archived,
    archivedAt: archived ? new Date().toISOString() : '',
    ...actorFields(actor, archived ? 'archived' : 'restored'),
    updatedAt: new Date().toISOString(),
    ...actorFields(actor, 'updated')
  });
  return { success: true, enquiryId: id, archived };
});

exports.completeEnquiryConversion = onCall({ region: REGION }, async (request) => {
  const actor = await authorize(request);
  const id = requiredString(request.data?.enquiryId, 'enquiry ID', 80);
  const permanentMemberId = requiredString(
    request.data?.permanentMemberId, 'permanent BENZ Member ID', 80
  );
  if (!/^BENZ[1-9]\d{0,8}$/.test(permanentMemberId)) {
    fail('invalid-argument', 'Select a valid permanent BENZ Member ID.');
  }

  const enquiryRef = db.doc(`${ENQUIRY_ROOT}/${id}`);
  const memberRef = db.doc(`gymData/permanentMembers/items/${permanentMemberId}`);

  const result = await db.runTransaction(async tx => {
    const [enquirySnap, memberSnap] = await Promise.all([
      tx.get(enquiryRef),
      tx.get(memberRef)
    ]);

    if (!enquirySnap.exists) fail('not-found', 'Enquiry not found.');
    if (!memberSnap.exists) {
      fail('failed-precondition', 'The permanent member profile was not found.');
    }

    const current = enquirySnap.data();
    const permanentProfile = memberSnap.data();

    if (
      !current.phone ||
      normalizeIndianPhone(current.phone) !== normalizeIndianPhone(permanentProfile.phone)
    ) {
      fail(
        'failed-precondition',
        'The permanent profile mobile number does not match this enquiry. Conversion stopped.'
      );
    }

    if (current.status === 'Converted') {
      if (current.convertedPermanentMemberId === permanentMemberId) {
        return { success: true, alreadyConverted: true, permanentMemberId };
      }
      fail('already-exists', 'This enquiry is already linked to another permanent member.');
    }

    if (current.archived === true) {
      fail('failed-precondition', 'Restore the enquiry before conversion.');
    }

    const now = new Date().toISOString();
    tx.update(enquiryRef, {
      status: 'Converted',
      convertedPermanentMemberId: permanentMemberId,
      convertedAt: now,
      updatedAt: now,
      ...actorFields(actor, 'converted'),
      ...actorFields(actor, 'updated')
    });

    return { success: true, permanentMemberId };
  });

  return result;
});


exports.getMemberAttendancePhoto = onCall({ region: REGION }, async (request) => {
  if (!request.auth || request.auth.uid !== OWNER_UID) {
    fail('permission-denied', 'Owner access required.');
  }
  const attendanceId = requiredString(request.data?.attendanceId, 'attendanceId', 120);
  if (attendanceId.includes('/')) {
    fail('invalid-argument', 'Invalid attendanceId.');
  }
  const snap = await db.collection('gymData').doc('memberAttendance').collection('items').doc(attendanceId).get();
  if (!snap.exists) {
    fail('not-found', 'Attendance record not found.');
  }
  const photo = snap.data()?.checkInPhoto;
  if (!photo || photo.bucket !== 'benz-gym-member-attendance-577152641669' || typeof photo.objectName !== 'string' || !photo.objectName.trim()) {
    return { dataUrl: null };
  }
  const file = getStorage().bucket(photo.bucket).file(photo.objectName.trim());
  const [exists] = await file.exists();
  if (!exists) {
    return { dataUrl: null };
  }
  const [[buf], [meta]] = await Promise.all([file.download(), file.getMetadata()]);
  const contentType = meta?.contentType || 'image/jpeg';
  return { dataUrl: `data:${contentType};base64,${buf.toString('base64')}` };
});

exports.autoCheckoutMembersAtMidnight = onSchedule(
  {
    schedule: '0 0 * * *',
    timeZone: 'Asia/Kolkata',
    region: REGION,
  },
  async () => {
    const todayIST = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    const openSnap = await db
      .collection('gymData')
      .doc('memberAttendance')
      .collection('items')
      .where('checkOutAt', '==', null)
      .get();

    let updated = 0;
    let batch = db.batch();
    let ops = 0;

    for (const docSnap of openSnap.docs) {
      const row = docSnap.data() || {};
      const rowDate = String(row.date || '').trim();
      if (!rowDate || rowDate >= todayIST) continue;

      const midnightEnd = Timestamp.fromDate(new Date(`${rowDate}T23:59:59+05:30`));
      batch.update(docSnap.ref, {
        checkOutAt: midnightEnd,
        status: 'checked_out',
        autoCheckedOut: true,
        checkOutSource: 'auto_midnight',
        updatedAt: FieldValue.serverTimestamp(),
      });
      updated += 1;
      ops += 1;

      if (ops >= 400) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    }

    if (ops > 0) {
      await batch.commit();
    }

    console.log(JSON.stringify({ job: 'autoCheckoutMembersAtMidnight', todayIST, autoCheckedOutCount: updated }));
  }
);


function assertFaceIdAdmin(actor) {
  if (!actor || (actor.role !== 'owner' && actor.role !== 'manager')) {
    fail('permission-denied', 'Only Owner or Manager can manage Face ID device records.');
  }
}

async function callFaceIdBridge(path, method = 'POST', body = null) {
  const bridgeSecret = process.env.ISUP_BRIDGE_SECRET;
  const stateSnap = await db.doc(BRIDGE_STATE_DOC).get();
  const state = stateSnap.exists ? stateSnap.data() : {};
  const activeIp = state?.ipv4Enabled && state?.externalIpv4 ? String(state.externalIpv4).trim() : '';
  if (!activeIp) {
    fail('failed-precondition', 'Face ID Bridge IPv4 is currently OFF. Click "Enable IPv4 (1h)" first.');
  }
  const bridgeUrl = `http://${activeIp}:8080`;
  let res;
  try {
    res = await fetch(`${bridgeUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-bridge-secret': bridgeSecret || '',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    fail('unavailable', `Cannot reach Face ID bridge at ${bridgeUrl}: ${err?.cause?.message || err?.message || err}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.statusCode && data.statusCode !== 1)) {
    fail('internal', data.subStatusCode || data.errorMsg || 'Hikvision ISUP bridge request failed.');
  }
  return data;
}

// ===== GCP BILLING EXPORT (OWNER ONLY) =====
exports.getCloudBillingBreakdown = onCall({ region: REGION, cors: true }, async (request) => {
  if (!request.auth || request.auth.uid !== OWNER_UID) {
    fail('permission-denied', 'Owner access required.');
  }

  const { BigQuery } = require('@google-cloud/bigquery');
  const projectId = process.env.GCLOUD_PROJECT || 'benz-gym-owner-app-d9757';
  const datasetId = 'benz_billing_export';
  const bq = new BigQuery({ projectId, location: 'asia-south1' });

  const [tables] = await bq.dataset(datasetId).getTables();
  const billingTable = tables.find((t) => /^gcp_billing_export_v1_/.test(t.id));

  if (!billingTable) {
    return {
      ready: false,
      projectId,
      datasetId,
      message: 'Waiting for Google Cloud to create the first gcp_billing_export_v1_* table (usually takes a few hours after enabling Billing Export).',
      currency: 'INR',
      actualTotal: 0,
      dailyRunRate: 0,
      projectedTotal: 0,
      daily: [],
      dailyByService: [],
      skus: [],
    };
  }

  const tableRef = `\`${projectId}.${datasetId}.${billingTable.id}\``;

  const [dailyRows] = await bq.query({
    query: `
      SELECT
        FORMAT_DATE('%Y-%m-%d', DATE(usage_start_time, 'Asia/Kolkata')) AS day,
        service.description AS service,
        ROUND(SUM(cost + IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)), 4) AS net_cost,
        MAX(currency) AS currency
      FROM ${tableRef}
      WHERE invoice.month = FORMAT_DATE('%Y%m', CURRENT_DATE('Asia/Kolkata'))
      GROUP BY day, service
      ORDER BY day ASC, net_cost DESC
    `,
  });

  const [skuRows] = await bq.query({
    query: `
      SELECT
        service.description AS service,
        sku.id AS sku_id,
        sku.description AS sku_description,
        ROUND(SUM(cost), 4) AS gross_cost,
        ROUND(SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)), 4) AS credits,
        ROUND(SUM(cost + IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)), 4) AS net_cost,
        MAX(currency) AS currency
      FROM ${tableRef}
      WHERE invoice.month = FORMAT_DATE('%Y%m', CURRENT_DATE('Asia/Kolkata'))
      GROUP BY service, sku_id, sku_description
      ORDER BY net_cost DESC
      LIMIT 200
    `,
  });

  const dayMap = new Map();
  let actualTotal = 0;
  let currency = 'INR';

  for (const r of dailyRows) {
    if (r.currency) currency = r.currency;
    const val = Number(r.net_cost || 0);
    actualTotal += val;
    dayMap.set(r.day, (dayMap.get(r.day) || 0) + val);
  }

  const daily = [...dayMap.entries()].sort().map(([day, total]) => ({
    day,
    total: Number(total.toFixed(2)),
  }));

  const nowIst = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const daysInMonth = new Date(nowIst.getFullYear(), nowIst.getMonth() + 1, 0).getDate();
  const elapsedDays = Math.max(daily.length, 1);
  const dailyRunRate = actualTotal / elapsedDays;
  const projectedTotal = dailyRunRate * daysInMonth;

  return {
    ready: true,
    projectId,
    datasetId,
    tableId: billingTable.id,
    currency,
    actualTotal: Number(actualTotal.toFixed(2)),
    dailyRunRate: Number(dailyRunRate.toFixed(2)),
    projectedTotal: Number(projectedTotal.toFixed(2)),
    daily,
    dailyByService: dailyRows.map((r) => ({
      day: r.day,
      service: r.service || 'Other',
      netCost: Number(Number(r.net_cost || 0).toFixed(2)),
    })),
    skus: skuRows.map((r) => ({
      service: r.service || 'Other',
      skuId: r.sku_id || '',
      sku: r.sku_description || '',
      grossCost: Number(Number(r.gross_cost || 0).toFixed(2)),
      credits: Number(Number(r.credits || 0).toFixed(2)),
      netCost: Number(Number(r.net_cost || 0).toFixed(2)),
    })),
  };
});
