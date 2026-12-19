import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const app = initializeApp({
  credential: applicationDefault(),
  projectId: 'benz-gym-owner-app-d9757'
});

const db = getFirestore(app);

const collections = [
  'members',
  'permanentMembers',
  'memberPhoneIndex',
  'payments',
  'expenses',
  'duesClosures',
  'attendance'
];

async function main() {
  console.log('BENZ GYM EXPLICIT LIVE → TEST COPY');
  console.log('Live source: READ ONLY');
  console.log('Test destination: gymDataTest');
  console.log('');

  // Preflight: verify all destinations are empty.
  for (const name of collections) {
    const target = await db.collection(`gymDataTest/${name}/items`).get();

    if (!target.empty) {
      throw new Error(
        `STOP: gymDataTest/${name}/items already contains ${target.size} documents. No copy started.`
      );
    }
  }

  // Read all source collections before writing anything.
  const sourceData = [];

  for (const name of collections) {
    const snap = await db.collection(`gymData/${name}/items`).get();

    sourceData.push({
      name,
      docs: snap.docs
    });

    console.log(`Prepared ${name}: ${snap.size} documents`);
  }

  const total = sourceData.reduce((sum, item) => sum + item.docs.length, 0);
  console.log(`\nPreflight passed. Documents to copy: ${total}`);

  const copiedAt = new Date().toISOString();
  let batch = db.batch();
  let batchCount = 0;
  let copied = 0;

  for (const collection of sourceData) {
    for (const sourceDoc of collection.docs) {
      const targetRef = db.doc(
        `gymDataTest/${collection.name}/items/${sourceDoc.id}`
      );

      batch.create(targetRef, {
        ...sourceDoc.data(),
        source: 'test',
        testRecord: true,
        copiedFromLive: true,
        copiedAt
      });

      batchCount++;
      copied++;

      if (batchCount === 400) {
        await batch.commit();
        console.log(`Committed ${copied}/${total}`);
        batch = db.batch();
        batchCount = 0;
      }
    }
  }

  if (batchCount > 0) {
    await batch.commit();
  }

  console.log('\n=== VERIFICATION ===');

  let verified = 0;

  for (const name of collections) {
    const source = await db.collection(`gymData/${name}/items`).get();
    const target = await db.collection(`gymDataTest/${name}/items`).get();

    console.log(`${name}: live=${source.size}, test=${target.size}`);

    if (source.size !== target.size) {
      throw new Error(`Verification failed for ${name}`);
    }

    verified += target.size;
  }

  console.log(`\nCOPY COMPLETED. Verified ${verified} documents.`);
  console.log('Live data was read only.');
  console.log('Plans, PT plans, staff access and member counters were not modified.');

  await app.delete();
}

main().catch(async error => {
  console.error('\nCOPY STOPPED:', error.message);
  await app.delete();
  process.exitCode = 1;
});
