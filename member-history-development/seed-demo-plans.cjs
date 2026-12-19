const { initializeTestEnvironment } = require("@firebase/rules-unit-testing");
const { doc, setDoc } = require("firebase/firestore");

async function main() {
  const env = await initializeTestEnvironment({
    projectId: "demo-benz-gym-rules-check",
    firestore: { host: "127.0.0.1", port: 8280 }
  });

  try {
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore();

      const plans = [
        { id: "demo-1m", name: "Demo Monthly", months: 1, price: 1000 },
        { id: "demo-3m", name: "Demo Quarterly", months: 3, price: 2500 },
        { id: "demo-12m", name: "Demo Annual", months: 12, price: 6000 }
      ];

      for (const plan of plans) {
        await setDoc(doc(db, `gymData/plans/items/${plan.id}`), {
          name: plan.name,
          months: plan.months,
          price: plan.price
        });
      }

      console.log("Three sample plans added to emulator only.");
    });
  } finally {
    await env.cleanup();
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
