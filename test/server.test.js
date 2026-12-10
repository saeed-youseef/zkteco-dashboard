'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {spawn}=require('node:child_process');const path=require('node:path');
test('ADMS simulator: authentication, queue, biometric rejection, user parsing, command result',async t=>{
  const port=18705,ui=18707,password='test-password-not-for-production';
  const child=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,DEVICE_SN:'TEST-SN',DEVICE_IP:'127.0.0.1',DASHBOARD_PASSWORD:password,ADMS_PORT:String(port),UI_PORT:String(ui),HANDSHAKE_MODE:'passive'},stdio:'ignore'});t.after(()=>child.kill());
  const base=`http://127.0.0.1:${ui}`,device=`http://127.0.0.1:${port}`;
  const auth='Basic '+Buffer.from('admin:'+password).toString('base64');
  for(let i=0;i<60;i++){try{await fetch(base);break;}catch{await new Promise(r=>setTimeout(r,50));}}
  const get=async p=>fetch(base+p,{headers:{Authorization:auth}});
  const api=(p,body)=>fetch(base+p,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json','X-Dashboard-Request':'1'},body:JSON.stringify(body)});
  const ad=(p,body)=>fetch(device+p,body===undefined?{}:{method:'POST',body});
  assert.equal((await fetch(base)).status,401);assert.equal((await get('/')).status,200);
  assert.equal((await ad('/iclock/ping?SN=WRONG')).status,403);
  assert.equal(await (await ad('/iclock/cdata?SN=TEST-SN&options=all')).text(),'OK');
  assert.equal((await ad('/iclock/cdata?SN=TEST-SN&table=BIODATA','fake-template')).status,503);
  assert.equal((await ad('/iclock/cdata?SN=TEST-SN&table=USERINFO','PIN=1\tName=Unrequested')).status,503);
  assert.equal((await api('/api/query',{kind:'attendance',from:'2026-02-30',to:'2026-03-02'})).status,400);
  const r=await api('/api/query',{kind:'employees'});assert.equal(r.status,202);const {id}=await r.json();
  assert.equal(await (await ad('/iclock/getrequest?SN=TEST-SN')).text(),`C:${id}:DATA QUERY USERINFO\n`);
  const upload=await ad('/iclock/cdata?SN=TEST-SN&table=OPERLOG','USER PIN=1\tName=Test User\tPri=0\tPassword=secret\nUSER PIN=2\tName=\tPri=1');assert.equal(upload.status,200);assert.equal(await upload.text(),'OK: 2');
  await ad('/iclock/devicecmd?SN=TEST-SN',`ID=${id}&Return=0&CMD=DATA QUERY`);
  const state=await (await get('/api/state')).json();assert.equal(state.results.employees.count,2);assert.equal(state.results.employees.rows[0].name,'Test User');assert.equal(state.job.returnCode,'0');assert.ok(!JSON.stringify(state).includes('secret'));assert.ok(!JSON.stringify(state).includes('fake-template'));
  assert.equal((await api('/api/query',{kind:'employees'})).status,409);
});
test('ADMS simulator: attendance query, date filtering, duplicate rows',async t=>{
  const port=18715,ui=18717,password='test-password-not-for-production';const child=spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env:{...process.env,DEVICE_SN:'TEST-SN',DEVICE_IP:'127.0.0.1',DASHBOARD_PASSWORD:password,ADMS_PORT:String(port),UI_PORT:String(ui),HANDSHAKE_MODE:'original'},stdio:'ignore'});t.after(()=>child.kill());
  const base=`http://127.0.0.1:${ui}`,device=`http://127.0.0.1:${port}`,auth='Basic '+Buffer.from('admin:'+password).toString('base64');
  for(let i=0;i<60;i++){try{await fetch(base);break;}catch{await new Promise(r=>setTimeout(r,50));}}
  const ad=(p,body)=>fetch(device+p,body===undefined?{}:{method:'POST',body});
  assert.match(await (await ad('/iclock/cdata?SN=TEST-SN')).text(),/Realtime=1/);
  const r=await fetch(base+'/api/query',{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json','X-Dashboard-Request':'1'},body:JSON.stringify({kind:'attendance',from:'2026-12-01',to:'2026-12-10'})});assert.equal(r.status,202);const {id}=await r.json();
  assert.equal(await (await ad('/iclock/getrequest?SN=TEST-SN')).text(),`C:${id}:DATA QUERY ATTLOG StartTime=2026-12-01 00:00:00\tEndTime=2026-12-10 23:59:59\n`);
  const route='/iclock/cdata?SN=TEST-SN&table=ATTLOG';const row='1\t2026-12-05 08:00:00\t255\t15\t0';
  assert.equal((await ad(route,'1\t2026-11-30 08:00:00')).status,503);assert.equal((await ad(route,row+'\n'+row)).status,200);
  const state=await (await fetch(base+'/api/state',{headers:{Authorization:auth}})).json();assert.equal(state.results.attendance.count,1);assert.equal(state.results.attendance.rows[0].status,'255');
});
