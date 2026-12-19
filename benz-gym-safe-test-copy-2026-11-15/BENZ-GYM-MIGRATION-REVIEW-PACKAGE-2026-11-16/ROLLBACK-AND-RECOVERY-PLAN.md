# Rollback and Recovery Plan

This is a plan only. This package has not created a production backup or
performed a production restore.

## Before any future production change
1. Obtain separate explicit owner approval.
2. Create a fresh owner-controlled Firestore export/backup using a method
   compatible with the project's actual configuration.
3. Verify that the backup is readable and can be restored before proceeding.
4. Record the current Hosting release and retain the deployed artifact.
5. Record collection counts, unique IDs, hashes and financial totals.
6. Identify the recovery operator and approved maintenance window.
7. Stop if a verified restore point is unavailable.

## Stop conditions
Stop if any unexpected count change, missing/duplicate ID, payment or closure
reference change, identity mismatch, owner-only security failure, or unplanned
billing requirement occurs.

## Recovery sequence — only after separate authorization
1. Pause further writes and disable the migration job.
2. Preserve logs and failed outputs.
3. Restore Firestore from the verified pre-migration backup using the approved
   procedure for its actual export format.
4. Restore the previous Hosting release if deployment is implicated.
5. Recheck counts, IDs, financial totals, authentication and application flows.
6. Reconcile legitimate writes made after the backup; do not blindly overwrite.
7. Obtain owner confirmation before resuming normal operation.

Firestore restoration and Hosting rollback are separate operations.
Rollback can overwrite legitimate post-backup activity; reconciliation is
mandatory. No production rollback has been tested.
