// Run manually once on the existing spreadsheet before a production rollout.
function setupCompletionOverview() {
  return withLock_(function () {
    ensureHeaders_(sheet_('Completions'), HEADERS.Completions);
    return { ok: true };
  });
}

function overviewCompletionNames_(job) {
  return {
    FieldDisplayAtCompletion: labelFrom_(readColumns_('Fields', ['DeereFieldId', 'DisplayName']).rows, 'DeereFieldId', job.FieldTag),
    EquipmentDisplayAtCompletion: labelFrom_(readColumns_('Equipment', ['DeereEquipmentId', 'DisplayName']).rows, 'DeereEquipmentId', job.EquipmentTag),
    OverviewSnapshot: 'v1'
  };
}

function completionOverview_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  var from = Recurrence.validDueDate(body.from), to = Recurrence.validDueDate(body.to);
  if (!from || !to || from > to) return { ok: false, error: 'Choose a valid start and end date.' };
  var rows = readSheet_('Completions').rows.map(function (row) {
    var ms = Object.prototype.toString.call(row.CompletedAt) === '[object Date]' ?
      row.CompletedAt.getTime() : Date.parse(String(row.CompletedAt || ''));
    return { row: row, time: ms };
  }).filter(function (item) {
    if (!isFinite(item.time)) return false;
    var day = Recurrence.formatYMD(new Date(item.time));
    return day >= from && day <= to;
  }).sort(function (a, b) { return b.time - a.time; });
  var jobs = Object.create(null), workers = Object.create(null), fields = [], equipment = [];
  if (rows.length) {
    readColumns_('Jobs', ['JobID', 'Title', 'FieldTag', 'EquipmentTag']).rows.forEach(function (row) { jobs[row.JobID] = row; });
    readColumns_('Workers', ['WorkerID', 'Name']).rows.forEach(function (row) { workers[row.WorkerID] = row; });
    if (rows.some(function (item) { return item.row.OverviewSnapshot !== 'v1'; })) {
      fields = readColumns_('Fields', ['DeereFieldId', 'DisplayName']).rows;
      equipment = readColumns_('Equipment', ['DeereEquipmentId', 'DisplayName']).rows;
    }
  }
  return { ok: true, from: from, to: to, completions: rows.map(function (item) {
    var row = item.row, job = jobs[row.JobID] || {}, worker = workers[row.WorkerID] || {};
    var snap = row.OverviewSnapshot === 'v1';
    return { completedAt: Recurrence.formatChicago(new Date(item.time)),
      completedLabel: Recurrence.formatChicagoDisplay(new Date(item.time)),
      job: String(row.JobTitle || job.Title || ''), worker: String(row.WorkerName || worker.Name || ''),
      field: snap ? String(row.FieldDisplayAtCompletion || '') : labelFrom_(fields, 'DeereFieldId', job.FieldTag),
      equipment: snap ? String(row.EquipmentDisplayAtCompletion || '') : labelFrom_(equipment, 'DeereEquipmentId', job.EquipmentTag),
      frequency: String(row.JobFrequency || ''), note: String(row.Note || '') };
  }) };
}
