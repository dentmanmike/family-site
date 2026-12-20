const WINDOW = 15 * 60;
export async function maintainSecurity(db, now = Math.floor(Date.now()/1000)) {
 const lease = await db.prepare(`INSERT INTO security_maintenance(singleton,last_cleanup) VALUES(1,?1)
 ON CONFLICT(singleton) DO UPDATE SET last_cleanup=?1 WHERE last_cleanup <= ?1-60
 RETURNING last_cleanup`).bind(now).first();
 if (!lease) return;
 await db.batch([
  db.prepare('DELETE FROM audit_events WHERE rowid IN (SELECT rowid FROM audit_events WHERE occurred_at<? ORDER BY occurred_at LIMIT 100)').bind(now-30*86400),
  db.prepare('DELETE FROM login_limits WHERE rowid IN (SELECT rowid FROM login_limits WHERE updated_at<? ORDER BY updated_at LIMIT 100)').bind(now-86400),
 ]);
}
export async function auditEvent(db, request, eventType, status, now = Math.floor(Date.now()/1000)) {
 const country = request.headers.get('CF-IPCountry'), ip = clientIP(request);
 const logout = eventType === 'logout';
 const eventID = logout ? `logout:${ip}:${Math.floor(now/WINDOW)}` : crypto.randomUUID();
 await db.prepare(`${logout ? 'INSERT OR IGNORE' : 'INSERT'} INTO audit_events(event_id,occurred_at,event_type,client_ip,country,http_status) VALUES(?,?,?,?,?,?)`)
  .bind(eventID,now,eventType,ip,/^[A-Z]{2}$/.test(country || '') ? country : null,status).run();
}
export function clientIP(request) {
 const ip = request.headers.get('CF-Connecting-IP');
 if (!ip || ip.length > 45) throw new Error('Authoritative IP unavailable');
 if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(ip) && ip.split('.').every(part=>Number(part)<=255)) return ip;
 if (ip.includes(':') && /^[0-9a-fA-F:.]+$/.test(ip)) {
  try { return new URL(`https://[${ip}]/`).hostname.slice(1,-1); } catch {}
 }
 throw new Error('Invalid authoritative IP');
}
export async function limitLogin(db, ip, now = Math.floor(Date.now()/1000)) {
 await maintainSecurity(db,now);
 const recent = `(SELECT json_group_array(value) FROM json_each(login_limits.attempts) WHERE value > ?2 - ${WINDOW})`;
 const size = `json_array_length(${recent})`;
 const row = await db.prepare(`INSERT INTO login_limits(client_ip, attempts, attempt_count, blocked_until, updated_at)
 VALUES (?1,json_array(?2),1,0,?2)
 ON CONFLICT(client_ip) DO UPDATE SET
 attempts = CASE WHEN ${size} < 10 THEN json_insert(${recent}, '$[#]', ?2) ELSE ${recent} END,
 attempt_count = min(${size}+1,11),
 blocked_until = CASE WHEN ${size} >= 10 THEN (SELECT min(value) FROM json_each(${recent})) + ${WINDOW} ELSE 0 END,
 updated_at = ?2
 WHERE login_limits.blocked_until <= ?2
 RETURNING attempt_count, blocked_until`).bind(ip,now).first();
 if (row) return {allowed:row.attempt_count<=10, transition:row.attempt_count===11, retryAfter:Math.max(1,row.blocked_until-now)};
 const blocked = await db.prepare('SELECT blocked_until FROM login_limits WHERE client_ip=?').bind(ip).first();
 return {allowed:false, transition:false, retryAfter:Math.max(1,blocked.blocked_until-now)};
}
