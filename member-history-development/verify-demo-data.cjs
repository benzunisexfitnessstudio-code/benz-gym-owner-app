const { initializeTestEnvironment } = require("@firebase/rules-unit-testing");
const { doc, getDoc, collection, getDocs } = require("firebase/firestore");

async function main() {
  const env = await initializeTestEnvironment({
    projectId: "demo-benz-gym-rules-check",
    firestore: { host: "127.0.0.1", port: 8280 }
  });

  try {
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore();

      for (const path of [
        "gymData/staffAccess/items/sQg3riM6kOzyWq128yjFt2GMv4u8",
        "gymData/memberIdCounter/items/main"
      ]) {
        const snap = await getDoc(doc(db, path));
        console.log("\n" + path);
        console.log(snap.exists() ? snap.data() : "NOT FOUND");
      }

      const plans = await getDocs(collection(db, "gymData/plans/items"));
      console.log("\nPlans found:", plans.size);
      plans.forEach(p => console.log(p.id, p.data()));
    });
  } finally {
    await env.cleanup();
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
