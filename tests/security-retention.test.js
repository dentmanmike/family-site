import {test} from 'node:test';
import assert from 'node:assert/strict';
import {securityDB} from './helpers/security-db.js';
const module = await import('../maintenance/security-retention.js').catch(() => ({pruneSecurity:async()=>undefined}));
test('daily drain processes multiple batches but caps database work at ten batches',async()=>{
 const db=securityDB(),now=1800000000;
 db.sqlite.exec('BEGIN');
 const add=db.sqlite.prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?)');
 for(let i=0;i<10001;i++) add.run(String(i),now-30*86400-1,'login_failure','192.0.2.1',null,401);
 db.sqlite.exec('COMMIT');
 let batches=0;const original=db.batch.bind(db);db.batch=async statements=>{batches++;return original(statements);};
 const result=await module.pruneSecurity(db,now);
 assert.equal(result.auditDeleted,10000);assert.equal(batches,10);
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM audit_events').get().count,1);
 db.sqlite.close();
});
test('scheduled retention removes expired metadata while preserving exact retention boundaries', async()=>{
 const db=securityDB(), now=1800000000;
 const add=db.sqlite.prepare('INSERT INTO audit_events VALUES(?,?,?,?,?,?)');
 for(const [id,time] of [['expired',now-30*86400-1],['boundary',now-30*86400],['current',now]]) add.run(id,time,'login_failure','192.0.2.1',null,401);
 const limit=db.sqlite.prepare('INSERT INTO login_limits VALUES(?,?,?,?,?)');
 limit.run('192.0.2.2','[]',1,0,now-86400-1);limit.run('192.0.2.3','[]',1,0,now-86400);
 await module.pruneSecurity(db,now);
 assert.deepEqual(db.sqlite.prepare('SELECT event_id FROM audit_events ORDER BY event_id').all().map(x=>x.event_id),['boundary','current']);
 assert.deepEqual(db.sqlite.prepare('SELECT client_ip FROM login_limits').all().map(x=>x.client_ip),['192.0.2.3']);
 db.sqlite.close();
});
