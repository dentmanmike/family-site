// Private scheduled maintenance only; never serves audit records over HTTP.
export async function pruneSecurity(db, now = Math.floor(Date.now() / 1000)) {
 const audit = db.prepare('DELETE FROM audit_events WHERE rowid IN (SELECT rowid FROM audit_events WHERE occurred_at < ? ORDER BY occurred_at LIMIT 1000)').bind(now - 30 * 86400);
 const limits = db.prepare('DELETE FROM login_limits WHERE rowid IN (SELECT rowid FROM login_limits WHERE updated_at < ? ORDER BY updated_at LIMIT 1000)').bind(now - 86400);
 const totals = {auditDeleted:0, limitsDeleted:0};
 for (let batch = 0; batch < 10; batch++) {
  const results = await db.batch([audit, limits]);
  const auditChanges = results[0].meta.changes, limitChanges = results[1].meta.changes;
  totals.auditDeleted += auditChanges; totals.limitsDeleted += limitChanges;
  if (auditChanges < 1000 && limitChanges < 1000) break;
 }
 return totals;
}
export default {
 async scheduled(event, env) { await pruneSecurity(env.SECURITY_DB); },
 fetch() { return new Response('Not found', {status:404, headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}}); },
};
