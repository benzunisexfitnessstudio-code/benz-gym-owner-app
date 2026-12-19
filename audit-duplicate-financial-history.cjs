const { initializeApp, getApps, applicationDefault } =
  require('firebase-admin/app');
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

async function main() {
  const [membersSnap, paymentsSnap, closuresSnap] = await Promise.all([
    db.collection('gymData/members/items').get(),
    db.collection('gymData/payments/items').get(),
    db.collection('gymData/duesClosures/items').get()
  ]);

  const groups = new Map();
  const payments = new Map();
  const closures = new Map();

  for (const d of paymentsSnap.docs) {
    const p = d.data();
    const id = p.memberId || '';
    if (!payments.has(id)) payments.set(id, []);
    payments.get(id).push({
      paymentId: d.id,
      amount: Number(p.amount || 0),
      date: p.date || '',
      method: p.method || '',
      reference: p.reference || '',
      notes: p.notes || ''
    });
  }

  for (const d of closuresSnap.docs) {
    const c = d.data();
    const id = c.memberId || '';
    if (!closures.has(id)) closures.set(id, []);
    closures.get(id).push({
      closureId: d.id,
      amount: Number(c.amount || 0),
      reason: c.reason || '',
      date: c.date || '',
      approvedBy: c.approvedBy || '',
      approvedByUid: c.approvedByUid || ''
    });
  }

  for (const d of membersSnap.docs) {
    const m = d.data();
    const phone = normalizePhone(m.phone);
    if (!groups.has(phone)) groups.set(phone, []);
    groups.get(phone).push({
      id: d.id,
      name: m.name || '',
      phone: m.phone || '',
      plan: m.planName || '',
      start: m.start || '',
      expiry: m.expiry || '',
      fee: Number(m.fee || 0),
      paidTotalCached: Number(m.paidTotal || 0),
      pendingDueCached: Number(m.pendingDue || 0),
      createdAt: m.createdAt || '',
      payments: payments.get(d.id) || [],
      closures: closures.get(d.id) || []
    });
  }

  const duplicateGroups = [...groups.entries()]
    .filter(([phone, docs]) => phone.length === 10 && docs.length > 1)
    .map(([phone, docs]) => ({
      normalizedPhone: phone,
      members: docs
    }));

  console.log('===== DUPLICATE GROUPS WITH FINANCIAL HISTORY =====');
  console.log(JSON.stringify(duplicateGroups, null, 2));

  console.log('\n===== COLLECTION TOTALS =====');
  console.log('Members:', membersSnap.size);
  console.log('Payments:', paymentsSnap.size);
  console.log('Dues closures:', closuresSnap.size);
  console.log('Duplicate groups:', duplicateGroups.length);

  console.log('\nREAD-ONLY AUDIT COMPLETE. NO DATA CHANGED.');
}

main().catch(error => {
  console.error('AUDIT FAILED:', error);
  process.exitCode = 1;
});
