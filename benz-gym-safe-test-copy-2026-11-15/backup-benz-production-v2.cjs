const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { initializeApp, applicationDefault } =
  require('firebase-admin/app');

const {
  getFirestore,
  Timestamp,
  GeoPoint,
  DocumentReference
} = require('firebase-admin/firestore');

const PROJECT = 'benz-gym-owner-app-d9757';

const ROOT_COLLECTIONS = [
  'members',
  'permanentMembers',
  'memberIdCounter',
  'plans',
  'payments',
  'expenses',
  'duesClosures',
  'staffAccess',
  'attendance',
  'attendanceState'
];

initializeApp({
  credential: applicationDefault(),
  projectId: PROJECT
});

const db = getFirestore();
const documents = [];
const counts = {};
const visited = new Set();

function encode(value) {
  if (value instanceof Timestamp) {
    return {
      __type: 'Timestamp',
      seconds: value.seconds,
      nanoseconds: value.nanoseconds
    };
  }

  if (value instanceof GeoPoint) {
    return {
      __type: 'GeoPoint',
      latitude: value.latitude,
      longitude: value.longitude
    };
  }

  if (value instanceof DocumentReference) {
    return { __type: 'DocumentReference', path: value.path };
  }

  if (Buffer.isBuffer(value)) {
    return { __type: 'Bytes', base64: value.toString('base64') };
  }

  if (Array.isArray(value)) return value.map(encode);

  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = encode(val);
    }
    return out;
  }

  return value;
}

async function exportCollection(collectionPath) {
  if (visited.has(collectionPath)) return;
  visited.add(collectionPath);

  const snapshot = await db.collection(collectionPath).get();
  counts[collectionPath] = snapshot.size;

  for (const doc of snapshot.docs) {
    documents.push({
      path: doc.ref.path,
      data: encode(doc.data())
    });

    const children = await doc.ref.listCollections();

    for (const child of children) {
      await exportCollection(child.path);
    }
  }
}

(async () => {
  const startedAt = new Date().toISOString();

  for (const name of ROOT_COLLECTIONS) {
    await exportCollection(`gymData/${name}/items`);
  }

  const finishedAt = new Date().toISOString();

  const backup = {
    projectId: PROJECT,
    backupType: 'Explicit Firestore collection export',
    startedAt,
    finishedAt,
    collectionCounts: counts,
    totalDocuments: documents.length,
    records: documents
  };

  const directory = 'production-backups/live-firestore';
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);

  const filename =
    `benz-gym-firestore-v2-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;

  const output = path.join(directory, filename);
  const content = JSON.stringify(backup, null, 2);

  fs.writeFileSync(output, content, { flag: 'wx', mode: 0o600 });
  fs.chmodSync(output, 0o600);

  const hash = crypto.createHash('sha256').update(content).digest('hex');

  console.log('\n=== PRODUCTION BACKUP V2 ===');
  console.log('Project:', PROJECT);
  console.log('Started:', startedAt);
  console.log('Finished:', finishedAt);
  console.log('File:', output);
  console.log('Total documents:', documents.length);
  console.log('Collection counts:');

  for (const [collection, count] of Object.entries(counts)) {
    console.log(`  ${collection}: ${count}`);
  }

  console.log('File size:', fs.statSync(output).size, 'bytes');
  console.log('SHA256:', hash);
  console.log('Firebase writes: NONE');
})().catch(error => {
  console.error('BACKUP FAILED:', error);
  process.exit(1);
});
