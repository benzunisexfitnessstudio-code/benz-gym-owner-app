# BENZ GYM Migration Review Package

Status: REVIEW ONLY — NOT APPROVED FOR PRODUCTION MIGRATION.

## Contents
- source-proposals/: corrected mapping proposal.
- MIGRATION-TEST-PLAN.md: disposable test procedure and acceptance criteria.
- ROLLBACK-AND-RECOVERY-PLAN.md: recovery safeguards.
- FINAL-APPROVAL-CHECKLIST.md: owner approval gates.
- PACKAGE-MANIFEST.json: source hashes and verified baseline counts.

## Verified baseline
- 132 original V3 profiles; 129 provisional profiles.
- 164 backup memberships and 164 original mappings.
- 178 payment transactions totalling INR 348,399.
- 14 dues closures totalling INR 14,198.
- 25 expenses totalling INR 284,347.
- 2 unmatched payments totalling INR 2,200.
- 3 unmatched testing closures totalling INR 2,498.
- Independent mapping audit: 25/25 checks passed.

## Important
The proposal contains audit-only helper fields such as preservedPaymentRefs
and preservedDuesClosureRefs. It is NOT a Firestore import payload.
Do not upload it directly to Firestore.

BENZ556's October correction (School - 1 Month, INR 1,000) is proposed
from the backup, not applied to any original or live record.

No Firebase/Firestore writes, Hosting deployment, or migration execution
are authorized by this package.
