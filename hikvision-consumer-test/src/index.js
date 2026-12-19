'use strict';

const http = require('node:http');
const { PubSub } = require('@google-cloud/pubsub');
const admin = require('firebase-admin');
const { createAttendanceProcessor, isTransient } = require('./processor');

const required = ['GCP_PROJECT_ID', 'PUBSUB_SUBSCRIPTION', 'FIREBASE_STORAGE_BUCKET'];
for (const key of required) if (!process.env[key]) throw new Error(`Missing required configuration: ${key}`);
if (process.env.GCP_PROJECT_ID !== 'benz-gym-desktop-test-2026') throw new Error('This workspace is locked to the configured test project');

admin.initializeApp({ projectId: process.env.GCP_PROJECT_ID, storageBucket: process.env.FIREBASE_STORAGE_BUCKET });
const firestore = admin.firestore();
const bucket = admin.storage().bucket();
const pubsub = new PubSub({ projectId: process.env.GCP_PROJECT_ID });
const subscription = pubsub.subscription(process.env.PUBSUB_SUBSCRIPTION, { flowControl: { maxMessages: 5 } });

const mappings = {
  async get(identity) {
    const snap = await firestore.doc(`gymData/deviceIdentityMappings/items/${identity}`).get();
    return snap.exists && snap.data().active === true ? snap.data() : null;
  }
};
const db = {
  async hasEvent(id) { return (await firestore.doc(`gymData/deviceEventLedger/items/${id}`).get()).exists; },
  async getMember(permanentId) {
    const [profile, memberships] = await Promise.all([
      firestore.doc(`gymData/permanentMembers/items/${permanentId}`).get(),
      firestore.collection('gymData/members/items').where('permanentMemberId', '==', permanentId).get()
    ]);
    if (!profile.exists) return null;
    const activeMembership = memberships.docs.map(d => d.data()).sort((a, b) => String(b.expiry || '').localeCompare(String(a.expiry || '')))[0] || {};
    return { name: profile.data().name, active: activeMembership.status !== 'Inactive' && activeMembership.status !== 'Archived', status: activeMembership.status, expiry: activeMembership.expiry };
  },
  async createEventIfAbsent(id, record) {
    const eventRef = firestore.doc(`gymData/deviceEventLedger/items/${id}`);
    const target = record.outcome === 'known'
      ? firestore.doc(`gymData/deviceAttendance/items/${id}`)
      : firestore.doc(`gymData/unresolvedDeviceEvents/items/${id}`);
    await firestore.runTransaction(async tx => {
      const snap = await tx.get(eventRef);
      if (snap.exists) return;
      tx.create(target, record);
      tx.create(eventRef, { eventId: id, outcome: record.outcome, processedAt: record.processedAt });
    });
  }
};
const saveImage = async (name, data, metadata) => {
  const file = bucket.file(name);
  const [exists] = await file.exists();
  if (!exists) await file.save(data, { resumable: false, metadata: { contentType: metadata.contentType, metadata: { eventId: metadata.eventId, expiresAt: metadata.customTime } }, preconditionOpts: { ifGenerationMatch: 0 } });
};
const processor = createAttendanceProcessor({ db, bucket: { saveIfAbsent: saveImage }, mappings });

let stopping = false;
let inFlight = 0;
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/healthz' || req.url === '/readyz')) {
    res.writeHead(stopping ? 503 : 200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: !stopping, inFlight }));
  }
  res.writeHead(404).end();
});
server.listen(Number(process.env.PORT || 8080), '0.0.0.0');

subscription.on('message', async message => {
  inFlight += 1;
  try {
    await processor(message);
    message.ack();
  } catch (error) {
    const max = Number(process.env.MAX_DELIVERIES || 8);
    const terminal = !isTransient(error) && Number(message.deliveryAttempt || 1) >= max;
    console.error(JSON.stringify({ event: 'hikvision_processing_failure', messageId: message.id, attempt: message.deliveryAttempt || 1, retryable: !terminal }));
    // Never silently drop: transient errors are nacked for Pub/Sub redelivery; exhausted deliveries
    // remain unacked for subscription DLQ policy/operator recovery.
    if (isTransient(error)) message.nack();
  } finally { inFlight -= 1; }
});
subscription.on('error', error => console.error(JSON.stringify({ event: 'pubsub_stream_error', message: error.message })));

async function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close();
  await subscription.close();
  const deadline = Date.now() + 25000;
  while (inFlight && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  process.exit(inFlight ? 1 : 0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
