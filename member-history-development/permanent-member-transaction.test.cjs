const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");

const {
  doc,
  setDoc,
  getDoc,
  updateDoc,
  runTransaction,
} = require("firebase/firestore");

const PROJECT_ID = "demo-benz-gym-test";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const STAFF_UID = "demo-staff-001";

async function attemptStaffRegistration(db, options = {}) {
  const memberId = options.memberId || "BENZ569";
  const membershipId = "test-membership-security";
  const historyId = "test-history-security";
  const counterRef = doc(db, "gymData/memberIdCounter/items/main");
  const profileRef = doc(db, `gymData/permanentMembers/items/${memberId}`);
  const memberRef = doc(db, `gymData/members/items/${membershipId}`);
  const historyRef = doc(db, `gymData/membershipHistory/items/${historyId}`);

  return runTransaction(db, async transaction => {
    const counter = await transaction.get(counterRef);
    const sequence = counter.data().nextSequence;

    const profile = {
      permanentMemberId: memberId,
      name: "Security Test Member",
      phone: "0000000016",
      normalizedPhone: null,
      phoneVerificationStatus: options.phoneStatus || "pending",
      originalRegistrationDate: "2026-11-11",
      originalRegistrationStaffUid: STAFF_UID,
      originalRegistrationStaffName: "Demo Staff",
      originalRegistrationStaffRole: "staff",
      legacyMembershipIds: [membershipId],
      createdAt: "2026-11-11T09:00:00.000Z"
    };

    if (options.extraProfileField) {
      profile.unauthorizedField = "should-be-rejected";
    }

    transaction.set(profileRef, profile);

    transaction.set(memberRef, {
      id: membershipId,
      permanentMemberId: memberId,
      membershipHistoryId: historyId,
      name: "Security Test Member",
      phone: "0000000016",
      planId: "monthly",
      planName: "Monthly",
      start: "2026-11-11",
      expiry: "2026-12-10",
      fee: 1200,
      createdAt: "2026-11-11T09:00:00.000Z",
      paidTotal: 0,
      waivedTotal: 0,
      pendingDue: 1200,
      createdByUid: STAFF_UID,
      createdByName: "Demo Staff",
      createdByRole: "staff"
    });

    transaction.set(historyRef, {
      permanentMemberId: memberId,
      membershipId,
      previousMembershipId: null,
      planName: "Monthly",
      fee: 1200,
      start: "2026-11-11",
      expiry: "2026-12-10",
      registeredByUid: STAFF_UID,
      registeredByName: "Demo Staff",
      renewedByUid: null,
      renewedByName: null,
      renewedByRole: null,
      createdAt: "2026-11-11T09:00:00.000Z"
    });

    transaction.update(counterRef, {
      nextSequence: sequence + 1
    });
  });
}


let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host: "127.0.0.1", port: Number(process.env.FIRESTORE_EMULATOR_PORT || 8180) },
  });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();

  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();

    await setDoc(
      doc(db, `gymData/staffAccess/items/${STAFF_UID}`),
      { name: "Demo Staff", active: true, staffType: "full-time" }
    );

    await setDoc(
      doc(db, "gymData/memberIdCounter/items/main"),
      { nextSequence: 569 }
    );
  });
});

describe("BENZ GYM permanent Member ID transaction", () => {
  it("allows Staff to create all four linked records atomically", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    const counterRef = doc(db, "gymData/memberIdCounter/items/main");
    const profileRef = doc(db, "gymData/permanentMembers/items/BENZ569");
    const memberRef = doc(db, "gymData/members/items/membership-uuid-569");
    const historyRef = doc(db, "gymData/membershipHistory/items/history-569");

    await assertSucceeds(runTransaction(db, async transaction => {
      const counter = await transaction.get(counterRef);

      if (!counter.exists()) throw new Error("Counter missing");

      const sequence = counter.data().nextSequence;
      if (sequence !== 569) throw new Error("Unexpected sequence");

      transaction.set(profileRef, {
        permanentMemberId: "BENZ569",
        name: "Test Member",
        phone: "0000000016",
        normalizedPhone: null,
        phoneVerificationStatus: "pending",
        originalRegistrationDate: "2026-11-11",
        originalRegistrationStaffUid: STAFF_UID,
        originalRegistrationStaffName: "Demo Staff",
        originalRegistrationStaffRole: "staff",
        legacyMembershipIds: ["membership-uuid-569"],
        createdAt: "2026-11-11T09:00:00.000Z"
      });

      transaction.set(memberRef, {
        id: "membership-uuid-569",
        permanentMemberId: "BENZ569",
        membershipHistoryId: "history-569",
        name: "Test Member",
        phone: "0000000016",
        planId: "monthly",
        planName: "Monthly",
        start: "2026-11-11",
        expiry: "2026-12-10",
        fee: 1200,
        createdAt: "2026-11-11T09:00:00.000Z",
        paidTotal: 0,
        waivedTotal: 0,
        pendingDue: 1200,
        createdByUid: STAFF_UID,
        createdByName: "Demo Staff",
        createdByRole: "staff"
      });

      transaction.set(historyRef, {
        permanentMemberId: "BENZ569",
        membershipId: "membership-uuid-569",
        previousMembershipId: null,
        planName: "Monthly",
        fee: 1200,
        start: "2026-11-11",
        expiry: "2026-12-10",
        registeredByUid: STAFF_UID,
        registeredByName: "Demo Staff",
        renewedByUid: null,
        renewedByName: null,
        renewedByRole: null,
        createdAt: "2026-11-11T09:00:00.000Z"
      });

      transaction.update(counterRef, { nextSequence: 570 });
    }));
  });

  it("denies Staff from creating a permanent profile alone", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/permanentMembers/items/BENZ569"),
      { permanentMemberId: "BENZ569", name: "Direct Write" }
    ));
  });

  it("denies Staff from incrementing the counter alone", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(updateDoc(
      doc(db, "gymData/memberIdCounter/items/main"),
      { nextSequence: 570 }
    ));
  });

  it("denies Staff from creating history alone", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/membershipHistory/items/history-alone"),
      { permanentMemberId: "BENZ569" }
    ));
  });


  it("denies Staff from marking a new phone as Owner-verified", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();
    await assertFails(attemptStaffRegistration(db, {
      phoneStatus: "verified"
    }));
  });

  it("denies Staff from adding unauthorized permanent-profile fields", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();
    await assertFails(attemptStaffRegistration(db, {
      extraProfileField: true
    }));
  });

  it("denies Staff from allocating an incorrect Member ID", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();
    await assertFails(attemptStaffRegistration(db, {
      memberId: "BENZ570"
    }));
  });

  it("denies Staff from reading membership history", async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(
        doc(context.firestore(), "gymData/membershipHistory/items/history-1"),
        { permanentMemberId: "BENZ569" }
      );
    });

    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(getDoc(
      doc(db, "gymData/membershipHistory/items/history-1")
    ));
  });
});
