# Hikvision attendance consumer: repository investigation

## Findings (2026-12-07)

The repository has extensive BENZ GYM app snapshots and Firebase Functions backups. The searched source tree contains no `attendance-consumer.js`, `createAttendanceProcessor`, `staging-maintenance.js`, Hikvision receiver implementation, Pub/Sub consumer, Hikvision event fixture, or receiver payload contract. `attendance-proxy.cjs` is a local Firebase emulator web proxy and is unrelated to Hikvision.

The repository therefore does not provide evidence for the receiver's actual Pub/Sub envelope, Hikvision event JSON/XML shape, multipart boundary or image part naming. No production message or cloud resource was inspected. The consumer must not be connected until the owner supplies a sanitized receiver fixture/contract and test-project subscription configuration.

## Existing application data model

Current `functions/index.js` uses `gymData/members/items/{membershipId}` for memberships and `gymData/permanentMembers/items/{BENZ…}` for permanent identity profiles. Memberships carry `permanentMemberId`, `name`, `phone`, `start`, and `expiry`; renewals preserve the existing permanent ID. Permanent ID creation and the phone index are managed by existing Functions. The consumer must be read-only against these collections and resolve device identity through a separately approved explicit mapping. Phone lookup is not a safe device mapping.

PT attendance is managed separately under `gymData/pt/.../ptAttendance`; this consumer does not touch it. No existing general gym-member check-in collection or image utility was found in the consumer-related source. Current app-level retention/cleanup cannot be inferred to cover new device images.

## Architecture decision

Keep the receiver as-is and run an independent Node 22 Cloud Run worker against only the test subscription. Implement the parser boundary conservatively with JSON fixture support and a pluggable decoder; the deployed adapter must be updated only after the receiver contract is obtained. Use dedicated collections `gymData/deviceAttendance/items`, `gymData/unresolvedDeviceEvents/items`, `gymData/deviceIdentityMappings/items` and `gymData/deviceEventLedger/items`, and bucket prefix `hikvision-checkins/`. Deterministic event IDs make writes/uploads idempotent. Image object names are event-derived, retention metadata is 60 days, and cleanup only deletes prefixed Storage objects, never Firestore documents.

Recognition semantics (success code, check-in vs check-out, heartbeat markers, event reference and image extraction) remain unverified until a sanitized receiver fixture is available. A successful Pub/Sub Cloud P2P/device connectivity path also remains unverified; Hik-Connect reachability alone does not establish event forwarding to the receiver.

## Missing inputs / safe test blockers

1. Sanitized Pub/Sub message exactly as published by the existing receiver, including multipart examples with and without an image.
2. Receiver's Hikvision event filtering and check-in/check-out rules.
3. Test project subscription and bucket names, plus owner-approved IAM/configuration.
4. Test-only member fixtures and explicit device identity mapping schema/values.

No cloud changes, deployments, live app changes, or production data access were performed during this investigation.
