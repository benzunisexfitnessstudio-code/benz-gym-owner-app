'use strict';

const { createHash } = require('node:crypto');
const DAY_MS = 86400000;

function stableId(source) {
  return createHash('sha256').update(String(source)).digest('hex');
}

function parseMessage(message) {
  if (!message || !message.data) throw new Error('Malformed Pub/Sub message: missing data');
  let envelope;
  try { envelope = JSON.parse(Buffer.from(message.data).toString('utf8')); }
  catch { throw new Error('Malformed Pub/Sub message: expected JSON receiver envelope'); }
  // This is a provisional normalized contract, not a claim about the receiver format.
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('Malformed receiver envelope');
  if (envelope.event && typeof envelope.event === 'object') envelope = { ...envelope, ...envelope.event };
  // Test/normalized contract: receiver may forward one check-in JPEG as base64.
  if (typeof envelope.checkInImageBase64 === 'string') {
    if (envelope.checkInImageBase64.length > 8_000_000) throw new Error('Image exceeds configured safe limit');
    envelope.checkInImage = Buffer.from(envelope.checkInImageBase64, 'base64');
  }
  return envelope;
}

function classify(event) {
  const type = String(event.eventType || event.type || '').toLowerCase();
  if (/heartbeat|keepalive|devicehealth/.test(type)) return 'ignore';
  if (!type) throw new Error('Missing event type');
  const success = event.recognitionResult === 'success' || event.success === true || event.majorEventType === 5 && event.minorEventType === 1;
  if (!success) return 'ignore';
  const direction = String(event.direction || event.eventDirection || '').toLowerCase();
  if (direction.includes('out') || direction.includes('checkout')) return 'ignore';
  if (!event.deviceIdentity || typeof event.deviceIdentity !== 'string') throw new Error('Missing device identity');
  const timestamp = event.eventTime || event.timestamp;
  const date = new Date(timestamp);
  if (!timestamp || Number.isNaN(date.getTime())) throw new Error('Invalid event timestamp');
  return 'recognition';
}

function kolkataDate(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function isTransient(error) {
  const code = String(error?.code || '').toLowerCase();
  return error?.retryable === true || ['unavailable', 'deadline-exceeded', 'resource-exhausted', 'aborted', 'internal', '5', '10', '14'].includes(code);
}

function createAttendanceProcessor({ db, bucket, mappings, clock = () => new Date(), logger = console }) {
  if (!db || !bucket || !mappings) throw new Error('db, bucket and mappings adapters are required');
  return async function processMessage(message) {
    const event = parseMessage(message);
    const classification = classify(event);
    if (classification === 'ignore') return { outcome: 'ignored' };
    const date = new Date(event.eventTime || event.timestamp);
    const id = stableId(event.eventReference || `${event.deviceIdentity}|${date.toISOString()}|${event.eventType || event.type}`);
    const map = await mappings.get(event.deviceIdentity);
    const known = map?.permanentMemberId && /^BENZ[1-9]\d{0,8}$/.test(map.permanentMemberId);
    let member = null;
    if (known) member = await db.getMember(map.permanentMemberId);
    const active = member && member.active !== false && member.status !== 'Inactive' && member.status !== 'Archived';
    const expired = member && member.expiry && String(member.expiry) < kolkataDate(date);
    const outcome = !known || !member ? 'unresolved' : expired ? 'expired' : !active ? 'inactive' : 'known';
    const hasImage = Buffer.isBuffer(event.checkInImage);
    const objectName = hasImage && outcome !== 'ignored' && String(event.direction || event.eventDirection || 'in').toLowerCase().includes('out') ? null : hasImage ? `hikvision-checkins/${id}.jpg` : null;
    const existing = await db.hasEvent(id);
    if (existing) return { outcome: 'duplicate', eventId: id };
    if (hasImage) {
      const expiresAt = new Date(date.getTime() + DAY_MS * 60);
      await bucket.saveIfAbsent(objectName, event.checkInImage, { contentType: 'image/jpeg', customTime: expiresAt.toISOString(), eventId: id });
    }
    const record = {
      eventId: id, eventReference: String(event.eventReference || id), deviceIdentity: event.deviceIdentity,
      eventTime: date.toISOString(), attendanceDate: kolkataDate(date), outcome,
      permanentMemberId: outcome === 'known' ? map.permanentMemberId : null,
      memberName: outcome === 'known' ? String(member.name || '') : null,
      membershipStatus: outcome, imageObject: objectName,
      imageExpiresAt: hasImage ? new Date(date.getTime() + DAY_MS * 60).toISOString() : null,
      sourceMessageId: String(message.id || ''), processedAt: clock().toISOString()
    };
    // Event ledger/document writes must be atomic in adapter implementation; create-if-absent is required.
    await db.createEventIfAbsent(id, record);
    logger.info?.({ event: 'hikvision_event_processed', outcome, eventId: id });
    return { outcome, eventId: id };
  };
}

module.exports = { createAttendanceProcessor, parseMessage, classify, stableId, isTransient, DAY_MS };
