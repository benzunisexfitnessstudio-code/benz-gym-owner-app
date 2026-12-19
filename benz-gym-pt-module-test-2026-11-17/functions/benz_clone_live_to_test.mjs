import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const app = initializeApp({
  credential: applicationDefault(),
  projectId: 'benz-gym-owner-app-d9757'
});
const db = getFirestore(app);

const EXCLUDED = new Set([
  'plans',           // 16 plans already copied
  'staffAccess',     // preserve live role/access source
  'memberIdCounter'  // preserve independent test ID counter
]);

async function main() {
  console.log('BENZ GYM LIVE → TEST COPY');
  console.log('Live database: READ ONLY');
  console.log('Destination: gymDataTest');
  console.log('');

  const root = await db.collection('gymData').get();
  const jobs = [];

  // Complete preflight before writing anything.
  for (const rootDoc of root.docs) {
    const name = rootDoc.id;
    if (EXCLUDED.has(name)) {
      console.log(`SKIPPED: ${name}`);
      continue;
    }

    const source = db.collection(`gymData/${name}/items`);
    const target = db.collection(`gymDataTest/${name}/items`);

    const [src, dst] = await Promise.all([
      source.get(),
      target.get()
    ]);

    if (dst.size > 0) {
      throw new Error(
        `STOP: ${name} already has ${dst.size} test documents. No copy started.`
      );
    }

    if (src.size) jobs.push({ name, src, target });
    console.log(`CHECKED: ${name} | live=${src.size} | test=${dst.size}`);
  }

  console.log('\nPreflight passed. Copying documents...');

  let total = 0;

  for (const job of jobs) {
    let batch = db.batch();
    let pending = 0;
    let copied = 0;

    for (const doc of job.src.docs) {
      batch.create(job.target.doc(doc.id), {
        ...doc.data(),
        source: 'test',
        testRecord: true,
        copiedFromLive: true,
        copiedAt: new Date().toISOString()
      });

      copied++;
      pending++;

      if (pending === 400) {
        await batch.commit();
        batch = db.batch();
        pending = 0;
      }
    }

    if (pending) await batch.commit();

    const check = await job.target.get();
    if (check.size !== copied) {
      throw new Error(
        `Verification failed: ${job.name}, expected ${copied}, found ${check.size}`
      );
    }

    total += copied;
    console.log(`VERIFIED: ${job.name} | ${check.size} documents`);
  }

  console.log('\nCOPY COMPLETED');
  console.log(`Total copied: ${total}`);
  console.log('Live data was read only.');
  console.log('Existing 16 test plans were preserved.');
  console.log('Staff access and test member counter were preserved.');
}

main()
  .catch(err => {
    console.error('\nCOPY STOPPED:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await app.delete();
  });
