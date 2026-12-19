import json, re, hashlib
from pathlib import Path
from collections import Counter, defaultdict
from copy import deepcopy

ROOT = Path(".")
PLAN = ROOT / "benz-permanent-member-migration-plan-v3-review.json"
PROPOSAL = ROOT / "BENZ-GYM-MIGRATION-REVIEW-PACKAGE-2026-11-16/source-proposals/benz-mapping-transformation-proposal-2026-11-16-corrected.json"
SNAPSHOT = ROOT / "production-backups/live-firestore/benz-gym-firestore-v2-2026-11-15T13-50-02-304Z.json"
OUT = ROOT / "BENZ-GYM-MIGRATION-DRY-RUN-2026-11-16"

def load(path):
    if not path.exists():
        raise RuntimeError(f"Missing source file: {path}")
    return json.loads(path.read_text())

plan = load(PLAN)
proposal = load(PROPOSAL)
snapshot = load(SNAPSHOT)

profiles_source = plan["profiles"]
mappings_source = proposal["proposedMappings"]
source_docs = snapshot["records"]

if not isinstance(source_docs, list):
    raise RuntimeError("Unexpected Firestore snapshot structure")

# Confirm source counts and unique document paths.
paths = [d["path"] for d in source_docs]
if len(paths) != len(set(paths)):
    raise RuntimeError("Duplicate Firestore document paths in source snapshot")

counts = Counter(p.rsplit("/", 1)[0] for p in paths)

expected_counts = {
    "gymData/members/items": 164,
    "gymData/payments/items": 178,
    "gymData/expenses/items": 25,
    "gymData/duesClosures/items": 14,
    "gymData/plans/items": 16,
}

for collection, expected in expected_counts.items():
    if counts.get(collection, 0) != expected:
        raise RuntimeError(
            f"{collection}: expected {expected}, found {counts.get(collection, 0)}"
        )

# Final identity decisions approved by owner.
TARGET_REMAP = {
    "BENZ523": "BENZ470",
    "BENZ575": "BENZ556",
}
EXCLUDED_PROFILES = {"BENZ523", "BENZ575", "BENZ567"}

profiles_by_id = {
    p["permanentMemberId"]: deepcopy(p)
    for p in profiles_source
}

for required in ["BENZ470", "BENZ523", "BENZ556", "BENZ575", "BENZ567"]:
    if required not in profiles_by_id:
        raise RuntimeError(f"Required profile missing from plan: {required}")

# BENZ470 is the surviving Srihari profile.
profiles_by_id["BENZ470"]["phone"] = "8248120911"

# Remap the two approved duplicate identities.
mappings = deepcopy(mappings_source)
for m in mappings:
    old_target = m.get("permanentMemberId")
    if old_target in TARGET_REMAP:
        m["permanentMemberId"] = TARGET_REMAP[old_target]

if any(m.get("permanentMemberId") == "BENZ567" for m in mappings):
    raise RuntimeError("BENZ567 unexpectedly has a live mapping; manual review required")

legacy_ids = [m.get("legacyId") for m in mappings]
if len(mappings) != 164 or len(set(legacy_ids)) != 164 or None in legacy_ids:
    raise RuntimeError("Membership mappings are not 164 unique legacy IDs")

final_profiles = [
    p for pid, p in profiles_by_id.items()
    if pid not in EXCLUDED_PROFILES
]

profile_ids = {p["permanentMemberId"] for p in final_profiles}
if len(final_profiles) != 129 or len(profile_ids) != 129:
    raise RuntimeError(f"Expected 129 unique profiles, found {len(final_profiles)}")

if "BENZ523" in profile_ids or "BENZ575" in profile_ids or "BENZ567" in profile_ids:
    raise RuntimeError("An excluded profile remains in final profile list")

if "BENZ470" not in profile_ids or "BENZ556" not in profile_ids:
    raise RuntimeError("Primary merged profile is missing")

# Every membership mapping must point to a surviving profile.
for m in mappings:
    if m.get("permanentMemberId") not in profile_ids:
        raise RuntimeError(
            f"Mapping target is not a final profile: {m.get('permanentMemberId')}"
        )

# Index original Firestore documents by collection and ID.
docs_by_path = {d["path"]: d for d in source_docs}
members = {
    d["data"]["id"]: d
    for d in source_docs
    if d["path"].startswith("gymData/members/items/")
}
payments = {
    d["data"]["id"]: d
    for d in source_docs
    if d["path"].startswith("gymData/payments/items/")
}
closures = {
    d["data"]["id"]: d
    for d in source_docs
    if d["path"].startswith("gymData/duesClosures/items/")
}

if len(members) != 164:
    raise RuntimeError("Membership source IDs are missing or duplicated")

# Synchronize embedded profile history with original Firestore membership data.
# This corrects stale proposal metadata without changing source documents.
for m in mappings:
    original = members[m["legacyId"]]["data"]
    for key in ["name", "phone", "planName", "start", "expiry", "fee", "createdAt"]:
        if key in original:
            m[key] = original[key]

if set(members) != set(legacy_ids):
    missing = sorted(set(members) - set(legacy_ids))
    extra = sorted(set(legacy_ids) - set(members))
    raise RuntimeError(
        f"Membership mapping mismatch. Unmapped={missing}; unknown={extra}"
    )

# Validate the two Srihari source memberships and their payment references.
srihari_ids = {
    "5d4a747e-1025-48c5-b28b-96065d544dfa",
    "73b0eb1f-7957-473b-8522-17bc66153d16",
}
srihari_mappings = [m for m in mappings if m["legacyId"] in srihari_ids]

if len(srihari_mappings) != 2 or any(
    m["permanentMemberId"] != "BENZ470" for m in srihari_mappings
):
    raise RuntimeError("Srihari merge mapping validation failed")

for legacy_id in srihari_ids:
    if members[legacy_id]["data"].get("phone") != "8248120911":
        raise RuntimeError(f"Unexpected original Srihari phone: {legacy_id}")

# Validate every referenced payment and closure without changing them.
for m in mappings:
    for ref in m.get("preservedPaymentRefs", []):
        if ref not in payments:
            raise RuntimeError(f"Missing referenced payment: {ref}")
    for ref in m.get("preservedDuesClosureRefs", []):
        if ref not in closures:
            raise RuntimeError(f"Missing referenced dues closure: {ref}")

# Construct permanent profile documents from the reviewed plan.
mapping_by_target = defaultdict(list)
for m in mappings:
    mapping_by_target[m["permanentMemberId"]].append(deepcopy(m))

profile_documents = []
for p in final_profiles:
    pid = p["permanentMemberId"]
    rows = sorted(mapping_by_target[pid], key=lambda x: x["legacyId"])

    profile_data = {
        "id": pid,
        "name": p["name"],
        "phone": p.get("phone", ""),
        "createdAt": p.get("earliestRegistration", ""),
        "canonicalLegacyId": p.get("canonicalLegacyId", ""),
        "membershipRecordCount": len(rows),
        "membershipRecords": rows,
    }

    profile_documents.append({
        "path": f"gymData/permanentMembers/items/{pid}",
        "data": profile_data,
    })

# Verify every embedded membership history field matches its original record.
for profile_doc in profile_documents:
    for row in profile_doc["data"]["membershipRecords"]:
        original = members[row["legacyId"]]["data"]
        for key in ["name", "phone", "planName", "start", "expiry", "fee", "createdAt"]:
            if key in original and row.get(key) != original[key]:
                raise RuntimeError(
                    f"Embedded profile history mismatch: {row['legacyId']}.{key}"
                )

# Construct membership documents. Original fields remain unchanged;
# only permanentMemberId is added or corrected.
mapping_by_legacy = {m["legacyId"]: m for m in mappings}
migrated_documents = []

for source in source_docs:
    doc = deepcopy(source)

    if doc["path"].startswith("gymData/members/items/"):
        legacy_id = doc["data"]["id"]
        doc["data"]["permanentMemberId"] = (
            mapping_by_legacy[legacy_id]["permanentMemberId"]
        )

    migrated_documents.append(doc)

# Build phone indexes only for unique, non-placeholder phone numbers.
def normalize_phone(value):
    digits = re.sub(r"\D", "", str(value or ""))
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits if re.fullmatch(r"\d{10}", digits) else ""

phone_groups = defaultdict(list)
for p in final_profiles:
    phone = normalize_phone(p.get("phone"))
    if phone:
        phone_groups[phone].append(p["permanentMemberId"])

phone_collisions = {
    phone: ids for phone, ids in phone_groups.items() if len(ids) > 1
}

phone_indexes = []
for phone, ids in sorted(phone_groups.items()):
    if len(ids) != 1 or phone.startswith("000"):
        continue

    pid = ids[0]
    phone_indexes.append({
        "path": "gymData/memberPhoneIndex/items/" +
                hashlib.sha256(phone.encode()).hexdigest(),
        "data": {
            "normalizedPhone": phone,
            "permanentMemberId": pid,
        },
    })

# Confirm merged membership counts.
target_counts = Counter(m["permanentMemberId"] for m in mappings)
if target_counts["BENZ470"] != 2:
    raise RuntimeError("BENZ470 must have exactly two historical memberships")
if target_counts["BENZ556"] != 2:
    raise RuntimeError("BENZ556 must have exactly two historical memberships")
if target_counts["BENZ523"] or target_counts["BENZ575"]:
    raise RuntimeError("Merged profile IDs still appear as mapping targets")

# Counter baseline: next allocated ID should be BENZ582.
numbers = [
    int(p["permanentMemberId"][4:])
    for p in final_profiles
    if re.fullmatch(r"BENZ[1-9]\d*", p["permanentMemberId"])
]
if max(numbers) != 581:
    raise RuntimeError(f"Expected maximum permanent ID 581, found {max(numbers)}")

counter_document = {
    "path": "gymData/memberIdCounter/items/current",
    "data": {"prefix": "BENZ", "lastNumber": 581},
}

# Verify financial and non-membership source documents are unchanged.
financial_collections = [
    "gymData/payments/items",
    "gymData/expenses/items",
    "gymData/duesClosures/items",
    "gymData/plans/items",
    "gymData/attendance/items",
    "gymData/attendanceState/items",
    "gymData/staffAccess/items",
]

for collection in financial_collections:
    original = [d for d in source_docs if d["path"].startswith(collection + "/")]
    copied = [d for d in migrated_documents if d["path"].startswith(collection + "/")]
    if original != copied:
        raise RuntimeError(f"Source preservation check failed: {collection}")

# Confirm every original membership still exists and retains its original fields.
for legacy_id, original_doc in members.items():
    migrated = next(
        d for d in migrated_documents
        if d["path"] == original_doc["path"]
    )
    for key, value in original_doc["data"].items():
        if migrated["data"].get(key) != value:
            raise RuntimeError(
                f"Original membership field changed: {legacy_id}.{key}"
            )

# Create payload and validation report locally only.
OUT.mkdir(parents=True, exist_ok=True)

payload = {
    "mode": "DRY_RUN_ONLY",
    "projectId": "demo-benz-gym-permanent-id",
    "sourceSnapshot": str(SNAPSHOT),
    "documents": migrated_documents,
    "permanentProfiles": profile_documents,
    "phoneIndexes": phone_indexes,
    "counter": counter_document,
    "executionApproved": False,
    "firestoreWritePerformed": False,
    "hostingDeploymentPerformed": False,
}

(OUT / "migration-payload-DRY-RUN.json").write_text(
    json.dumps(payload, indent=2, ensure_ascii=False)
)

report = {
    "status": "DRY_RUN_VALIDATION_PASSED",
    "sourceSnapshotSHA256": hashlib.sha256(SNAPSHOT.read_bytes()).hexdigest(),
    "originalFirestoreDocuments": len(source_docs),
    "finalPermanentProfiles": len(profile_documents),
    "membershipMappings": len(mappings),
    "membershipDocuments": len(members),
    "paymentDocumentsPreserved": len(payments),
    "expenseDocumentsPreserved": counts["gymData/expenses/items"],
    "duesClosureDocumentsPreserved": len(closures),
    "plansPreserved": counts["gymData/plans/items"],
    "attendanceDocumentsPreserved": counts["gymData/attendance/items"],
    "attendanceStateDocumentsPreserved": counts["gymData/attendanceState/items"],
    "staffAccessDocumentsPreserved": counts["gymData/staffAccess/items"],
    "BENZ470Memberships": target_counts["BENZ470"],
    "BENZ556Memberships": target_counts["BENZ556"],
    "BENZ523ProfileExcluded": True,
    "BENZ575ProfileExcluded": True,
    "BENZ567ProfileExcluded": True,
    "SrihariMembershipsMappedToBENZ470": sorted(srihari_ids),
    "SrihariPaymentReferences": sorted({
        ref for m in srihari_mappings
        for ref in m.get("preservedPaymentRefs", [])
    }),
    "phoneIndexCandidates": len(phone_indexes),
    "phoneCollisionsNotIndexed": phone_collisions,
    "counterLastNumber": 581,
    "nextExpectedPermanentMemberId": "BENZ582",
    "originalFinancialCollectionsUnchanged": True,
    "originalMembershipFieldsPreserved": True,
    "embeddedProfileHistoryMatchesOriginalMemberships": True,
    "sourceFilesModified": False,
    "firestoreWritesPerformed": False,
    "hostingDeploymentPerformed": False,
    "executionApproved": False,
}

(OUT / "validation-report.json").write_text(
    json.dumps(report, indent=2, ensure_ascii=False)
)

print("\n===== DRY-RUN SUCCESS =====")
print(json.dumps(report, indent=2, ensure_ascii=False))
print("\nCreated locally:")
print(OUT / "migration-payload-DRY-RUN.json")
print(OUT / "validation-report.json")
print("\nNO FIRESTORE WRITES. NO HOSTING DEPLOYMENT.")
