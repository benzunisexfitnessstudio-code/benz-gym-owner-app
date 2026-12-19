const fs = require('fs');
const file = 'index.html';
let html = fs.readFileSync(file, 'utf8');

const staffOld = "waButton(m.phone,welcomeMessage(m),'WhatsApp Welcome')]))";
const staffNew = "waButton(m.phone,welcomeMessage(m),'WhatsApp Welcome')+' <button class=\"btn gold\" data-member-history=\"'+esc(m.id)+'\">History</button>']))";

const ownerOld = '<button class="btn danger" data-del-member="${m.id}">Delete</button>`]))';
const ownerNew = '<button class="btn danger" data-del-member="${m.id}">Delete</button> <button class="btn gold" data-member-history="${m.id}">History</button>`]))';

if (!html.includes(staffOld)) {
  console.error('STOP: Staff member-table insertion point not found.');
  process.exit(1);
}
if (!html.includes(ownerOld)) {
  console.error('STOP: Owner member-table insertion point not found.');
  process.exit(1);
}

html = html.replace(staffOld, staffNew);
html = html.replace(ownerOld, ownerNew);

const handlerMarker = "document.body.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;";

if (!html.includes(handlerMarker)) {
  console.error('STOP: Member action handler not found.');
  process.exit(1);
}

const historyFunction = `
function openMemberHistoryPanel(member){
 if(!member){msg('Member record not found');return}
 const owner=userRole==='owner';
 const payments=owner?records.payments.filter(p=>p.memberId===member.id):[];
 const paymentRows=payments.length
  ?payments.slice().sort((a,b)=>String(b.date||'').localeCompare(String(a.date||''))).map(p=>
   '<tr><td>'+esc(p.date||'—')+'</td><td>'+esc(p.method||'—')+'</td><td>'+money(p.amount)+'</td><td>'+esc(p.reference||'—')+'</td></tr>'
  ).join('')
  :'<tr><td colspan="4">No payment records available in this view.</td></tr>';
 const paidValue=owner?paid(member.id):Number(member.paidTotal||0);
 const waivedValue=owner?closedDue(member.id):Number(member.waivedTotal||0);
 const pendingValue=due(member);
 $('modalRoot').innerHTML=\`
 <div class="modalback benz-history-back" id="benzHistoryBackdrop">
  <section class="modal benz-history-modal" role="dialog" aria-modal="true" aria-label="Member history">
   <div class="modalhead">
    <div><div class="eyebrow">BENZ GYM • MEMBER RECORD</div><h2>Member Profile &amp; History</h2></div>
    <button class="btn" id="benzHistoryClose" type="button">✕</button>
   </div>
   <div class="benz-history-profile">
    <div class="benz-history-avatar">\${esc(String(member.name||'?').trim().charAt(0).toUpperCase())}</div>
    <div class="benz-history-person">
     <h2>\${esc(member.name||'Unknown member')}</h2>
     <div class="muted">\${esc(member.phone||'No phone recorded')}</div>
     <div class="eyebrow">LEGACY RECORD ID</div>
     <strong>\${esc(member.id)}</strong>
    </div>
    <span class="pill \${isActive(member)?'ok':'bad'}">\${isActive(member)?'Active':'Expired'}</span>
   </div>
   <div class="benz-history-grid">
    <div class="card"><div class="muted small">Current membership fee</div><strong>\${money(member.fee)}</strong></div>
    <div class="card"><div class="muted small">Paid recorded</div><strong>\${money(paidValue)}</strong></div>
    <div class="card"><div class="muted small">Waived recorded</div><strong>\${money(waivedValue)}</strong></div>
    <div class="card"><div class="muted small">Current pending</div><strong class="benz-history-gold">\${money(pendingValue)}</strong></div>
   </div>
   <div class="notice">Legacy data view: this panel currently shows the existing member document only. It does not yet combine separate renewal documents into a permanent member history.</div>
   <h3>Current membership record</h3>
   <div class="tablewrap"><table><thead><tr><th>Plan</th><th>Start</th><th>Expiry</th><th>Fee</th></tr></thead>
   <tbody><tr><td>\${esc(member.planName||'—')}</td><td>\${esc(member.start||'—')}</td><td>\${esc(member.expiry||'—')}</td><td>\${money(member.fee)}</td></tr></tbody></table></div>
   <h3>Registration &amp; renewal attribution</h3>
   <div class="benz-history-attribution">
    <div><span class="muted small">Originally registered by</span><strong>\${esc(member.createdByName||'Not recorded')}</strong></div>
    <div><span class="muted small">Last renewed by</span><strong>\${esc(member.renewedByName||'Not recorded')}</strong></div>
    <div><span class="muted small">Renewal date</span><strong>\${esc(member.renewedAt||'Not recorded')}</strong></div>
   </div>
   \${owner?\`<h3>Payment records</h3><div class="tablewrap"><table><thead><tr><th>Date</th><th>Method</th><th>Amount</th><th>Reference</th></tr></thead><tbody>\${paymentRows}</tbody></table></div>\`:'<div class="notice">Payment details are restricted to the Owner in the current app. Staff can view the member and current membership details.</div>'}
   <div class="actions" style="justify-content:flex-end;margin-top:18px"><button class="btn gold" id="benzHistoryDone" type="button">Close</button></div>
  </section>
 </div>\`;
 const close=()=>{$('modalRoot').innerHTML=''};
 $('benzHistoryClose').onclick=close;
 $('benzHistoryDone').onclick=close;
 $('benzHistoryBackdrop').addEventListener('click',e=>{if(e.target.id==='benzHistoryBackdrop')close()});
}
`;

html = html.replace(handlerMarker, historyFunction + '\n' + handlerMarker);

const clickInsert = "try{if(b.hasAttribute('data-plan-renew')){";
const clickReplacement = "try{if(b.hasAttribute('data-member-history')){const member=records.members.find(x=>x.id===b.getAttribute('data-member-history'));openMemberHistoryPanel(member);return}if(b.hasAttribute('data-plan-renew')){";

if (!html.includes(clickInsert)) {
  console.error('STOP: Could not locate safe click-handler insertion point.');
  process.exit(1);
}
html = html.replace(clickInsert, clickReplacement);

const styleEnd = '</style>';
const css = `
.benz-history-back{z-index:30}
.benz-history-modal{width:min(980px,100%);max-height:92vh;overflow:auto;background:#151516;border-color:#80682d}
.benz-history-modal h3{font-size:14px;margin:22px 0 10px;color:var(--gold2)}
.benz-history-profile{display:flex;align-items:center;gap:15px;padding:16px;margin:12px 0;background:#201e18;border:1px solid #4c4024;border-radius:12px}
.benz-history-avatar{width:54px;height:54px;flex:0 0 54px;border-radius:50%;display:grid;place-items:center;background:#3b3018;border:1px solid var(--gold);color:var(--gold2);font-size:23px;font-weight:800}
.benz-history-person{flex:1;min-width:0}
.benz-history-person h2{font-size:20px;margin:0 0 5px}
.benz-history-person .eyebrow{margin-top:9px}
.benz-history-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:14px 0}
.benz-history-grid .card{padding:13px}
.benz-history-grid strong{display:block;font-size:21px;margin-top:7px}
.benz-history-gold{color:var(--gold2)}
.benz-history-attribution{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.benz-history-attribution>div{padding:12px;background:#201e18;border:1px solid var(--line);border-radius:9px}
.benz-history-attribution strong{display:block;margin-top:6px}
@media(max-width:600px){.benz-history-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.benz-history-attribution{grid-template-columns:1fr}.benz-history-profile{align-items:flex-start;flex-wrap:wrap}}
`;

if (!html.includes(styleEnd)) {
  console.error('STOP: Style closing tag not found.');
  process.exit(1);
}
html = html.replace(styleEnd, css + '\n' + styleEnd);

fs.writeFileSync(file, html);
console.log('PASS: History UI added to development copy only.');
