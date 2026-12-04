import webPush from 'web-push';

function endpointAllowed(url) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    /^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)?push\.apple\.com|(?:[a-z0-9-]+\.)?push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)?notify\.windows\.com)$/.test(url.hostname);
}

export async function dispatch(env, request = fetch, generate = webPush.generateRequestDetails) {
  if (!env.APPS_SCRIPT_URL || !env.ALERT_DISPATCH_SECRET || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) return;
  const api = new URL(env.APPS_SCRIPT_URL);
  if (api.origin !== 'https://script.google.com' || !/^\/macros\/s\/[\w-]+\/exec$/.test(api.pathname)) throw new Error('Invalid Farm Jobs backend');
  async function call(action, extra = {}) {
    const response = await request(api.href, {
      method: 'POST', headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, secret: env.ALERT_DISPATCH_SECRET, ...extra })
    });
    if (!response.ok) throw new Error('Farm Jobs backend unavailable');
    const json = await response.json();
    if (!json.ok) throw new Error('Farm Jobs dispatcher rejected');
    return json;
  }
  const data = await call('alertBatch');
  const expired = [], accepted = [];
  for (const row of data.deliveries) {
    try {
      if (!/^[a-f0-9]{32}$/.test(row.install) || !['morning','assignment','evening'].includes(row.kind) ||
          !Number.isSafeInteger(row.count) || row.count < 1 || !endpointAllowed(new URL(row.sub.endpoint))) continue;
      const payload = JSON.stringify(row.kind === 'evening' ? { install: row.install, kind: row.kind, count: row.count,
        completed: row.completed, attention: row.attention, cleared: row.cleared } :
        { install: row.install, kind: row.kind, count: row.count, job: row.job || '' });
      const details = generate(row.sub, payload, { TTL: 300, urgency: 'normal', vapidDetails: {
        subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY
      } });
      const result = await request(details.endpoint, { method: 'POST', headers: details.headers,
        body: details.body, redirect: 'error', signal: AbortSignal.timeout(7000) });
      if (result.status === 404 || result.status === 410) expired.push({ install: row.install, endpointHash: row.endpointHash });
      else if (!result.ok) console.warn('Farm Jobs push failed: ' + result.status);
      else if (row.kind === 'evening') accepted.push({ install: row.install, ack: row.ack, endpointHash: row.endpointHash });
    } catch (_) { console.warn('Farm Jobs could not deliver an alert.'); }
  }
  if (accepted.length) await call('digestAccept', { accepted });
  if (expired.length) await call('alertPrune', { expired });
}

export default { scheduled(_event, env, ctx) { ctx.waitUntil(dispatch(env)); } };
