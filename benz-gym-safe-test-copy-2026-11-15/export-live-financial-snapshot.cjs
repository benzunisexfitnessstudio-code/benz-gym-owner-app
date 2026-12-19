const fs = require('fs');
const path = require('path');
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

initializeApp({
  credential: applicationDefault(),
  projectId: 'benz-gym-owner-app-d9757'
});

const db = getFirestore();

async function exportCollection(name) {
  const snap = await db.collection('gymData').doc(name)
    .collection('items').get();

  return snap.docs.map(doc => ({
    id: doc.id,
    data: doc.data()
  }));
}

(async () => {
  const payments = await exportCollection('payments');
  const duesClosures = await exportCollection('duesClosures');

  const paymentTotal = payments.reduce(
    (sum, r) => sum + (Number(r.data.amount) || 0), 0
  );

  const closureTotal = duesClosures.reduce(
    (sum, r) => sum + (Number(r.data.amount) || 0), 0
  );

  const result = {
    projectId: 'benz-gym-owner-app-d9757',
    exportedAt: new Date().toISOString(),
    readOnly: true,
    payments,
    duesClosures,
    summary: {
      paymentCount: payments.length,
      paymentTotal,
      duesClosureCount: duesClosures.length,
      duesClosureTotal: closureTotal
    }
  };

  const output = path.join(__dirname, 'benz-live-financial-snapshot.json');

  if (fs.existsSync(output)) {
    throw new Error('Export file already exists. Not overwriting it.');
  }

  fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');

  console.log('LIVE FINANCIAL EXPORT COMPLETED');
  console.log(JSON.stringify({
    outputFile: path.basename(output),
    projectId: result.projectId,
    readOnly: result.readOnly,
    paymentCount: payments.length,
    paymentTotal,
    duesClosureCount: duesClosures.length,
    duesClosureTotal: closureTotal
  }, null, 2));

})().catch(error => {
  console.error('Export failed:', error.message);
  process.exitCode = 1;
});
