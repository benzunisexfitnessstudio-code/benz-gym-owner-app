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
  runTransaction,
} = require("firebase/firestore");

const PROJECT_ID = "demo-benz-gym-permanent-id";
const OWNER_UID = "d19ZegLqjRS8kD9wA7PaMWRJljG2";
const STAFF_UID = "benz-rules-active-staff-test-20261115";
const LEGACY_STAFF_UID = "OR5bsPvrmxeB3BorWDluoMkWzea2";
const DEMO_STAFF_UID = "n31pdHVYxpTmnY14hQ4rmJwoOonR";



// Test-only implementation matching the corrected Owner allocation design.
// Phone numbers are stored exactly as supplied and are never used as identity.
async function allocateTestMembership(db, member) {
  if (!String(member.name || "").trim()) {
    throw new Error("A valid member name is required.");
  }
  if (!member.membershipId) {
    throw new Error("A membership document ID is required.");
  }

  const counterRef = doc(db, "gymData/memberIdCounter/items/current");
  const membershipRef = doc(db, "gymData/members/items/" + member.membershipId);

  return runTransaction(db, async transaction => {
    const membershipSnap = await transaction.get(membershipRef);
    if (membershipSnap.exists()) {
      throw new Error("Membership already exists; refusing to overwrite it.");
    }

    let permanentMemberId;
    let profileRef;
    let profileSnap;
    let nextNumber = null;

    if (member.existingPermanentMemberId) {
      permanentMemberId = member.existingPermanentMemberId;
      if (!/^BENZ\d+$/.test(permanentMemberId)) {
        throw new Error("Existing permanent ID is invalid.");
      }
      profileRef = doc(db, "gymData/permanentMembers/items/" + permanentMemberId);
      profileSnap = await transaction.get(profileRef);
      if (!profileSnap.exists()) {
        throw new Error("Selected permanent profile does not exist.");
      }
    } else {
      const counterSnap = await transaction.get(counterRef);
      if (!counterSnap.exists()) {
        throw new Error("Permanent ID counter is missing.");
      }

      const lastNumber = Number(counterSnap.data().lastNumber);
      if (!Number.isInteger(lastNumber) || lastNumber < 568) {
        throw new Error("Permanent ID counter is invalid.");
      }

      nextNumber = lastNumber + 1;
      permanentMemberId = "BENZ" + nextNumber;
      profileRef = doc(db, "gymData/permanentMembers/items/" + permanentMemberId);
      profileSnap = await transaction.get(profileRef);

      if (profileSnap.exists()) {
        throw new Error("Next permanent ID already exists; allocation stopped.");
      }
    }

    const membershipData = {
      ...(member.membershipData || {}),
      id: member.membershipId,
      name: member.name,
      phone: member.phone,
      permanentMemberId,
    };

    if (nextNumber !== null) {
      transaction.set(counterRef, {
        prefix: "BENZ",
        lastNumber: nextNumber,
      });

      transaction.set(profileRef, {
        id: permanentMemberId,
        name: member.name,
        phone: member.phone,
        createdByUid: OWNER_UID,
      });
    }

    transaction.set(membershipRef, membershipData);
    return { permanentMemberId, created: nextNumber !== null };
  });
}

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
      name: "Active Test Staff",
      staffType: "part-time",
      active: true,
    });

    await setDoc(doc(db, "gymData/staffAccess/items/" + DEMO_STAFF_UID), {
      uid: DEMO_STAFF_UID,
      name: "BENZ Demo Staff",
      email: "benz.staff.test@example.com",
      staffType: "full-time",
      active: true,
    });

    await setDoc(doc(db, "gymData/permanentMembers/items/BENZ450"), {
      id: "BENZ450",
      name: "Test Member",
      phone: "9000000001",
      createdByUid: OWNER_UID,
    });

    await setDoc(doc(db, "gymData/memberIdCounter/items/current"), {
      prefix: "BENZ",
      lastNumber: 568,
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

  it("denies Staff from forging another creator UID", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/members/items/member-forged"),
      {
        id: "member-forged",
        createdByUid: OWNER_UID,
        createdByName: "Owner",
        createdByRole: "staff",
        name: "Forged Attribution",
        phone: "9000000099",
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

  it("denies Staff access to the permanent ID counter", async () => {
    const db = testEnv.authenticatedContext(STAFF_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/memberIdCounter/items/current"))
    );
  });

  it("allows Owner to read permanent profiles and counter", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertSucceeds(
      getDoc(doc(db, "gymData/permanentMembers/items/BENZ450"))
    );

    await assertSucceeds(
      getDoc(doc(db, "gymData/memberIdCounter/items/current"))
    );
  });
});


describe("BENZ GYM permanent ID - Demo Staff identity verification", () => {
  it("allows Demo Staff to read members and plans", async () => {
    const db = testEnv.authenticatedContext(DEMO_STAFF_UID).firestore();

    await assertSucceeds(getDoc(doc(db, "gymData/members/items/member-1")));
    await assertSucceeds(getDoc(doc(db, "gymData/plans/items/monthly")));
  });

  it("denies Demo Staff access to financial records", async () => {
    const db = testEnv.authenticatedContext(DEMO_STAFF_UID).firestore();

    await assertFails(getDoc(doc(db, "gymData/payments/items/payment-1")));
    await assertFails(getDoc(doc(db, "gymData/expenses/items/expense-1")));
    await assertFails(getDoc(doc(db, "gymData/duesClosures/items/closure-1")));
  });

  it("denies Demo Staff access to full permanent profiles", async () => {
    const db = testEnv.authenticatedContext(DEMO_STAFF_UID).firestore();

    await assertFails(
      getDoc(doc(db, "gymData/permanentMembers/items/BENZ569"))
    );
  });
});


describe("BENZ GYM permanent ID - legacy Staff identity", () => {
  it("denies legacy UID without an active staffAccess record", async () => {
    const db = testEnv.authenticatedContext(LEGACY_STAFF_UID).firestore();
    await assertFails(getDoc(doc(db, "gymData/members/items/member-1")));
  });
});


describe("BENZ GYM permanent ID - Owner-only counter", () => {
  it("denies Demo Staff access to the ID counter", async () => {
    const db = testEnv.authenticatedContext(DEMO_STAFF_UID).firestore();
    await assertFails(getDoc(doc(db, "gymData/memberIdCounter/items/current")));
  });
});


describe("BENZ GYM permanent ID - write permission tests", () => {
  it("denies Owner from directly creating a permanent profile", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/permanentMembers/items/BENZ569"),
      {
        id: "BENZ569",
        name: "New Test Member",
        phone: "9000000002",
        createdByUid: OWNER_UID,
      }
    ));
  });

  it("denies Owner direct updates and deletes to profiles and counter", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await assertFails(updateDoc(
      doc(db, "gymData/permanentMembers/items/BENZ450"),
      { name: "Client-side change" }
    ));
    await assertFails(deleteDoc(
      doc(db, "gymData/permanentMembers/items/BENZ450")
    ));
    await assertFails(updateDoc(
      doc(db, "gymData/memberIdCounter/items/current"),
      { lastNumber: 569 }
    ));
  });

  it("denies Demo Staff from creating permanent profiles", async () => {
    const db = testEnv.authenticatedContext(DEMO_STAFF_UID).firestore();

    await assertFails(setDoc(
      doc(db, "gymData/permanentMembers/items/BENZ570"),
      { id: "BENZ570", name: "Unauthorized" }
    ));
  });

});


describe.skip("OBSOLETE: client-side allocation simulations; replace with callable Function tests", () => {
  it("allocates BENZ569 and atomically saves profile and membership", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    const result = await allocateTestMembership(db, {
      membershipId: "allocation-member-1",
      name: "New Allocation Member",
      phone: "9000000002",
    });

    if (result.permanentMemberId !== "BENZ569" || !result.created) {
      throw new Error("Expected a new BENZ569 allocation.");
    }

    const profile = await getDoc(doc(db, "gymData/permanentMembers/items/BENZ569"));
    const membership = await getDoc(doc(db, "gymData/members/items/allocation-member-1"));
    const counter = await getDoc(doc(db, "gymData/memberIdCounter/items/current"));

    if (!profile.exists() || !membership.exists()) {
      throw new Error("Profile or membership document is missing.");
    }
    if (membership.data().permanentMemberId !== "BENZ569") {
      throw new Error("Membership is not linked to BENZ569.");
    }
    if (counter.data().lastNumber !== 569) {
      throw new Error("Counter did not advance to 569.");
    }
  });

  it("allocates separate IDs to different people sharing the same phone", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    const first = await allocateTestMembership(db, {
      membershipId: "shared-phone-a",
      name: "Senthil Kumar",
      phone: "8344162162",
    });

    const second = await allocateTestMembership(db, {
      membershipId: "shared-phone-b",
      name: "Ajmal",
      phone: "8344162162",
    });

    if (first.permanentMemberId !== "BENZ569" ||
        second.permanentMemberId !== "BENZ570") {
      throw new Error("Shared phone incorrectly reused a permanent ID.");
    }
  });

  it("preserves an 11-digit phone number exactly", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();
    const exactPhone = "63832026881";

    await allocateTestMembership(db, {
      membershipId: "eleven-digit-phone",
      name: "Eleven Digit Test",
      phone: exactPhone,
    });

    const profile = await getDoc(doc(db, "gymData/permanentMembers/items/BENZ569"));
    const membership = await getDoc(doc(db, "gymData/members/items/eleven-digit-phone"));

    if (profile.data().phone !== exactPhone ||
        membership.data().phone !== exactPhone) {
      throw new Error("11-digit phone value was changed.");
    }
  });

  it("preserves placeholder phone values exactly", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();
    const exactPhone = "0000000016";

    await allocateTestMembership(db, {
      membershipId: "placeholder-phone",
      name: "Placeholder Test",
      phone: exactPhone,
    });

    const profile = await getDoc(doc(db, "gymData/permanentMembers/items/BENZ569"));
    if (profile.data().phone !== exactPhone) {
      throw new Error("Placeholder phone value was changed.");
    }
  });

  it("supports explicit Owner linking to an existing permanent profile", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    const result = await allocateTestMembership(db, {
      membershipId: "explicit-link-renewal",
      name: "Test Member",
      phone: "+91 9000000001",
      existingPermanentMemberId: "BENZ450",
    });

    const membership = await getDoc(
      doc(db, "gymData/members/items/explicit-link-renewal")
    );
    const counter = await getDoc(doc(db, "gymData/memberIdCounter/items/current"));

    if (result.permanentMemberId !== "BENZ450" || result.created) {
      throw new Error("Explicit existing-profile link failed.");
    }
    if (membership.data().permanentMemberId !== "BENZ450") {
      throw new Error("Membership did not retain BENZ450.");
    }
    if (counter.data().lastNumber !== 568) {
      throw new Error("Counter changed during explicit linking.");
    }
  });

  it("rejects an explicit link to a missing profile", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();
    let rejected = false;

    try {
      await allocateTestMembership(db, {
        membershipId: "missing-profile-link",
        name: "Missing Profile Test",
        phone: "9000000002",
        existingPermanentMemberId: "BENZ999",
      });
    } catch (error) {
      rejected = /does not exist/.test(error.message);
    }

    if (!rejected) throw new Error("Expected missing-profile rejection.");
  });

  it("refuses to overwrite an existing membership document", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();
    let rejected = false;

    try {
      await allocateTestMembership(db, {
        membershipId: "member-1",
        name: "Test Member",
        phone: "9000000001",
      });
    } catch (error) {
      rejected = /refusing to overwrite/.test(error.message);
    }

    if (!rejected) throw new Error("Expected existing-membership rejection.");

    const original = await getDoc(doc(db, "gymData/members/items/member-1"));
    if (original.data().fee !== 1200) {
      throw new Error("Existing membership fee was modified.");
    }
  });

  it("stops if the next permanent profile ID already exists", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(
        doc(context.firestore(), "gymData/permanentMembers/items/BENZ569"),
        { id: "BENZ569", name: "Existing Profile", phone: "9000000099" }
      );
    });

    let rejected = false;
    try {
      await allocateTestMembership(db, {
        membershipId: "collision-member",
        name: "Collision Test",
        phone: "9000000002",
      });
    } catch (error) {
      rejected = /already exists/.test(error.message);
    }

    if (!rejected) throw new Error("Expected permanent-ID collision rejection.");

    const counter = await getDoc(doc(db, "gymData/memberIdCounter/items/current"));
    if (counter.data().lastNumber !== 568) {
      throw new Error("Counter advanced despite ID collision.");
    }
  });

  it("allocates different IDs for simultaneous new registrations", async () => {
    const db = testEnv.authenticatedContext(OWNER_UID).firestore();

    const results = await Promise.all([
      allocateTestMembership(db, {
        membershipId: "concurrent-member-a",
        name: "Concurrent Member A",
        phone: "9000000011",
      }),
      allocateTestMembership(db, {
        membershipId: "concurrent-member-b",
        name: "Concurrent Member B",
        phone: "9000000012",
      }),
    ]);

    const ids = results.map(result => result.permanentMemberId).sort();
    if (ids[0] !== "BENZ569" || ids[1] !== "BENZ570") {
      throw new Error("Concurrent allocation did not produce BENZ569 and BENZ570.");
    }

    const counter = await getDoc(doc(db, "gymData/memberIdCounter/items/current"));
    if (counter.data().lastNumber !== 570) {
      throw new Error("Concurrent counter did not finish at 570.");
    }
  });
});
