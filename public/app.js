'use strict';
const $=id=>document.getElementById(id);
const titles={overview:'نظرة عامة',employees:'الموظفون',attendance:'سجلات الحضور',events:'الاتصالات والأوامر'};
for(const btn of document.querySelectorAll('[data-tab]'))btn.addEventListener('click',()=>{for(const b of document.querySelectorAll('[data-tab]'))b.classList.toggle('selected',b===btn);for(const key of Object.keys(titles))$(key).hidden=key!==btn.dataset.tab;$('heading').textContent=titles[btn.dataset.tab];});
const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(p=>[p.type,p.value]));const today=`${parts.year}-${parts.month}-${parts.day}`;$('from').value=today.slice(0,8)+'01';$('to').value=today;
let state=null,page=0,lastJob=null,busy=false;
const labels={queued:'في انتظار طلب الأوامر من الجهاز',sent:'تم إرسال الأمر؛ بانتظار البيانات',receiving:'جاري استقبال البيانات',received:'تم استقبال دفعات؛ اكتمال القائمة غير مضمون',timeout:'انتهت المهلة؛ النتائج قد تكون جزئية',error:'الجهاز أعاد رمز خطأ'};
function time(t){return t?new Date(t).toLocaleString('ar-SA',{calendar:'gregory',timeZone:'Asia/Riyadh'}):'—';}
function text(id,v){$(id).textContent=v;}
function rows(id,values,columns){const el=$(id),frag=document.createDocumentFragment();if(!values.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=columns;td.textContent='لا توجد بيانات';tr.append(td);frag.append(tr);}else for(const row of values){const tr=document.createElement('tr');for(const val of row){const td=document.createElement('td');td.textContent=val??'—';tr.append(td);}frag.append(tr);}el.replaceChildren(frag);}
function detail(values){const frag=document.createDocumentFragment();for(const [key,val] of values){const div=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=key;dd.textContent=val??'—';div.append(dt,dd);frag.append(div);}$('details').replaceChildren(frag);}
function render(){if(!state)return;const {device:d,job:j,events,mode,results}=state;const c=$('connection');c.textContent=d.online?'متصل مؤخرًا':'غير متصل / غير مؤكد';c.className='status '+(d.online?'online':'offline');text('lastSeen',time(d.lastSeen));text('lastPath',d.lastPath||'لم يصل طلب بعد');text('requests',d.requests);text('blocked',d.blocked);
  detail([['الرقم التسلسلي',d.serial],['عنوان شبكة الجهاز',d.ip],['آخر طلب أوامر',time(d.lastPoll)],['وضع المصافحة',mode==='original'?'Original — إعدادات المزامنة الأصلية':'Passive — لا تُرسل إعدادات المزامنة'],...Object.entries(d.options)]);
  if(lastJob!==results.attendance?.id){page=0;lastJob=results.attendance?.id;}
  const describe=q=>q?`${labels[q.status]||q.status} · عدد السجلات: ${q.count} · رمز النتيجة: ${q.returnCode??'—'}`:'لا يوجد طلب.';
  text('jobSummary',describe(j));
  const emp=results.employees?.rows||[];const att=results.attendance?.rows||[];
  text('employeeStatus',describe(results.employees));text('attendanceStatus',describe(results.attendance));
  rows('employeeRows',emp.slice(0,1000).map(x=>[x.id,x.name,x.privilege]),3);text('employeeCount',`عرض ${Math.min(emp.length,1000)} من ${emp.length}`);
  page=Math.min(page,Math.max(0,Math.ceil(att.length/100)-1));rows('attendanceRows',att.slice(page*100,page*100+100).map(x=>[x.id,x.time,x.status,x.verify,x.workCode]),5);text('attendanceCount',`عرض ${att.length?page*100+1:0}–${Math.min((page+1)*100,att.length)} من ${att.length}`);$('prev').disabled=page===0;$('next').disabled=(page+1)*100>=att.length;
  rows('eventRows',events.map(x=>[time(x.time),x.type,x.message]),3);const active=j&&['queued','sent','receiving'].includes(j.status);$('getEmployees').disabled=!!active||busy;$('getAttendance').disabled=!!active||busy;$('clear').disabled=!!active||busy;
}
function showError(message){$('error').hidden=!message;text('error',message||'');}
let fetching=false;async function refresh(){if(fetching)return;fetching=true;try{const r=await fetch('/api/state',{cache:'no-store'});if(!r.ok)throw Error('تعذر الاتصال بلوحة التحكم');state=await r.json();render();}catch(e){showError(e.message);}finally{fetching=false;}}
async function action(path,data){if(busy)return;busy=true;showError('');render();try{const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Dashboard-Request':'1'},body:JSON.stringify(data)});const p=await r.json();if(!r.ok)throw Error(p.error||'تعذر تنفيذ الطلب');await refresh();}catch(e){showError(e.message);}finally{busy=false;render();}}
$('getEmployees').addEventListener('click',()=>action('/api/query',{kind:'employees'}));$('attendanceForm').addEventListener('submit',e=>{e.preventDefault();action('/api/query',{kind:'attendance',from:$('from').value,to:$('to').value});});$('clear').addEventListener('click',()=>action('/api/clear',{}));$('prev').addEventListener('click',()=>{page--;render();});$('next').addEventListener('click',()=>{page++;render();});refresh();setInterval(refresh,3000);
