import webPush from 'web-push';

function endpointAllowed(url) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    /^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)?push\.apple\.com|(?:[a-z0-9-]+\.)?push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)?notify\.windows\.com)$/.test(url.hostname);
}

export async function dispatch(env, request = fetch, generate = webPush.generateRequestDetails) {
  // Isolated staging can opt in to a count-only result for every tick.
  // Do not log endpoint URLs, identifiers, credentials, or payloads.
  const diagnose = env.PUSH_DIAGNOSTICS === '1';
  const resultCounts = { candidates: 0, eligible: 0, attempted: 0, accepted: 0,
    rejected: 0, expired: 0, exceptions: 0, statuses: {} };
  let batchPhase = 'config';
  try {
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
    batchPhase = 'claim';
    const data = await call('alertBatch');
    if (!Array.isArray(data.deliveries)) throw new Error('Invalid Farm Jobs batch');
    resultCounts.candidates = data.deliveries.length;
    batchPhase = 'deliver';
    const expired = [];
    for (const row of data.deliveries) {
      let phase = 'validate';
      try {
        if (!/^[a-f0-9]{32}$/.test(row.install) || !['morning','assignment'].includes(row.kind) ||
            !Number.isSafeInteger(row.count) || row.count < 1 || !endpointAllowed(new URL(row.sub.endpoint))) continue;
        resultCounts.eligible++;
        const payload = JSON.stringify({ install: row.install, kind: row.kind, count: row.count, job: row.job || '' });
        phase = 'prepare';
        const details = generate(row.sub, payload, { TTL: 300, urgency: 'normal', vapidDetails: {
          subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY
        } });
        phase = 'send';
        // Workers does not support redirect: 'error' without an extra flag.
        // Manual mode returns any 3xx without following it with the push body.
        resultCounts.attempted++;
        const result = await request(details.endpoint, { method: 'POST', headers: details.headers,
          body: details.body, redirect: 'manual', signal: AbortSignal.timeout(7000) });
        if (Number.isInteger(result.status) && result.status >= 200 && result.status <= 599) {
          resultCounts.statuses[result.status] = (resultCounts.statuses[result.status] || 0) + 1;
        }
        if (result.ok) {
          resultCounts.accepted++;
        } else {
          resultCounts.rejected++;
          if (result.status === 404 || result.status === 410) {
            expired.push({ install: row.install, endpointHash: row.endpointHash });
            resultCounts.expired++;
          } else console.warn('Farm Jobs push failed: ' + result.status);
        }
      } catch (error) {
        resultCounts.exceptions++;
        const kind = ['TypeError', 'AbortError', 'TimeoutError'].includes(error?.name) ? error.name : 'Error';
        // Do not log the raw error, push URL, credentials, or payload.
        console.warn('Farm Jobs push exception:', phase, kind);
      }
    }
    batchPhase = 'prune';
    if (expired.length) await call('alertPrune', { expired });
    batchPhase = 'complete';
  } finally {
    if (diagnose) console.info('Farm Jobs push dispatch', JSON.stringify({ phase: batchPhase, ...resultCounts }));
  }
}

export default { scheduled(_event, env, ctx) { ctx.waitUntil(dispatch(env)); } };
