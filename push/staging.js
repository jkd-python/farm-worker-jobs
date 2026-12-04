// Isolated, short-lived Farm Jobs test. Do not connect this Worker to a live spreadsheet.
import { dispatch } from './worker.js';

const backends = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
const stagingEnds = env => Number(env.STAGING_ENDS_UTC) > Date.now();
function secureEqual(a,b) {
  if (!a || !b || a.length !== b.length) return false;
  const enc = new TextEncoder();
  return crypto.subtle.timingSafeEqual(enc.encode(a),enc.encode(b));
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!stagingEnds(env) || !env.STAGING_ACCESS_KEY || !backends.test(env.APPS_SCRIPT_URL || '')) {
      return new Response('Farm Jobs staging is not ready or has expired.', {status:503});
    }
    if (url.pathname === '/enter' && req.method === 'POST') {
      const fields = await req.formData();
      if (!secureEqual(String(fields.get('key') || ''), env.STAGING_ACCESS_KEY)) return new Response('Use the test access key.', {status:403});
      return new Response(null, {status:303,headers:{Location:'/', 'Set-Cookie':'__Host-farm_stage='+env.STAGING_ACCESS_KEY+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=14400', 'Cache-Control':'no-store'}});
    }
    const cookie = (req.headers.get('Cookie') || '').split(';').map(x=>x.trim()).find(x=>x.startsWith('__Host-farm_stage='));
    if (!secureEqual(cookie?.slice('__Host-farm_stage='.length), env.STAGING_ACCESS_KEY)) {
      return new Response('<!doctype html><html><meta name="viewport" content="width=device-width"><title>Farm Jobs staging</title><h1>Farm Jobs push test</h1><p>Dummy jobs only. Use the temporary access key.</p><form method="post" action="/enter"><label>Test key <input name="key" type="password" required></label> <button>Open test app</button></form></html>', {headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}});
    }
    if (url.pathname === '/api') {
      if (req.method !== 'POST' || req.headers.get('Origin') !== url.origin) return new Response('Not allowed', {status:403});
      const body = await req.text();
      if (body.length > 16000) return new Response('Too large for staging', {status:413});
      const data = JSON.parse(body);
      if (['alertBatch','alertPrune','sync','requestSync','setSyncStatus'].includes(data.action)) return new Response('Not available', {status:403});
      const res = await fetch(env.APPS_SCRIPT_URL, {method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({...data,stagingKey:env.ALERT_DISPATCH_SECRET})});
      return new Response(res.body,{status:res.status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
    }
    return env.ASSETS.fetch(req);
  },
  scheduled(_event, env, ctx) { if (stagingEnds(env)) ctx.waitUntil(dispatch(env)); }
};
