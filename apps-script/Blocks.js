var BLOCK_TAB = 'JobBlocks';
var BLOCK_HEADERS = ['ReportID', 'JobID', 'JobTitle', 'Occurrence', 'WorkerID', 'WorkerName',
  'Reason', 'Note', 'ReportedAt', 'Outcome', 'ClearedAt', 'ClearedBy'];
var BLOCK_REASONS = { weather: 'Too wet / weather', part: 'Waiting on a part', equipment: 'Equipment down',
  person: 'Waiting on someone', other: 'Other' };
var BLOCK_MESSAGE = {
  blocked: 'Job marked blocked.', 'already-blocked': 'Already blocked. Your report was saved for the admin.',
  done: 'Already done. Your report was saved for the admin.',
  removed: 'That job is gone. Your report was saved for the admin.',
  stale: 'This job changed or moved to a new occurrence. Your report was saved for the admin.',
  reassigned: 'This job was reassigned. Your report was saved for the admin.'
};

// Use the same spreadsheet as the existing jobs store, including web-app deployments.
function blockRows_() {
  var ss = sheet_('Jobs').getParent();
  if (!ss || !ss.getSheetByName(BLOCK_TAB)) return [];
  return readColumns_(BLOCK_TAB, BLOCK_HEADERS).rows;
}
function ensureBlockTab_() {
  var ss = sheet_('Jobs').getParent();
  if (!ss.getSheetByName(BLOCK_TAB)) {
    var tab = ss.insertSheet(BLOCK_TAB);
    tab.getRange(1, 1, 1, BLOCK_HEADERS.length).setValues([BLOCK_HEADERS]);
    tab.setFrozenRows(1);
  }
}
function blockOccurrence_(j, entries, now) {
  var f = String(j.Frequency || '').trim().toLowerCase();
  if (f === 'one-time') return 'one-time';
  if (f === 'hours') {
    var last = entries.find(function (r) { return r.JobFrequency === 'hours'; });
    return 'hours:' + (last ? String(last.CompletionID) : '');
  }
  if (f === 'weekly' || f === 'monthly') {
    return f + ':' + Recurrence.formatYMD(Recurrence.periodStart(f, now)) + ':' + Recurrence.dateCellToDue(j.NextDueDate);
  }
  return '';
}
function blockDone_(key, entries) {
  var parts = String(key).split(':');
  if (parts[0] === 'one-time') return entries.some(function (r) { return r.JobFrequency === 'one-time'; });
  if (parts[0] === 'hours') {
    var latest = entries.find(function (r) { return r.JobFrequency === 'hours'; });
    return String(latest ? latest.CompletionID : '') !== parts[1];
  }
  if (parts[0] !== 'weekly' && parts[0] !== 'monthly') return false;
  return entries.some(function (r) {
    if (r.JobFrequency && r.JobFrequency !== parts[0]) return false;
    var when = new Date(r.CompletedAt);
    return !isNaN(when.getTime()) && Recurrence.formatYMD(Recurrence.periodStart(parts[0], when)) === parts[1];
  });
}
function blockActive_(rows, key) {
  if (!key) return null;
  return rows.find(function (r) { return String(r.Occurrence) === key && r.Outcome === 'blocked' && !r.ClearedAt; }) || null;
}
function blockIndex_(rows) {
  var result = Object.create(null);
  rows.forEach(function (row) { (result[String(row.JobID)] || (result[String(row.JobID)] = [])).push(row); });
  return result;
}
function blockCompletionRows_() {
  return readColumns_('Completions', ['JobID', 'JobFrequency', 'CompletionID', 'CompletedAt']).rows.slice().reverse();
}
function blockProof_(id, job, occurrence, title) {
  return hmacHex_(JSON.stringify(['farm-jobs-block', id, job, occurrence, title]), ensureAppSecret_());
}
function publicBlock_(row, workerId, admin) {
  return { id: String(row.ReportID), reason: BLOCK_REASONS[row.Reason] || 'Other',
    note: String(row.Note || ''), canClear: admin || String(row.WorkerID) === workerId };
}
function attachBlocks_(views, worker) {
  var activeByJob = blockIndex_(blockRows_()), completed = blockIndex_(blockCompletionRows_()), now = new Date();
  var admin = String(worker.Role || '').toLowerCase() === 'admin', id = String(worker.WorkerID);
  views.forEach(function (job) {
    if (!job.active || job.completed) return;
    var entries = completed[job.jobId] || [];
    var row = { Frequency: job.frequency, NextDueDate: job.nextDueDate };
    var key = blockOccurrence_(row, entries, now);
    if (!key || blockDone_(key, entries)) return;
    if (/^(weekly|monthly):/.test(key) && Recurrence.classifyJob(job.frequency, job.nextDueDate, now) === 'upcoming') return;
    var live = blockActive_(activeByJob[job.jobId] || [], key);
    job.blockKey = key;
    job.blockProof = blockProof_(id, job.jobId, key, job.title);
    if (live) job.blocked = publicBlock_(live, id, admin);
  });
  return views;
}
function saveBlock_(body) {
  var reason = String(body.reason || '').trim();
  var note = String(body.note || '').trim().slice(0, 240);
  if (!Object.prototype.hasOwnProperty.call(BLOCK_REASONS, reason) || (reason === 'other' && !note)) {
    return { ok: false, error: 'Choose a reason. Add a note for Other.' };
  }
  var jobId = String(body.jobId || ''), key = String(body.occurrence || '');
  var report = String(body.reportId || ''), title = String(body.jobTitle || '').slice(0, 200);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(jobId) || !/^[A-Za-z0-9_-]{8,80}$/.test(report) || !key || key.length > 155) {
    return { ok: false, error: 'This report is missing job information.' };
  }
  return withLock_(function () {
    var worker = requireWorker_(body);
    if (!worker) return { ok: false, error: 'Sign in again' };
    var id = String(worker.WorkerID);
    if (!sameSecret_(blockProof_(id, jobId, key, title), String(body.proof || ''))) {
      return { ok: false, error: 'This report was not issued for your sign-in.' };
    }
    var log = blockRows_();
    var replay = log.find(function (r) { return String(r.ReportID) === report; });
    if (replay) {
      if (String(replay.WorkerID) !== id || String(replay.JobID) !== jobId || replay.Occurrence !== key) {
        return { ok: false, error: 'This report already belongs to another job.' };
      }
      return { ok: true, outcome: replay.Outcome, notice: BLOCK_MESSAGE[replay.Outcome] };
    }
    var job = findJob_(jobId), now = new Date(), result = 'blocked';
    if (!job) result = 'removed';
    else {
      var entries = blockCompletionRows_().filter(function (r) { return String(r.JobID) === jobId; });
      var current = blockOccurrence_(job, entries, now);
      if (blockDone_(key, entries)) result = 'done';
      else if (key !== current || !Recurrence.isActiveValue(job.Active)) result = 'stale';
      else if (String(worker.Role).toLowerCase() !== 'admin' && Recurrence.assigneeIds(job.Assignees).indexOf(id) === -1) result = 'reassigned';
      else if (blockActive_(log.filter(function (r) { return String(r.JobID) === jobId; }), key)) result = 'already-blocked';
    }
    ensureBlockTab_();
    writeColumns_(BLOCK_TAB, [{ ReportID: report, JobID: jobId, JobTitle: job ? String(job.Title || '') : title,
      Occurrence: key, WorkerID: id, WorkerName: String(worker.Name || ''), Reason: reason, Note: note,
      ReportedAt: Recurrence.formatChicago(now), Outcome: result, ClearedAt: '', ClearedBy: '' }], BLOCK_HEADERS);
    return { ok: true, outcome: result, notice: BLOCK_MESSAGE[result] };
  });
}
function clearBlock_(body) {
  return withLock_(function () {
    var worker = requireWorker_(body);
    if (!worker) return { ok: false, error: 'Sign in again' };
    var id = String(worker.WorkerID), block = blockRows_().find(function (r) {
      return String(r.ReportID) === String(body.blockId || '') && String(r.JobID) === String(body.jobId || '');
    });
    if (!block || block.Outcome !== 'blocked') return { ok: true, notice: 'This job is no longer blocked.' };
    if (id !== String(block.WorkerID) && String(worker.Role).toLowerCase() !== 'admin') {
      return { ok: false, error: 'Only the person who reported the block or an admin can clear it.' };
    }
    if (!block.ClearedAt) {
      block.ClearedAt = Recurrence.formatChicago(new Date());
      block.ClearedBy = String(worker.Name || '');
      writeColumns_(BLOCK_TAB, [block], ['ClearedAt', 'ClearedBy']);
    }
    return { ok: true, notice: 'Block cleared.' };
  });
}
function blockHistory_() {
  return blockRows_().slice(-50).reverse().map(function (row) {
    return { title: String(row.JobTitle || ''), reason: BLOCK_REASONS[row.Reason] || 'Other',
      note: String(row.Note || ''), worker: String(row.WorkerName || ''),
      outcome: row.ClearedAt ? 'Block cleared.' : BLOCK_MESSAGE[row.Outcome] || '',
      reportedAt: Recurrence.formatChicagoDisplay(row.ReportedAt) };
  });
}
