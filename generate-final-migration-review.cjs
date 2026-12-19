const fs = require('fs');

const previewFile = 'benz-member-id-allocation-final-preview.json';
const d = JSON.parse(fs.readFileSync(previewFile, 'utf8'));

if (
  d.validation?.result !== 'PASS' ||
  d.validationErrors?.length !== 0 ||
  d.allocation?.length !== 119 ||
  d.validation.checks.currentMembershipRecords !== 147
) {
  throw new Error('Preview validation failed. Report not generated.');
}

const lines = [];
const add = s => lines.push(s);

add('# BENZ GYM — Final Migration Review');
add('');
add('Generated: ' + new Date().toISOString());
add('Status: LOCAL REVIEW ONLY — NOT MIGRATED');
add('');
add('## 1. Member ID validation');
add('');
add('| Check | Result |');
add('|---|---:|');
add('| Live member documents | 147 |');
add('| Proposed permanent profiles | 119 |');
add('| Membership records | 147 |');
add('| Backup-only membership records | 1 |');
add('| Placeholder phone records | ' + d.placeholderPhones.length + ' |');
add('| Duplicate legacy IDs | ' + d.validation.checks.duplicateLegacyIds + ' |');
add('| Duplicate permanent IDs | 0 |');
add('| Validation errors | 0 |');
add('| Validation | PASS |');
add('');
add('Allocation policy: earliest registration date first.');
add('Proposed ID range: BENZ450–BENZ568.');
add('');
add('## 2. Proposed permanent member profiles');
add('');
add('| Permanent ID | Member | Phone | Membership records | Earliest registration |');
add('|---|---|---|---:|---|');

for (const p of d.allocation) {
  add(`| ${p.permanentMemberId} | ${p.name} | ${p.phone || 'Missing'} | ${p.membershipRecordCount} | ${p.earliestRegistration || ''} |`);
}

add('');
add('## 3. Membership history');
add('');
for (const p of d.allocation) {
  add(`### ${p.permanentMemberId} — ${p.name}`);
  add('');
  add(`Canonical legacy ID: ${p.canonicalLegacyId}`);
  add('');
  add('| Legacy ID | Plan | Start | Expiry | Fee | Source |');
  add('|---|---|---|---|---:|---|');
  for (const m of p.membershipRecords || []) {
    add(`| ${m.legacyId} | ${m.planName || ''} | ${m.start || ''} | ${m.expiry || ''} | ₹${Number(m.fee || 0)} | ${m.source || ''} |`);
  }
  add('');
}

add('## 4. Financial audit summary');
add('');
add('| Item | Result |');
add('|---|---:|');
add('| Payment records inspected | 163 |');
add('| Dues closure records | 5 |');
add('| Duplicate phone groups | 23 |');
add('| Known duplicate-group fees | ₹1,23,400 |');
add('| Known raw payment entries | ₹1,23,700 |');
add('| Adjusted genuine collections | ₹1,21,200 |');
add('| Known outstanding balance | ₹2,200 |');
add('');
add('### Known balance breakdown');
add('');
add('| Member | Outstanding |');
add('|---|---:|');
add('| Ravi | ₹700 |');
add('| Dharan | ₹500 |');
add('| Rani | ₹1,000 |');
add('| **Total** | **₹2,200** |');
add('');
add('### Confirmed payment adjustments');
add('');
add('- Vicky: exclude duplicate ₹1,500 payment from genuine collections; preserve its audit record.');
add('- Rani: ₹1,000 entry marked "Refund Rani 1000" is a refund, not a genuine collection.');
add('- Vicky: two membership records remain under one proposed permanent profile.');
add('- Rani and Jagadishwaran share a phone but remain separate people and profiles.');
add('- Ravi and Naveen share a placeholder phone but remain separate profiles.');
add('');
add('Note: ₹2,200 is the known outstanding subtotal from the reviewed duplicate groups, not a verified whole-gym outstanding total.');
add('');
add('## 5. Dues closure review');
add('');
add('| Member / record | Amount | Finding |');
add('|---|---:|---|');
add('| Ranjith | ₹2,000 | Waiver already reflected in cached balance |');
add('| Munna | ₹2,000 | Waiver already reflected in cached balance |');
add('| Call Me Sanz | ₹500 | Old ID; identity confirmed as Sanjeev Kumar |');
add('| Missing member 1 | ₹999 | Testing closure; member document not found |');
add('| Missing member 2 | ₹999 | Testing closure; member document not found |');
add('| **Total** | **₹6,498** | |');
add('');
add('Testing closure IDs:');
add('- f41abc6f-4f18-4abe-9e69-c103f4e56081');
add('- fdc73645-7d33-465a-92f4-9a85fe8ae7f1');
add('');
add('All closure records must be preserved for audit. The two missing-member testing closures must not be attached to guessed profiles.');
add('');
add('## 6. Identity decisions');
add('');
add('- Vicky: one person; canonical legacy ID c0762818-1f4a-44e1-9cd8-afd845555ef4; proposed BENZ497.');
add('- Call Me Sanz and Sanjeev Kumar: same person; canonical Sanjeev Kumar profile; proposed BENZ567.');
add('- Sanjeev, phone 8072275523: separate person; proposed BENZ568.');
add('- Bala, Moorthi and Sahana: proposed canonical profiles confirmed.');
add('- Divahar/Srihari, Rani/Jagadishwaran and Naveen/Ravi: retain separate profiles.');
add('- Other duplicate-phone identity decisions are documented in the project review history and must be retained.');
add('');
add('## 7. Items requiring attention');
add('');
add('- Review all 15 placeholder phone records before creating phone indexes.');
add('- Investigate the two missing-member ₹999 testing closures.');
add('- Review the complete payment ledger before claiming a whole-gym financial reconciliation.');
add('- Confirm final duplicate identity mapping before any live migration.');
add('- Preserve original registration staff attribution and per-renewal staff attribution.');
add('- Preserve every original payment and closure audit record.');
add('');
add('## 8. Migration status');
add('');
add('This document is a review report only.');
add('');
add('- No permanent IDs have been assigned in Firestore.');
add('- No members, payments or closures have been merged or deleted.');
add('- No Firestore writes have been performed.');
add('- No Authentication accounts have been changed.');
add('- No Hosting deployment has been performed.');
add('');
add('A separate explicit approval is required before any live migration.');

const output = 'BENZ-GYM-FINAL-MIGRATION-REVIEW.md';
fs.writeFileSync(output, lines.join('\n') + '\n');

console.log('REPORT GENERATED:', output);
console.log('Profiles:', d.allocation.length);
console.log('Membership records:', d.validation.checks.currentMembershipRecords);
console.log('Validation:', d.validation.result);
console.log('Firebase changed: NO');
