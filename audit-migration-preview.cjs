const fs = require('fs');
const {
  initializeApp,
  getApps,
  applicationDefault
} = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

if (!getApps().length) {
  initializeApp({
    credential: applicationDefault(),
    projectId: 'benz-gym-owner-app-d9757'
  });
}

const db = getFirestore();

function normalizePhone(phone) {
  let n = String(phone || '').replace(/\D/g, '');
  if (n.length === 11 && n.startsWith('0')) n = n.slice(1);
  if (n.length === 12 && n.startsWith('91')) n = n.slice(2);
  return n;
}

function clean(value) {
  if (value === null || value === undefined) return value;
  if (value && typeof value.toDate === 'function') {
    return value.toDate().toISOString();
  }
  if (Array.isArray(value)) return value.map(clean);
  if (typeof value === 'object') {
    const result = {};
    for (const [key, val] of Object.entries(value)) {
      result[key] = clean(val);
    }
    return result;
  }
  return value;
}

async function main() {
  console.log('READ-ONLY MIGRATION PREVIEW AUDIT');
  console.log('Project: benz-gym-owner-app-d9757');
  console.log('No Firestore writes will be performed.');

  const [membersSnap, paymentsSnap, closuresSnap, historySnap] =
    await Promise.all([
      db.collection('gymData/members/items').get(),
      db.collection('gymData/payments/items').get(),
      db.collection('gymData/duesClosures/items').get(),
      db.collection('gymData/membershipHistory/items').get()
    ]);

  const groups = new Map();
  const memberIds = new Set();

  for (const d of membersSnap.docs) {
    const m = clean(d.data());
    const phone = normalizePhone(m.phone);

    if (!groups.has(phone)) groups.set(phone, []);

    groups.get(phone).push({
      id: d.id,
      ...m
    });
  }

  const duplicateGroups = [];

  for (const [phone, members] of groups) {
    if (phone.length === 10 && members.length > 1) {
      for (const m of members) memberIds.add(m.id);
      duplicateGroups.push({ normalizedPhone: phone, members });
    }
  }

  const invalidGroups = [];

  for (const [phone, members] of groups) {
    if (phone.length !== 10) {
      invalidGroups.push({ normalizedPhone: phone, members });
    }
  }

  const payments = paymentsSnap.docs
    .map(d => ({ id: d.id, ...clean(d.data()) }))
    .filter(p => memberIds.has(p.memberId));

  const closures = closuresSnap.docs
    .map(d => ({ id: d.id, ...clean(d.data()) }));

  const relevantClosures = closures.filter(c =>
    memberIds.has(c.memberId)
  );

  const history = historySnap.docs
    .map(d => ({ id: d.id, ...clean(d.data()) }))
    .filter(h =>
      memberIds.has(h.memberId) ||
      duplicateGroups.some(g =>
        g.members.some(m => m.id === h.memberId)
      )
    );

  const report = {
    generatedAt: new Date().toISOString(),
    projectId: 'benz-gym-owner-app-d9757',
    readOnly: true,
    summary: {
      totalMemberDocuments: membersSnap.size,
      totalPaymentDocuments: paymentsSnap.size,
      totalDuesClosureDocuments: closuresSnap.size,
      totalMembershipHistoryDocuments: historySnap.size,
      duplicatePhoneGroups: duplicateGroups.length,
      memberDocumentsInDuplicateGroups: memberIds.size,
      invalidPhoneGroups: invalidGroups.length,
      paymentsForDuplicateGroups: payments.length,
      closuresForDuplicateGroups: relevantClosures.length
    },
    duplicateGroups,
    invalidPhoneGroups: invalidGroups,
    paymentsForDuplicateGroups: payments,
    allDuesClosures: closures,
    membershipHistoryForDuplicateGroups: history
  };

  const output = 'duplicate-migration-preview.json';
  fs.writeFileSync(output, JSON.stringify(report, null, 2));

  console.log('\n===== REPORT SUMMARY =====');
  console.log(JSON.stringify(report.summary, null, 2));
  console.log('\nSaved local report:', output);
  console.log('Firestore records changed: 0');
  console.log('Firestore records deleted: 0');
  console.log('Audit complete.');
}

main().catch(error => {
  console.error('AUDIT FAILED:', error);
  process.exitCode = 1;
});
