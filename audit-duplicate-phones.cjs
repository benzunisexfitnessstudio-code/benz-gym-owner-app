const { initializeApp, getApps, applicationDefault } =
  require('firebase-admin/app');

const { getFirestore } = require('firebase-admin/firestore');

if (getApps().length === 0) {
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
  console.log('READ-ONLY AUDIT — no Firestore writes.');

  const snapshot = await db
    .collection('gymData')
    .doc('members')
    .collection('items')
    .get();

  const groups = new Map();

  for (const document of snapshot.docs) {
    const m = document.data();
    const phone = normalizePhone(m.phone);

    if (!groups.has(phone)) groups.set(phone, []);

    groups.get(phone).push({
      id: document.id,
      name: m.name || '',
      phone: m.phone || '',
      plan: m.planName || '',
      start: m.start || '',
      expiry: m.expiry || '',
      fee: Number(m.fee || 0),
      paidTotal: Number(m.paidTotal || 0),
      pendingDue: Number(m.pendingDue || 0),
      createdAt: m.createdAt || '',
      createdByName: m.createdByName || '',
      renewedByName: m.renewedByName || ''
    });
  }

  const duplicates = [];
  const invalid = [];
  let uniqueValid = 0;

  for (const [phone, members] of groups) {
    if (phone.length !== 10) {
      invalid.push({ normalizedPhone: phone, members });
    } else {
      uniqueValid++;
      if (members.length > 1) {
        duplicates.push({ normalizedPhone: phone, members });
      }
    }
  }

  console.log('\n===== AUDIT SUMMARY =====');
  console.log('Total member documents:', snapshot.size);
  console.log('Unique valid phone numbers:', uniqueValid);
  console.log('Duplicate phone groups:', duplicates.length);
  console.log('Invalid/missing phone groups:', invalid.length);

  console.log('\n===== DUPLICATES =====');
  console.log(JSON.stringify(duplicates, null, 2));

  console.log('\n===== INVALID / MISSING PHONES =====');
  console.log(JSON.stringify(invalid, null, 2));

  console.log('\nAudit complete. No records were changed.');
}

main().catch(error => {
  console.error('AUDIT FAILED:', error);
  process.exitCode = 1;
});
