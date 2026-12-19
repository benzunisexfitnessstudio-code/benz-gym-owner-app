# Final Production Approval Checklist

All items remain unchecked until explicitly reviewed and approved.

## Data and identity
- [ ] Verify the 129-profile count using the actual transformation code.
- [ ] Review the complete 164-membership before/after crosswalk.
- [ ] Approve BENZ523 historical mapping treatment; do not restore/merge profile.
- [ ] Approve BENZ567 audit-only exception treatment.
- [ ] Approve BENZ575 consolidation into BENZ556 with both memberships retained.
- [ ] Decide separately whether to apply BENZ556 October correction.

## Financial records
- [ ] Verify 178 payments / INR 348,399 retained.
- [ ] Verify 14 closures / INR 14,198 retained.
- [ ] Verify 25 expenses / INR 284,347 retained.
- [ ] Approve presentation of 2 unmatched payments / INR 2,200.
- [ ] Approve presentation of 3 unmatched closures / INR 2,498.
- [ ] Confirm MAHADEVAN INR 1 overpayment annotation.
- [ ] Confirm Vicky INR 1,500 duplicate-entry annotation; retain both transactions.

## Technical
- [ ] Review actual transformation code; do not import audit helper fields.
- [ ] Pass all disposable-environment tests.
- [ ] Verify owner-only Authentication and Firestore rules.
- [ ] Confirm Spark-plan compatibility and no unapproved billing upgrade.
- [ ] Rehearse backup restoration and Hosting rollback.
- [ ] Verify final hashes, counts and financial totals.

## Explicit production authorization
- [ ] Approve exact code/version and data transformation.
- [ ] Approve exact production project and deployment window.
- [ ] Approve verified rollback point and recovery operator.
- [ ] Explicitly authorize production Firestore writes.
- [ ] Explicitly authorize Hosting deployment, if required.

Owner signature: ______________________
Approval date/time (IST): ______________________
Approved code/version hash: ______________________
Approved scope: ______________________

Until approvals are explicit, production migration is not authorized.
