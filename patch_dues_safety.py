from pathlib import Path
from datetime import datetime
import shutil

root = Path(".")
html = root / "index.html"
rules = root / "firestore.rules"
stamp = datetime.now().strftime("%Y%m%d-%H%M%S")

for path in (html, rules):
    backup = root / f"{path.name}.before-dues-safety-{stamp}.bak"
    shutil.copy2(path, backup)
    print("Backup:", backup)

s = html.read_text()

old_closed = "function closedDue(memberId){return total(records.duesClosures.filter(x=>x.memberId===memberId))}"
new_closed = """function closedDue(memberId){
  const m=records.members.find(x=>x.id===memberId);
  if(!m)return 0;
  return total(records.duesClosures.filter(x=>
    x.memberId===memberId &&
    x.membershipStart===m.start &&
    x.membershipExpiry===m.expiry &&
    Number(x.feeAtClosure)===Number(m.fee)
  ));
}"""

if old_closed not in s:
    raise SystemExit("STOP: Could not find the expected closedDue() code. No app changes made.")

old_closure = """    memberId:member.id,
    amount,
    reason:reason.trim(),"""
new_closure = """    memberId:member.id,
    membershipStart:member.start||'',
    membershipExpiry:member.expiry||'',
    feeAtClosure:Number(member.fee||0),
    amount,
    reason:reason.trim(),"""

if old_closure not in s:
    raise SystemExit("STOP: Could not find the expected closure record fields. No app changes made.")

old_restore = """for(const k of Object.keys(data.records)){if(!records[k])continue;const snap=await getDocs(col(k)),batch=writeBatch(db);snap.docs.forEach(d=>batch.delete(d.ref));await batch.commit();for(const row of (data.records[k]||[]))await setDoc(doc(col(k),row.id),row)}await fetchAll();msg('Restore completed')"""
new_restore = """for(const k of Object.keys(data.records)){
  if(!records[k])continue;
  const incoming=data.records[k]||[];
  if(k==='duesClosures'){
    const snap=await getDocs(col(k));
    const existing=new Set(snap.docs.map(d=>d.id));
    for(const row of incoming){
      if(!row.id||existing.has(row.id))continue;
      await setDoc(doc(col(k),row.id),row);
      existing.add(row.id);
    }
    continue;
  }
  const snap=await getDocs(col(k)),batch=writeBatch(db);
  snap.docs.forEach(d=>batch.delete(d.ref));
  await batch.commit();
  for(const row of incoming)await setDoc(doc(col(k),row.id),row);
}
await fetchAll();msg('Restore completed')"""

if old_restore not in s:
    raise SystemExit("STOP: Could not find the expected restore handler. No app changes made.")

# Apply changes only after all expected snippets have been found.
s = s.replace(old_closed, new_closed, 1)
s = s.replace(old_closure, new_closure, 1)
s = s.replace(old_restore, new_restore, 1)
html.write_text(s)
print("Updated index.html locally.")
