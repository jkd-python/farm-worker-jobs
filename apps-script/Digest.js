// Private, per-install delivery bookkeeping. Keep only the last accepted digest
// and current attempt. Chunk snapshots to keep individual properties small.
function digestStore_(p, key, value) {
  var old = Number(p.getProperty(key)) || 0, packed = JSON.stringify(value);
  var count = Math.ceil(packed.length / 1700);
  var writes = {};
  for (var n = 0; n < count; n++) writes[key + ':' + n] = packed.slice(n * 1700, (n + 1) * 1700);
  writes[key] = String(count);
  p.setProperties(writes);
  for (var n = count; n < old; n++) p.deleteProperty(key + ':' + n);
}
function digestRead_(all, key) {
  var count = Number(all[key]) || 0;
  if (!count) return null;
  var packed = '';
  for (var n = 0; n < count; n++) packed += all[key + ':' + n] || '';
  return alertRead_(packed);
}
function digestDrop_(p, install) {
  ['digest_try:', 'digest_sent:', 'digest_seen:'].forEach(function (prefix) {
    var key = prefix + install, n = Number(p.getProperty(key)) || 0;
    p.deleteProperty(key);
    for (var i = 0; i < n; i++) p.deleteProperty(key + ':' + i);
  });
}
function digestCutoff_(date) {
  var parts = date.split('-').map(Number);
  return Recurrence.atChicago(parts[0], parts[1], parts[2], 18, 30).getTime();
}
function digestPreviousDate_(date) {
  var previous = new Date(date + 'T00:00:00Z');
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}
function digestOverdue_(job, day) {
  if (job.frequency === 'hours') {
    if (job.engineHours == null || !(job.intervalHours > 0)) return false;
    return Number(((job.lastDoneHours || 0) + job.intervalHours - job.engineHours).toFixed(8)) <= 0;
  }
  var due = alertCalendarDeadline_(job, day);
  return !!due && due < day;
}
function digestAttention_(jobs, day, entries, now) {
  var blocks = null, index = null;
  if (typeof blockRows_ === 'function') {
    blocks = blockIndex_(blockRows_());
    index = blockIndex_(entries.slice().reverse());
  }
  return jobs.filter(function (job) { return job.active && !job.completed; }).map(function (job) {
    var blocked = null;
    if (blocks) {
      var rows = index[job.jobId] || [];
      var type = job.frequency;
      var key = blockOccurrence_({ Frequency: type, NextDueDate: job.nextDueDate }, rows, now);
      if (key && !blockDone_(key, rows) && (!/^(weekly|monthly)$/.test(type) ||
          Recurrence.classifyJob(type, job.nextDueDate, now) !== 'upcoming')) {
        blocked = blockActive_(blocks[job.jobId] || [], key);
      }
    }
    return { id: job.jobId, title: job.title, overdue: digestOverdue_(job, day),
      block: blocked ? String(blocked.ReportID) : '' };
  }).filter(function (item) { return item.overdue || item.block; });
}
function digestChanges_(reference, attention) {
  var old = Object.create(null), current = Object.create(null), cleared = 0, added = false;
  reference.forEach(function (row) { old[row.id] = row; });
  attention.forEach(function (row) {
    current[row.id] = row;
    var was = old[row.id] || {};
    if ((row.overdue && !was.overdue) || (row.block && row.block !== was.block)) added = true;
  });
  reference.forEach(function (row) {
    if (row.block && (!current[row.id] || !current[row.id].block)) cleared++;
  });
  return { added: added, cleared: cleared };
}
function digestCredential_(worker) { return digestHex_(String(worker.PinHash || '')); }
function digestAdminValid_(record, row) {
  return row && String(row.Role).toLowerCase() === 'admin' && !!row.PinHash &&
    Recurrence.isActiveValue(row.Active) && !Recurrence.isActiveValue(row.Deleted) &&
    sameSecret_(String(record.adminKey || ''), digestCredential_(row));
}
function digestCollect_(p, all, day, now) {
  var targets = Object.keys(all).filter(function (key) { return key.indexOf(ALERT_PREFIX) === 0; })
    .map(function (key) { return { install: key.slice(ALERT_PREFIX.length), record: alertRead_(all[key]) }; })
    .filter(function (item) { return item.record && item.record.evening && alertEndpoint_(item.record.sub.endpoint); });
  if (!targets.length) return [];
  var cutoff = digestCutoff_(day), previous = digestCutoff_(digestPreviousDate_(day));
  var profiles = Object.create(null);
  readColumns_('Workers', ['WorkerID', 'PinHash', 'Role', 'Active', 'Deleted']).rows.forEach(function (r) { profiles[r.WorkerID] = r; });
  targets = targets.filter(function (item) {
    if (!digestAdminValid_(item.record, profiles[item.record.worker])) {
      p.deleteProperty(ALERT_PREFIX + item.install); digestDrop_(p, item.install); return false;
    }
    var tried = digestRead_(all, 'digest_try:' + item.install);
    return !tried || tried.cutoff !== cutoff;
  });
  if (!targets.length) return [];
  var jobs = allJobViews_(), names = Object.create(null);
  jobs.forEach(function (job) { names[job.jobId] = job.title; });
  var entries = readColumns_('Completions', ['JobID', 'JobTitle', 'CompletionID', 'JobFrequency', 'CompletedAt']).rows;
  var attention = digestAttention_(jobs, day, entries, now);
  return targets.map(function (item) {
    var install = item.install, record = item.record;
    var sent = digestRead_(all, 'digest_sent:' + install);
    var tried = digestRead_(all, 'digest_try:' + install);
    var seen = digestRead_(all, 'digest_seen:' + install);
    var missed = tried && tried.send && (!sent || sent.cutoff !== tried.cutoff);
    var start = missed ? tried.start : previous;
    // Start a new opt-in at its first regular window; a previous failed attempt
    // carries the original start to the next evening without a same-night retry.
    var completions = entries.map(function (row) {
      return { time: new Date(row.CompletedAt).getTime(), title: String(row.JobTitle || names[row.JobID] || '') };
    }).filter(function (r) { return r.time > start && r.time <= cutoff; })
      .sort(function (a, b) { return b.time - a.time; });
    var reference = sent ? sent.attention : [];
    var compared = digestChanges_(reference, attention);
    // A cut-off that silently observed an overdue job resolve should allow a
    // later recurrence to count as newly overdue, even without an intervening push.
    var observed = seen ? digestChanges_(seen.attention, attention) : { added:false };
    var cleared = Math.max(compared.cleared, missed ? tried.cleared || 0 : 0);
    var send = !!(completions.length || compared.added || observed.added || cleared);
    var snapshot = { cutoff: cutoff, start: start, send: send, attention: attention, completions: completions,
      cleared: cleared, ack: digestHex_(install + ':' + cutoff), blocksAvailable: typeof blockRows_ === 'function' };
    digestStore_(p, 'digest_try:' + install, snapshot);
    digestStore_(p, 'digest_seen:' + install, { attention: attention });
    return send ? { install: install, sub: record.sub, kind: 'evening', count: completions.length + attention.length + cleared,
      completed: completions.length, attention: attention.length, cleared: cleared, ack: snapshot.ack,
      endpointHash: digestHex_(record.sub.endpoint) } : null;
  }).filter(Boolean);
}
function digestAccept_(body) {
  if (!alertAuthorized_(body)) return { ok: false, error: 'Not authorized' };
  return withLock_(function () {
    var p = alertProps_(), all = p.getProperties(), count = 0;
    (Array.isArray(body.accepted) ? body.accepted.slice(0, 100) : []).forEach(function (entry) {
      if (!entry || !alertId_(entry.install)) return;
      var record = alertRead_(all[ALERT_PREFIX + entry.install]);
      var snapshot = digestRead_(all, 'digest_try:' + entry.install);
      if (!record || !record.evening || !snapshot || !snapshot.send ||
          !sameSecret_(String(snapshot.ack), String(entry.ack || '')) ||
          !sameSecret_(digestHex_(record.sub.endpoint), String(entry.endpointHash || ''))) return;
      digestStore_(p, 'digest_sent:' + entry.install, snapshot);
      count++;
    });
    return { ok: true, accepted: count };
  });
}
function digestView_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  if (!alertId_(body.install) || !alertText_(body.stopKey, 64)) return { ok: true, summary: null };
  var all = alertProps_().getProperties();
  var record = alertRead_(all[ALERT_PREFIX + body.install]);
  if (!record || record.worker !== String(gate.worker.WorkerID) || !digestAdminValid_(record, gate.worker) ||
      !sameSecret_(record.stopHash, digestHex_(body.stopKey))) return { ok: true, summary: null };
  var snapshot = digestRead_(all, 'digest_sent:' + body.install);
  if (!snapshot) return { ok: true, summary: null };
  return { ok: true, summary: {
    from: Recurrence.formatChicagoDisplay(new Date(snapshot.start)), to: Recurrence.formatChicagoDisplay(new Date(snapshot.cutoff)),
    cleared: snapshot.cleared, blocksAvailable: snapshot.blocksAvailable,
    completions: snapshot.completions.map(function (x) { return { title: x.title, time: Recurrence.formatChicagoDisplay(new Date(x.time)) }; }),
    attention: snapshot.attention.map(function (x) { return { title: x.title, overdue: x.overdue, blocked: !!x.block }; })
  } };
}
