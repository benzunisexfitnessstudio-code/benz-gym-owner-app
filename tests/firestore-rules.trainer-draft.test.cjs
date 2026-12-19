const fs = require("fs");
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");
const {
  collection,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
} = require("firebase/firestore");

const PROJECT_ID = "benz-gym-owner-app-d9757";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const TRAINER_UID = "sBP9JUIFCzaHizqPgBUd0yeDuPq1";

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync("firestore.rules.trainer-draft", "utf8"),
    },
  });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();

  await testEnv.withSecurityRulesDisabled(async context => {
    const db = context.firestore();

    await setDoc(doc(db, "gymData/members/items/member-1"), {
      id: "member-1",
      name: "Test Member",
      fee: 2000,
      start: "2026-10-01",
      expiry: "2026-10-31",
    });

    await setDoc(doc(db, "gymData/plans/items/plan-1"), {
      id: "plan-1",
      name: "Monthly",
    });

    await setDoc(doc(db, "gymData/payments/items/payment-1"), {
      id: "payment-1",
      memberId: "member-1",
      amount: 1000,
      method: "Cash",
    });

    await setDoc(doc(db, "gymData/duesClosures/items/closure-1"), {
      id: "closure-1",
      memberId: "member-1",
      amount: 500,
      reason: "Test closure",
      approvedByUid: OWNER_UID,
    });

    await setDoc(doc(db, "gymData/duesSummaries/items/member-1"), {
      memberId: "member-1",
      pendingAmount: 1000,
      expiry: "2026-10-31",
    });
  });
});

describe("BENZ GYM strict-privacy rules", () => {
  it("allows the Trainer to read members and plans", async () => {
    const db = testEnv.authenticatedContext(TRAINER_UID).firestore();

    await assertSucceeds(
      getDoc(doc(db, "gymData/members/items/member-1"))
    );
    await assertSucceeds(
      getDocs(collection(db, "gymData/plans/items"))
    );
  });

  it("allows the Trainer to create a member", async () => {
    const db = testEnv.authenticatedContext(TRAINER_UID).firestore();

    await assertSucceeds(setDoc(
      doc(db, "gymData/members/items/member-2"),
      {
        id: "member-2",
        name: "New Member",
        phone: "9876543210",
        planId: "monthly",
        planName: "Monthly",
        start: "2026-10-14",
        expiry: "2026-11-14",
        fee: 1500,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
    ));
  });

  it("denies the Trainer editing or deleting an existing member", async () => {
    const db = testEnv.authenticatedContext(TRAINER_UID).firestore();
    const ref = doc(db, "gymData/members/items/member-1");

    await assertFails(updateDoc(ref, { name: "Changed Name" }));
    await assertFails(deleteDoc(ref));
  });

  it("denies the Trainer access to payment records", async () => {
    const db = testEnv.authenticatedContext(TRAINER_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/payments/items/payment-1"))
    );
    await assertFails(
      getDocs(collection(db, "gymData/payments/items"))
    );
    await assertFails(setDoc(
      doc(db, "gymData/payments/items/payment-2"),
      { memberId: "member-1", amount: 500 }
    ));
  });

  it("denies the Trainer access to dues closures", async () => {
    const db = testEnv.authenticatedContext(TRAINER_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/duesClosures/items/closure-1"))
    );
    await assertFails(setDoc(
      doc(db, "gymData/duesClosures/items/closure-2"),
      {
        memberId: "member-1",
        amount: 500,
        reason: "Test",
        approvedByUid: TRAINER_UID,
      }
    ));
  });

  it("allows the Trainer to read but not write dues summaries", async () => {
    const db = testEnv.authenticatedContext(TRAINER_UID).firestore();
    const ref = doc(db, "gymData/duesSummaries/items/member-1");

    await assertSucceeds(getDoc(ref));
    await assertFails(setDoc(ref, {
      memberId: "member-1",
      pendingAmount: 0,
    }));
    await assertFails(deleteDoc(ref));
  });

  it("denies the Trainer reading expenses", async () => {
    const db = testEnv.authenticatedContext(TRAINER_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/expenses/items/expense-1"))
    );
    await assertFails(
      getDocs(collection(db, "gymData/expenses/items"))
    );
  });

  it("denies the Trainer creating a member with payment fields", async () => {
    const db = testEnv.authenticatedContext(TRAINER_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/members/items/member-malicious"),
      {
        id: "member-malicious",
        name: "Test Member",
        phone: "9876543210",
        planId: "monthly",
        planName: "Monthly",
        start: "2026-10-14",
        expiry: "2026-11-14",
        fee: 1500,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        paymentHistory: [{ amount: 1500 }]
      }
    ));
  });

  it("allows the Owner to write a valid dues summary", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertSucceeds(setDoc(
      doc(db, "gymData/duesSummaries/items/member-2"),
      {
        memberId: "member-2",
        pendingAmount: 1500,
        expiry: "2026-11-14",
        updatedAt: new Date().toISOString()
      }
    ));
  });

  it("allows the Owner to read payment records", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertSucceeds(
      getDoc(doc(db, "gymData/payments/items/payment-1"))
    );
  });

  it("allows the Owner to create a valid dues closure", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertSucceeds(setDoc(
      doc(db, "gymData/duesClosures/items/closure-2"),
      {
        id: "closure-2",
        memberId: "member-1",
        amount: 500,
        reason: "Approved by owner",
        approvedByUid: OWNER_UID,
      }
    ));
  });

  it("denies the Owner updating or deleting a dues closure", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();
    const ref = doc(db, "gymData/duesClosures/items/closure-1");

    await assertFails(updateDoc(ref, { reason: "Changed" }));
    await assertFails(deleteDoc(ref));
  });

  it("denies an unauthenticated user reading members", async () => {
    const db = testEnv.unauthenticatedContext().firestore();

    await assertFails(
      getDoc(doc(db, "gymData/members/items/member-1"))
    );
  });
});
