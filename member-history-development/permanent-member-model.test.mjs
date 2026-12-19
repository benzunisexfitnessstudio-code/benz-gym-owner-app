import assert from 'node:assert/strict';

import {
  FIRST_NEW_MEMBER_SEQUENCE,
  allocateMemberId,
  isValidPermanentMemberId,
  normalizePhone,
  isVerifiedPhoneEligible,
  createPermanentMember,
  createMembershipHistory
} from './permanent-member-model.mjs';

// Permanent ID allocation format
assert.equal(FIRST_NEW_MEMBER_SEQUENCE, 569);
assert.equal(allocateMemberId(569), 'BENZ569');
assert.equal(allocateMemberId(570), 'BENZ570');
assert.equal(isValidPermanentMemberId('BENZ569'), true);
assert.equal(isValidPermanentMemberId('BENZABC'), false);
assert.throws(() => allocateMemberId(568));

// Indian phone normalization
assert.equal(normalizePhone('9876543210'), '9876543210');
assert.equal(normalizePhone('+91 98765-43210'), '919876543210');
assert.equal(normalizePhone('0000000016'), '0000000016');
assert.equal(normalizePhone('123'), '123');
assert.equal(normalizePhone('ABC-123'), '123');
assert.equal(normalizePhone(''), '');

// All non-empty phone formats are accepted for Owner-approved matching.
assert.equal(isVerifiedPhoneEligible('9876543210', 'verified'), true);
assert.equal(isVerifiedPhoneEligible('0000000016', 'verified'), true);
assert.equal(isVerifiedPhoneEligible('0000000025', 'verified'), true);
assert.equal(isVerifiedPhoneEligible('123', 'verified'), true);
assert.equal(isVerifiedPhoneEligible('ABC-123', 'verified'), true);
assert.equal(isVerifiedPhoneEligible('', 'verified'), false);
assert.equal(isVerifiedPhoneEligible('9876543210', 'pending'), false);
assert.equal(isVerifiedPhoneEligible('9876543210', true), false);

// Staff cannot self-verify a phone by supplying a status.
const staff = { uid: 'staff-1', name: 'Ravi', role: 'staff' };
const owner = { uid: 'owner-1', name: 'Owner', role: 'owner' };

const staffMember = createPermanentMember({
  permanentMemberId: 'BENZ569',
  name: 'Test Member',
  phone: '9876543210',
  registrationDate: '2026-11-11',
  actor: staff,
  legacyMembershipId: 'legacy-uuid-1',
  phoneVerificationStatus: 'verified'
});

assert.equal(staffMember.permanentMemberId, 'BENZ569');
assert.equal(staffMember.originalRegistrationStaffUid, 'staff-1');
assert.equal(staffMember.normalizedPhone, null);
assert.equal(staffMember.phoneVerificationStatus, 'pending');
assert.deepEqual(staffMember.legacyMembershipIds, ['legacy-uuid-1']);

// Owner-controlled verification status.
const ownerVerifiedMember = createPermanentMember({
  permanentMemberId: 'BENZ570',
  name: 'Verified Test Member',
  phone: '9876543210',
  registrationDate: '2026-11-11',
  actor: owner,
  phoneVerificationStatus: 'verified'
});

assert.equal(ownerVerifiedMember.normalizedPhone, '9876543210');
assert.equal(ownerVerifiedMember.phoneVerificationStatus, 'verified');

// Original registration and renewal history.
const originalRegistration = {
  uid: 'staff-1',
  name: 'Ravi'
};

const history1 = createMembershipHistory({
  permanentMemberId: 'BENZ569',
  membershipId: 'membership-uuid-1',
  plan: {
    name: 'Monthly',
    fee: 1500,
    start: '2026-11-11',
    expiry: '2026-12-10'
  },
  actor: staff,
  originalRegistration
});

const history2 = createMembershipHistory({
  permanentMemberId: 'BENZ569',
  membershipId: 'membership-uuid-2',
  previousMembershipId: 'membership-uuid-1',
  plan: {
    name: 'Quarterly',
    fee: 4000,
    start: '2026-12-11',
    expiry: '2027-03-10'
  },
  actor: { uid: 'staff-2', name: 'Meena', role: 'staff' },
  originalRegistration
});

assert.equal(history1.permanentMemberId, history2.permanentMemberId);
assert.equal(history1.membershipId, 'membership-uuid-1');
assert.equal(history2.membershipId, 'membership-uuid-2');
assert.equal(history2.previousMembershipId, 'membership-uuid-1');
assert.equal(history2.registeredByName, 'Ravi');
assert.equal(history2.renewedByName, 'Meena');
assert.notEqual(history1.historyId, history2.historyId);

// Invalid history must be rejected.
assert.throws(() => createMembershipHistory({
  permanentMemberId: 'BENZ569',
  plan: { name: 'Monthly', fee: 1500, start: '2026-11-11', expiry: '2026-12-10' },
  actor: staff,
  originalRegistration
}));

console.log('PASS: First new permanent ID is BENZ569');
console.log('PASS: Sequential ID formatting and validation');
console.log('PASS: Indian phone normalization');
console.log('PASS: Staff cannot self-verify phone numbers');
console.log('PASS: Owner-controlled verification status');
console.log('PASS: Original registration attribution preserved');
console.log('PASS: Separate membership UUIDs and renewal history');
console.log('PASS: Invalid membership history rejected');
