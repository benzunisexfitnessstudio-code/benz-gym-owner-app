'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAttendanceProcessor, parseMessage, isTransient } = require('../src/processor');

const event = extra => ({ eventType: 'recognition', recognitionResult: 'success', deviceIdentity: 'enroll-17', eventReference: 'evt-1', eventTime: '2026-12-07T10:00:00+05:30', ...extra });
function harness({ mapped = { permanentMemberId: 'BENZ581' }, member = { name: 'Fixture Member', active: true, expiry: '2027-12-31' }, failDb = false, failStorage = false } = {}) {
  const state = { events: new Map(), objects: new Map(), ack: 0, nack: 0, unresolved: 0 };
  const db = {
    hasEvent: async id => state.events.has(id),
    getMember: async () => member,
    createEventIfAbsent: async (id, data) => { if (failDb) { const e = Error('temporary'); e.code = 'unavailable'; throw e; } if (!state.events.has(id)) { state.events.set(id, data); if (data.outcome === 'unresolved') state.unresolved++; } }
  };
  const bucket = { saveIfAbsent: async (name, data) => { if (failStorage) { const e = Error('temporary'); e.code = 'unavailable'; throw e; } if (!state.objects.has(name)) state.objects.set(name, data); } };
  const mappings = { get: async () => mapped };
  const processor = createAttendanceProcessor({ db, bucket, mappings, logger: { info() {} } });
  const msg = e => ({ id: 'pubsub-1', data: Buffer.from(JSON.stringify(e)), ack() { state.ack++; }, nack() { state.nack++; } });
  return { state, processor, msg };
}

test('records a known member under permanent id and Kolkata date', async () => {
  const h = harness(); const result = await h.processor(h.msg(event()));
  assert.equal(result.outcome, 'known'); assert.equal([...h.state.events.values()][0].permanentMemberId, 'BENZ581');
  assert.equal([...h.state.events.values()][0].attendanceDate, '2026-12-07');
});
test('unknown identity is unresolved and does not invent a member', async () => {
  const h = harness({ mapped: null }); assert.equal((await h.processor(h.msg(event()))).outcome, 'unresolved');
  assert.equal([...h.state.events.values()][0].permanentMemberId, null);
});
test('heartbeat and unsuccessful recognition do not become attendance', async () => {
  for (const e of [{ eventType: 'heartbeat' }, event({ recognitionResult: 'failed' })]) { const h = harness(); assert.equal((await h.processor(h.msg(e))).outcome, 'ignored'); assert.equal(h.state.events.size, 0); }
});
test('malformed payload and invalid timestamp reject for retry/DLQ handling', async () => {
  assert.throws(() => parseMessage({ data: Buffer.from('{') }));
  const h = harness(); await assert.rejects(h.processor(h.msg(event({ eventTime: 'bad' }))));
});
test('duplicate event and repeated image upload are idempotent', async () => {
  const h = harness(); const e = event({ checkInImageBase64: Buffer.from('jpg').toString('base64') });
  await h.processor(h.msg(e)); assert.equal((await h.processor(h.msg(e))).outcome, 'duplicate');
  assert.equal(h.state.objects.size, 1); assert.equal(h.state.events.size, 1);
});
test('Firestore and Storage transient failures are surfaced for retry', async () => {
  const db = harness({ failDb: true }); await assert.rejects(db.processor(db.msg(event())));
  const storage = harness({ failStorage: true }); await assert.rejects(storage.processor(storage.msg(event({ checkInImageBase64: 'anBn' }))));
  const e = Error(); e.code = 'unavailable'; assert.equal(isTransient(e), true);
});
test('expired and inactive membership are represented distinctly', async () => {
  const expired = harness({ member: { name: 'Fixture', active: true, expiry: '2020-01-01' } }); assert.equal((await expired.processor(expired.msg(event()))).outcome, 'expired');
  const inactive = harness({ member: { name: 'Fixture', active: false, expiry: '2030-01-01' } }); assert.equal((await inactive.processor(inactive.msg(event()))).outcome, 'inactive');
});
test('check-in image receives a 60 day expiry; attendance metadata is independent', async () => {
  const h = harness(); await h.processor(h.msg(event({ checkInImageBase64: 'anBn' })));
  const record = [...h.state.events.values()][0];
  assert.equal(Date.parse(record.imageExpiresAt) - Date.parse(record.eventTime), 60 * 86400000);
  assert.equal(h.state.objects.size, 1); assert.equal(h.state.events.size, 1);
  assert.equal(record.imageObject.startsWith('hikvision-checkins/'), true);
});
test('permanent member mapping rejects malformed ID; no phone lookup is used', async () => {
  const h = harness({ mapped: { permanentMemberId: 'not-a-benz-id' } });
  assert.equal((await h.processor(h.msg(event()))).outcome, 'unresolved');
});
