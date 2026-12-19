from pathlib import Path
import hashlib
import json

root = Path.cwd()
work = root / "patch-work"
html = (root / "index.html").read_text()
rules = (root / "firestore.rules").read_text()

checks = {
    "Owner payment calculation": "function paid(memberId)" in html,
    "Existing dues calculation": "function due(m)" in html,
    "Existing save function": "async function saveRecord(name,row)" in html,
    "JSON backup function": "function backupObject()" in html,
    "Excel export": "async function downloadExcel()" in html,
    "Restore handler": "$('restoreBtn').onclick" in html,
    "Owner-only rules": "function isOwner()" in rules,
    "Expected project": json.loads((root / ".firebaserc").read_text())
        .get("projects", {}).get("default") == "benz-gym-owner-app-d9757",
}

print("BENZ GYM PATCH PREFLIGHT")
for label, ok in checks.items():
    print(("PASS" if ok else "FAIL") + ": " + label)

if not all(checks.values()):
    raise SystemExit("STOP: source check failed; no files changed.")

plan = {
    "project": "benz-gym-owner-app-d9757",
    "source_sha256": hashlib.sha256(html.encode()).hexdigest(),
    "rules_sha256": hashlib.sha256(rules.encode()).hexdigest(),
    "new_collections": ["advanceCredits", "duesClosures"],
    "requirements": [
        "Preserve existing member, plan, payment, expense and authentication data",
        "Track advance receipts and remaining credit separately",
        "Count each received rupee as income exactly once",
        "Require owner approval and a reason for dues closure",
        "Keep inactive member history and balances",
        "Include new records in JSON backup and Excel export",
        "Do not deploy or delete existing cloud data",
    ],
}

out = work / "patch-plan.json"
out.write_text(json.dumps(plan, indent=2) + "\n")
print("\nCreated:", out)
print("No application files or Firebase data were modified.")
