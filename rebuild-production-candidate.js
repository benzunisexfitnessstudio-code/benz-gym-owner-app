const fs = require("fs");
const crypto = require("crypto");

const BACKUP = "production-backups/firestore-final-20261115-205449/firestore-export.json";
const OLD = "benz-gym-safe-test-copy-2026-11-15/BENZ-GYM-MIGRATION-DRY-RUN-2026-11-16/migration-payload-DRY-RUN.json";
const OUTPUT = "production-backups/BENZ-GYM-PRODUCTION-CANDIDATE-DRY-RUN.json";

const backup = JSON.parse(fs.readFileSync(BACKUP, "utf8"));
const old = JSON.parse(fs.readFileSync(OLD, "utf8"));

function phone(v) {
  let n = String(v || "").replace(/\D/g, "");
  if (n.length === 12 && n.startsWith("91")) n = n.slice(2);
  return n;
}

function fail(message) {
  throw new Error("VALIDATION STOP: " + message);
}

if (backup.projectId !== "benz-gym-owner-app-d9757") fail("Wrong backup project");
if (backup.records.length !== 416) fail("Expected 416 backup records");
if (old.permanentProfiles.length !== 129) fail("Expected 129 profiles");

const liveMembers = new Map(
  backup.records
    .filter(x => x.path.startsWith("gymData/members/items/"))
    .map(x => [x.path.split("/").pop(), x.data])
);

const mapping = new Map();

for (const doc of old.documents) {
  if (!doc.path.startsWith("gymData/members/items/")) continue;
  const id = doc.path.split("/").pop();
  const permanentId = doc.data.permanentMemberId;

  if (!permanentId) fail("Missing permanent ID mapping for " + id);
  if (mapping.has(id)) fail("Duplicate mapping for " + id);

  mapping.set(id, permanentId);
}

if (mapping.size !== 164) fail("Expected 164 membership mappings");

const profiles = old.permanentProfiles.map(item => {
  const profile = JSON.parse(JSON.stringify(item));
  const d = profile.data;

  const canonical = liveMembers.get(d.canonicalLegacyId);

  if (!canonical) {
    if (d.id !== "BENZ568") {
      fail("Unexpected missing canonical record for " + d.id);
    }
    if ((d.membershipRecords || []).length !== 0) {
      fail("BENZ568 should remain profile-only");
    }
    d.membershipRecordCount = 0;
    return profile;
  }

  if (phone(d.phone) !== phone(canonical.phone)) {
    fail("Canonical phone mismatch for " + d.id);
  }

  // Canonical profile name follows its actual live canonical membership.
  d.name = canonical.name;

  const rebuiltHistory = [];

  for (const previous of d.membershipRecords || []) {
    const original = liveMembers.get(previous.legacyId);

    if (!original) fail("Missing history membership " + previous.legacyId);

    if (mapping.get(previous.legacyId) !== d.id) {
      fail("Membership/profile mapping conflict: " + previous.legacyId);
    }

    rebuiltHistory.push({
      ...previous,
      permanentMemberId: d.id,
      legacyId: previous.legacyId,
      name: original.name,
      phone: original.phone,
      planName: original.planName,
      start: original.start,
      expiry: original.expiry,
      fee: original.fee,
      createdAt: original.createdAt
    });
  }

  d.membershipRecords = rebuiltHistory;
  d.membershipRecordCount = rebuiltHistory.length;

  return profile;
});

const historyIds = profiles.flatMap(x =>
  (x.data.membershipRecords || []).map(h => h.legacyId)
);

if (historyIds.length !== 164) fail("Expected 164 history entries");
if (new Set(historyIds).size !== 164) fail("Duplicate history membership IDs");

for (const id of liveMembers.keys()) {
  if (!mapping.has(id)) fail("Membership has no permanent ID: " + id);
}

const documents = backup.records.map(record => {
  const copy = JSON.parse(JSON.stringify(record));

  if (copy.path.startsWith("gymData/members/items/")) {
    const id = copy.path.split("/").pop();
    copy.data.permanentMemberId = mapping.get(id);
  }

  return {
    path: copy.path,
    data: copy.data
  };
});

const sourceHash = crypto
  .createHash("sha256")
  .update(fs.readFileSync(BACKUP))
  .digest("hex");

const candidate = {
  mode: "PRODUCTION_CANDIDATE_DRY_RUN",
  projectId: backup.projectId,
  sourceSnapshot: BACKUP,
  sourceSnapshotSHA256: sourceHash,
  documents,
  permanentProfiles: profiles,
  phoneIndexes: old.phoneIndexes,
  counter: old.counter,
  executionApproved: false,
  firestoreWritePerformed: false,
  hostingDeploymentPerformed: false
};

fs.writeFileSync(OUTPUT, JSON.stringify(candidate, null, 2));

console.log("CANDIDATE CREATED:", OUTPUT);
console.log("Original documents:", documents.length);
console.log("Permanent profiles:", profiles.length);
console.log("Membership mappings:", mapping.size);
console.log("History entries:", historyIds.length);
console.log("Phone indexes:", candidate.phoneIndexes.length);
console.log("Next expected ID: BENZ582");
console.log("Execution approved:", candidate.executionApproved);
console.log("Firestore writes:", candidate.firestoreWritePerformed);
console.log("Backup SHA256:", sourceHash);
