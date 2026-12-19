const fs = require("fs");
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");

const {
  doc, setDoc, updateDoc, deleteDoc, getDoc, getDocs, collection
} = require("firebase/firestore");

const PROJECT_ID = "benz-gym-owner-app-d9757";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const MANAGER_UID = "test-manager";
const OTHER_MANAGER_UID = "test-other-manager";
const STAFF_UID = "test-staff";
const UNKNOWN_UID = "test-unknown";

let env;

function dbFor(uid) {
  return env.authenticatedContext(uid).firestore();
}

async function seed() {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();

    await setDoc(doc(db, `gymData/staffAccess/items/${MANAGER_UID}`), {
      uid: MANAGER_UID, name: "Test Manager",
      role: "manager", active: true, staffType: "full-time"
    });

    await setDoc(doc(db, `gymData/staffAccess/items/${OTHER_MANAGER_UID}`), {
      uid: OTHER_MANAGER_UID, name: "Other Manager",
      role: "manager", active: true
    });

    await setDoc(doc(db, `gymData/staffAccess/items/${STAFF_UID}`), {
      uid: STAFF_UID, name: "Test Staff",
      role: "staff", active: true, staffType: "full-time"
    });

    await setDoc(doc(db, "gymData/members/items/member-1"), {
      id: "member-1", name: "Member One",
      permanentMemberId: "BENZ0001"
    });

    await setDoc(doc(db, "gymData/plans/items/plan-1"), {
      id: "plan-1", name: "Monthly", price: 2000
    });

    await setDoc(doc(db, "gymData/payments/items/payment-1"), {
      id: "payment-1", amount: 1000
    });

    await setDoc(doc(db, "gymData/expenses/items/expense-1"), {
      id: "expense-1", amount: 500
    });

    await setDoc(doc(db, "gymData/attendance/items/session-1"), {
      staffUid: STAFF_UID,
      workDate: "2026-11-27",
      punchInAt: new Date("2026-11-27T09:00:00Z"),
      punchOutAt: null,
      createdAt: new Date("2026-11-27T09:00:00Z"),
      updatedAt: new Date("2026-11-27T09:00:00Z")
    });

    await setDoc(doc(db, "gymData/assessments/items/member-1"), {
      memberId: "member-1", score: 10
    });

    await setDoc(doc(db, "gymData/permanentMembers/items/BENZ0001"), {
      memberId: "member-1"
    });

    await setDoc(doc(db, "gymData/memberPhoneIndex/items/phone-hash"), {
      memberId: "member-1"
    });

    await setDoc(doc(db, "gymData/memberIdCounter/items/main"), {
      nextId: 2
    });
  });
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(
        require("path").resolve(
          __dirname,
          "../benz-gym-production-implementation-2026-11-16/firestore.rules"
        ),
        "utf8"
      ),
    },
  });
});

beforeEach(async () => {
  await env.clearFirestore();
  await seed();
});

after(async () => {
  if (env) await env.cleanup();
});

describe("BENZ GYM Manager permissions", () => {
  it("allows Manager to read and update members without changing permanent ID", async () => {
    const db = dbFor(MANAGER_UID);
    const ref = doc(db, "gymData/members/items/member-1");

    await assertSucceeds(getDoc(ref));
    await assertSucceeds(updateDoc(ref, { name: "Updated Member" }));
  });

  it("denies Manager from changing a permanent BENZ ID", async () => {
    const db = dbFor(MANAGER_UID);
    await assertFails(updateDoc(
      doc(db, "gymData/members/items/member-1"),
      { permanentMemberId: "BENZ9999" }
    ));
  });

  it("denies Manager from directly creating a member document", async () => {
    const db = dbFor(MANAGER_UID);
    await assertFails(setDoc(
      doc(db, "gymData/members/items/member-new"),
      { id: "member-new", name: "New Member" }
    ));
  });

  it("allows Manager to manage plans, payments and expenses", async () => {
    const db = dbFor(MANAGER_UID);

    await assertSucceeds(setDoc(
      doc(db, "gymData/plans/items/plan-new"),
      { name: "New Plan", price: 3000 }
    ));
    await assertSucceeds(updateDoc(
      doc(db, "gymData/plans/items/plan-1"),
      { price: 2500 }
    ));
    await assertSucceeds(deleteDoc(
      doc(db, "gymData/plans/items/plan-new")
    ));

    await assertSucceeds(setDoc(
      doc(db, "gymData/payments/items/payment-new"),
      { amount: 1500 }
    ));
    await assertSucceeds(updateDoc(
      doc(db, "gymData/payments/items/payment-1"),
      { amount: 1200 }
    ));
    await assertSucceeds(deleteDoc(
      doc(db, "gymData/payments/items/payment-1")
    ));

    await assertSucceeds(setDoc(
      doc(db, "gymData/expenses/items/expense-new"),
      { amount: 700 }
    ));
    await assertSucceeds(updateDoc(
      doc(db, "gymData/expenses/items/expense-1"),
      { amount: 600 }
    ));
    await assertSucceeds(deleteDoc(
      doc(db, "gymData/expenses/items/expense-1")
    ));
  });

  it("allows Manager to create a valid dues closure", async () => {
    const db = dbFor(MANAGER_UID);
    await assertSucceeds(setDoc(
      doc(db, "gymData/duesClosures/items/manager-closure"),
      {
        memberId: "member-1",
        amount: 500,
        reason: "Approved adjustment",
        approvedByUid: MANAGER_UID
      }
    ));
  });

  it("denies Manager from creating a closure with another approver UID", async () => {
    const db = dbFor(MANAGER_UID);
    await assertFails(setDoc(
      doc(db, "gymData/duesClosures/items/invalid-closure"),
      {
        memberId: "member-1",
        amount: 500,
        reason: "Invalid approval",
        approvedByUid: OWNER_UID
      }
    ));
  });

  it("allows Manager to read and correct attendance but not punch in", async () => {
    const db = dbFor(MANAGER_UID);
    const ref = doc(db, "gymData/attendance/items/session-1");

    await assertSucceeds(getDoc(ref));
    await assertSucceeds(updateDoc(ref, {
      punchOutAt: new Date("2026-11-27T17:00:00Z"),
      updatedAt: new Date("2026-11-27T17:00:00Z")
    }));

    await assertFails(setDoc(
      doc(db, "gymData/attendance/items/manager-punch"),
      {
        staffUid: MANAGER_UID,
        workDate: "2026-11-27",
        punchInAt: new Date(),
        punchOutAt: null,
        createdAt: new Date(),
        updatedAt: new Date()
      }
    ));
  });

  it("allows Manager to create and update ordinary Staff profiles", async () => {
    const db = dbFor(MANAGER_UID);
    const ref = doc(db, "gymData/staffAccess/items/new-staff");

    await assertSucceeds(setDoc(ref, {
      uid: "new-staff", name: "New Staff",
      role: "staff", active: true
    }));

    await assertSucceeds(updateDoc(ref, { active: false }));
  });

  it("denies Manager from changing own profile or promoting self", async () => {
    const db = dbFor(MANAGER_UID);
    const ref = doc(db, `gymData/staffAccess/items/${MANAGER_UID}`);

    await assertFails(updateDoc(ref, { name: "Changed Name" }));
    await assertFails(updateDoc(ref, { role: "owner" }));
  });

  it("denies Manager from modifying another Manager or Owner profile", async () => {
    const db = dbFor(MANAGER_UID);

    await assertFails(updateDoc(
      doc(db, `gymData/staffAccess/items/${OTHER_MANAGER_UID}`),
      { active: false }
    ));

    await assertFails(setDoc(
      doc(db, `gymData/staffAccess/items/${OWNER_UID}`),
      { uid: OWNER_UID, role: "staff", active: false }
    ));
  });

  it("denies Manager from deleting Staff profiles", async () => {
    const db = dbFor(MANAGER_UID);
    await assertFails(deleteDoc(
      doc(db, `gymData/staffAccess/items/${STAFF_UID}`)
    ));
  });

  it("denies Manager from reading or writing permanent ID registries", async () => {
    const db = dbFor(MANAGER_UID);

    await assertFails(getDoc(
      doc(db, "gymData/permanentMembers/items/BENZ0001")
    ));
    await assertFails(getDoc(
      doc(db, "gymData/memberPhoneIndex/items/phone-hash")
    ));
    await assertFails(getDoc(
      doc(db, "gymData/memberIdCounter/items/main")
    ));
    await assertFails(setDoc(
      doc(db, "gymData/permanentMembers/items/fake"),
      { memberId: "fake" }
    ));
  });

  it("allows Manager to read assessments but denies direct assessment writes", async () => {
    const db = dbFor(MANAGER_UID);
    await assertSucceeds(getDoc(
      doc(db, "gymData/assessments/items/member-1")
    ));
    await assertFails(setDoc(
      doc(db, "gymData/assessments/items/fake"),
      { memberId: "fake" }
    ));
  });

  it("denies Manager direct access to server-managed monitoring data", async () => {
    const db = dbFor(MANAGER_UID);
    await assertFails(getDoc(
      doc(db, "gymMonitoring/test-device")
    ));
  });

  it("keeps Staff out of payments and expenses", async () => {
    const db = dbFor(STAFF_UID);
    await assertFails(getDoc(
      doc(db, "gymData/payments/items/payment-1")
    ));
    await assertFails(getDoc(
      doc(db, "gymData/expenses/items/expense-1")
    ));
  });

  it("keeps unknown users out of member and payment records", async () => {
    const db = dbFor(UNKNOWN_UID);
    await assertFails(getDoc(
      doc(db, "gymData/members/items/member-1")
    ));
    await assertFails(getDoc(
      doc(db, "gymData/payments/items/payment-1")
    ));
  });

  it("denies Manager permanent deletion of member records", async () => {
    const db = dbFor(MANAGER_UID);
    await assertFails(deleteDoc(
      doc(db, "gymData/members/items/member-1")
    ));
  });

  it("allows Owner to permanently delete a member record", async () => {
    const db = dbFor(OWNER_UID);
    await assertSucceeds(deleteDoc(
      doc(db, "gymData/members/items/member-1")
    ));
  });

  it("preserves Owner access to operational records", async () => {
    const db = dbFor(OWNER_UID);
    await assertSucceeds(getDoc(
      doc(db, "gymData/members/items/member-1")
    ));
    await assertSucceeds(getDoc(
      doc(db, "gymData/payments/items/payment-1")
    ));
    await assertSucceeds(getDoc(
      doc(db, "gymData/expenses/items/expense-1")
    ));
  });
});
