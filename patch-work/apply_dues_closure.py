from pathlib import Path
from datetime import datetime
import re
import shutil
import subprocess
import sys

root = Path.cwd()
html_path = root / "index.html"
rules_path = root / "firestore.rules"
html = html_path.read_text()
rules = rules_path.read_text()

replacements = [
    (
        "records={members:[],plans:[],payments:[],expenses:[]}",
        "records={members:[],plans:[],payments:[],expenses:[],duesClosures:[]}",
        "Add dues closure collection",
    ),
    (
        "function due(m){return Math.max(0,Number(m.fee||0)-paid(m.id))}",
        """function closedDue(memberId){return total(records.duesClosures.filter(x=>x.memberId===memberId))}
function due(m){return Math.max(0,Number(m.fee||0)-paid(m.id)-closedDue(m.id))}""",
        "Account for approved dues closures",
    ),
    (
        """$('duesTable').innerHTML=fmtTable(['Member','Phone','Fee','Paid','Pending','Action'],ms.filter(m=>due(m)>0).map(m=>[esc(m.name),esc(m.phone),money(m.fee),money(paid(m.id)),`<b style="color:var(--gold2)">${money(due(m))}</b>`,`${waButton(m.phone,duesMessage(m),'WhatsApp Reminder')} <button class="btn" data-pay-member="${m.id}">Record payment</button>`]));""",
        """$('duesTable').innerHTML=fmtTable(['Member','Phone','Fee','Paid','Waived','Pending','Action'],ms.filter(m=>due(m)>0).map(m=>[esc(m.name),esc(m.phone),money(m.fee),money(paid(m.id)),money(closedDue(m.id)),`<b style="color:var(--gold2)">${money(due(m))}</b>`,`${waButton(m.phone,duesMessage(m),'WhatsApp Reminder')} <button class="btn" data-pay-member="${m.id}">Record payment</button> <button class="btn danger" data-close-due="${m.id}">Close due</button>`]));""",
        "Add close-due action to Pending Dues",
    ),
    (
        "for(const k of Object.keys(records)){const snap=await getDocs(col(k)),batch=writeBatch(db);",
        "for(const k of Object.keys(data.records)){if(!records[k])continue;const snap=await getDocs(col(k)),batch=writeBatch(db);",
        "Prevent old backups from erasing new collections",
    ),
    (
        """['Financial Summary',['Metric','Value'],
        [['Exported At',new Date().toLocaleString('en-IN')],""",
        """['Dues Closures',['Date','Member','Member ID','Amount Waived (INR)','Reason','Approved By','Approver UID'],
        records.duesClosures.map(x=>[x.date||'',memberName(x.memberId),x.memberId||'',Number(x.amount||0),x.reason||'',x.approvedBy||'',x.approvedByUid||''])],
      ['Financial Summary',['Metric','Value'],
        [['Exported At',new Date().toLocaleString('en-IN')],""",
        "Add dues closure sheet to Excel export",
    ),
]

# Verify every expected fragment before changing any file.
for old, new, label in replacements:
    count = html.count(old)
    if count != 1:
        raise SystemExit(f"STOP: expected exactly one match for '{label}', found {count}. No files changed.")

old_rule = "collectionName in ['members', 'plans', 'payments', 'expenses']"
new_rule = "collectionName in ['members', 'plans', 'payments', 'expenses', 'duesClosures']"
if rules.count(old_rule) != 1:
    raise SystemExit("STOP: expected Firestore rule not found exactly once. No files changed.")

# Add the owner-approved closure function immediately before render().
marker = "function render(){"
closure_function = r"""
async function closeMemberDue(memberId){
  if(!owner||!owner.uid)throw Error('Owner sign-in required.');
  const member=records.members.find(m=>m.id===memberId);
  if(!member)throw Error('Member not found.');
  const amount=due(member);
  if(!(amount>0))throw Error('This member has no outstanding due to close.');
  const reason=prompt('Reason for waiving '+money(amount)+' for '+member.name+':');
  if(reason===null)return;
  if(!reason.trim())throw Error('A reason is required.');
  if(!confirm('OWNER APPROVAL\\n\\nWaive '+money(amount)+' for '+member.name+'?\\n\\nReason: '+reason.trim()+'\\n\\nThis is not a cash payment and cannot be undone from this screen.'))return;
  await saveRecord('duesClosures',{
    memberId:member.id,
    amount,
    reason:reason.trim(),
    date:today(),
    approvedBy:owner.email||'Owner',
    approvedByUid:owner.uid,
    approvedAt:new Date().toISOString()
  });
}
"""
if html.count(marker) != 1:
    raise SystemExit("STOP: render() insertion point is not unique. No files changed.")

# Add a dedicated click handler before the existing export handlers.
event_marker = "$('exportBtn').onclick=$('downloadBackup').onclick=downloadJSON;"
event_code = r"""
document.body.addEventListener('click',async e=>{
  const b=e.target.closest('button[data-close-due]');
  if(!b)return;
  try{await closeMemberDue(b.getAttribute('data-close-due'));}
  catch(err){msg('Dues closure failed: '+err.message);}
});
"""
if html.count(event_marker) != 1:
    raise SystemExit("STOP: export handler insertion point is not unique. No files changed.")

for old, new, label in replacements:
    html = html.replace(old, new, 1)
html = html.replace(marker, closure_function + "\n" + marker, 1)
html = html.replace(event_marker, event_code + "\n" + event_marker, 1)
rules = rules.replace(old_rule, new_rule, 1)

# Ensure the closure function was added and the old restore loop is gone.
for required in [
    "duesClosures:[]",
    "function closedDue(memberId)",
    "async function closeMemberDue(memberId)",
    "approvedByUid:owner.uid",
    "['Dues Closures'",
    "collectionName in ['members', 'plans', 'payments', 'expenses', 'duesClosures']",
]:
    if required not in html + rules:
        raise SystemExit(f"STOP: post-patch check failed: {required}")

# Make timestamped backups immediately before writing.
stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
html_backup = root / f"index.html.pre-dues-closure-{stamp}.bak"
rules_backup = root / f"firestore.rules.pre-dues-closure-{stamp}.bak"
shutil.copy2(html_path, html_backup)
shutil.copy2(rules_path, rules_backup)

html_path.write_text(html)
rules_path.write_text(rules)
print("Patch applied locally.")
print("Backups:", html_backup.name, rules_backup.name)

# Extract the module script for JavaScript syntax checking if Node is available.
scripts = re.findall(r'<script type="module">(.*?)</script>', html, re.S)
if len(scripts) != 1:
    print("WARNING: Could not identify exactly one module script for syntax check.")
    sys.exit(0)

check_file = root / "patch-work" / "dues-closure-check.mjs"
check_file.write_text(scripts[0])
try:
    result = subprocess.run(
        ["node", "--check", str(check_file)],
        text=True, capture_output=True
    )
    if result.returncode:
        print(result.stdout, result.stderr)
        print("WARNING: JavaScript syntax check failed. Do not deploy.")
        sys.exit(2)
    print("PASS: JavaScript syntax check")
except FileNotFoundError:
    print("WARNING: Node.js not installed; syntax check skipped.")
print("No deployment was performed. No Firebase records were deleted.")
