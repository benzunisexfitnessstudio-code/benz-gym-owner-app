const fs = require("fs");
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require("@firebase/rules-unit-testing");

const {
  doc, setDoc, updateDoc, getDoc, serverTimestamp, writeBatch
} = require("firebase/firestore");

const PROJECT_ID = "benz-gym-owner-app-d9757";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const STAFF_UID = "test-full-time";
const OTHER_UID = "test-other-full-time";
const PART_TIME_UID = "test-part-time";
const INACTIVE_UID = "test-inactive";
const UNKNOWN_UID = "test-unknown";

let env;

const workDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date());

function dbFor(uid) {
  const auth = uid === OWNER_UID
    ? { email: "benzunisexfitnessstudio@gmail.com" }
    : {};
  return env.authenticatedContext(uid, auth).firestore();
}

function sessionId(uid = STAFF_UID) {
  return `${uid}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function newSession(uid = STAFF_UID, name = "Full-time Staff") {
  return {
    staffUid: uid,
    staffName: name,
    staffEmail: uid === STAFF_UID ? "fulltime@example.com" : "other@example.com",
    workDate,
    punchInAt: serverTimestamp(),
    punchOutAt: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

async function seed() {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();

    const profiles = [
      [STAFF_UID, "Full-time Staff", "fulltime@example.com", true, "full-time"],
      [OTHER_UID, "Other Staff", "other@example.com", true, "full-time"],
      [PART_TIME_UID, "Part-time Staff", "parttime@example.com", true, "part-time"],
      [INACTIVE_UID, "Inactive Staff", "inactive@example.com", false, "full-time"]
    ];

    for (const [uid, name, email, active, staffType] of profiles) {
      await setDoc(doc(db, `gymData/staffAccess/items/${uid}`), {
        uid, name, email, active, staffType
      });
    }
  });
}

async function punchIn(db, uid = STAFF_UID, name = "Full-time Staff") {
  const id = sessionId(uid);
  const batch = writeBatch(db);

  batch.set(doc(db, `gymData/attendance/items/${id}`), newSession(uid, name));
  batch.set(doc(db, `gymData/attendanceState/items/${uid}`), {
    staffUid: uid,
    openSessionId: id,
    updatedAt: serverTimestamp()
  });

  await batch.commit();
  return id;
}

async function punchOut(db, uid, id) {
  const batch = writeBatch(db);

  batch.update(doc(db, `gymData/attendance/items/${id}`), {
    punchOutAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  batch.update(doc(db, `gymData/attendanceState/items/${uid}`), {
    staffUid: uid,
    openSessionId: null,
    updatedAt: serverTimestamp()
  });

  await batch.commit();
}

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync("firestore.rules.attendance-multisession", "utf8")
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

describe("BENZ GYM multi-session attendance security", () => {

  it("allows active Full-time Staff to punch in atomically", async () => {
    const db = dbFor(STAFF_UID);
    const id = await punchIn(db);

    await assertSucceeds(getDoc(doc(db, `gymData/attendance/items/${id}`)));
    await assertSucceeds(
      getDoc(doc(db, `gymData/attendanceState/items/${STAFF_UID}`))
    );
  });

  it("allows Full-time Staff to punch out their own open session atomically", async () => {
    const db = dbFor(STAFF_UID);
    const id = await punchIn(db);

    await assertSucceeds(punchOut(db, STAFF_UID, id));

    const state = await getDoc(
      doc(db, `gymData/attendanceState/items/${STAFF_UID}`)
    );
    if (state.data().openSessionId !== null) {
      throw new Error("Attendance state should be closed after Punch Out.");
    }
  });

  it("allows multiple completed sessions on the same day", async () => {
    const db = dbFor(STAFF_UID);

    const first = await punchIn(db);
    await assertSucceeds(punchOut(db, STAFF_UID, first));

    const second = await punchIn(db);
    await assertSucceeds(punchOut(db, STAFF_UID, second));

    const firstDoc = await getDoc(doc(db, `gymData/attendance/items/${first}`));
    const secondDoc = await getDoc(doc(db, `gymData/attendance/items/${second}`));

    if (!firstDoc.exists() || !secondDoc.exists()) {
      throw new Error("Both attendance sessions should exist.");
    }
  });

  it("rejects a second open session while the first session is still open", async () => {
    const db = dbFor(STAFF_UID);
    await punchIn(db);

    const secondId = sessionId(STAFF_UID);
    const batch = writeBatch(db);

    batch.set(doc(db, `gymData/attendance/items/${secondId}`), newSession());
    batch.update(doc(db, `gymData/attendanceState/items/${STAFF_UID}`), {
      staffUid: STAFF_UID,
      openSessionId: secondId,
      updatedAt: serverTimestamp()
    });

    await assertFails(batch.commit());
  });

  it("rejects a session created without its matching state update", async () => {
    const db = dbFor(STAFF_UID);
    const id = sessionId(STAFF_UID);

    await assertFails(
      setDoc(doc(db, `gymData/attendance/items/${id}`), newSession())
    );
  });

  it("rejects a state lock without its matching attendance session", async () => {
    const db = dbFor(STAFF_UID);
    const batch = writeBatch(db);

    batch.set(doc(db, `gymData/attendanceState/items/${STAFF_UID}`), {
      staffUid: STAFF_UID,
      openSessionId: "missing-session",
      updatedAt: serverTimestamp()
    });

    await assertFails(batch.commit());
  });

  it("prevents Part-time Staff from creating or reading attendance", async () => {
    const db = dbFor(PART_TIME_UID);
    const id = sessionId(PART_TIME_UID);

    await assertFails(
      setDoc(doc(db, `gymData/attendance/items/${id}`),
        newSession(PART_TIME_UID, "Part-time Staff"))
    );

    await assertFails(
      getDoc(doc(db, `gymData/attendanceState/items/${PART_TIME_UID}`))
    );
  });

  it("prevents inactive Staff from creating attendance", async () => {
    const db = dbFor(INACTIVE_UID);
    const id = sessionId(INACTIVE_UID);

    await assertFails(
      setDoc(doc(db, `gymData/attendance/items/${id}`),
        newSession(INACTIVE_UID, "Inactive Staff"))
    );
  });

  it("prevents Staff from creating attendance for another employee", async () => {
    const db = dbFor(STAFF_UID);
    const id = sessionId(OTHER_UID);

    await assertFails(
      setDoc(doc(db, `gymData/attendance/items/${id}`),
        newSession(OTHER_UID, "Other Staff"))
    );
  });

  it("prevents Staff from editing another employee's attendance", async () => {
    const ownerDb = dbFor(OWNER_UID);
    const staffDb = dbFor(STAFF_UID);
    const id = sessionId(OTHER_UID);
    const ownerRef = doc(ownerDb, `gymData/attendance/items/${id}`);
    const staffRef = doc(staffDb, `gymData/attendance/items/${id}`);
    const now = new Date();

    await assertSucceeds(setDoc(ownerRef, {
      ...newSession(OTHER_UID, "Other Staff"),
      punchInAt: now,
      createdAt: now,
      updatedAt: now
    }));

    await assertFails(getDoc(staffRef));
    await assertFails(updateDoc(staffRef, {
      punchOutAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }));
  });

  it("allows Owner to read attendance and correct it with an audit entry", async () => {
    const ownerDb = dbFor(OWNER_UID);
    const id = sessionId(STAFF_UID);
    const ref = doc(ownerDb, `gymData/attendance/items/${id}`);
    const previousIn = new Date(`${workDate}T10:00:00+05:30`);
    const correctedIn = new Date(`${workDate}T09:55:00+05:30`);
    const correctedOut = new Date(`${workDate}T18:00:00+05:30`);

    await assertSucceeds(setDoc(ref, {
      ...newSession(),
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
        correctedAt: new Date(),
        reason: "Corrected after checking the register",
        previousPunchInAt: previousIn,
        previousPunchOutAt: null,
        newPunchInAt: correctedIn,
        newPunchOutAt: correctedOut
      }]
    }));
  });

  it("rejects Owner corrections without a valid audit entry", async () => {
    const ownerDb = dbFor(OWNER_UID);
    const id = sessionId(STAFF_UID);
    const ref = doc(ownerDb, `gymData/attendance/items/${id}`);
    const previousIn = new Date(`${workDate}T10:00:00+05:30`);

    await assertSucceeds(setDoc(ref, {
      ...newSession(),
      punchInAt: previousIn,
      punchOutAt: null,
      createdAt: previousIn,
      updatedAt: previousIn
    }));

    await assertFails(updateDoc(ref, {
      punchInAt: new Date(`${workDate}T09:50:00+05:30`),
      updatedAt: serverTimestamp()
    }));
  });

  it("prevents Staff from changing attendance correction history", async () => {
    const ownerDb = dbFor(OWNER_UID);
    const staffDb = dbFor(STAFF_UID);
    const id = sessionId(STAFF_UID);
    const ownerRef = doc(ownerDb, `gymData/attendance/items/${id}`);
    const staffRef = doc(staffDb, `gymData/attendance/items/${id}`);
    const now = new Date();

    await assertSucceeds(setDoc(ownerRef, {
      ...newSession(),
      punchInAt: now,
      createdAt: now,
      updatedAt: now
    }));

    await assertFails(updateDoc(staffRef, {
      punchOutAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      correctionHistory: [{
        correctedByUid: STAFF_UID,
        correctedByEmail: "fulltime@example.com",
        correctedAt: new Date(),
        reason: "Attempted staff correction"
      }]
    }));
  });

  it("prevents unknown users from creating attendance", async () => {
    const db = dbFor(UNKNOWN_UID);
    const id = sessionId(UNKNOWN_UID);

    await assertFails(
      setDoc(doc(db, `gymData/attendance/items/${id}`),
        newSession(UNKNOWN_UID, "Unknown User"))
    );
  });

});
