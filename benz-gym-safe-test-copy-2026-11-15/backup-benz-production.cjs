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
initializeApp({
  credential: applicationDefault(),
  projectId: PROJECT
});

const db = getFirestore();
const counts = {};
const documents = [];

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

async function exportCollection(collectionRef) {
  const snap = await collectionRef.get();
  counts[collectionRef.path] = snap.size;

  for (const doc of snap.docs) {
    documents.push({
      path: doc.ref.path,
      data: encode(doc.data())
    });

    const subcollections = await doc.ref.listCollections();
    for (const subcollection of subcollections) {
      await exportCollection(subcollection);
    }
  }
}

(async () => {
  const topLevel = await db.listCollections();

  for (const collection of topLevel) {
    await exportCollection(collection);
  }

  const backup = {
    projectId: PROJECT,
    exportedAt: new Date().toISOString(),
    backupType: 'Firestore Admin SDK recursive read-only JSON export',
    collectionCounts: counts,
    totalDocuments: documents.length,
    records: documents
  };

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `benz-gym-firestore-${timestamp}.json`;
  const output = path.join(
    'production-backups/live-firestore',
    filename
  );

  const content = JSON.stringify(backup, null, 2);
  fs.writeFileSync(output, content, { flag: 'wx' });

  const hash = crypto.createHash('sha256').update(content).digest('hex');

  console.log('\n=== BACKUP COMPLETE ===');
  console.log('Project:', PROJECT);
  console.log('File:', output);
  console.log('Total documents:', documents.length);
  console.log('Collection counts:', JSON.stringify(counts, null, 2));
  console.log('File size:', fs.statSync(output).size, 'bytes');
  console.log('SHA256:', hash);
  console.log('Firebase writes performed: NONE');
})().catch(error => {
  console.error('BACKUP FAILED:', error);
  process.exit(1);
});
