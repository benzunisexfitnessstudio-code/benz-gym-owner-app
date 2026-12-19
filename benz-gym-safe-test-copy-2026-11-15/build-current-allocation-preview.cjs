const fs = require('fs');
const path = require('path');
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const DIR = __dirname;
const old = JSON.parse(fs.readFileSync(
  path.join(DIR, 'benz-member-id-allocation-owner-confirmed-preview.json'), 'utf8'
));

initializeApp({
  credential: applicationDefault(),
  projectId: 'benz-gym-owner-app-d9757'
});
const db = getFirestore();

const links = {
  '13a53c3e-d6e8-462f-be38-49ce95e8a230': 'BENZ451',
  '2af9c218-2fa5-4c4e-b1a0-e3408480a0ba': 'BENZ492',
  '336ca76b-5f2b-4bce-b2d4-85d2e9753877': 'BENZ455',
  '932c3409-4f42-4797-84d3-d07a97b50f1f': 'BENZ462',
  'cc9b6342-bede-4b40-be6c-66149d869bb8': 'BENZ542',
  'ef74c150-75bd-433a-9acb-7fce36c718b2': 'BENZ469'
};

(async () => {
  const snap = await db.collection('gymData').doc('members')
    .collection('items').get();

  const live = new Map(snap.docs.map(d => [d.id, d.data()]));
  const profiles = old.allocation.map(p => ({
    ...p,
    membershipRecords: [...(p.membershipRecords || [])]
  }));

  const profileById = new Map(profiles.map(p => [p.permanentMemberId, p]));
  const mapped = new Set();
  const stalePriorMappings = [];
  const backupOnly = [];

  for (const p of profiles) {
    p.membershipRecords = p.membershipRecords.filter(m => {
      if (live.has(m.legacyId)) {
        if (mapped.has(m.legacyId)) throw Error('Duplicate legacy mapping: ' + m.legacyId);
        mapped.add(m.legacyId);
        return true;
      }
      if (m.source === 'old_backup_only') {
        backupOnly.push({ permanentMemberId: p.permanentMemberId, ...m });
        return true;
      }
      stalePriorMappings.push({ permanentMemberId: p.permanentMemberId, ...m });
      return false;
    });
    p.membershipRecordCount = p.membershipRecords.length;
  }

  const missing = [...live].filter(([id]) => !mapped.has(id));
  const newRecords = [];

  for (const [legacyId, data] of missing) {
    const targetId = links[legacyId];
    if (targetId) {
      const target = profileById.get(targetId);
      if (!target) throw Error('Missing approved target profile: ' + targetId);
      target.membershipRecords.push({
        legacyId,
        name: data.name,
        phone: data.phone,
        planName: data.planName,
        start: data.start,
        expiry: data.expiry,
        fee: data.fee,
        createdAt: data.createdAt,
        source: 'current_firestore'
      });
      target.membershipRecordCount = target.membershipRecords.length;
      mapped.add(legacyId);
    } else {
      newRecords.push({ legacyId, data });
    }
  }

  newRecords.sort((a, b) =>
    String(a.data.createdAt || '').localeCompare(String(b.data.createdAt || '')) ||
    a.legacyId.localeCompare(b.legacyId)
  );

  let next = 569;
  for (const { legacyId, data } of newRecords) {
    const id = 'BENZ' + next++;
    if (profileById.has(id)) throw Error('Permanent ID already allocated: ' + id);

    const p = {
      canonicalLegacyId: legacyId,
      name: data.name,
      phone: data.phone,
      earliestRegistration: data.createdAt || '',
      earliestRegistrationSource: 'current_firestore',
      membershipRecordCount: 1,
      membershipRecords: [{
        legacyId,
        name: data.name,
        phone: data.phone,
        planName: data.planName,
        start: data.start,
        expiry: data.expiry,
        fee: data.fee,
        createdAt: data.createdAt,
        source: 'current_firestore'
      }],
      permanentMemberId: id
    };
    profiles.push(p);
    profileById.set(id, p);
    mapped.add(legacyId);
  }

  const allIds = profiles.map(p => p.permanentMemberId);
  if (new Set(allIds).size !== allIds.length) throw Error('Duplicate permanent IDs');
  if (mapped.size !== live.size) throw Error(`Mapping mismatch: ${mapped.size}/${live.size}`);

  for (const [id] of live) {
    const count = profiles.reduce((n, p) =>
      n + p.membershipRecords.filter(m => m.legacyId === id).length, 0);
    if (count !== 1) throw Error(`Membership ${id} mapped ${count} times`);
  }

  const result = {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    executionApproved: false,
    sourceProject: 'benz-gym-owner-app-d9757',
    liveMemberDocuments: live.size,
    existingAllocationPreservedThrough: 'BENZ568',
    newProfiles: newRecords.length,
    newIdRange: newRecords.length ? `BENZ569-BENZ${next - 1}` : null,
    totalPermanentProfiles: profiles.length,
    liveMembershipMappings: mapped.size,
    backupOnlyRecords: backupOnly,
    stalePriorMappings,
    ownerConfirmedIdentityLinks: links,
    allocation: profiles
  };

  const out = path.join(DIR, 'benz-current-allocation-preview.json');
  fs.writeFileSync(out, JSON.stringify(result, null, 2));

  console.log('PREVIEW CREATED:', out);
  console.log('Live membership documents:', live.size);
  console.log('Mapped live memberships:', mapped.size);
  console.log('New profiles:', newRecords.length);
  console.log('New ID range:', result.newIdRange);
  console.log('Total profiles:', profiles.length);
  console.log('Backup-only records preserved:', backupOnly.length);
  console.log('Stale prior mappings:', stalePriorMappings.length);
  console.log('Permanent IDs unique:', new Set(allIds).size === allIds.length);
  console.log('No Firestore writes performed.');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
