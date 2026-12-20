import {auditEvent, clientIP, limitLogin} from '../lib/login-security.js';
import {verifyMemberPassword} from '../lib/member-password.js';
import {authenticated, configured, cookieOptions, reply, sameOrigin, session} from '../lib/session.js';
export async function onRequest({request, env}) {
 if (request.method === 'GET') return await authenticated(request,env) ? reply('OK') : reply('Unauthorized',401);
 if (request.method !== 'POST') return reply('Method not allowed',405,{'Allow':'GET, POST'});
 if (!sameOrigin(request)) return reply('Forbidden',403);
 if (new URL(request.url).searchParams.has('logout')) {
  try { if (await authenticated(request,env)) await auditEvent(env.SECURITY_DB,request,'logout',200); } catch { /* Clearing a session must never depend on audit availability. */ }
  return reply('Logged out',200,{'Set-Cookie':`family_session=; ${cookieOptions}; Max-Age=0`});
 }
 if (!configured(env)) return reply('Sign-in is not configured',503);
 try {
  const limit = await limitLogin(env.SECURITY_DB, clientIP(request));
  if (!limit.allowed) {
   if (limit.transition) await auditEvent(env.SECURITY_DB,request,'login_rate_limited',429);
   return reply('Too many login attempts',429,{'Retry-After':String(limit.retryAfter)});
  }
 } catch { return reply('Sign-in unavailable',503); }
 let form; try { form = await request.formData(); } catch {
  try { await auditEvent(env.SECURITY_DB, request, 'login_invalid',400); }
  catch { return reply('Sign-in unavailable',503); }
  return reply('Invalid form',400);
 }
 if (!(form.get('username') === env.FAMILY_USER && form.get('password') === env.FAMILY_PASS) && !await verifyMemberPassword(env, form.get('username'), form.get('password'))) {
  try { await auditEvent(env.SECURITY_DB, request, 'login_failure',401); }
  catch { return reply('Sign-in unavailable',503); }
  return reply('Unauthorized',401);
 }
 try { await auditEvent(env.SECURITY_DB, request, 'login_success',200); }
 catch { return reply('Sign-in unavailable',503); }
 return reply('OK',200,{'Set-Cookie':`family_session=${await session(env)}; ${cookieOptions}; Max-Age=604800`});
}
