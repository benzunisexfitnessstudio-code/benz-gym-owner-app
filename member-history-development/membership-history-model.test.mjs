import assert from 'node:assert/strict';

function calculateLifetimeBalance(history, payments, closures) {
  const totalFees = history.reduce(
    (sum, item) => sum + Number(item.fee || 0), 0
  );

  const netPayments = payments.reduce((sum, item) => {
    const amount = Number(item.amount || 0);
    const kind = item.entryType || 'payment';

    if (item.auditStatus === 'duplicate' ||
        item.auditStatus === 'testing') return sum;

    if (kind === 'refund') return sum - amount;
    if (kind === 'payment') return sum + amount;
    return sum;
  }, 0);

  const totalWaived = closures.reduce(
    (sum, item) => sum + Number(item.amount || 0), 0
  );

  const netSettled = netPayments + totalWaived;

  return {
    totalFees,
    netPayments,
    totalWaived,
    outstandingDue: Math.max(0, totalFees - netSettled),
    creditBalance: Math.max(0, netSettled - totalFees)
  };
}

// Example: two memberships, one payment history and one waiver.
const history = [
  { id: 'H1', memberId: 'member-1', fee: 1500 },
  { id: 'H2', memberId: 'member-1', fee: 4000 }
];

const payments = [
  { amount: 3000, entryType: 'payment' }
];

const closures = [
  { amount: 500 }
];

const result = calculateLifetimeBalance(history, payments, closures);

assert.deepEqual(result, {
  totalFees: 5500,
  netPayments: 3000,
  totalWaived: 500,
  outstandingDue: 2000,
  creditBalance: 0
});

// A refund reduces genuine collections.
const refundResult = calculateLifetimeBalance(
  history,
  [...payments, { amount: 1000, entryType: 'refund' }],
  closures
);
assert.equal(refundResult.outstandingDue, 3000);

// Duplicate and testing entries must not count as collections.
const auditResult = calculateLifetimeBalance(
  history,
  [
    ...payments,
    { amount: 1500, entryType: 'payment', auditStatus: 'duplicate' },
    { amount: 999, entryType: 'payment', auditStatus: 'testing' }
  ],
  closures
);
assert.equal(auditResult.netPayments, 3000);
assert.equal(auditResult.outstandingDue, 2000);

// A payment exceeding total charges creates a credit, not negative dues.
const creditResult = calculateLifetimeBalance(
  [{ fee: 1000 }],
  [{ amount: 1500, entryType: 'payment' }],
  []
);
assert.equal(creditResult.outstandingDue, 0);
assert.equal(creditResult.creditBalance, 500);

console.log('PASS: Lifetime membership balance tests');
console.log('PASS: Refund calculation');
console.log('PASS: Duplicate and testing exclusion');
console.log('PASS: Credit balance calculation');
console.log('Sample result:', result);
