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

const PROJECT_ID = "demo-benz-gym-test";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const STAFF_UID = "demo-staff-001";

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host: "127.0.0.1",
      port: 8180,
    },
  });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();

  await testEnv.withSecurityRulesDisabled(async context => {
    await setDoc(
      doc(context.firestore(), `gymData/staffAccess/items/${STAFF_UID}`),
      {
        name: "Demo Staff",
        active: true,
        staffType: "full-time"
      }
    );
  });
});

describe("BENZ GYM permanent member security", () => {
  it("allows Owner to create a permanent member", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertSucceeds(setDoc(
      doc(db, "gymData/permanentMembers/items/BENZ569"),
      {
        permanentMemberId: "BENZ569",
        name: "Test Member",
        phone: "0000000016",
      }
    ));
  });

  it("allows Staff to read permanent member profiles", async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(
        doc(context.firestore(), "gymData/permanentMembers/items/BENZ569"),
        { permanentMemberId: "BENZ569", name: "Test Member" }
      );
    });

    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertSucceeds(
      getDoc(doc(db, "gymData/permanentMembers/items/BENZ569"))
    );
  });

  it("denies Staff from creating permanent members directly", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/permanentMembers/items/BENZ570"),
      { permanentMemberId: "BENZ570", name: "Staff Test" }
    ));
  });

  it("denies Staff from changing permanent members", async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(
        doc(context.firestore(), "gymData/permanentMembers/items/BENZ569"),
        { permanentMemberId: "BENZ569", name: "Test Member" }
      );
    });

    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(updateDoc(
      doc(db, "gymData/permanentMembers/items/BENZ569"),
      { name: "Changed by Staff" }
    ));
  });

  it("denies Staff from deleting permanent members", async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(
        doc(context.firestore(), "gymData/permanentMembers/items/BENZ569"),
        { permanentMemberId: "BENZ569", name: "Test Member" }
      );
    });

    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(deleteDoc(
      doc(db, "gymData/permanentMembers/items/BENZ569")
    ));
  });

  it("denies Staff from reading membership history", async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(
        doc(context.firestore(), "gymData/membershipHistory/items/history-1"),
        { permanentMemberId: "BENZ569" }
      );
    });

    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/membershipHistory/items/history-1"))
    );
  });

  it("denies Staff from changing the Member ID counter", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/memberIdCounter/items/main"),
      { nextSequence: 569 }
    ));
  });

  it("denies Staff from reading the phone index", async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(
        doc(context.firestore(), "gymData/phoneIndex/items/test-phone"),
        { permanentMemberId: "BENZ569" }
      );
    });

    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/phoneIndex/items/test-phone"))
    );
  });
});
