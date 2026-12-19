const { initializeTestEnvironment } = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc } = require("firebase/firestore");

const PROJECT = "demo-benz-gym-rules-check";
const EMAIL = "demo.staff@benzgym.test";
const PASSWORD = "BenzDemo569!";

async function main() {
  const response = await fetch(
    "http://127.0.0.1:9299/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: EMAIL,
        password: PASSWORD,
        returnSecureToken: true
      })
    }
  );

  const authResult = await response.json();

  if (!response.ok || !authResult.localId) {
    throw new Error("Demo account creation failed: " + JSON.stringify(authResult));
  }

  const uid = authResult.localId;

  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT,
    firestore: { host: "127.0.0.1", port: 8280 }
  });

  try {
    await testEnv.withSecurityRulesDisabled(async context => {
      const db = context.firestore();

      const staffRef = doc(db, `gymData/staffAccess/items/${uid}`);
      const counterRef = doc(db, "gymData/memberIdCounter/items/main");

      const staffSnap = await getDoc(staffRef);
      const counterSnap = await getDoc(counterRef);

      if (staffSnap.exists()) {
        throw new Error("Staff profile already exists. Stopping safely.");
      }

      if (counterSnap.exists()) {
        throw new Error("Counter already exists. Stopping safely.");
      }

      await setDoc(staffRef, {
        uid,
        name: "Demo Staff",
        email: EMAIL,
        staffType: "full-time",
        active: true
      });

      await setDoc(counterRef, {
        nextSequence: 569
      });
    });
  } finally {
    await testEnv.cleanup();
  }

  console.log("DEMO STAFF CREATED");
  console.log("Email:", EMAIL);
  console.log("Password:", PASSWORD);
  console.log("UID:", uid);
  console.log("Staff type: full-time");
  console.log("Demo counter: BENZ569");
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
