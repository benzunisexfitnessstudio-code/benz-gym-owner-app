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
const STAFF_UID = "test-active-staff";
const INACTIVE_UID = "test-inactive-staff";
const UNKNOWN_UID = "test-unknown-user";

let env;

async function seed() {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();

    await setDoc(doc(db, `gymData/staffAccess/items/${STAFF_UID}`), {
      uid: STAFF_UID, name: "Active Staff", email: "active@example.com",
      active: true
    });

    await setDoc(doc(db, `gymData/staffAccess/items/${INACTIVE_UID}`), {
      uid: INACTIVE_UID, name: "Inactive Staff", email: "inactive@example.com",
      active: false
    });

    await setDoc(doc(db, "gymData/members/items/existing-member"), {
      id: "existing-member", name: "Existing Member", fee: 2000
    });

    await setDoc(doc(db, "gymData/plans/items/plan-1"), {
      id: "plan-1", name: "Monthly"
    });

    await setDoc(doc(db, "gymData/payments/items/payment-1"), {
      id: "payment-1", amount: 1000
    });

    await setDoc(doc(db, "gymData/expenses/items/expense-1"), {
      id: "expense-1", amount: 500
    });
  });
}

function dbFor(uid) {
  return env.authenticatedContext(uid).firestore();
}

function validNewMember() {
  return {
    id: "new-member",
    name: "New Member",
    phone: "9876543210",
    email: "",
    planId: "plan-1",
    planName: "Monthly",
    start: "2026-11-08",
    expiry: "2026-12-08",
    fee: 2000,
    notes: "",
    createdAt: "2026-11-08",
    updatedAt: "2026-11-08",
    paidTotal: 0,
    waivedTotal: 0,
    pendingDue: 2000
  };
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync("firestore.rules.staff-management-final", "utf8")
    }
  });
});

beforeEach(async () => {
  await env.clearFirestore();
  await seed();
});

after(async () => {
  if (env) await env.cleanup();
});

describe("BENZ GYM Staff Management candidate rules", () => {
  it("allows Owner to manage Staff register", async () => {
    const db = dbFor(OWNER_UID);
    const ref = doc(db, "gymData/staffAccess/items/new-staff");
    await assertSucceeds(setDoc(ref, {
      uid: "new-staff", name: "New Staff", email: "new@example.com",
      active: true
    }));
    await assertSucceeds(updateDoc(ref, { active: false }));
    await assertSucceeds(deleteDoc(ref));
  });

  it("allows Staff to read only their own register record", async () => {
    const db = dbFor(STAFF_UID);
    await assertSucceeds(getDoc(doc(db, `gymData/staffAccess/items/${STAFF_UID}`)));
    await assertFails(getDoc(doc(db, `gymData/staffAccess/items/${INACTIVE_UID}`)));
  });

  it("denies Staff from changing Staff register records", async () => {
    const db = dbFor(STAFF_UID);
    await assertFails(updateDoc(
      doc(db, `gymData/staffAccess/items/${STAFF_UID}`), { active: false }
    ));
  });

  it("allows active Staff to read members and plans", async () => {
    const db = dbFor(STAFF_UID);
    await assertSucceeds(getDoc(doc(db, "gymData/members/items/existing-member")));
    await assertSucceeds(getDocs(collection(db, "gymData/plans/items")));
  });

  it("allows active Staff to create a valid new member", async () => {
    const db = dbFor(STAFF_UID);
    await assertSucceeds(setDoc(
      doc(db, "gymData/members/items/new-member"), validNewMember()
    ));
  });

  it("denies Staff from editing or deleting existing members", async () => {
    const db = dbFor(STAFF_UID);
    const ref = doc(db, "gymData/members/items/existing-member");
    await assertFails(updateDoc(ref, { name: "Changed" }));
    await assertFails(deleteDoc(ref));
  });

  it("denies Staff access to payments and expenses", async () => {
    const db = dbFor(STAFF_UID);
    await assertFails(getDoc(doc(db, "gymData/payments/items/payment-1")));
    await assertFails(getDoc(doc(db, "gymData/expenses/items/expense-1")));
    await assertFails(setDoc(doc(db, "gymData/payments/items/new-payment"), {
      amount: 100
    }));
  });

  it("denies inactive Staff access to members and plans", async () => {
    const db = dbFor(INACTIVE_UID);
    await assertFails(getDoc(doc(db, "gymData/members/items/existing-member")));
    await assertFails(getDocs(collection(db, "gymData/plans/items")));
  });

  it("denies inactive Staff from creating members", async () => {
    const db = dbFor(INACTIVE_UID);
    await assertFails(setDoc(
      doc(db, "gymData/members/items/new-member"), validNewMember()
    ));
  });

  it("denies unknown users access to gym data", async () => {
    const db = dbFor(UNKNOWN_UID);
    await assertFails(getDoc(doc(db, "gymData/members/items/existing-member")));
    await assertFails(getDoc(doc(db, "gymData/staffAccess/items/unknown")));
  });


  it("allows Vishal when his Staff register entry is active", async () => {
    const uid = "OR5bsPvrmxeB3BorWDluoMkWzea2";
    await env.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), `gymData/staffAccess/items/${uid}`), {
        uid, name: "Vishal", email: "vishalivivvitha@gmail.com", active: true
      });
    });
    const db = dbFor(uid);
    await assertSucceeds(getDoc(doc(db, "gymData/members/items/existing-member")));
  });

  it("blocks Vishal when his Staff register entry is inactive", async () => {
    const uid = "OR5bsPvrmxeB3BorWDluoMkWzea2";
    await env.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), `gymData/staffAccess/items/${uid}`), {
        uid, name: "Vishal", email: "vishalivivvitha@gmail.com", active: false
      });
    });
    const db = dbFor(uid);
    await assertFails(getDoc(doc(db, "gymData/members/items/existing-member")));
  });

  it("preserves Owner access to payments and expenses", async () => {
    const db = dbFor(OWNER_UID);
    await assertSucceeds(getDoc(doc(db, "gymData/payments/items/payment-1")));
    await assertSucceeds(getDoc(doc(db, "gymData/expenses/items/expense-1")));
  });
});
