# Migration Test Plan

## Stage 1 — Isolated environment
1. Keep production untouched.
2. Use Firebase Emulator Suite or a separate disposable test project.
3. Do not point test code at production.
4. Do not enable Blaze billing or paid services without separate approval.
5. Use copies of the source data only.

## Stage 2 — Transformation implementation
1. Translate approved rules into the application's actual schema.
2. Do not import the proposal JSON directly; helper reference arrays are audit metadata.
3. Retain all 164 legacy membership IDs.
4. Propose only the BENZ575-to-BENZ556 target reassignment.
5. Retain BENZ523's historical mapping without restoring its deleted profile or merging it into BENZ522.
6. Keep BENZ567's unmatched owner-test reference audit-only; do not invent a mapping.
7. Preserve both Elayaraja membership periods and payment references.
8. Treat BENZ556's October plan/fee correction as a separate approval.
9. Preserve all payments, closures and expenses.

## Stage 3 — Acceptance tests
- Result contains 129 intended profile identities.
- All 164 membership IDs are represented exactly once.
- No duplicate permanent, legacy, payment, closure or expense IDs.
- BENZ556 retains both Elayaraja memberships and original payments.
- BENZ523 and BENZ522 remain separate identities.
- BENZ567 remains an audit-only owner-test exception.
- All 178 payments and INR 348,399 are preserved.
- All 14 dues closures and INR 14,198 are preserved.
- All 25 expenses and INR 284,347 are preserved.
- Two unmatched payments (INR 2,200) remain unresolved and retained.
- Three unmatched testing closures (INR 2,498) remain retained.
- MAHADEVAN's INR 1 overpayment and Vicky's INR 1,500 duplicate-entry
  classification remain audit annotations; do not delete transactions.
- Member search, history, renewals, payments, dues, reports and backup/export
  screens show consistent results.
- Owner-only authentication and Firestore security rules pass.

## Stage 4 — Rehearsal
1. Run twice from fresh disposable copies and compare outputs.
2. Reconcile all IDs and financial totals independently.
3. Restore the pre-test snapshot in the disposable environment.
4. Resolve all failures and repeat.
5. Obtain explicit owner approval for the exact code, data changes and window.
