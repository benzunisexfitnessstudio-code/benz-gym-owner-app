const fs = require("fs");
const path = require("path");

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
  deleteDoc,
} = require("firebase/firestore");

const PROJECT_ID = "demo-benz-gym-permanent-id";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const STAFF_UID = "benz-rules-active-staff-test-20261115";
const LEGACY_STAFF_UID = "OR5bsPvrmxeB3BorWDluoMkWzea2";

const RULES_PATH = path.join(
  __dirname,
  "firestore.rules.permanent-member-working"
);

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(RULES_PATH, "utf8"),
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

    await setDoc(doc(db, "gymData/staffAccess/items/" + STAFF_UID), {
      uid: STAFF_UID,
      active: true,
      staffType: "part-time",
      name: "Active Test Staff",
    });

    await setDoc(doc(db, "gymData/members/items/member-1"), {
      id: "member-1",
      name: "Test Member",
      phone: "9000000001",
      planId: "monthly",
      planName: "Monthly",
      start: "2026-11-01",
      expiry: "2026-12-01",
      fee: 1200,
      paidTotal: 0,
      waivedTotal: 0,
      pendingDue: 1200,
    });

    await setDoc(doc(db, "gymData/plans/items/monthly"), {
      id: "monthly",
      name: "Monthly",
      months: 1,
      price: 1200,
    });

    await setDoc(doc(db, "gymData/payments/items/payment-1"), {
      id: "payment-1",
      memberId: "member-1",
      amount: 500,
    });

    await setDoc(doc(db, "gymData/expenses/items/expense-1"), {
      id: "expense-1",
      amount: 100,
    });

    await setDoc(doc(db, "gymData/duesClosures/items/closure-1"), {
      id: "closure-1",
      memberId: "member-1",
      amount: 100,
      reason: "Test",
      approvedByUid: OWNER_UID,
    });
  });
});

describe("BENZ GYM permanent ID - existing permission baseline", () => {
  it("allows Owner to read member and financial records", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertSucceeds(getDoc(doc(db, "gymData/members/items/member-1")));
    await assertSucceeds(getDoc(doc(db, "gymData/payments/items/payment-1")));
    await assertSucceeds(getDoc(doc(db, "gymData/expenses/items/expense-1")));
    await assertSucceeds(getDoc(doc(db, "gymData/duesClosures/items/closure-1")));
  });

  it("allows Staff to read members and plans", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertSucceeds(getDoc(doc(db, "gymData/members/items/member-1")));
    await assertSucceeds(getDoc(doc(db, "gymData/plans/items/monthly")));
  });

  it("denies legacy Staff UID without active staffAccess", async () => {
    const db = testEnv.authenticatedContext(LEGACY_STAFF_UID).firestore();
    await assertFails(getDoc(doc(db, "gymData/members/items/member-1")));
  });

  it("denies Staff access to financial records", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(getDoc(doc(db, "gymData/payments/items/payment-1")));
    await assertFails(getDoc(doc(db, "gymData/expenses/items/expense-1")));
    await assertFails(getDoc(doc(db, "gymData/duesClosures/items/closure-1")));
  });

  it("denies Staff from directly creating a membership", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/members/items/member-2"),
      {
        id: "member-2",
        createdByUid: STAFF_UID,
        createdByName: "Test Staff",
        createdByRole: "staff",
        name: "New Member",
        phone: "9000000002",
        planId: "monthly",
        planName: "Monthly",
        start: "2026-11-15",
        expiry: "2026-12-15",
        fee: 1200,
        paidTotal: 0,
        waivedTotal: 0,
        pendingDue: 1200,
      }
    ));
  });

  it("denies Staff from editing or deleting an existing membership", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();
    const ref = doc(db, "gymData/members/items/member-1");

    await assertFails(updateDoc(ref, { name: "Changed Name" }));
    await assertFails(deleteDoc(ref));
  });

  it("denies unauthenticated member access", async () => {
    const db = testEnv.unauthenticatedContext().firestore();

    await assertFails(getDoc(doc(db, "gymData/members/items/member-1")));
  });
});

describe("BENZ GYM permanent ID - new collection privacy baseline", () => {
  it("denies Staff access to full permanent profiles", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/permanentMembers/items/BENZ569"))
    );
  });

  it("denies Staff access to the phone index until exact lookup rules are added", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/memberPhoneIndex/items/test-phone-key"))
    );
  });

  it("denies Staff access to the permanent ID counter until allocation rules are added", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/memberIdCounter/items/current"))
    );
  });

  it("allows Owner to read permanent profiles", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertSucceeds(
      getDoc(doc(db, "gymData/permanentMembers/items/BENZ569"))
    );
  });
});
