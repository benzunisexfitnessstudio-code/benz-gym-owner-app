import json
from pathlib import Path
from datetime import datetime, timezone

preview = json.loads(Path("benz-member-id-allocation-owner-confirmed-preview.json").read_text())
backup = json.loads(Path("production-backups/live-firestore/benz-gym-firestore-2026-11-11T12-47-26-950Z.json").read_text())
testing = json.loads(Path("benz-testing-records-review.json").read_text())

profiles = preview["allocation"]
records = backup["records"]
live_members = records["members"]
live_by_id = {m["id"]: m for m in live_members}

genuine_profiles = [p for p in profiles if p["permanentMemberId"] != "BENZ567"]
testing_profile = next(p for p in profiles if p["permanentMemberId"] == "BENZ567")

genuine_memberships = []
testing_memberships = []
backup_only_memberships = []

for profile in profiles:
    for item in profile["membershipRecords"]:
        legacy_id = item["legacyId"]
        source = item.get("source")
        original = live_by_id.get(legacy_id)

        entry = {
            "permanentMemberId": profile["permanentMemberId"],
            "legacyMembershipId": legacy_id,
            "source": source,
            "name": item.get("name"),
            "planName": item.get("planName"),
            "start": item.get("start"),
            "expiry": item.get("expiry"),
            "fee": item.get("fee")
        }

        if source == "old_backup_only":
            backup_only_memberships.append(entry)

        if profile["permanentMemberId"] == "BENZ567":
            if original is not None:
                entry["originalDocument"] = original
            testing_memberships.append(entry)
        elif source == "current_firestore":
            if original is None:
                raise ValueError(f"Missing live membership: {legacy_id}")
            entry["originalDocument"] = original
            genuine_memberships.append(entry)
        else:
            raise ValueError(f"Unexpected source: {source} for {legacy_id}")

current_ids_in_plan = {
    x["legacyMembershipId"]
    for x in genuine_memberships + testing_memberships
    if x["source"] == "current_firestore"
}
all_preview_ids = {
    x["legacyMembershipId"]
    for x in genuine_memberships + testing_memberships
}

testing_payment_ids = [x["recordId"] for x in testing["testingPayments"]]
testing_closure_ids = [x["recordId"] for x in testing["testingDuesClosures"]]

plan = {
    "app": "BENZ GYM Permanent Member Migration Plan",
    "planVersion": 1,
    "generatedAt": datetime.now(timezone.utc).isoformat(),
    "readOnly": True,
    "executionApproved": False,
    "sourceProject": backup.get("projectId"),
    "sourceBackupDate": backup.get("exportedAt"),
    "identityRule": {
        "sameVerifiedPhoneSamePerson": "reuse existing permanent ID",
        "samePhoneDifferentName": "require owner confirmation",
        "placeholderOrEmptyPhone": "manual identity review",
        "confirmedSharedPhoneExceptions": [
            "Divahar / Srihari",
            "Rani / Jagadishwaran",
            "Naveen / Ravi"
        ]
    },
    "genuineProfiles": genuine_profiles,
    "genuineMemberships": genuine_memberships,
    "testingProfile": {
        "profile": testing_profile,
        "memberships": testing_memberships,
        "classification": "testing; excluded from genuine-member migration"
    },
    "backupOnlyMemberships": backup_only_memberships,
    "financialPreservation": {
        "payments": records["payments"],
        "duesClosures": records["duesClosures"],
        "testingPaymentIds": testing_payment_ids,
        "testingDuesClosureIds": testing_closure_ids,
        "originalFinancialReferencesChanged": False
    },
    "otherCollectionsPreserved": {
        "plans": records["plans"],
        "expenses": records["expenses"],
        "staffAccess": records["staffAccess"],
        "attendance": records["attendance"],
        "attendanceState": None,
        "attendanceStateNote": "Not present in source snapshot; historical state not invented."
    }
}

checks = {
    "118 genuine profiles": len(genuine_profiles) == 118,
    "146 genuine live memberships": len(genuine_memberships) == 146,
    "2 BENZ567 testing memberships": len(testing_memberships) == 2,
    "1 backup-only membership": len(backup_only_memberships) == 1,
    "BENZ567 excluded from genuine profiles": all(
        p["permanentMemberId"] != "BENZ567" for p in genuine_profiles
    ),
    "BENZ568 retained as genuine": any(
        p["permanentMemberId"] == "BENZ568" for p in genuine_profiles
    ),
    "119 permanent profiles accounted for": len(profiles) == 119,
    "147 current live memberships accounted for": (
        len(current_ids_in_plan) == 147
        and current_ids_in_plan == set(live_by_id)
    ),
    "148 unique legacy membership IDs": len(all_preview_ids) == 148,
    "No duplicate legacy membership IDs": len(all_preview_ids) == (
        len(genuine_memberships) + len(testing_memberships)
    ),
    "No missing live membership": not (set(live_by_id) - current_ids_in_plan),
    "All original financial records preserved": (
        len(records["payments"]) == 163
        and len(records["duesClosures"]) == 5
    )
}

report = [
    "BENZ GYM PERMANENT MEMBER MIGRATION PLAN",
    "READ-ONLY — NO FIRESTORE WRITES",
    "",
    f"Generated: {plan['generatedAt']}",
    f"Genuine profiles: {len(genuine_profiles)}",
    f"Genuine live memberships: {len(genuine_memberships)}",
    f"Testing memberships: {len(testing_memberships)}",
    f"Backup-only memberships: {len(backup_only_memberships)}",
    f"Current live memberships accounted for: {len(current_ids_in_plan)}",
    f"Unique legacy membership IDs: {len(all_preview_ids)}",
    f"Payments preserved: {len(records['payments'])}",
    f"Dues closures preserved: {len(records['duesClosures'])}",
    "",
    "VALIDATION RESULTS:"
]

for name, passed in checks.items():
    report.append(f"{'PASS' if passed else 'FAIL'}: {name}")

report += [
    "",
    "OVERALL: " + ("PASS" if all(checks.values()) else "FAIL — DO NOT MIGRATE")
]

Path("benz-permanent-member-migration-plan.json").write_text(
    json.dumps(plan, indent=2, ensure_ascii=False)
)
Path("benz-permanent-member-migration-report.txt").write_text(
    "\n".join(report) + "\n"
)

print("\n".join(report))
print("\nCreated:")
print("benz-permanent-member-migration-plan.json")
print("benz-permanent-member-migration-report.txt")

if not all(checks.values()):
    raise SystemExit(1)
