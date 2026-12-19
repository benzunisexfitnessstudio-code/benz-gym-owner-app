import { randomUUID } from 'node:crypto';

export const FIRST_NEW_MEMBER_SEQUENCE = 569;

export function allocateMemberId(sequence) {
  if (!Number.isSafeInteger(sequence) || sequence < FIRST_NEW_MEMBER_SEQUENCE) {
    throw new Error('Invalid new Member ID sequence.');
  }
  return `BENZ${sequence}`;
}

export function isValidPermanentMemberId(value) {
  return /^BENZ[0-9]+$/.test(String(value || ''));
}

export function normalizePhone(phone) {
  return String(phone ?? '').replace(/\D/g, '');
}

// Phone verification is Owner-controlled. A user-entered Boolean
// must never be treated as proof of verification.
export function isVerifiedPhoneEligible(phone, verificationStatus = 'pending') {
  const normalized = normalizePhone(phone);

  return Boolean(
    verificationStatus === 'verified' &&
    normalized
  );
}

export function createPermanentMember({
  permanentMemberId,
  name,
  phone,
  registrationDate,
  actor,
  legacyMembershipId,
  phoneVerificationStatus = 'pending'
}) {
  if (!isValidPermanentMemberId(permanentMemberId)) {
    throw new Error('Invalid permanent Member ID.');
  }

  if (!String(name || '').trim()) {
    throw new Error('Member name is required.');
  }

  if (!actor?.uid || !actor?.name) {
    throw new Error('Registration staff identity is required.');
  }

  const normalizedPhone = normalizePhone(phone);

  const verificationStatus =
    phoneVerificationStatus === 'verified' &&
    actor.role === 'owner'
      ? 'verified'
      : 'pending';

  return {
    permanentMemberId,
    name: String(name).trim(),
    phone: String(phone || ''),
    normalizedPhone: isVerifiedPhoneEligible(
      phone,
      verificationStatus
    ) ? normalizedPhone : null,
    phoneVerificationStatus: verificationStatus,
    originalRegistrationDate: registrationDate,
    originalRegistrationStaffUid: actor.uid,
    originalRegistrationStaffName: actor.name,
    originalRegistrationStaffRole: actor.role || 'staff',
    legacyMembershipIds: legacyMembershipId ? [legacyMembershipId] : [],
    createdAt: new Date().toISOString()
  };
}

export function createMembershipHistory({
  permanentMemberId,
  plan,
  actor,
  originalRegistration,
  membershipId,
  previousMembershipId = null
}) {
  if (!isValidPermanentMemberId(permanentMemberId)) {
    throw new Error('Invalid permanent Member ID.');
  }

  if (!membershipId) {
    throw new Error('New membership UUID is required.');
  }

  if (!originalRegistration?.uid || !originalRegistration?.name) {
    throw new Error('Original registration attribution is required.');
  }

  if (previousMembershipId && !actor?.uid) {
    throw new Error('Renewal staff identity is required.');
  }

  return {
    historyId: randomUUID(),
    permanentMemberId,
    membershipId,
    previousMembershipId,
    planName: String(plan.name),
    fee: Number(plan.fee),
    start: plan.start,
    expiry: plan.expiry,
    registeredByUid: originalRegistration.uid,
    registeredByName: originalRegistration.name,
    renewedByUid: previousMembershipId ? actor.uid : null,
    renewedByName: previousMembershipId ? actor.name : null,
    renewedByRole: previousMembershipId ? actor.role : null,
    createdAt: new Date().toISOString()
  };
}
