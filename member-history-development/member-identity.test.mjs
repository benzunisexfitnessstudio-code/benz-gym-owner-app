import assert from 'node:assert/strict';

function allocateMemberId(sequence) {
  return 'BENZ' + String(sequence);
}

function createMembership(memberId, plan, actor, previous = null) {
  return {
    id: crypto.randomUUID(),
    memberId,
    planName: plan.name,
    fee: plan.fee,
    start: plan.start,
    expiry: plan.expiry,
    registeredByUid: previous
      ? previous.registeredByUid
      : actor.uid,
    registeredByName: previous
      ? previous.registeredByName
      : actor.name,
    renewedByUid: previous ? actor.uid : null,
    renewedByName: previous ? actor.name : null
  };
}

const firstId = allocateMemberId(450);
assert.equal(firstId, 'BENZ450');

const firstActor = {uid:'staff-1',name:'Ravi'};
const secondActor = {uid:'staff-2',name:'Meena'};

const first = createMembership(
  firstId,
  {name:'Monthly',fee:1500,start:'2026-01-01',expiry:'2026-01-31'},
  firstActor
);

const renewal = createMembership(
  firstId,
  {name:'Quarterly',fee:4000,start:'2026-02-01',expiry:'2026-04-30'},
  secondActor,
  first
);

assert.equal(first.memberId, renewal.memberId);
assert.equal(first.registeredByName, 'Ravi');
assert.equal(renewal.registeredByName, 'Ravi');
assert.equal(renewal.renewedByName, 'Meena');
assert.notEqual(first.id, renewal.id);

console.log('PASS: First permanent ID BENZ450');
console.log('PASS: Renewal retains permanent Member ID');
console.log('PASS: Separate membership history IDs');
console.log('PASS: Original registration attribution preserved');
console.log('PASS: Renewal staff attribution recorded');
