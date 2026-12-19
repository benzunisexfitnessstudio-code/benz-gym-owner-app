const fs = require("fs");
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");

const {
  doc, setDoc, updateDoc, getDoc, serverTimestamp
} = require("firebase/firestore");

const PROJECT_ID = "benz-gym-owner-app-d9757";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const STAFF_UID = "test-active-staff";
const OTHER_UID = "test-other-staff";
const INACTIVE_UID = "test-inactive-staff";
const UNKNOWN_UID = "test-unknown-user";

let env;

const workDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date());
const attendanceId = `${STAFF_UID}_${workDate}_evening`;

function dbFor(uid) {
  const auth = uid === OWNER_UID
    ? { email: "benzunisexfitnessstudio@gmail.com" }
    : {};
  return env.authenticatedContext(uid, auth).firestore();
}

async function seed() {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();

    await setDoc(doc(db, `gymData/staffAccess/items/${STAFF_UID}`), {
      uid: STAFF_UID,
      name: "Active Staff",
      email: "active@example.com",
      active: true,
      shiftType: "split"
    });

    await setDoc(doc(db, `gymData/staffAccess/items/${OTHER_UID}`), {
      uid: OTHER_UID,
      name: "Other Staff",
      email: "other@example.com",
      active: true,
      shiftType: "split"
    });

    await setDoc(doc(db, `gymData/staffAccess/items/${INACTIVE_UID}`), {
      uid: INACTIVE_UID,
      name: "Inactive Staff",
      email: "inactive@example.com",
      active: false,
      shiftType: "split"
    });
  });
}

function newPunch(uid = STAFF_UID, name = "Active Staff", segment = "evening") {
  return {
    staffUid: uid,
    staffName: name,
    staffEmail: uid === STAFF_UID ? "active@example.com" : "other@example.com",
    workDate,
    shiftType: "split",
    segment,
    punchInAt: serverTimestamp(),
    punchOutAt: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync("firestore.rules.attendance-working", "utf8")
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

describe("BENZ GYM attendance security rules", () => {

  it("allows active Staff to punch in for their assigned shift", async () => {
    const db = dbFor(STAFF_UID);
    await assertSucceeds(
      setDoc(doc(db, `gymData/attendance/items/${attendanceId}`), newPunch())
    );
  });

  it("prevents Staff from creating attendance for another employee", async () => {
    const db = dbFor(STAFF_UID);
    const otherId = `${OTHER_UID}_${workDate}_morning`;

    await assertFails(
      setDoc(
        doc(db, `gymData/attendance/items/${otherId}`),
        newPunch(OTHER_UID, "Other Staff")
      )
    );
  });

  it("allows Staff to punch in outside normal shift hours for overtime or shift coverage", async () => {
    const db = dbFor(STAFF_UID);
    const morningId = `${STAFF_UID}_${workDate}_morning`;

    await assertSucceeds(
      setDoc(
        doc(db, `gymData/attendance/items/${morningId}`),
        newPunch(STAFF_UID, "Active Staff", "morning")
      )
    );
  });

  it("prevents duplicate punch-in records for the same session", async () => {
    const db = dbFor(STAFF_UID);
    const ref = doc(db, `gymData/attendance/items/${attendanceId}`);

    await assertSucceeds(setDoc(ref, newPunch()));
    await assertFails(setDoc(ref, newPunch()));
  });

  it("allows Staff to punch out their own open session once", async () => {
    const db = dbFor(STAFF_UID);
    const ref = doc(db, `gymData/attendance/items/${attendanceId}`);

    await assertSucceeds(setDoc(ref, newPunch()));
    await assertSucceeds(updateDoc(ref, {
      punchOutAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));

    await assertFails(updateDoc(ref, {
      punchOutAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
  });

  it("prevents Staff from editing another employee's attendance", async () => {
    const ownerDb = dbFor(OWNER_UID);
    const staffDb = dbFor(STAFF_UID);
    const otherId = `${OTHER_UID}_${workDate}_morning`;
    const ownerRef = doc(ownerDb, `gymData/attendance/items/${otherId}`);
    const staffRef = doc(staffDb, `gymData/attendance/items/${otherId}`);

    await assertSucceeds(setDoc(ownerRef, {
      ...newPunch(OTHER_UID, "Other Staff"),
      punchInAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date()
    }));

    await assertFails(updateDoc(staffRef, {
      punchOutAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));

    await assertFails(getDoc(staffRef));
  });

  it("prevents inactive Staff from creating attendance", async () => {
    const db = dbFor(INACTIVE_UID);
    const id = `${INACTIVE_UID}_${workDate}_morning`;

    await assertFails(
      setDoc(
        doc(db, `gymData/attendance/items/${id}`),
        newPunch(INACTIVE_UID, "Inactive Staff")
      )
    );
  });

  it("prevents Staff without an assigned shift from punching in", async () => {
    await env.withSecurityRulesDisabled(async context => {
      await updateDoc(
        doc(context.firestore(), `gymData/staffAccess/items/${STAFF_UID}`),
        { shiftType: null }
      );
    });

    const db = dbFor(STAFF_UID);

    await assertFails(
      setDoc(
        doc(db, `gymData/attendance/items/${attendanceId}`),
        newPunch()
      )
    );
  });

  it("allows Owner to correct attendance with a valid audit entry", async () => {
    const ownerDb = dbFor(OWNER_UID);
    const ref = doc(ownerDb, `gymData/attendance/items/${attendanceId}`);
    const previousIn = new Date(`${workDate}T05:10:00+05:30`);
    const correctedIn = new Date(`${workDate}T05:05:00+05:30`);
    const correctedOut = new Date(`${workDate}T09:00:00+05:30`);

    await assertSucceeds(setDoc(ref, {
      ...newPunch(),
      punchInAt: previousIn,
      punchOutAt: null,
      createdAt: previousIn,
      updatedAt: previousIn
    }));

    await assertSucceeds(getDoc(ref));

    await assertSucceeds(updateDoc(ref, {
      punchInAt: correctedIn,
      punchOutAt: correctedOut,
      updatedAt: serverTimestamp(),
      correctionHistory: [{
        correctedByUid: OWNER_UID,
        correctedByEmail: "benzunisexfitnessstudio@gmail.com",
        correctedAt: new Date(`${workDate}T10:00:00+05:30`),
        reason: "Corrected after checking the register",
        previousPunchInAt: previousIn,
        previousPunchOutAt: null,
        newPunchInAt: correctedIn,
        newPunchOutAt: correctedOut
      }]
    }));
  });

  it("rejects Owner attendance corrections without an audit entry", async () => {
    const ownerDb = dbFor(OWNER_UID);
    const ref = doc(ownerDb, `gymData/attendance/items/${attendanceId}`);
    const previousIn = new Date(`${workDate}T05:10:00+05:30`);

    await assertSucceeds(setDoc(ref, {
      ...newPunch(),
      punchInAt: previousIn,
      punchOutAt: null,
      createdAt: previousIn,
      updatedAt: previousIn
    }));

    await assertFails(updateDoc(ref, {
      punchInAt: new Date(`${workDate}T05:00:00+05:30`),
      updatedAt: serverTimestamp()
    }));
  });

  it("prevents Staff from changing attendance correction history", async () => {
    const ownerDb = dbFor(OWNER_UID);
    const staffDb = dbFor(STAFF_UID);
    const ownerRef = doc(ownerDb, `gymData/attendance/items/${attendanceId}`);
    const staffRef = doc(staffDb, `gymData/attendance/items/${attendanceId}`);

    await assertSucceeds(setDoc(ownerRef, {
      ...newPunch(),
      punchInAt: new Date(`${workDate}T05:10:00+05:30`),
      punchOutAt: null,
      createdAt: new Date(`${workDate}T05:10:00+05:30`),
      updatedAt: new Date(`${workDate}T05:10:00+05:30`)
    }));

    await assertFails(updateDoc(staffRef, {
      punchOutAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      correctionHistory: [{
        correctedByUid: STAFF_UID,
        correctedByEmail: "active@example.com",
        correctedAt: new Date(),
        reason: "Attempted staff correction"
      }]
    }));
  });

  it("prevents unknown users from creating attendance", async () => {
    const db = dbFor(UNKNOWN_UID);

    await assertFails(
      setDoc(
        doc(db, `gymData/attendance/items/${attendanceId}`),
        newPunch()
      )
    );
  });

});
