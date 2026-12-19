const fs = require("fs");
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");
const {
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
} = require("firebase/firestore");

const PROJECT_ID = "benz-gym-owner-app-d9757";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const OTHER_UID = "test-other-user";

let testEnv;

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync("firestore.rules", "utf8"),
    },
  });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

describe("BENZ GYM Firestore rules", () => {
  it("allows owner to create a valid dues closure", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID, {
      email: "owner@example.com",
    }).firestore();

    await assertSucceeds(setDoc(
      doc(db, "gymData/duesClosures/items/closure-1"),
      {
        id: "closure-1",
        memberId: "member-1",
        amount: 1200,
        reason: "Member stopped attending",
        approvedByUid: OWNER_UID,
      }
    ));
  });

  it("denies a closure with a mismatched approver UID", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/duesClosures/items/closure-2"),
      {
        memberId: "member-1",
        amount: 1200,
        reason: "Test reason",
        approvedByUid: OTHER_UID,
      }
    ));
  });

  it("denies updating a closure", async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(
        doc(context.firestore(), "gymData/duesClosures/items/closure-3"),
        {
          memberId: "member-1",
          amount: 1200,
          reason: "Original reason",
          approvedByUid: OWNER_UID,
        }
      );
    });

    const db = testEnv.authenticatedContext(OWNER_UID).firestore();
    await assertFails(updateDoc(
      doc(db, "gymData/duesClosures/items/closure-3"),
      { reason: "Changed reason" }
    ));
  });

  it("denies deleting a closure", async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(
        doc(context.firestore(), "gymData/duesClosures/items/closure-4"),
        {
          memberId: "member-1",
          amount: 1200,
          reason: "Original reason",
          approvedByUid: OWNER_UID,
        }
      );
    });

    const db = testEnv.authenticatedContext(OWNER_UID).firestore();
    await assertFails(deleteDoc(
      doc(db, "gymData/duesClosures/items/closure-4")
    ));
  });

  it("denies another user access to dues closures", async () => {
    const db = testEnv.authenticatedContext(OTHER_UID).firestore();
    await assertFails(getDoc(
      doc(db, "gymData/duesClosures/items/closure-1")
    ));
  });
});
