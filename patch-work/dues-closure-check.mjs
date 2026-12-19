
import {initializeApp} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';
import {getAuth,onAuthStateChanged,signInWithEmailAndPassword,signOut} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {getFirestore,collection,doc,getDocs,addDoc,setDoc,deleteDoc,writeBatch} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';
const $=id=>document.getElementById(id), money=n=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:0}).format(Number(n||0)), today=()=>new Date().toISOString().slice(0,10);
let app,auth,db,owner=null,config=null,records={members:[],plans:[],payments:[],expenses:[],duesClosures:[]};
const defaults=[{id:'monthly',name:'Monthly',months:1,price:1200},{id:'quarterly',name:'Quarterly',months:3,price:3000},{id:'halfyear',name:'Half-yearly',months:6,price:5000},{id:'annual',name:'Annual',months:12,price:9000}];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function msg(t){$('toastRoot').innerHTML=`<div class="toast">${esc(t)}</div>`;setTimeout(()=>$('toastRoot').innerHTML='',3000)}
function col(name){return collection(db,'gymData',name,'items')}
function fmtTable(head,rows){return rows.length?`<table><thead><tr>${head.map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(x=>`<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table>`:'<div class="empty">No records yet.</div>'}
function total(arr,key='amount'){return arr.reduce((s,x)=>s+Number(x[key]||0),0)}
function paid(memberId){return total(records.payments.filter(p=>p.memberId===memberId))}
function closedDue(memberId){return total(records.duesClosures.filter(x=>x.memberId===memberId))}
function due(m){return Math.max(0,Number(m.fee||0)-paid(m.id)-closedDue(m.id))}
function isActive(m){return m.start<=today()&&m.expiry>=today()}
function days(date){return Math.ceil((new Date(date+'T00:00:00')-new Date(today()+'T00:00:00'))/86400000)}
async function fetchAll(){for(const k of Object.keys(records)){const s=await getDocs(col(k));records[k]=s.docs.map(d=>({id:d.id,...d.data()}))}if(!records.plans.length){for(const p of defaults)await setDoc(doc(col('plans'),p.id),p);records.plans=defaults}render()}
async function saveRecord(name,row){const id=row.id||crypto.randomUUID();await setDoc(doc(col(name),id),{...row,id,updatedAt:new Date().toISOString()});const i=records[name].findIndex(x=>x.id===id);if(i<0)records[name].push({...row,id});else records[name][i]={...row,id};render()}
async function removeRecord(name,id){await deleteDoc(doc(col(name),id));records[name]=records[name].filter(x=>x.id!==id);render()}

function waLink(phone,message){
  let n=String(phone||'').replace(/\D/g,'');
  if(n.length===10)n='91'+n;
  else if(n.length===11&&n.startsWith('0'))n='91'+n.slice(1);
  if(n.length<11||n.length>15)return '';
  return 'https://wa.me/'+n+'?text='+encodeURIComponent(message);
}
function waButton(phone,message,label){
  const url=waLink(phone,message);
  return url
    ? `<a class="btn" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
    : '<span class="muted">Add valid phone</span>';
}
function welcomeMessage(m){
  return `Hi ${m.name||'there'}! Welcome to BENZ GYM! 🎉💪\n\nThank you for joining us.\nMembership plan: ${m.planName||'your selected plan'}\nValid until: ${m.expiry||'please confirm with our team'}\n\nYOUR FITNESS, YOUR FUTURE`;
}
function duesMessage(m){
  return `Hi ${m.name||'there'}! 👋 This is a friendly reminder from BENZ GYM that your pending membership payment is ${money(due(m))}. Please clear the outstanding amount at your convenience. Thank you!`;
}
function renewalMessage(m){
  const n=days(m.expiry);
  const status=n<0?'Your membership expired on '+m.expiry+'.':'Your membership expires on '+m.expiry+'.';
  return `Hi ${m.name||'there'}! 💪 ${status} Please contact BENZ GYM to renew your membership and continue your fitness journey. Thank you!`;
}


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

function render(){
const ms=records.members,ps=records.payments,ex=records.expenses;
const d=ms.reduce((sum,m)=>sum+due(m),0);
const todayDate=today();
let mode=$('dashboardPeriod')?.value||'monthly';
let month=$('dashboardMonth')?.value||todayDate.slice(0,7);
let year=$('dashboardYear')?.value||todayDate.slice(0,4);
const dateInPeriod=(date,m,y,view)=>String(date||'').slice(0,view==='monthly'?7:4)===(view==='monthly'?m:y);
const range=(m,y,view)=>{
 const start=view==='monthly'?m+'-01':y+'-01-01';
 const end=view==='monthly'?new Date(Number(m.slice(0,4)),Number(m.slice(5,7)),0).toISOString().slice(0,10):y+'-12-31';
 return {start,end};
};
const activeFor=(m,r)=>!!m.start&&!!m.expiry&&m.start<=r.end&&m.expiry>=r.start;
const selected=(arr,m,y,view)=>arr.filter(x=>dateInPeriod(x.date,m,y,view));
const psel=selected(ps,month,year,mode), esel=selected(ex,month,year,mode);
const income=total(psel),expenseTotal=total(esel),periodRange=range(month,year,mode);
$('totalMembers').textContent=ms.length;
$('activeMembers').textContent=ms.filter(isActive).length;
$('collected').textContent=money(income);
$('dues').textContent=money(d);
$('totalExpenses').textContent=money(expenseTotal);
$('netProfit').textContent=money(income-expenseTotal);
const normPhone=m=>String(m.phone||'').replace(/\D/g,'').replace(/^0/,'').replace(/^91(?=\d{10}$)/,'');
const hasNewerMembership=m=>Boolean(m.expiry&&ms.some(other=>other.id!==m.id&&normPhone(other)===normPhone(m)&&other.expiry&&other.expiry>m.expiry));
const expiredMemberships=ms.filter(m=>m.expiry&&days(m.expiry)<0&&!hasNewerMembership(m));
$('renewals').textContent=expiredMemberships.length;
const followups=expiredMemberships.sort((a,b)=>String(a.expiry||'').localeCompare(String(b.expiry||'')));
$('renewalsList').innerHTML=followups.length?fmtTable(['Member','Phone','Expiry','Status','Pending','Action'],followups.map(m=>{const n=days(m.expiry),expired=n<0;return [esc(m.name),esc(m.phone),esc(m.expiry),expired?'<span class="pill bad">Expired — follow up</span>':'<span class="pill ok">Renew soon</span>',money(due(m)),waButton(m.phone,renewalMessage(m),'WhatsApp Renew')];})): '<p class="muted">No memberships need follow-up right now.</p>';

const periodLabel=mode==='monthly'?month:year;
const dashMonth=$('dashboardMonth'),dashYear=$('dashboardYear');
if(dashMonth&&!dashMonth.value)dashMonth.value=todayDate.slice(0,7);
if(dashYear&&!dashYear.value)dashYear.value=todayDate.slice(0,4);
$('recent').innerHTML=fmtTable(['Member','Phone','Expiry','Status'],ms.slice().sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||'')).slice(0,6).map(m=>[esc(m.name),esc(m.phone),esc(m.expiry),`<span class="pill ${isActive(m)?'ok':'bad'}">${isActive(m)?'Active':'Expired'}</span>`]));
const q=($('memberSearch')?.value||'').toLowerCase(), filtered=ms.filter(m=>[m.name,m.phone,m.id].some(v=>String(v||'').toLowerCase().includes(q)));
$('membersTable').innerHTML=fmtTable(['Member','Phone','Plan','Start','Expiry','Fee','Due','Actions'],filtered.map(m=>[esc(m.name),esc(m.phone),esc(m.planName),esc(m.start),esc(m.expiry),money(m.fee),`<b style="color:${due(m)?'var(--gold2)':'var(--green)'}">${money(due(m))}</b>`,`${waButton(m.phone,welcomeMessage(m),'WhatsApp Welcome')} <button class="btn" data-edit-member="${m.id}">Edit</button> <button class="btn danger" data-del-member="${m.id}">Delete</button>`]));
$('plansGrid').innerHTML=records.plans.map(p=>`<div class="card"><div class="eyebrow">${p.months} MONTH${p.months===1?'':'S'}</div><h2>${esc(p.name)}</h2><h2 style="color:var(--gold2)">${money(p.price)}</h2><button class="btn" data-edit-plan="${p.id}">Edit plan</button> <button class="btn danger" data-del-plan="${p.id}">Delete</button></div>`).join('');
const pq=($('paymentSearch')?.value||'').toLowerCase(), fp=ps.filter(p=>(memberName(p.memberId)+' '+p.method+' '+p.date).toLowerCase().includes(pq));
$('paymentsTable').innerHTML=fmtTable(['Date','Member','Method','Reference','Amount','Action'],fp.map(p=>[esc(p.date),esc(memberName(p.memberId)),esc(p.method),esc(p.reference||'—'),money(p.amount),`<button class="btn danger" data-del-payment="${p.id}">Delete</button>`]));
$('duesTable').innerHTML=fmtTable(['Member','Phone','Fee','Paid','Waived','Pending','Action'],ms.filter(m=>due(m)>0).map(m=>[esc(m.name),esc(m.phone),money(m.fee),money(paid(m.id)),money(closedDue(m.id)),`<b style="color:var(--gold2)">${money(due(m))}</b>`,`${waButton(m.phone,duesMessage(m),'WhatsApp Reminder')} <button class="btn" data-pay-member="${m.id}">Record payment</button> <button class="btn danger" data-close-due="${m.id}">Close due</button>`]));
$('expensesTable').innerHTML=fmtTable(['Date','Category','Description','Amount','Action'],ex.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(x=>[esc(x.date),esc(x.category),esc(x.description||'—'),money(x.amount),`<button class="btn danger" data-del-expense="${x.id}">Delete</button>`]));
$('reportIncome').textContent=money(income);$('reportExpenses').textContent=money(expenseTotal);$('reportProfit').textContent=money(income-expenseTotal);$('reportDues').textContent=money(d);
const reportMode=$('reportPeriod')?.value||'monthly',reportMonth=$('reportMonth')?.value||todayDate.slice(0,7),reportYear=$('reportYear')?.value||todayDate.slice(0,4);
const rp=selected(ps,reportMonth,reportYear,reportMode), re=selected(ex,reportMonth,reportYear,reportMode);
const ri=total(rp),ro=total(re);
$('reportIncome').textContent=money(ri);$('reportExpenses').textContent=money(ro);$('reportProfit').textContent=money(ri-ro);
$('reportTable').innerHTML=fmtTable(['Metric','Value'],[['Period',reportMode==='monthly'?reportMonth:reportYear],['Payments recorded',money(ri)],['Expenses recorded',money(ro)],['Net cash result',money(ri-ro)],['Pending dues — all members',money(d)],['Member count — all time',ms.length],['Active memberships during period',ms.filter(m=>activeFor(m,range(reportMonth,reportYear,reportMode))).length]]);
if(reportMode==='yearly'){
 const rows=[];
 for(let n=1;n<=12;n++){const mo=String(n).padStart(2,'0'),key=reportYear+'-'+mo,a=total(ps.filter(p=>String(p.date||'').slice(0,7)===key)),b=total(ex.filter(x=>String(x.date||'').slice(0,7)===key));rows.push([key,money(a),money(b),money(a-b)])}
 $('reportTable').innerHTML+='<h3>Monthly breakdown</h3>'+fmtTable(['Month','Payments','Expenses','Net result'],rows);
}
const syncControls=(prefix)=>{
 const modeEl=$(prefix+'Period'),monthEl=$(prefix+'Month'),yearEl=$(prefix+'Year');
 if(!modeEl||!monthEl||!yearEl)return;
 const m=monthEl.value||todayDate.slice(0,7),y=yearEl.value||todayDate.slice(0,4);
 $(prefix+'MonthWrap').style.display=modeEl.value==='monthly'?'':'none';
 $(prefix+'YearWrap').style.display=modeEl.value==='yearly'?'':'none';
 if(!modeEl.dataset.bound){
  modeEl.addEventListener('change',render);
  monthEl.addEventListener('change',()=>{if(monthEl.value)yearEl.value=monthEl.value.slice(0,4);render()});
  yearEl.addEventListener('change',()=>{if(/^\d{4}$/.test(yearEl.value)){monthEl.value=yearEl.value+'-'+(monthEl.value.slice(5,7)||todayDate.slice(5,7));render()}});
  modeEl.dataset.bound='1';
 }
 if(!monthEl.value)monthEl.value=m;
 if(!yearEl.value)yearEl.value=y;
};
syncControls('dashboard');syncControls('report');
}
function memberName(id){return records.members.find(m=>m.id===id)?.name||'Unknown'}
function goto(page){document.querySelectorAll('main [id^="page-"]').forEach(x=>x.classList.add('hidden'));$('page-'+page).classList.remove('hidden');document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('active',b.dataset.page===page));const names={dashboard:'Dashboard',members:'Members',plans:'Membership plans',payments:'Payments',pending:'Pending Dues',renewals:'Membership Renewals',expenses:'Expenses',reports:'Profit reports',backup:'Backup & settings'};$('pageTitle').textContent=names[page];render()}
$('nav').onclick=e=>{const b=e.target.closest('[data-page]');if(b)goto(b.dataset.page)};document.body.addEventListener('click',e=>{const b=e.target.closest('[data-goto]');if(b)goto(b.dataset.goto)});
function f(label,name,opt={}){return `<div class="field ${opt.full?'full':''}"><label>${label}</label>${opt.options?`<select name="${name}" required>${opt.options.map(o=>`<option value="${esc(o.value)}" ${o.value===opt.value?'selected':''}>${esc(o.label)}</option>`).join('')}</select>`:`<input name="${name}" type="${opt.type||'text'}" value="${esc(opt.value??'')}" ${opt.required===false?'':'required'} ${opt.min!==undefined?`min="${opt.min}"`:''} ${opt.step?`step="${opt.step}"`:''} placeholder="${opt.placeholder||''}">`}</div>`}
function openModal(title,fields,save){
$('modalRoot').innerHTML=`<div class="modalback"><div class="modal"><div class="modalhead"><h2>${title}</h2><button class="btn" id="modalClose">✕</button></div><form id="editForm"><div class="formgrid">${fields}</div><div class="actions" style="justify-content:flex-end;margin-top:18px"><button type="button" class="btn" id="modalCancel">Cancel</button><button class="btn gold">Save</button></div></form></div></div>`;
$('modalClose').onclick=$('modalCancel').onclick=()=>$('modalRoot').innerHTML='';
const form=$('editForm');
const refreshExpiry=()=>{
  const start=form.elements.namedItem('start');
  const planId=form.elements.namedItem('planId');
  const expiry=form.elements.namedItem('expiry');
  if(!start||!planId||!expiry)return;
  const plan=records.plans.find(p=>p.id===planId.value);
  expiry.value=calculateExpiry(start.value,plan?.months||1);
};
if(form.elements.namedItem('start')&&form.elements.namedItem('planId')&&form.elements.namedItem('expiry')){
  form.elements.namedItem('start').addEventListener('change',refreshExpiry);
  form.elements.namedItem('planId').addEventListener('change',()=>{
    refreshExpiry();
    const plan=records.plans.find(p=>p.id===form.elements.namedItem('planId').value);
    const fee=form.elements.namedItem('fee');
    if(plan&&fee)fee.value=plan.price;
  });
  refreshExpiry();
}
form.onsubmit=async e=>{e.preventDefault();try{await save(Object.fromEntries(new FormData(e.target)));$('modalRoot').innerHTML='';msg('Saved');}catch(err){msg('Save failed: '+err.message)}};
}
function calculateExpiry(start, months) {
  if (!start || !Number.isFinite(Number(months)) || Number(months) < 1) return '';
  const [year, month, day] = start.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + Number(months), 1));
  const lastDay = new Date(Date.UTC(
    target.getUTCFullYear(), target.getUTCMonth() + 1, 0
  )).getUTCDate();
  return new Date(Date.UTC(
    target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, lastDay)
  )).toISOString().slice(0, 10);
}

function editMember(m={}){const planOpts=records.plans.map(p=>({value:p.id,label:`${p.name} — ${money(p.price)}`}));openModal(m.id?'Edit member':'Add member',f('Full name','name',{value:m.name})+f('Phone','phone',{value:m.phone})+f('Email (optional)','email',{type:'email',required:false,value:m.email})+f('Plan','planId',{options:planOpts,value:m.planId||records.plans[0]?.id})+f('Start date','start',{type:'date',value:m.start||today()})+f('Expiry date (automatic)','expiry',{type:'date',value:m.expiry||calculateExpiry(m.start||today(),records.plans.find(x=>x.id===(m.planId||records.plans[0]?.id))?.months||1)})+f('Total fee (₹)','fee',{type:'number',min:0,step:'1',value:m.fee??records.plans[0]?.price??0})+f('Notes','notes',{value:m.notes,required:false,full:true}),async d=>{const p=records.plans.find(x=>x.id===d.planId);await saveRecord('members',{...m,name:d.name.trim(),phone:d.phone,email:d.email,planId:d.planId,planName:p?.name||'Custom',start:d.start,expiry:calculateExpiry(d.start,p?.months||1),fee:Number(d.fee),notes:d.notes,createdAt:m.createdAt||new Date().toISOString()})})}
function editPlan(p={}){openModal(p.id?'Edit plan':'Add plan',f('Plan name','name',{value:p.name})+f('Duration in months','months',{type:'number',min:1,value:p.months||1})+f('Price (₹)','price',{type:'number',min:0,step:'1',value:p.price||''}),async d=>saveRecord('plans',{...p,name:d.name.trim(),months:Number(d.months),price:Number(d.price)}))}
function editPayment(memberId=''){if(!records.members.length){msg('Add a member first');return}openModal('Record payment',f('Member','memberId',{options:records.members.map(m=>({value:m.id,label:`${m.name} — ${m.phone}`})),value:memberId||records.members[0].id})+f('Amount (₹)','amount',{type:'number',min:1,step:'1'})+f('Date','date',{type:'date',value:today()})+f('Method','method',{options:['GPay / UPI','Cash','Bank transfer','Card','Other'].map(x=>({value:x,label:x}))})+f('Reference','reference',{required:false})+f('Notes','notes',{required:false}),async d=>saveRecord('payments',{memberId:d.memberId,amount:Number(d.amount),date:d.date,method:d.method,reference:d.reference,notes:d.notes}))}
function editExpense(){openModal('Add expense',f('Date','date',{type:'date',value:today()})+f('Category','category',{options:['Rent','Salary','Equipment','Electricity','Maintenance','Marketing','Supplies','Other'].map(x=>({value:x,label:x}))})+f('Amount (₹)','amount',{type:'number',min:1,step:'1'})+f('Description','description',{required:false}),async d=>saveRecord('expenses',{date:d.date,category:d.category,amount:Number(d.amount),description:d.description}))}
$('quickAdd').onclick=$('addMember').onclick=()=>editMember();$('addPlan').onclick=()=>editPlan();$('addPayment').onclick=()=>editPayment();$('addExpense').onclick=editExpense;$('memberSearch').oninput=render;$('paymentSearch').oninput=render;
document.body.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;try{for(const [attr,collectionName,edit] of [['data-edit-member','members',editMember],['data-edit-plan','plans',editPlan]])if(b.hasAttribute(attr)){const row=records[collectionName].find(x=>x.id===b.getAttribute(attr));edit(row);return}if(b.hasAttribute('data-pay-member')){editPayment(b.dataset.payMember);return}for(const [attr,coll] of [['data-del-member','members'],['data-del-plan','plans'],['data-del-payment','payments'],['data-del-expense','expenses']])if(b.hasAttribute(attr)){if(confirm('Permanently delete this record? This cannot be undone.')){await removeRecord(coll,b.getAttribute(attr));msg('Record deleted')}return}}catch(err){msg(err.message)}});
function backupObject(){return {app:'BENZ GYM Owner App',schemaVersion:1,exportedAt:new Date().toISOString(),projectId:config.projectId,records}}
function downloadJSON(){const blob=new Blob([JSON.stringify(backupObject(),null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='benz-gym-backup-'+today()+'.json';a.click();URL.revokeObjectURL(url)}

document.body.addEventListener('click',async e=>{
  const b=e.target.closest('button[data-close-due]');
  if(!b)return;
  try{await closeMemberDue(b.getAttribute('data-close-due'));}
  catch(err){msg('Dues closure failed: '+err.message);}
});

$('exportBtn').onclick=$('downloadBackup').onclick=downloadJSON;

async function downloadExcel(){
  try {
    if(!records.members.length && !records.payments.length && !records.expenses.length){
      msg('No member, payment or expense data is loaded. Check the Firebase connection before exporting.');
      return;
    }

    if(!window.XLSX){
      msg('Loading Excel exporter...');
      await new Promise((resolve,reject)=>{
        const script=document.createElement('script');
        script.src='https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
        script.onload=resolve;
        script.onerror=()=>reject(new Error('Could not load Excel library. Check your internet connection.'));
        document.head.appendChild(script);
      });
    }

    const X=window.XLSX;
    const planName=m=>m.planName||records.plans.find(p=>p.id===m.planId)?.name||m.plan||'';
    const memberName=id=>records.members.find(m=>m.id===id)?.name||'Unknown member';
    const memberPhone=id=>records.members.find(m=>m.id===id)?.phone||'';
    const paidFor=m=>paid(m.id);
    const pending=m=>due(m);
    const daysLeft=m=>m.expiry?days(m.expiry):'';
    const expiring=records.members.filter(m=>m.expiry&&days(m.expiry)<=7);
    const active=records.members.filter(isActive).length;
    const income=total(records.payments);
    const expenses=total(records.expenses);
    const pendingTotal=records.members.reduce((sum,m)=>sum+due(m),0);

    const sheets=[
      ['Members',['ID','Name','Phone','Email','Plan','Start Date','Expiry Date','Fee (INR)','Paid (INR)','Pending (INR)','Status','Notes'],
        records.members.map(m=>[m.id,m.name||'',m.phone||'',m.email||'',planName(m),m.start||'',m.expiry||'',Number(m.fee||0),paidFor(m),pending(m),!m.expiry?'No expiry':days(m.expiry)<0?'Expired':isActive(m)?'Active':'Upcoming',m.notes||''])],
      ['Plans',['ID','Plan Name','Duration (Months)','Price (INR)'],
        records.plans.map(p=>[p.id,p.name||'',Number(p.months||0),Number(p.price||0)])],
      ['Payments',['ID','Date','Member','Phone','Method','Reference','Amount (INR)','Notes','Member ID'],
        records.payments.map(p=>[p.id,p.date||'',memberName(p.memberId),memberPhone(p.memberId),p.method||'',p.reference||'',Number(p.amount||0),p.notes||'',p.memberId||''])],
      ['Pending Dues',['Member ID','Member','Phone','Plan','Fee (INR)','Paid (INR)','Pending (INR)','Expiry Date'],
        records.members.filter(m=>due(m)>0).map(m=>[m.id,m.name||'',m.phone||'',planName(m),Number(m.fee||0),paidFor(m),pending(m),m.expiry||''])],
      ['Membership Renewals',['Member ID','Member','Phone','Expiry Date','Days Until Expiry','Status','Pending (INR)'],
        expiring.sort((a,b)=>String(a.expiry).localeCompare(String(b.expiry))).map(m=>{const n=days(m.expiry);return [m.id,m.name||'',m.phone||'',m.expiry,n,n<0?'Expired':n===0?'Expires today':`Expires in ${n} days`,pending(m)]})],
      ['Expenses',['ID','Date','Category','Description','Amount (INR)'],
        records.expenses.map(e=>[e.id,e.date||'',e.category||'',e.description||'',Number(e.amount||0)])],
      ['Dues Closures',['Date','Member','Member ID','Amount Waived (INR)','Reason','Approved By','Approver UID'],
        records.duesClosures.map(x=>[x.date||'',memberName(x.memberId),x.memberId||'',Number(x.amount||0),x.reason||'',x.approvedBy||'',x.approvedByUid||''])],
      ['Financial Summary',['Metric','Value'],
        [['Exported At',new Date().toLocaleString('en-IN')],['Total Members',records.members.length],['Active Memberships',active],['Total Payments Collected (INR)',income],['Pending Dues (INR)',pendingTotal],['Total Expenses (INR)',expenses],['Net Cash Result (INR)',income-expenses],['Expiring or Expired Memberships',expiring.length],['Expired Memberships',records.members.filter(m=>m.expiry&&days(m.expiry)<0).length]]]
    ];

    const wb=X.utils.book_new();
    for(const [name,headers,rows] of sheets){
      const ws=X.utils.aoa_to_sheet([headers,...rows]);
      ws['!cols']=headers.map(h=>({wch:Math.min(30,Math.max(12,h.length+3))}));
      X.utils.book_append_sheet(wb,ws,name);
    }
    X.writeFile(wb,'benz-gym-data-'+today()+'.xlsx');
    msg('Excel workbook downloaded successfully.');
  }catch(e){
    msg('Excel export failed: '+e.message);
  }
}
$('downloadExcel').onclick=downloadExcel;

$('restoreBtn').onclick=async()=>{const file=$('restoreFile').files[0];if(!file)return msg('Choose a backup JSON file first');if(!confirm('Restore will replace all members, plans, payments and expenses in this new app. Continue?'))return;try{const data=JSON.parse(await file.text());if(data.app!=='BENZ GYM Owner App'||!data.records)throw Error('This is not a BENZ GYM backup');for(const k of Object.keys(data.records)){if(!records[k])continue;const snap=await getDocs(col(k)),batch=writeBatch(db);snap.docs.forEach(d=>batch.delete(d.ref));await batch.commit();for(const row of (data.records[k]||[]))await setDoc(doc(col(k),row.id),row)}await fetchAll();msg('Restore completed')}catch(e){msg('Restore failed: '+e.message)}};
function showLoginStatus(s){$('loginStatus').textContent=s}

async function addBenzGymPlansOnce(){
  const plans = [
    {id:'general-1m',name:'General - 1 Month',months:1,price:1500},
    {id:'general-3m',name:'General - 3 Months',months:3,price:4000},
    {id:'general-6m',name:'General - 6 Months',months:6,price:7000},
    {id:'general-12m',name:'General - 12 Months',months:12,price:10000},
    {id:'college-1m',name:'College - 1 Month',months:1,price:1200},
    {id:'college-3m',name:'College - 3 Months',months:3,price:3000},
    {id:'college-6m',name:'College - 6 Months',months:6,price:6000},
    {id:'college-12m',name:'College - 12 Months',months:12,price:10000},
    {id:'school-1m',name:'School - 1 Month',months:1,price:1000},
    {id:'school-3m',name:'School - 3 Months',months:3,price:2500},
    {id:'school-6m',name:'School - 6 Months',months:6,price:5000},
    {id:'school-12m',name:'School - 12 Months',months:12,price:9000},
    {id:'pt-1m',name:'Personal Training - 1 Month',months:1,price:5000},
    {id:'pt-3m',name:'Personal Training - 3 Months',months:3,price:12000}
  ];
  for (const plan of plans) {
    await setDoc(doc(col('plans'), plan.id), {...plan, updatedAt:new Date().toISOString()});
  }
  await fetchAll();
  msg('Added or updated 14 BENZ GYM plans.');
}

async function connect(){config=JSON.parse(localStorage.getItem('benzGymConfig')||'null')||{apiKey:'AIzaSyAV1VTGutk40IEK_BMv4lqnpH_ZRt1IPhM',authDomain:'benz-gym-owner-app-d9757.firebaseapp.com',projectId:'benz-gym-owner-app-d9757',appId:'1:577152641669:web:58476254fa7cb7dfd557ec'};if(!config){showLoginStatus('First configure Firebase using the setup guide, then reload this page.');return}try{app=initializeApp(config);auth=getAuth(app);db=getFirestore(app);onAuthStateChanged(auth,async u=>{if(!u){owner=null;$('appScreen').classList.add('hidden');$('loginScreen').classList.remove('hidden');return}owner=u;$('loginScreen').classList.add('hidden');$('appScreen').classList.remove('hidden');$('cloudStatus').textContent='Signed in as '+u.email+' • project '+config.projectId;try{await fetchAll()}catch(err){$('appScreen').classList.add('hidden');$('loginScreen').classList.remove('hidden');showLoginStatus('Database access blocked. Check that Firestore rules contain your exact owner UID. '+err.message);await signOut(auth)}})}catch(e){showLoginStatus('Firebase setup error: '+e.message)}}
const planSeedButton=document.createElement('button');
planSeedButton.className='btn gold';
planSeedButton.textContent='Add BENZ GYM price list (14 plans)';
planSeedButton.onclick=async()=>{if(!auth||!owner)return msg('Please sign in as owner first.');if(!confirm('Add or update the 14 specified plans? Existing unrelated plans and all members/payments will be preserved.'))return;try{await addBenzGymPlansOnce()}catch(e){msg('Plan save failed: '+e.message)}};
document.querySelector('[data-page="plans"]').addEventListener('click',()=>{const page=document.getElementById('page-plans');if(page&&!page.contains(planSeedButton))page.prepend(planSeedButton)});

$('loginBtn').onclick=async()=>{try{if(!auth)throw Error('Configure Firebase first and reload.');await signInWithEmailAndPassword(auth,$('loginEmail').value.trim(),$('loginPassword').value)}catch(e){showLoginStatus('Sign-in failed: '+e.message)}};
$('saveConfig').onclick=()=>{const c={apiKey:$('cfgApiKey').value.trim(),authDomain:$('cfgAuthDomain').value.trim(),projectId:$('cfgProjectId').value.trim(),appId:$('cfgAppId').value.trim()};if(!c.apiKey||!c.authDomain||!c.projectId||!c.appId)return msg('Fill all four Firebase config fields');localStorage.setItem('benzGymConfig',JSON.stringify(c));location.reload()};
$('signOut').onclick=()=>auth&&signOut(auth);
let saved=null;try{saved=JSON.parse(localStorage.getItem('benzGymConfig')||'null')}catch(e){localStorage.removeItem('benzGymConfig')}if(saved){$('cfgApiKey').value=saved.apiKey||'';$('cfgAuthDomain').value=saved.authDomain||'';$('cfgProjectId').value=saved.projectId||'';$('cfgAppId').value=saved.appId||''}
connect();
