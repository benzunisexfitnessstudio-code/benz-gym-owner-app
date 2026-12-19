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
  getDocs,
  collection,
  query,
  where,
} = require("firebase/firestore");

const PROJECT_ID = "demo-benz-gym-pt-test";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const STAFF_A = "pt-test-staff-a";
const STAFF_B = "pt-test-staff-b";

const RULES_PATH = path.resolve(
  __dirname,
  "../benz-gym-pt-module-test-2026-11-17/firestore.rules"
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

    await setDoc(doc(db, `gymData/staffAccess/items/${STAFF_A}`), {
      active: true,
      staffType: "part-time",
      name: "PT Trainer A",
    });

    await setDoc(doc(db, `gymData/staffAccess/items/${STAFF_B}`), {
      active: true,
      staffType: "full-time",
      name: "PT Trainer B",
    });

    await setDoc(doc(db, "gymData/ptMembers/items/enrolment-a"), {
      memberId: "member-a",
      trainerUid: STAFF_A,
      memberName: "Member A",
    });

    await setDoc(doc(db, "gymData/ptMembers/items/enrolment-b"), {
      memberId: "member-b",
      trainerUid: STAFF_B,
      memberName: "Member B",
    });

    await setDoc(doc(db, "gymData/ptAttendance/items/attendance-a"), {
      memberId: "member-a",
      trainerUid: STAFF_A,
      status: "completed",
    });

    await setDoc(doc(db, "gymData/ptAttendance/items/attendance-b"), {
      memberId: "member-b",
      trainerUid: STAFF_B,
      status: "completed",
    });

    await setDoc(doc(db, "gymData/ptAttendanceCorrections/items/correction-a"), {
      attendanceId: "attendance-a",
      previousStatus: "missed",
      correctedStatus: "completed",
      reason: "Owner correction test",
    });

    await setDoc(doc(db, "gymData/ptPlans/items/pt_1m_24"), {
      name: "Personal Training - 1 Month - 24 Sessions",
      totalSessions: 24,
    });
  });
});

describe("BENZ GYM PT Firestore security", () => {
  it("allows Owner to read all PT enrolments and attendance", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertSucceeds(
      getDocs(collection(db, "gymData/ptMembers/items"))
    );

    await assertSucceeds(
      getDocs(collection(db, "gymData/ptAttendance/items"))
    );
  });

  it("allows Staff to read only records assigned to them", async () => {
    const db = testEnv.authenticatedContext(STAFF_A).firestore();

    await assertSucceeds(
      getDoc(doc(db, "gymData/ptMembers/items/enrolment-a"))
    );

    await assertSucceeds(
      getDocs(query(
        collection(db, "gymData/ptMembers/items"),
        where("trainerUid", "==", STAFF_A)
      ))
    );

    await assertSucceeds(
      getDocs(query(
        collection(db, "gymData/ptAttendance/items"),
        where("trainerUid", "==", STAFF_A)
      ))
    );
  });

  it("denies Staff access to another trainer's PT records", async () => {
    const db = testEnv.authenticatedContext(STAFF_A).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/ptMembers/items/enrolment-b"))
    );

    await assertFails(
      getDoc(doc(db, "gymData/ptAttendance/items/attendance-b"))
    );

    await assertFails(
      getDocs(collection(db, "gymData/ptMembers/items"))
    );
  });

  it("denies direct PT enrolment and attendance writes", async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER_UID).firestore();
    const staffDb = testEnv.authenticatedContext(STAFF_A).firestore();

    await assertFails(setDoc(
      doc(ownerDb, "gymData/ptMembers/items/owner-write"),
      { trainerUid: STAFF_A }
    ));

    await assertFails(setDoc(
      doc(staffDb, "gymData/ptAttendance/items/staff-write"),
      { trainerUid: STAFF_A }
    ));
  });

  it("allows active Staff to read PT plans but not manage them", async () => {
    const db = testEnv.authenticatedContext(STAFF_A).firestore();

    await assertSucceeds(
      getDoc(doc(db, "gymData/ptPlans/items/pt_1m_24"))
    );

    await assertFails(setDoc(
      doc(db, "gymData/ptPlans/items/staff-plan"),
      { name: "Unauthorized plan" }
    ));
  });

  it("denies unauthenticated PT access", async () => {
    const db = testEnv.unauthenticatedContext().firestore();

    await assertFails(
      getDoc(doc(db, "gymData/ptMembers/items/enrolment-a"))
    );

    await assertFails(
      getDocs(collection(db, "gymData/ptPlans/items"))
    );
  });

  it("allows Owner to read PT correction audit history", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();
    await assertSucceeds(
      getDoc(doc(db, "gymData/ptAttendanceCorrections/items/correction-a"))
    );
  });

  it("denies Staff access to PT correction audit history", async () => {
    const db = testEnv.authenticatedContext(STAFF_A).firestore();
    await assertFails(
      getDoc(doc(db, "gymData/ptAttendanceCorrections/items/correction-a"))
    );
  });

  it("denies direct writes to PT correction audit history", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();
    await assertFails(setDoc(
      doc(db, "gymData/ptAttendanceCorrections/items/forged-audit"),
      { reason: "Direct write attempt" }
    ));
  });

});
