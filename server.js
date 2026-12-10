'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const cfg = {
  sn: process.env.DEVICE_SN || 'SPK7251201351',
  ip: process.env.DEVICE_IP || '',
  admsPort: Number(process.env.ADMS_PORT || 7005),
  uiPort: Number(process.env.UI_PORT || 7007),
  admsBind: process.env.ADMS_BIND || '0.0.0.0',
  uiBind: '127.0.0.1',
  password: process.env.DASHBOARD_PASSWORD || '',
  user: 'admin',
  mode: process.env.HANDSHAKE_MODE || 'passive',
  ttl: 15 * 60 * 1000,
};
if (!cfg.ip || (cfg.password.length < 16 || cfg.password.startsWith('CHANGE_THIS')) || !['passive','original'].includes(cfg.mode)) {
  console.error('Set DEVICE_IP, DASHBOARD_PASSWORD (16+ characters), and valid HANDSHAKE_MODE.'); process.exit(1);
}
const maxRows = 50000;
const device = { lastSeen: null, lastPoll: null, requests: 0, blocked: 0, options: {}, lastPath: null };
const events = [];
let job = null;
const results = {employees:null, attendance:null};
let lastSentAt = 0;
let nextId = Math.floor(Date.now()/1000);
function event(type, message) {
  events.unshift({time: new Date().toISOString(), type, message});
  if(events.length > 100) events.length = 100;
}
function touch(route) {device.lastSeen=Date.now();device.lastPath=route;device.requests++;}
function sweep() {
  const now=Date.now();
  for(const kind of Object.keys(results))if(results[kind]&&now-results[kind].created>cfg.ttl){if(job===results[kind])job=null;results[kind]=null;event('info','انتهت مدة الاحتفاظ المؤقت بالنتائج');}
  if(job && ['queued','sent','receiving'].includes(job.status) && now-job.created > 120000) {
    job.status='timeout'; event('warning','انتهت مهلة الطلب؛ قد تكون النتائج جزئية');
  }
  if(job && job.status==='receiving' && job.lastData && now-job.lastData>12000 && job.returnCode==='0') job.status='received';
  // Metadata only, never store request bodies in logs.
}
setInterval(sweep,2000).unref();
function reply(res, body='OK', status=200, type='text/plain; charset=utf-8') {
  res.writeHead(status,{'Content-Type':type,'Content-Length':Buffer.byteLength(body),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(body);
}
function json(res,obj,status=200){reply(res,JSON.stringify(obj),status,'application/json; charset=utf-8');}
async function readBody(req,max=5*1024*1024){
  const chunks=[];let size=0;
  for await(const chunk of req){ size+=chunk.length; if(size>max){const e=new Error('body too large');e.code=413;throw e;} chunks.push(chunk); }
  return Buffer.concat(chunks).toString('utf8');
}
function isActive(){return job && ['queued','sent','receiving'].includes(job.status);}
function parseUser(line,table){
  line=line.trim();
  if(table==='OPERLOG'&&!/^USER\s/i.test(line))return null;
  line=line.replace(/^USER\s+/i,'');
  const fields=Object.create(null);
  for(const field of line.split('\t')){ const i=field.indexOf('=');if(i>0)fields[field.slice(0,i).trim().toLowerCase()]=field.slice(i+1); }
  if(!fields.pin)return null;
  return {id:fields.pin.slice(0,80),name:(fields.name||'').slice(0,256),privilege:(fields.pri??fields.privilege??'').slice(0,30)};
}
function validDate(d){if(typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d))return false;const t=new Date(d+'T00:00:00Z');return !isNaN(t)&&t.toISOString().slice(0,10)===d;}
function parseAttendance(line){
  const f=line.split('\t');if(f.length<2||!f[0]||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(f[1])||!validDate(f[1].slice(0,10)))return null;
  return {id:f[0].slice(0,80),time:f[1],status:(f[2]||'').slice(0,30),verify:(f[3]||'').slice(0,30),workCode:(f[4]||'').slice(0,30)};
}
const adms=http.createServer(async(req,res)=>{
  try {
    const u=new URL(req.url,'http://localhost');const route=u.pathname;const table=(u.searchParams.get('table')||'').toUpperCase();
    const ip=req.socket.remoteAddress?.replace(/^::ffff:/,'');
    if(ip!==cfg.ip||u.searchParams.get('SN')!==cfg.sn){req.resume();return reply(res,'Forbidden',403);}
    if(!['/iclock/cdata','/iclock/ping','/iclock/getrequest','/iclock/devicecmd','/iclock/querydata'].includes(route)){req.resume();return reply(res,'Not found',404);}
    touch(route);sweep();
    if(req.method==='GET'){
      if(route==='/iclock/cdata'){
        event('info','طلب اتصال من الجهاز');
        if(cfg.mode==='original')return reply(res,[`GET OPTION FROM: ${cfg.sn}`,'ErrorDelay=30','Delay=10','TransInterval=1','TransFlag=TransData AttLog','Realtime=1','TimeZone=3','ServerVer=2.2.14','SupportPing=1'].join('\n')+'\n');
        return reply(res); // passive mode does not advertise new sync settings; firmware may refuse it.
      }
      if(route==='/iclock/ping')return reply(res);
      if(route==='/iclock/getrequest'){
        device.lastPoll=Date.now();
        if(job?.status==='queued'){
          job.status='sent';job.sentAt=Date.now();lastSentAt=job.sentAt;
          const command=job.kind==='employees'?'DATA QUERY USERINFO':`DATA QUERY ATTLOG StartTime=${job.from} 00:00:00\tEndTime=${job.to} 23:59:59`;
          event('info',`تم إرسال طلب ${job.kind==='employees'?'الموظفين':'الحضور'} #${job.id}`);
          return reply(res,`C:${job.id}:${command}\n`);
        }
        return reply(res);
      }
      return reply(res,'Not found',404);
    }
    if(req.method!=='POST'){req.resume();return reply(res,'Method not allowed',405);}
    if(route==='/iclock/devicecmd'){
      const p=new URLSearchParams(await readBody(req,16384));
      if(job&&p.get('ID')===String(job.id)&&job.sentAt&&['sent','receiving','received'].includes(job.status)){
        job.returnCode=(p.get('Return')||'').slice(0,20);
        event('info',`استجابة الأمر #${job.id}: ${job.returnCode}`);
        if(job.returnCode!=='0')job.status='error';
        else if(job.rows.size)job.status='receiving';
        else {job.status='receiving';job.lastData=Date.now();}
      }
      return reply(res);
    }
    if(route!=='/iclock/cdata'&&route!=='/iclock/querydata'){req.resume();return reply(res,'Not found',404);}
    if(table==='OPTIONS'){
      const body=await readBody(req,65536);const allow=new Set(['DeviceName','FWVersion','Platform','PushVersion','UserCount','AttLogCount','~DeviceName']);
      for(const item of body.split(/[\r\n,\t]+/)){const i=item.indexOf('=');if(i>0&&allow.has(item.slice(0,i).trim()))device.options[item.slice(0,i).trim()]=item.slice(i+1).trim().slice(0,120);}
      return reply(res);
    }
    // Reject unrequested uploads and biometric tables without decoding or retaining their bodies.
    const accepting=job&&job.sentAt&&['sent','receiving','received'].includes(job.status)&&Date.now()-job.created<120000;
    const queryKind=route==='/iclock/querydata'&&!table ? job?.kind : null;
    const responseId=u.searchParams.get('cmdid');
    if(responseId&&(!job||responseId!==String(job.id))){req.resume();return reply(res,'Not stored',503);}
    const employeeTable=table==='USERINFO'||table==='OPERLOG'||queryKind==='employees';
    const attTable=table==='ATTLOG'||queryKind==='attendance';
    if(!accepting||!(job.kind==='employees'?employeeTable:attTable)||/BIO|FACE|FINGER|PHOTO|USERPIC|FP|TMP/.test(table)){
      req.resume();device.blocked++;if(device.blocked===1||device.blocked%10===0)event('warning',`رُفض رفع غير مطلوب (${/^[A-Z0-9_]{1,30}$/.test(table)?table:'UNKNOWN'}) دون تأكيد`);
      return reply(res,'Not stored',503);
    }
    const active=job;
    const body=await readBody(req);
    if(job!==active||!['sent','receiving','received'].includes(active.status))return reply(res,'Request expired',503);
    const lines=body.split(/\r?\n/).filter(x=>x.trim());
    if(!lines.length)return reply(res,'Not stored',503);
    const batch=new Map();
    for(const line of lines){
      const row=active.kind==='employees'?parseUser(line,table):parseAttendance(line);
      if(!row||(active.kind==='attendance'&&(row.time.slice(0,10)<active.from||row.time.slice(0,10)>active.to))){event('warning','رُفضت دفعة غير مطابقة للطلب دون تأكيد');return reply(res,'Not stored',503);}
      const key=active.kind==='employees'?row.id:JSON.stringify(row);batch.set(key,row);
    }
    let newCount=0;for(const key of batch.keys())if(!active.rows.has(key))newCount++;
    if(active.rows.size+newCount>maxRows)return reply(res,'Limit reached',503);
    for(const [key,row] of batch)active.rows.set(key,row);
    active.lastData=Date.now();active.status='receiving';
    event('success',`استُقبلت دفعة: ${lines.length} سجل؛ الإجمالي ${active.rows.size}`);
    // ACK only a fully parsed requested batch held in RAM. May advance device sync cursor.
    return reply(res,`OK: ${lines.length}`);
  } catch(e){if(!res.headersSent)reply(res,'Request failed',e.code===413?413:500);else res.end();}
});
adms.requestTimeout=20000;adms.headersTimeout=10000;adms.maxConnections=40;

const files={ '/':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','application/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8']};
const expected=Buffer.from('Basic '+Buffer.from(`${cfg.user}:${cfg.password}`).toString('base64'));
function authorized(req){const value=Buffer.from(req.headers.authorization||'');return value.length===expected.length&&crypto.timingSafeEqual(value,expected);}
function jobView(j,withRows=true){return j?{id:j.id,kind:j.kind,from:j.from,to:j.to,status:j.status,created:j.created,returnCode:j.returnCode??null,count:j.rows.size,...(withRows?{rows:[...j.rows.values()]}:{})}:null;}
function summary(){sweep();return {device:{...device,serial:cfg.sn,ip:cfg.ip,online:!!device.lastSeen&&Date.now()-device.lastSeen<90000},mode:cfg.mode,events,job:jobView(job,false),results:{employees:jobView(results.employees),attendance:jobView(results.attendance)}};}
const ui=http.createServer(async(req,res)=>{
  try{
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
    if(!authorized(req)){res.setHeader('WWW-Authenticate','Basic realm="ZKTeco dashboard", charset="UTF-8"');return reply(res,'Authentication required',401);}
    const u=new URL(req.url,'http://localhost');
    if(req.method==='GET'&&files[u.pathname]){const [file,type]=files[u.pathname];return reply(res,fs.readFileSync(path.join(__dirname,'public',file)),200,type);}
    if(req.method==='GET'&&u.pathname==='/api/state')return json(res,summary());
    if(req.method==='POST'&&['/api/query','/api/clear'].includes(u.pathname)){
      // Custom header and same-origin browser requests prevent ordinary cross-site form submissions.
      if(req.headers['x-dashboard-request']!=='1'||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['sec-fetch-site']==='cross-site')return json(res,{error:'Forbidden'},403);
      const data=JSON.parse(await readBody(req,4096)||'{}');sweep();
      if(u.pathname==='/api/clear'){if(isActive())return json(res,{error:'انتظر انتهاء الطلب أو المهلة قبل المسح'},409);job=null;results.employees=null;results.attendance=null;events.length=0;return json(res,{ok:true});}
      if(isActive())return json(res,{error:'يوجد طلب قيد التنفيذ'},409);
      if(lastSentAt&&Date.now()-lastSentAt<120000)return json(res,{error:'انتظر انتهاء نافذة استقبال الطلب السابق (دقيقتان)'},409);
      if(!['employees','attendance'].includes(data.kind))return json(res,{error:'نوع غير صالح'},400);
      if(data.kind==='attendance'&&(!validDate(data.from)||!validDate(data.to)||data.from>data.to||(Date.parse(data.to)-Date.parse(data.from))/86400000>366))return json(res,{error:'حدد فترة صحيحة لا تتجاوز 366 يومًا'},400);
      job={id:++nextId,kind:data.kind,from:data.from,to:data.to,status:'queued',created:Date.now(),sentAt:null,lastData:null,rows:new Map()};results[job.kind]=job;event('info','تم وضع الطلب في قائمة الانتظار');return json(res,{ok:true,id:job.id},202);
    }
    return reply(res,'Not found',404);
  }catch(e){if(!res.headersSent)json(res,{error:'تعذر تنفيذ الطلب'},e.code===413?413:400);else res.end();}
});
ui.requestTimeout=15000;ui.headersTimeout=10000;ui.maxConnections=30;
adms.listen(cfg.admsPort,cfg.admsBind,()=>event('info',`ADMS listening on ${cfg.admsPort}`));
ui.listen(cfg.uiPort,cfg.uiBind,()=>console.log(`Dashboard on http://${cfg.uiBind}:${cfg.uiPort}`));
for(const server of [adms,ui])server.on('error',e=>{console.error(e.message);process.exit(1);});
for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{adms.close();ui.close();setTimeout(()=>process.exit(0),500).unref();});
