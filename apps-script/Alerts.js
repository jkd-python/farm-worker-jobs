// Delivery is disabled until an operator configures both properties. Keep push
// credentials out of the spreadsheet, client responses and execution logs.
var ALERT_ZONE = 'America/Chicago';
var ALERT_PREFIX = 'alert_device:';
var ALERT_QUEUE = 'alert_queue:';
var ALERT_DELAY = 120000;

function alertProps_() { return PropertiesService.getScriptProperties(); }
function alertKey_() {
  var p = alertProps_();
  var key = p.getProperty('ALERT_VAPID_PUBLIC') || '';
  return /^B[A-Za-z0-9_-]{86}$/.test(key) && p.getProperty('ALERT_DISPATCH_SECRET') ? key : '';
}
function alertId_(value) { return /^[a-f0-9]{32}$/.test(String(value || '')); }
function alertText_(value, size) { return typeof value === 'string' && value.length === size && /^[\w-]+$/.test(value); }
function alertEndpoint_(endpoint) {
  return typeof endpoint === 'string' && endpoint.length < 1800 &&
    /^https:\/\/(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)?push\.apple\.com|(?:[a-z0-9-]+\.)?push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)?notify\.windows\.com)\/[A-Za-z0-9_./%~=&?+:-]+$/.test(endpoint);
}
function alertRead_(raw) {
  try { return raw ? JSON.parse(raw) : null; } catch (err) { return null; }
}
function alertDeviceId_(token) {
  var padded = String(token);
  while (padded.length % 4 !== 0) padded += '=';
  var parts = Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString().split('|');
  return parts.length === 5 ? parts[3] : '';
}
function alertInfo_(body) {
  var worker = requireWorker_(body);
  if (!worker) return { ok: false, error: 'Sign in again' };
  return { ok: true, publicKey: alertKey_(), evening: String(worker.Role).toLowerCase() === 'admin' };
}
function alertSave_(body) {
  if (!alertKey_()) return { ok: false, error: 'Alerts are not available yet.' };
  return withLock_(function () {
    var worker = requireWorker_(body);
    if (!worker) return { ok: false, error: 'Sign in again' };
    var admin = String(worker.Role).toLowerCase() === 'admin';
    if (admin ? (!worker.PinHash || body.evening !== true || body.assignment === true || body.morning === true) :
        (body.evening === true || !(body.assignment === true || body.morning === true))) {
      return { ok: false, error: 'This alert does not apply to your account.' };
    }
    var sub = body.subscription || {};
    var keys = sub.keys || {};
    if (!alertId_(body.install) || !alertText_(body.stopKey, 64) || body.personal !== true ||
        !alertEndpoint_(sub.endpoint) || !alertText_(keys.p256dh, 87) || !alertText_(keys.auth, 22)) {
      return { ok: false, error: 'This device cannot be registered for alerts.' };
    }
    var props = alertProps_();
    var identity = String(worker.WorkerID);
    var name = ALERT_PREFIX + body.install;
    var all = props.getProperties();
    var owned = 0;
    for (var prop in all) {
      if (prop.indexOf(ALERT_PREFIX) !== 0) continue;
      var old = alertRead_(all[prop]);
      if (!old) continue;
      if (old.worker === identity && prop !== name) owned++;
      if (prop === name && (old.worker !== identity || !sameSecret_(old.stopHash, digestHex_(body.stopKey)))) {
        return { ok: false, error: 'This device needs to confirm alerts again.' };
      }
      // A push subscription may belong to exactly one signed-in worker.
      if (old.sub.endpoint === sub.endpoint && prop !== name) {
        if (old.worker !== identity) return { ok: false, error: 'Alerts stay off on shared devices.' };
        props.deleteProperty(prop);
        digestDrop_(props, prop.slice(ALERT_PREFIX.length));
        owned--;
      }
    }
    if (owned >= 8) return { ok: false, error: 'Too many devices have alerts enabled.' };
    props.setProperty(name, JSON.stringify({
      worker: identity, device: alertDeviceId_(body.token), stopHash: digestHex_(body.stopKey),
      assignment: !admin && body.assignment === true, morning: !admin && body.morning === true,
      evening: admin && body.evening === true, adminKey: admin ? digestCredential_(worker) : '',
      sub: { endpoint: sub.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }
    }));
    return { ok: true };
  });
}
function alertStop_(body) {
  if (!alertId_(body.install) || !alertText_(body.stopKey, 64)) return { ok: true };
  return withLock_(function () {
    var p = alertProps_(), key = ALERT_PREFIX + body.install;
    var current = alertRead_(p.getProperty(key));
    // A scoped stop-only credential allows clearing when an old session expired.
    if (current && sameSecret_(current.stopHash, digestHex_(body.stopKey))) {
      p.deleteProperty(key);
      digestDrop_(p, body.install);
    }
    return { ok: true };
  });
}
function alertRecordAssignment_(actor, before, after, jobId, active) {
  try {
    if (!active || !alertKey_()) return;
    var p = alertProps_(), all = p.getProperties();
    var subscribed = Object.keys(all).filter(function (key) {
      return key.indexOf(ALERT_PREFIX) === 0;
    }).map(function (key) { return alertRead_(all[key]); });
    after.filter(function (id) {
      return id !== String(actor) && before.indexOf(id) === -1 &&
        subscribed.some(function (v) { return v && v.assignment && v.worker === id; });
    }).forEach(function (id) {
      var key = ALERT_QUEUE + id;
      var now = Date.now(), previous = alertRead_(p.getProperty(key));
      var queue = previous && previous.first > now - 600000 ? previous : { first: now, jobs: [] };
      if (queue.jobs.indexOf(jobId) === -1) queue.jobs.push(jobId);
      queue.jobs = queue.jobs.slice(0, 100);
      queue.after = Math.min(now + ALERT_DELAY, queue.first + 600000);
      p.setProperty(key, JSON.stringify(queue));
    });
  } catch (err) {
    // Notifications must never prevent a job or its assignments from being saved.
    console.warn('Farm Jobs could not queue a notification.');
  }
}
function alertCalendarDeadline_(job, date) {
  if (job.frequency === 'hours') return '';
  var recurring = job.frequency === 'weekly' || job.frequency === 'monthly';
  var anchor = recurring ? job.calendarDue || job.nextDueDate || date :
    job.dueDate || job.calendarDue || job.nextDueDate;
  if (!Recurrence.validDueDate(anchor)) return '';
  var deadline = new Date(anchor + 'T00:00:00Z');
  if (job.frequency === 'weekly') deadline.setUTCDate(deadline.getUTCDate() + (7 - deadline.getUTCDay()) % 7);
  if (job.frequency === 'monthly') deadline.setUTCMonth(deadline.getUTCMonth() + 1, 0);
  return deadline.toISOString().slice(0, 10);
}
function alertDueToday_(job, date) {
  return job.active && !job.completed && alertCalendarDeadline_(job, date) === date;
}
function alertAuthorized_(body) {
  var expected = alertProps_().getProperty('ALERT_DISPATCH_SECRET') || '';
  return expected.length >= 32 && sameSecret_(expected, String(body.secret || ''));
}
function alertBatch_(body) {
  if (!alertAuthorized_(body)) return { ok: false, error: 'Not authorized' };
  if (!alertKey_()) return { ok: true, deliveries: [] };
  return withLock_(function () {
    var p = alertProps_(), all = p.getProperties(), now = new Date(), time = now.getTime();
    var date = Utilities.formatDate(now, ALERT_ZONE, 'yyyy-MM-dd');
    var minute = Number(Utilities.formatDate(now, ALERT_ZONE, 'HH')) * 60 +
      Number(Utilities.formatDate(now, ALERT_ZONE, 'mm'));
    var morning = minute >= 390 && minute < 405 && all.alert_morning_date !== date;
    var pending = Object.keys(all).filter(function (k) { return k.indexOf(ALERT_QUEUE) === 0; })
      .map(function (k) { return [k, alertRead_(all[k])]; })
      .filter(function (q) { return q[1] && q[1].after <= time; });
    var digest = minute >= 1110 && minute < 1125 ? digestCollect_(p, all, date, now) : [];
    if (!morning && !pending.length) return { ok: true, deliveries: digest };
    var installs = Object.keys(all).filter(function (k) { return k.indexOf(ALERT_PREFIX) === 0; });
    var workers = installs.length ? readColumns_('Workers', ['WorkerID', 'Role', 'Active', 'Deleted']).rows : [];
    var required = deviceRequired_();
    var jobs = installs.length ? allJobViews_().filter(function (job) { return job.active && !job.completed; }) : [];
    var out = [];
    function add(worker, kind, matches) {
      if (!matches.length) return;
      installs.forEach(function (key) {
        var record = alertRead_(all[key]);
        if (!record || record.worker !== worker || !record[kind] || !alertEndpoint_(record.sub.endpoint)) return;
        var current = workers.find(function (w) { return String(w.WorkerID) === worker; });
        var device = record.device && alertRead_(all[DEVICE_PREFIX + record.device]);
        if (!current || String(current.Role).toLowerCase() !== 'worker' || !Recurrence.isActiveValue(current.Active) ||
            Recurrence.isActiveValue(current.Deleted) || (record.device && (!device || device.workerId !== worker)) ||
            (!record.device && required)) {
          p.deleteProperty(key);
          return;
        }
        out.push({ install: key.slice(ALERT_PREFIX.length), sub: record.sub, kind: kind, count: matches.length,
          endpointHash: digestHex_(record.sub.endpoint), job: kind === 'assignment' && matches.length === 1 ? matches[0].jobId : '' });
      });
    }
    pending.forEach(function (entry) {
      var worker = entry[0].slice(ALERT_QUEUE.length), queue = entry[1];
      if (queue.first > time - 1800000) add(worker, 'assignment', jobs.filter(function (j) {
        return queue.jobs.indexOf(j.jobId) !== -1 && Recurrence.assigneeIds(j.assignees).indexOf(worker) !== -1;
      }));
      p.deleteProperty(entry[0]);
    });
    if (morning) {
      var due = jobs.filter(function (j) { return alertDueToday_(j, date); });
      workers.forEach(function (worker) {
        var id = String(worker.WorkerID);
        add(id, 'morning', due.filter(function (j) { return Recurrence.assigneeIds(j.assignees).indexOf(id) !== -1; }));
      });
      p.setProperty('alert_morning_date', date);
    }
    // Claim each batch once. A failed push is dropped rather than delivered twice or late.
    return { ok: true, deliveries: out.concat(digest) };
  });
}
function alertPrune_(body) {
  if (!alertAuthorized_(body)) return { ok: false, error: 'Not authorized' };
  return withLock_(function () {
    var p = alertProps_();
    (Array.isArray(body.expired) ? body.expired.slice(0,100) : []).forEach(function (row) {
      if (!row || !alertId_(row.install)) return;
      var key = ALERT_PREFIX + row.install;
      var record = alertRead_(p.getProperty(key));
      if (record && sameSecret_(digestHex_(record.sub.endpoint), String(row.endpointHash || ''))) {
        p.deleteProperty(key);
        digestDrop_(p, row.install);
      }
    });
    return { ok: true };
  });
}
