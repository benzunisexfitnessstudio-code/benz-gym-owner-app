# BENZ GYM Hikvision consumer (isolated test workspace)

## Current status

This implementation is an isolated, test-project-only scaffold around a **provisional normalized JSON receiver contract**. The repository contains no actual receiver source, published payload or Hikvision fixture. The adapter currently expects JSON fields `eventType`, `recognitionResult`/`success`, `deviceIdentity`, `eventTime`/`timestamp`, optional `eventReference`, `direction`, and optional base64 `checkInImageBase64`. These names and success rules must be reconciled with a sanitized test receiver fixture before Cloud Run test deployment. Multipart parsing is not implemented because no actual multipart envelope/boundary sample is available. This must not be called end-to-end compatible yet.

## Architecture

```mermaid
flowchart LR
  H[DS-K1T342MFWX-E1] --> R[Existing receiver, unchanged]
  R --> T[Test Pub/Sub topic]
  T --> S[Test subscription, DLQ policy]
  S --> C[Independent Node 22 consumer]
  C --> M[Explicit device identity mapping]
  M --> F[Member profile and membership, read-only]
  C --> A[Dedicated member device attendance]
  C --> U[Unresolved recognition audit]
  C --> B[Test Storage bucket, check-in JPEG only]
```

Cloud P2P/Hik-Connect may provide remote device connectivity, but it does not by itself prove that attendance events are forwarded to the receiver. The receiver's event subscription/callback configuration and the terminal's event upload settings need an actual delivery test on each intended Wi-Fi network. The consumer has no dependency on which internet connection the terminal uses, once the receiver demonstrably receives the event.

## Repository layout

- `src/processor.js`: validation, normalized event classification, idempotency and outcome records.
- `src/index.js`: Pub/Sub subscriber, Firestore/Storage adapters and health endpoints.
- `src/cleanup.js`: dry-run-by-default image cleanup limited to `hikvision-checkins/`.
- `test/processor.test.js`: isolated adapter-level fixture tests.
- `INVESTIGATION.md`: source and schema findings.

## Local setup and tests

Requirements: Node.js 22 and npm. Local test execution uses no Firebase credentials or network services.

```sh
cd hikvision-consumer-test
npm install
npm test
```

At authoring time, `node`/`npm` are unavailable in this environment, so the suite could not be executed here. No test result is claimed.

## Configuration / secrets

`GCP_PROJECT_ID` must equal `benz-gym-desktop-test-2026`; the application exits if it does not. Set `PUBSUB_SUBSCRIPTION` and `FIREBASE_STORAGE_BUCKET` to test-only resources. Cloud Run uses its attached test service account via Application Default Credentials; do not place service account keys in environment variables. Use Secret Manager only for any future receiver-specific shared secret, and grant access only in the test project. Current subscriber needs Pub/Sub subscriber, narrowly scoped Firestore access, and object create/read/delete access on the test bucket. The sample adapter queries membership records read-only and writes only its dedicated collections.

## Owner-run cloud configuration and test deployment

These commands create or modify **test-project** resources. Run only after approvals, a sanitized payload contract, test bucket, IAM and test-only identity fixtures are ready. Never substitute the production project or subscription.

Read-only context checks:

```sh
gcloud config get-value project
gcloud projects describe benz-gym-desktop-test-2026
gcloud pubsub subscriptions describe TEST_SUBSCRIPTION --project=benz-gym-desktop-2026
```

Create a test subscription only if the owner confirms the test topic name and DLQ design (modifies test project):

```sh
gcloud pubsub subscriptions create benz-member-attendance-events-test-sub \
  --project=benz-gym-desktop-test-2026 \
  --topic=TEST_TOPIC \
  --ack-deadline=60 \
  --dead-letter-topic=TEST_DEAD_LETTER_TOPIC \
  --max-delivery-attempts=8
```

Do not point it at the production topic. Configure bucket lifecycle/cleanup in test only. Configure Cloud Run service account grants narrowly in test project. Deploy from this folder after reconciling the receiver parser and setting test resources:

```sh
gcloud run deploy benz-hikvision-test-consumer \
  --project=benz-gym-desktop-test-2026 --region=asia-south1 \
  --source=. --service-account=TEST_CONSUMER_SERVICE_ACCOUNT \
  --min=1 --cpu=1 --no-cpu-throttling \
  --set-env-vars=GCP_PROJECT_ID=benz-gym-desktop-test-2026,PUBSUB_SUBSCRIPTION=TEST_SUBSCRIPTION,FIREBASE_STORAGE_BUCKET=TEST_BUCKET \
  --no-allow-unauthenticated
```

The Pub/Sub push/pull topology must be chosen consistently: this source currently uses a streaming pull subscriber, so Cloud Run must be configured for a continuously running instance (minimum instances 1, CPU always allocated) or replaced with a push handler before deployment. This operational configuration is not yet encoded.

## Retry, acknowledgement, monitoring

Success and recognized terminal-ignore events are acknowledged. Transient errors are nacked. Permanent malformed events are left unacknowledged for subscription redelivery/DLQ policy and operator recovery; they are never silently acknowledged. Structured logs omit member/device identity values and image data. `/healthz` and `/readyz` return process readiness. Pub/Sub delivery metrics and Cloud Run logs should be monitored. The current delivery-attempt cap only logs exhausted permanent failures; DLQ configuration is mandatory before deployment.

## Cleanup / retention

Images are named deterministically by event ID and carry `expiresAt` metadata at 60 days from the event timestamp. `cleanupExpiredImages` is dry-run by default and only deletes objects under `hikvision-checkins/`; it never touches Firestore. Schedule a test-only invocation after validating the parser and metadata, or use a bucket lifecycle rule based on object age as a secondary control. Attendance and unresolved-event Firestore history are retained independently.

## Manual mapping workflow design

An owner reviews `gymData/unresolvedDeviceEvents/items/{eventId}` and independently verifies a device identity. An authorized app/admin workflow should create `gymData/deviceIdentityMappings/items/{opaqueDeviceIdentity}` with `permanentMemberId`, `active`, actor, timestamp and audit reference. Reprocess/reconcile the unresolved event through an explicit audited operation. Do not use phone matching and do not create member profiles from device events. That UI/workflow is a design only and has not been implemented.

## Troubleshooting

- No delivery: verify terminal event upload/receiver configuration, then test receiver-to-test-topic publication; Hik-Connect status alone is insufficient.
- Consumer starts but no work: verify test project, subscription, service account and Pub/Sub subscriber role.
- Redelivery/DLQ: inspect structured failure reason and sanitized fixture; do not acknowledge malformed attendance silently.
- Missing image: obtain the receiver's multipart sample and implement its real parser; current base64 JSON support is only provisional.
- Unresolved records: check explicit mapping and permanent profile existence; never map by phone number.

## Backup and rollback

This consumer is a standalone folder and does not modify Firebase Functions, the live web app, or PT attendance code. Before test deployment, record the prior test Cloud Run revision and export test-only configuration. Roll back by routing test traffic to the prior revision or deleting only the test consumer service after stopping the test subscription consumer. Preserve Firestore records and Storage objects unless the owner separately approves test data cleanup. No production rollback action is part of this plan.

## Production readiness checklist

- [ ] Obtain and implement verified receiver JSON/multipart contract and recognition success/check-in rules.
- [ ] Add and verify emulator/local Pub/Sub integration tests, including restart/replay and ack/DLQ behavior.
- [ ] Fix/decide long-running Cloud Run pull worker operational configuration.
- [ ] Validate concurrent duplicate race: image write and Firestore claim need a durable processing lease/outbox strategy for crash consistency.
- [ ] Validate actual app schema and approve new attendance collections/rules/read paths.
- [ ] Approve test subscription, dead-letter topic, bucket, lifecycle and IAM.
- [ ] Verify terminal-to-receiver-to-test-Firestore flow over gym Wi-Fi, home Wi-Fi and hotspot.
- [ ] Review privacy/retention, alerts, runbook, backup and rollback.
- [ ] Explicit production authorization and separate deployment review.
