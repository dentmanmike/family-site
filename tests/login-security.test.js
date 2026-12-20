import {limitLogin, clientIP} from '../lib/login-security.js';
import {Worker} from 'node:worker_threads';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {onRequest as auth} from '../functions/auth.js';
import {securityDB} from './helpers/security-db.js';
import {session} from '../lib/session.js';
const credentials = {FAMILY_USER:'fixture-owner', FAMILY_PASS:'fixture-password'};
function request({ip='192.0.2.1', host='family.example', password='wrong', extra={}, logout=false}={}) {
 const body = new FormData(); body.set('username',credentials.FAMILY_USER); body.set('password',password);
 return new Request(`https://${host}/auth${logout?'?logout=1':''}`, {method:'POST',headers:{Origin:`https://${host}`, ...(ip===null?{}:{'CF-Connecting-IP':ip}),...extra},body});
}
function fixture() { return {...credentials, SECURITY_DB:securityDB()}; }
test('only a bounded authoritative IP is accepted; spoofed forwarding does not help', async()=>{
 for(const ip of [null, '', 'not-an-ip', '1.2.3.999', '1.2.3.4, 5.6.7.8', 'a'.repeat(100), 'fe80::1%zone', '[::1]']) {
  const response = await auth({env:fixture(),request:request({ip,extra:{'X-Forwarded-For':'192.0.2.3'}})});
  assert.equal(response.status,503,String(ip)); assert.equal(response.headers.get('Set-Cookie'),null);
 }
});
test('successful login durably records only the minimal audit fields before cookie', async()=>{
 const env=fixture();
 const response=await auth({env,request:request({password:credentials.FAMILY_PASS,extra:{'CF-IPCountry':'US',Cookie:'private-cookie','User-Agent':'private-agent'}})});
 assert.equal(response.status,200);
 assert.match(response.headers.get('Set-Cookie'),/family_session=/);
 assert.ok(env.SECURITY_DB.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='audit_events'").get(), 'durable audit table exists');
 const rows=env.SECURITY_DB.sqlite.prepare('SELECT * FROM audit_events').all();
 assert.equal(rows.length,1);
 assert.deepEqual(Object.keys(rows[0]).sort(),['client_ip','country','event_id','event_type','http_status','occurred_at']);
 assert.equal(rows[0].event_type,'login_success'); assert.equal(rows[0].http_status,200);
 assert.equal(rows[0].country,'US'); assert.equal(rows[0].client_ip,'192.0.2.1');
 assert.match(rows[0].event_id,/^[0-9a-f-]{36}$/);
 assert.ok(Math.abs(rows[0].occurred_at-Math.floor(Date.now()/1000))<5);
 for(const secret of [...Object.values(credentials),'private-cookie','private-agent']) assert.ok(!JSON.stringify(rows).includes(secret));
});
test('audit storage failure returns 503 without a successful cookie', async()=>{
 const env=fixture();
 env.SECURITY_DB.sqlite.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(FAIL,'fixture audit unavailable'); END");
 let response;
 try { response=await auth({env,request:request({password:credentials.FAMILY_PASS})}); } catch {}
 assert.equal(response?.status,503);
 assert.equal(response.headers.get('Set-Cookie'),null);
});
test('login response remains pending until audit storage resolves', async()=>{
 const env=fixture(), db=env.SECURITY_DB;
 let release, started, resolved=false;
 const gate=new Promise(resolve=>{release=resolve;});
 const inserting=new Promise(resolve=>{started=resolve;});
 // Only the storage promise is delayed; every SQL operation uses real SQLite.
 env.SECURITY_DB={...db,prepare(sql) {
  const statement=db.prepare(sql);
  if(!sql.startsWith('INSERT INTO audit_events')) return statement;
  return {bind(...values) {
   const bound=statement.bind(...values);
   return {async run() {started(); await gate; return bound.run();}};
  }};
 }};
 const pending=auth({env,request:request({password:credentials.FAMILY_PASS})}).then(response=>{resolved=true; return response;});
 await inserting;
 try {
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(resolved,false,'no response or cookie may escape before durable insertion');
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM audit_events').get().n,0);
 } finally {release();}
 const response=await pending;
 assert.equal(response.status,200); assert.match(response.headers.get('Set-Cookie'),/family_session=/);
 assert.equal(db.sqlite.prepare("SELECT count(*) n FROM audit_events WHERE event_type='login_success'").get().n,1);
});
test('maintenance storage failure returns 503 without a login cookie', async()=>{
 const env=fixture();
 env.SECURITY_DB.sqlite.exec("CREATE TRIGGER fail_maintenance BEFORE INSERT ON security_maintenance BEGIN SELECT RAISE(FAIL,'maintenance unavailable'); END");
 const response=await auth({env,request:request({password:credentials.FAMILY_PASS})});
 assert.equal(response.status,503); assert.equal(response.headers.get('Set-Cookie'),null);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT count(*) n FROM audit_events').get().n,0);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT count(*) n FROM login_limits').get().n,0);
});
test('failed credentials record a redacted login_failure', async()=>{
 const env=fixture();
 assert.equal((await auth({env,request:request({password:'private-password',extra:{'CF-IPCountry':'not-a-country'}})})).status,401);
 const rows=env.SECURITY_DB.sqlite.prepare('SELECT * FROM audit_events').all();
 assert.equal(rows.length,1); assert.equal(rows[0].event_type,'login_failure');
 assert.equal(rows[0].http_status,401); assert.equal(rows[0].country,null);
 assert.ok(!JSON.stringify(rows).includes('private-password'));
});
test('malformed forms consume an attempt and record login_invalid', async()=>{
 const env=fixture();
 const req=new Request('https://family.example/auth',{method:'POST',headers:{Origin:'https://family.example','CF-Connecting-IP':'192.0.2.1','Content-Type':'multipart/form-data; boundary=missing'},body:'private malformed payload'});
 assert.equal((await auth({env,request:req})).status,400);
 const row=env.SECURITY_DB.sqlite.prepare('SELECT * FROM audit_events').get();
 assert.equal(row?.event_type,'login_invalid'); assert.equal(row.http_status,400);
 assert.ok(!JSON.stringify(row).includes('private malformed payload'));
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT attempt_count FROM login_limits').get().attempt_count,1);
});
test('repetitive denials produce one transition event and no further limiter writes', async()=>{
 const env=fixture();
 for(let i=0;i<11;i++) await auth({env,request:request()});
 assert.equal(env.SECURITY_DB.sqlite.prepare("SELECT count(*) n FROM audit_events WHERE event_type='login_rate_limited'").get().n,1);
 const before=env.SECURITY_DB.sqlite.prepare('SELECT total_changes() n').get().n;
 for(let i=0;i<30;i++) assert.equal((await auth({env,request:request()})).status,429);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT total_changes() n').get().n,before);
 const row=env.SECURITY_DB.sqlite.prepare('SELECT attempt_count,json_array_length(attempts) n FROM login_limits').get();
 assert.equal(row.attempt_count,11); assert.equal(row.n,10);
});
test('anonymous and invalid-session logouts clear cookies without audit or limiter writes', async()=>{
 const env=fixture();
 for(const extra of [{},{Cookie:'family_session=invalid'}]) {
  for(let i=0;i<12;i++) {
   const response=await auth({env,request:request({logout:true,extra})});
   assert.equal(response.status,200); assert.match(response.headers.get('Set-Cookie'),/Max-Age=0/);
  }
 }
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT count(*) n FROM audit_events').get().n,0);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT total_changes() n').get().n,0);
});
test('authenticated logout writes once per canonical trusted IP per 15-minute bucket', async(t)=>{
 t.mock.timers.enable({apis:['Date'],now:2000000700000});
 const env=fixture(), cookie=`family_session=${await session(credentials)}`;
 for(let i=0;i<12;i++) {
  const response=await auth({env,request:request({logout:true,ip:i%2?'2001:db8::1':'2001:0DB8:0:0:0:0:0:1',extra:{Cookie:cookie,'X-Forwarded-For':`192.0.2.${i}`}})});
  assert.equal(response.status,200); assert.match(response.headers.get('Set-Cookie'),/Max-Age=0/);
 }
 const rows=env.SECURITY_DB.sqlite.prepare('SELECT * FROM audit_events').all();
 assert.equal(rows.length,1);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT total_changes() n').get().n,1);
 assert.equal(rows[0].event_id,`logout:2001:db8::1:${Math.floor(Date.now()/900000)}`);
 assert.equal(rows[0].client_ip,'2001:db8::1');
 assert.ok(!JSON.stringify(rows).includes(cookie));
 assert.ok(!JSON.stringify(rows).includes(credentials.FAMILY_USER));
 t.mock.timers.tick(900000);
 assert.equal((await auth({env,request:request({logout:true,ip:'2001:db8::1',extra:{Cookie:cookie}})})).status,200);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT count(*) n FROM audit_events').get().n,2);
 assert.equal((await auth({env,request:request({logout:true,ip:'192.0.2.2',extra:{Cookie:cookie}})})).status,200);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT count(*) n FROM audit_events').get().n,3);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT count(*) n FROM login_limits').get().n,0);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT count(*) n FROM security_maintenance').get().n,0);
});
test('logout audits without consuming limiter capacity and always clears cookie', async()=>{
 const env=fixture(), extra={Cookie:`family_session=${await session(credentials)}`};
 const response=await auth({env,request:request({logout:true,extra})});
 assert.equal(response.status,200); assert.match(response.headers.get('Set-Cookie'),/Max-Age=0/);
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT event_type FROM audit_events').get()?.event_type,'logout');
 assert.equal(env.SECURITY_DB.sqlite.prepare('SELECT count(*) n FROM login_limits').get().n,0);
 env.SECURITY_DB.sqlite.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(FAIL,'unavailable'); END");
 for (const variant of [env,credentials,{}]) {
  const r=await auth({env:variant,request:request({logout:true,ip:null})});
  assert.equal(r.status,200); assert.match(r.headers.get('Set-Cookie'),/Max-Age=0/);
 }
 const failed=await auth({env,request:request({logout:true,extra})});
 assert.equal(failed.status,200); assert.match(failed.headers.get('Set-Cookie'),/Max-Age=0/);
});
test('maintenance deletes at most 100 expired rows per indexed table per minute', async()=>{
 const security=await import('../lib/login-security.js');
 assert.equal(typeof security.maintainSecurity,'function');
 const db=securityDB(), now=Math.floor(Date.now()/1000), retention=30*86400;
 const event=db.sqlite.prepare("INSERT INTO audit_events VALUES(?,?,'login_failure','192.0.2.1',NULL,401)");
 const counter=db.sqlite.prepare("INSERT INTO login_limits VALUES(?, '[1]',1,0,?)");
 for(let i=0;i<150;i++) {event.run(`expired-${i}`,now-retention-1); counter.run(`expired-${i}`,now-86401);}
 event.run('boundary',now-retention); event.run('fresh',now);
 counter.run('boundary',now-86400); counter.run('fresh',now);
 await security.maintainSecurity(db,now);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM audit_events').get().n,52);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM login_limits').get().n,52);
 const before=db.sqlite.prepare('SELECT total_changes() n').get().n;
 await security.maintainSecurity(db,now+1);
 assert.equal(db.sqlite.prepare('SELECT total_changes() n').get().n,before);
 await security.maintainSecurity(db,now+60);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM audit_events').get().n,1);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM login_limits').get().n,1);
 const plans=db.sqlite.prepare('EXPLAIN QUERY PLAN SELECT rowid FROM audit_events WHERE occurred_at<? ORDER BY occurred_at LIMIT 100').all(now);
 assert.ok(plans.some(row=>row.detail.includes('audit_events_time')));
});
test('login triggers bounded maintenance of expired durable rows', async()=>{
 const env=fixture();
 env.SECURITY_DB.sqlite.prepare("INSERT INTO audit_events VALUES('old',0,'logout','192.0.2.1',NULL,200)").run();
 assert.equal((await auth({env,request:request()})).status,401);
 assert.equal(env.SECURITY_DB.sqlite.prepare("SELECT count(*) n FROM audit_events WHERE event_id='old'").get().n,0);
});
test('retained audit view excludes expired backlog even before physical cleanup', async()=>{
 const db=securityDB();
 assert.ok(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='recent_audit_events' AND type='view'").get(),'retained view exists');
 const now=Math.floor(Date.now()/1000);
 const insert=db.sqlite.prepare("INSERT INTO audit_events VALUES(?,?,'logout','192.0.2.1',NULL,200)");
 insert.run('expired',now-30*86400-1); insert.run('fresh',now);
 assert.deepEqual(db.sqlite.prepare('SELECT event_id FROM recent_audit_events').all().map(r=>r.event_id),['fresh']);
});
test('rolling window releases only expired attempts and refreshes the denial transition', async()=>{
 const db=securityDB(), ip='192.0.2.1', start=2000000000;
 for(let i=0;i<10;i++) assert.equal((await limitLogin(db,ip,start+i*10)).allowed,true);
 assert.equal((await limitLogin(db,ip,start+100)).transition,true);
 assert.equal((await limitLogin(db,ip,start+899)).allowed,false);
 assert.equal((await limitLogin(db,ip,start+900)).allowed,true);
 const blocked=await limitLogin(db,ip,start+900);
 assert.equal(blocked.allowed,false); assert.equal(blocked.transition,true); assert.equal(blocked.retryAfter,10);
 assert.equal((await limitLogin(db,ip,start+2000)).allowed,true);
 assert.equal(db.sqlite.prepare('SELECT attempt_count FROM login_limits').get().attempt_count,1);
});
test('all hosts share one IP key while independent IPs retain capacity; XFF ignored', async()=>{
 const env=fixture();
 for(let i=0;i<10;i++) {
  const host=['family.example','www.family.example','deployment.project.pages.dev'][i%3];
  assert.equal((await auth({env,request:request({host,extra:{'X-Forwarded-For':`198.51.100.${i}`}})})).status,401);
 }
 assert.equal((await auth({env,request:request({host:'www.family.example',extra:{'X-Forwarded-For':'203.0.113.7'}})})).status,429);
 assert.equal((await auth({env,request:request({ip:'192.0.2.2'})})).status,401);
 assert.equal(clientIP(request({ip:'2001:0DB8:0:0:0:0:0:1'})),clientIP(request({ip:'2001:db8::1'})));
});
test('missing binding and SQLite errors fail closed with no cookie', async()=>{
 const broken=fixture(); broken.SECURITY_DB.sqlite.exec('DROP TABLE login_limits');
 for(const env of [credentials,broken,{...credentials,DISABLE_LOGIN_SECURITY:true}]) {
  const result=await auth({env,request:request({password:credentials.FAMILY_PASS})});
  assert.equal(result.status,503); assert.equal(result.headers.get('Set-Cookie'),null);
 }
});
test('real concurrent SQLite connections cannot oversubscribe the IP limit', async()=>{
 const directory=mkdtempSync(join(tmpdir(),'family-security-'));
 const path=join(directory,'security.sqlite');
 const db=securityDB(path);
 try {
  const source=`
   const {parentPort,workerData}=await import('node:worker_threads');
   const {securityDB}=await import(workerData.adapter);
   const {onRequest}=await import(workerData.auth);
   const db=securityDB(workerData.path);
   const statuses=[];
   for(let i=0;i<5;i++) {
    const request=new Request('https://family.example/auth',{method:'POST',headers:{Origin:'https://family.example','CF-Connecting-IP':'192.0.2.1'},body:new URLSearchParams({username:'wrong',password:'wrong'})});
    statuses.push((await onRequest({env:{FAMILY_USER:'fixture',FAMILY_PASS:'fixture',SECURITY_DB:db},request})).status);
   }
   db.sqlite.close(); parentPort.postMessage(statuses);
  `;
  const results=await Promise.all(Array.from({length:8},()=>new Promise((resolve,reject)=>{
   const worker=new Worker(source,{eval:true,type:'module',workerData:{path,adapter:new URL('./helpers/security-db.js',import.meta.url).href,auth:new URL('../functions/auth.js',import.meta.url).href}});
   worker.once('message',resolve); worker.once('error',reject); worker.once('exit',code=>{if(code) reject(new Error(`Worker exited ${code}`));});
  })));
  const statuses=results.flat();
  assert.equal(statuses.filter(s=>s===401).length,10); assert.equal(statuses.filter(s=>s===429).length,30);
  assert.equal(db.sqlite.prepare("SELECT count(*) n FROM audit_events WHERE event_type='login_rate_limited'").get().n,1);
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM audit_events').get().n,11);
 } finally {db.sqlite.close(); rmSync(directory,{recursive:true,force:true});}
});
test('ten login attempts allowed, eleventh denied without cookie', async()=>{
 const env = fixture();
 for(let i=0;i<10;i++) assert.equal((await auth({env,request:request()})).status,401);
 const denied = await auth({env,request:request()});
 assert.equal(denied.status,429);
 assert.ok(Number(denied.headers.get('Retry-After')) > 0);
 assert.equal(denied.headers.get('Set-Cookie'),null);
});
