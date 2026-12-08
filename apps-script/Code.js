var TOKEN_MS = 30 * 24 * 60 * 60 * 1000;
var MAX_PHOTO_BYTES = 3 * 1024 * 1024;

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  if (e && e.parameter && String(e.parameter.ping || '') === '1') {
    return json_({ ok: true, service: 'farm-worker-jobs', version: 1 });
  }
  return HtmlService.createHtmlOutput(
    '<!DOCTYPE html><html><body style="font-family:sans-serif;padding:1.5rem;line-height:1.4">' +
    '<p><b>Farm Worker Jobs API is running.</b></p>' +
    '<p>Open https://jobs.dicksonfarm.workers.dev to use Farm Jobs. Phones install that site. This address only stores data.</p>' +
    '</body></html>'
  ).setTitle('Farm Worker Jobs API');
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) return json_({ ok: false, error: 'Empty request' });
    var body = JSON.parse(e.postData.contents);
    return json_(handle_(body || {}));
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'Server error' });
  }
}

function handle_(body) {
  var action = String(body.action || '');
  if (action === 'signInWorkers') return signInWorkers_();
  if (action === 'login') return login_(body);
  if (action === 'listDevices') return listDevices_(body);
  if (action === 'issueDeviceCode') return issueDeviceCode_(body);
  if (action === 'revokeDevice') return revokeDevice_(body);
  if (action === 'setDeviceApproval') return setDeviceApproval_(body);
  if (action === 'clearLock') return clearLock_(body);
  if (action === 'myJobs') return myJobs_(body);
  if (action === 'saveBlock') return saveBlock_(body);
  if (action === 'clearBlock') return clearBlock_(body);
  if (action === 'alertInfo') return alertInfo_(body);
  if (action === 'alertSave') return alertSave_(body);
  if (action === 'alertStop') return alertStop_(body);
  if (action === 'alertBatch') return alertBatch_(body);
  if (action === 'alertPrune') return alertPrune_(body);
  if (action === 'editCompletionHours') return editCompletionHours_(body);
  if (action === 'complete') return complete_(body);
  if (action === 'listJobs') return listJobs_(body);
  if (action === 'saveJob') return saveJob_(body);
  if (action === 'listWorkers') return listWorkers_(body);
  if (action === 'saveWorker') return saveWorker_(body);
  if (action === 'deleteJob') return deleteJob_(body);
  if (action === 'deleteWorker') return deleteWorker_(body);
  if (action === 'saveDisplayName') return saveDisplayName_(body);
  if (action === 'lists') return lists_(body);
  if (action === 'completions') return completions_(body);
  if (action === 'completionOverview') return completionOverview_(body);
  if (action === 'requestSync') return requestSync_(body);
  if (action === 'syncStatus') return syncStatus_(body);
  if (action === 'syncUpsert') return syncUpsert_(body);
  if (action === 'syncReport') return syncReport_(body);
  if (action === 'migratePins') return migratePins_(body);
  return { ok: false, error: 'Unknown action' };
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

function pinString_(value) {
  if (typeof value === 'number' && isFinite(value)) return String(Math.trunc(value));
  return String(value == null ? '' : value).replace(/\s+/g, '');
}

function publicWorker_(row) {
  return {
    id: String(row.WorkerID || ''),
    name: Recurrence.displayName(row.Name),
    role: String(row.Role || '').toLowerCase()
  };
}

function findWorker_(id) {
  var rows = readSheet_('Workers').rows;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].WorkerID || '') === String(id)) return rows[i];
  }
  return null;
}

function findJob_(id) {
  var rows = readSheet_('Jobs').rows;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].JobID || '') === String(id)) return rows[i];
  }
  return null;
}

function hmacHex_(text, secret) {
  var bytes = Utilities.computeHmacSha256Signature(text, secret);
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var n = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    var hex = n.toString(16);
    out += hex.length < 2 ? '0' + hex : hex;
  }
  return out;
}

function signToken_(worker, deviceId) {
  var exp = Date.now() + TOKEN_MS;
  var payload = String(worker.WorkerID) + '|' + String(worker.Role || '').toLowerCase() + '|' + exp;
  if (deviceId) payload += '|' + deviceId;
  var sig = hmacHex_(payload + '|' + (String(worker.Role).toLowerCase() === 'admin' ? worker.PinHash || '' : ''), ensureAppSecret_());
  return Utilities.base64EncodeWebSafe(payload + '|' + sig).replace(/=+$/, '');
}

function verifyToken_(token) {
  if (typeof token !== 'string' || !token || token.length > 1024) return null;
  var raw;
  try {
    var padded = String(token);
    while (padded.length % 4 !== 0) padded += '=';
    raw = Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString();
  } catch (err) {
    return null;
  }
  var parts = raw.split('|');
  if (parts.length !== 4 && parts.length !== 5) return null;
  var deviceId = parts.length === 5 ? parts[3] : '';
  var payload = parts.slice(0, -1).join('|');
  if (!(Number(parts[2]) > Date.now())) return null;
  var worker = findWorker_(parts[0]);
  if (!worker || !Recurrence.isActiveValue(worker.Active) || Recurrence.isActiveValue(worker.Deleted)) return null;
  var role = String(worker.Role || '').toLowerCase();
  if (role !== parts[1]) return null;
  var expected = hmacHex_(payload + '|' + (role === 'admin' ? worker.PinHash || '' : ''), ensureAppSecret_());
  if (!sameSecret_(expected, parts[parts.length - 1])) return null;
  if (parts.length === 5) {
    if (role !== 'worker' || !/^[a-f0-9]{32}$/.test(deviceId)) return null;
    var device = deviceRecord_(DEVICE_PREFIX + deviceId);
    if (!device || device.workerId !== parts[0]) return null;
  } else if (role === 'worker' && deviceRequired_()) {
    return null;
  }
  return worker;
}

function sameSecret_(expected, actual) {
  if (typeof actual !== 'string' || expected.length !== actual.length) return false;
  var diff = 0;
  for (var i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return diff === 0;
}

function requireWorker_(body) {
  return verifyToken_(body.token);
}

function requireAdmin_(body) {
  var worker = requireWorker_(body);
  if (!worker) return { error: 'Sign in again' };
  if (String(worker.Role || '').toLowerCase() !== 'admin') return { error: 'Admin only' };
  return { worker: worker };
}

function labelFrom_(rows, idKey, tag) {
  var wanted = String(tag || '').trim();
  if (!wanted) return '';
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][idKey] || '') === wanted) {
      return String(rows[i].DisplayName || '');
    }
  }
  return '';
}

function meterHours_(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  var number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function machineFor_(equipment, id) {
  return equipment.find(function (row) { return id && String(row.DeereEquipmentId) === String(id); }) || {};
}

function jobView_(row, fields, equipment, completed) {
  var nextDue = Recurrence.dateCellToDue(row.NextDueDate);
  var frequency = String(row.Frequency || '').trim().toLowerCase();
  var view = {
    jobId: String(row.JobID || ''),
    title: String(row.Title || ''),
    frequency: frequency,
    fieldTag: String(row.FieldTag || ''),
    fieldLabel: labelFrom_(fields, 'DeereFieldId', row.FieldTag),
    equipmentTag: String(row.EquipmentTag || ''),
    equipmentLabel: labelFrom_(equipment, 'DeereEquipmentId', row.EquipmentTag),
    assignees: Recurrence.assigneeIds(row.Assignees).join(','),
    active: Recurrence.isActiveValue(row.Active),
    nextDueDate: frequency === 'one-time' ? '' : nextDue,
    dueDate: Recurrence.validDueDate(row.DueDate),
    completed: frequency === 'one-time' && completed.has(String(row.JobID)),
    notes: String(row.Notes || '')
  };
  if (frequency === 'hours') {
    var machine = machineFor_(equipment, row.EquipmentTag);
    view.engineHours = meterHours_(machine.EngineHours);
    view.intervalHours = meterHours_(row.IntervalHours);
    view.lastDoneHours = meterHours_(row.LastDoneHours);
  }
  if (frequency === 'weekly' || frequency === 'monthly') {
    view.calendarDue = nextDue || Recurrence.formatYMD(Recurrence.periodStart(frequency, new Date()));
    view.status = Recurrence.classifyJob(frequency, nextDue, new Date());
  } else {
    view.status = frequency === 'one-time' && view.dueDate
      ? (view.completed ? 'done' : Recurrence.classifyOneTime(view.dueDate, new Date())) : '';
  }
  return view;
}

function completedJobs_() {
  return new Set(readColumns_('Completions', ['JobID', 'JobFrequency']).rows.filter(function (row) {
    return row.JobFrequency === 'one-time';
  }).map(function (row) { return String(row.JobID); }));
}

function allJobViews_() {
  var completed = completedJobs_();
  var fields = readSheet_('Fields').rows;
  var equipment = readSheet_('Equipment').rows;
  return readSheet_('Jobs').rows.map(function (row) {
    return jobView_(row, fields, equipment, completed);
  }).filter(function (job) { return job.jobId; });
}

function digestHex_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var n = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    var hex = n.toString(16);
    out += hex.length < 2 ? '0' + hex : hex;
  }
  return out;
}

function randomSalt_() {
  return digestHex_(Utilities.getUuid() + ':' + Date.now()).slice(0, 16);
}

function workerAuthCols_() {
  return ['WorkerID', 'Name', 'PinHash', 'Role', 'Active', 'FailedCount', 'LockedUntil', 'Deleted'];
}

function signInWorkers_() {
  var rows = [];
  readColumns_('Workers', ['WorkerID', 'Name', 'Active', 'Role', 'Deleted']).rows.forEach(function (row) {
    if (!Recurrence.isActiveValue(row.Active) || Recurrence.isActiveValue(row.Deleted)) return;
    var workerId = String(row.WorkerID || '');
    if (!workerId) return;
    rows.push({ workerId: workerId, name: String(row.Name || ''), role: String(row.Role || '').toLowerCase() });
  });
  var labeled = Recurrence.pickerLabels(rows);
  labeled.sort(function (a, b) { return a.name.localeCompare(b.name); });
  return { ok: true, workers: labeled };
}

function login_(body) {
  var workerId = String(body.workerId || '').trim();
  var pin = pinString_(body.pin);
  if (!workerId) return { ok: false, error: 'Pick your name' };
  return withLock_(function () {
    var now = Date.now();
    var worker = null;
    readColumns_('Workers', workerAuthCols_()).rows.forEach(function (row) {
      if (String(row.WorkerID || '') === workerId) worker = row;
    });
    if (!worker || !Recurrence.isActiveValue(worker.Active) || Recurrence.isActiveValue(worker.Deleted)) {
      return { ok: false, error: 'That account is unavailable' };
    }
    if (String(worker.Role || '').toLowerCase() !== 'admin') {
      return crewDeviceLogin_(worker, body);
    }
    var gate = PinLock.check({ [workerId]: { fails: Number(worker.FailedCount) || 0, lockedUntil: Number(worker.LockedUntil) || 0 } }, workerId, now);
    if (!gate.ok) return { ok: false, error: gate.error };
    var checked = Pins.check(pin, worker.PinHash, digestHex_);
    var okPin = PinLock.validPin(pin) && checked.ok;
    if (!okPin) {
      var next = PinLock.fail({ [workerId]: { fails: Number(worker.FailedCount) || 0, lockedUntil: Number(worker.LockedUntil) || 0 } }, workerId, now);
      worker.FailedCount = String(next[workerId].fails);
      worker.LockedUntil = String(next[workerId].lockedUntil);
      writeColumns_('Workers', [worker], ['FailedCount', 'LockedUntil']);
      return { ok: false, error: 'Wrong PIN. ' + PinLock.check(next, workerId, now).error };
    }
    worker.FailedCount = '0';
    worker.LockedUntil = '';
    var wrote = ['FailedCount', 'LockedUntil'];
    if (checked.upgrade) {
      worker.PinHash = Pins.hash(pin, randomSalt_(), digestHex_);
      wrote.push('PinHash');
    }
    writeColumns_('Workers', [worker], wrote);
    return { ok: true, token: signToken_(worker), worker: publicWorker_(worker) };
  });
}

function clearLock_(body) {
  var workerId = String(body.workerId || '').trim();
  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    var row = null;
    readColumns_('Workers', ['WorkerID', 'Role', 'Deleted', 'FailedCount', 'LockedUntil']).rows.forEach(function (item) {
      if (String(item.WorkerID || '') === workerId) row = item;
    });
    if (!row || String(row.Role).toLowerCase() !== 'admin' || Recurrence.isActiveValue(row.Deleted)) return { ok: false, error: 'Admin not found' };
    row.FailedCount = '0';
    row.LockedUntil = '';
    writeColumns_('Workers', [row], ['FailedCount', 'LockedUntil']);
    return { ok: true };
  });
}

function myJobs_(body) {
  var worker = requireWorker_(body);
  if (!worker) return { ok: false, error: 'Sign in again' };
  // The worker id comes from the signed token. The body cannot pick a worker.
  var all = allJobViews_();
  var admin = String(worker.Role).toLowerCase() === 'admin';
  var view = Recurrence.selectWorkerJobs(all, worker.WorkerID, new Date());
  var jobs = all.filter(function (job) {
    return job.active && !job.completed && (admin ||
      Recurrence.assigneeIds(job.assignees).indexOf(String(worker.WorkerID)) !== -1);
  });
  attachBlocks_(jobs, worker);
  return {
    ok: true,
    worker: publicWorker_(worker),
    jobs: jobs,
    workers: admin ? signInWorkers_().workers : [],
    week: view.week,
    month: view.month,
    oneTime: view.oneTime,
    now: new Date().toISOString()
  };
}

function activeCell_(value) {
  if (value === false || value === 'FALSE' || value === 'false' || value === '0' || value === 0) return 'FALSE';
  return 'TRUE';
}

function listJobs_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  return { ok: true, jobs: attachBlocks_(allJobViews_(), gate.worker), blockHistory: blockHistory_() };
}

function saveJob_(body) {
  var title = String(body.title || '').trim();
  if (!title) return { ok: false, error: 'Title is required' };
  title = title.slice(0, 200);
  var frequency = String(body.frequency || '').trim().toLowerCase();
  if (['one-time', 'weekly', 'monthly', 'hours'].indexOf(frequency) === -1) {
    return { ok: false, error: 'Pick a frequency' };
  }
  var dueDate = frequency === 'one-time' ? Recurrence.validDueDate(body.dueDate) : '';
  if (frequency === 'one-time' && !dueDate) return { ok: false, error: 'Pick a valid due date' };
  if (typeof body.assignees !== 'string') return { ok: false, error: 'Refresh the app before saving assignments' };
  var assignees = Recurrence.assigneeIds(body.assignees);
  var fieldTag = String(body.fieldTag || '').trim().slice(0, 120);
  var equipmentTag = String(body.equipmentTag || '').trim().slice(0, 120);
  var notes = String(body.notes == null ? '' : body.notes).slice(0, 2000);
  var active = activeCell_(body.active);
  var requestedId = String(body.jobId || '').trim();

  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    var workers = new Set(readColumns_('Workers', ['WorkerID', 'Deleted']).rows.filter(function (row) {
      return !Recurrence.isActiveValue(row.Deleted);
    }).map(function (row) { return String(row.WorkerID); }));
    if (assignees.some(function (id) { return !workers.has(id); })) {
      return { ok: false, error: 'Pick available assignees' };
    }
    var interval = frequency === 'hours' ? meterHours_(body.intervalHours) : '';
    if (frequency === 'hours' && (!(interval > 0) ||
        !machineFor_(readSheet_('Equipment').rows, equipmentTag).DeereEquipmentId)) {
      return { ok: false, error: 'Choose a machine and enter a positive hour interval' };
    }
    var data = readColumns_('Jobs', HEADERS.Jobs);
    if (!requestedId) {
      var id = 'j_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
      var created = {
        JobID: id,
        Title: title,
        Frequency: frequency,
        FieldTag: fieldTag,
        EquipmentTag: equipmentTag,
        Assignees: assignees.join(','),
        Active: active,
        IntervalHours: interval,
        LastDoneHours: '',
        NextDueDate: frequency === 'one-time' || frequency === 'hours' ? '' : Recurrence.formatYMD(Recurrence.periodStart(frequency, new Date())),
        DueDate: dueDate,
        Notes: notes
      };
      writeColumns_('Jobs', [created], HEADERS.Jobs);
      alertRecordAssignment_(gate.worker.WorkerID, [], assignees, id, active === 'TRUE');
      return { ok: true, jobId: id };
    }
    var row = null;
    for (var i = 0; i < data.rows.length; i++) {
      if (String(data.rows[i].JobID || '') === requestedId) row = data.rows[i];
    }
    if (!row) return { ok: false, error: 'Job not found' };
    var oldAssignees = Recurrence.assigneeIds(row.Assignees);
    var oldFrequency = String(row.Frequency || '').trim().toLowerCase();
    row.Title = title;
    row.Frequency = frequency;
    row.FieldTag = fieldTag;
    var previousMachine = String(row.EquipmentTag || '');
    row.EquipmentTag = equipmentTag;
    row.Assignees = assignees.join(',');
    row.Active = active;
    row.Notes = notes;
    row.DueDate = dueDate;
    row.IntervalHours = interval;
    if (frequency !== 'hours' || oldFrequency !== 'hours' || previousMachine !== equipmentTag) row.LastDoneHours = '';
    if (frequency === 'one-time' || frequency === 'hours') {
      row.NextDueDate = '';
    } else if (oldFrequency !== frequency) {
      row.NextDueDate = Recurrence.dueDateForFrequencyChange(frequency, row.NextDueDate);
    } else {
      var due = Recurrence.dateCellToDue(row.NextDueDate);
      row.NextDueDate = due || Recurrence.formatYMD(Recurrence.periodStart(frequency, new Date()));
    }
    writeColumns_('Jobs', [row], HEADERS.Jobs);
    alertRecordAssignment_(gate.worker.WorkerID, oldAssignees, assignees, requestedId, active === 'TRUE');
    return { ok: true, jobId: requestedId };
  });
}

function listWorkers_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  var workers = readSheet_('Workers').rows.filter(function (row) {
    return !Recurrence.isActiveValue(row.Deleted);
  }).map(function (row) {
    return {
      workerId: String(row.WorkerID || ''),
      name: String(row.Name || ''),
      role: String(row.Role || '').toLowerCase(),
      active: Recurrence.isActiveValue(row.Active)
    };
  }).filter(function (row) { return row.workerId; });
  return { ok: true, workers: workers };
}

function saveWorker_(body) {
  var name = String(body.name || '').trim();
  if (!name) return { ok: false, error: 'Name is required' };
  name = name.slice(0, 80);
  var requestedId = String(body.workerId || '').trim();
  var pin = String(body.pin == null ? '' : body.pin);
  var role = String(body.role || '').trim().toLowerCase();
  if (role !== 'admin' && role !== 'worker') return { ok: false, error: 'Role must be admin or worker' };
  var active = activeCell_(body.active);

  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    var rows = readColumns_('Workers', HEADERS.Workers).rows;
    var current = rows.find(function (row) { return String(row.WorkerID) === requestedId; });
    if (requestedId && (!current || Recurrence.isActiveValue(current.Deleted))) return { ok: false, error: 'Worker not found' };
    if (requestedId === String(gate.worker.WorkerID) && (role !== 'admin' || active !== 'TRUE')) {
      return { ok: false, error: 'Your account must remain an active admin' };
    }
    var keepPin = role === 'admin' && !pin && current && String(current.Role).toLowerCase() === 'admin' && current.PinHash;
    if (role === 'admin' && !keepPin && !PinLock.validPin(pin)) return { ok: false, error: 'PIN must be 6 digits' };

    var adminCount = 0;
    for (var j = 0; j < rows.length; j++) {
      var wid = String(rows[j].WorkerID || '');
      var thisRole = requestedId && wid === requestedId ? role : String(rows[j].Role || '').toLowerCase();
      var thisActive = requestedId && wid === requestedId ? active === 'TRUE' : Recurrence.isActiveValue(rows[j].Active);
      if (thisRole === 'admin' && thisActive) adminCount += 1;
    }
    if (!requestedId && role === 'admin' && active === 'TRUE') adminCount += 1;
    if (adminCount < 1) return { ok: false, error: 'Keep at least one active admin' };

    if (!requestedId) {
      var id = 'w_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
      var created = {
        WorkerID: id,
        Name: name,
        PinHash: role === 'admin' ? Pins.hash(pin, randomSalt_(), digestHex_) : '',
        Role: role,
        Active: active,
        FailedCount: '',
        LockedUntil: ''
      };
      writeColumns_('Workers', [created], HEADERS.Workers);
      return { ok: true, workerId: id };
    }
    var row = null;
    for (var k = 0; k < rows.length; k++) {
      if (String(rows[k].WorkerID || '') === requestedId) row = rows[k];
    }
    if (!row) return { ok: false, error: 'Worker not found' };
    row.Name = name;
    if (!keepPin) {
      row.PinHash = role === 'admin' ? Pins.hash(pin, randomSalt_(), digestHex_) : '';
      row.FailedCount = '';
      row.LockedUntil = '';
    }
    if (String(row.Role).toLowerCase() === 'worker' && (role !== 'worker' || active !== 'TRUE')) {
      clearWorkerDevices_(requestedId);
    }
    row.Role = role;
    row.Active = active;
    writeColumns_('Workers', [row], HEADERS.Workers);
    return { ok: true, workerId: requestedId };
  });
}

function deleteWorker_(body) {
  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    if (body.confirmed !== true) return { ok: false, error: 'Confirm deletion' };
    var id = String(body.workerId || '');
    if (id === String(gate.worker.WorkerID)) return { ok: false, error: 'You cannot delete your own account' };
    var workers = readColumns_('Workers', HEADERS.Workers).rows.filter(function (row) {
      return !Recurrence.isActiveValue(row.Deleted);
    });
    var target = workers.find(function (row) { return String(row.WorkerID) === id; });
    if (!target) return { ok: false, error: 'Worker not found' };
    var remainingAdmin = workers.some(function (row) {
      return row !== target && Recurrence.isActiveValue(row.Active) && String(row.Role).toLowerCase() === 'admin';
    });
    if (!remainingAdmin) return { ok: false, error: 'Keep at least one active admin' };
    var assignee = String(body.assignee || '');
    if (assignee && !workers.some(function (row) {
      return row !== target && String(row.WorkerID) === assignee && Recurrence.isActiveValue(row.Active);
    })) return { ok: false, error: 'Pick an available assignee' };

    removeWorkerAssignments_(new Set([id]), assignee);
    preserveCompletionNames_(null, [target]);
    clearWorkerDevices_(id);
    SpreadsheetApp.flush();
    sheet_('Workers').deleteRow(target._sheetRow);
    return { ok: true };
  });
}

function removeWorkerAssignments_(removedIds, replacementId) {
  var completed = completedJobs_();
  var updates = [];
  readColumns_('Jobs', ['JobID', 'Assignees', 'Frequency']).rows.forEach(function (job) {
    var before = Recurrence.assigneeIds(job.Assignees);
    var remaining = before.filter(function (id) { return !removedIds.has(id); });
    if (remaining.length === before.length) return;
    var closed = String(job.Frequency).trim().toLowerCase() === 'one-time' && completed.has(String(job.JobID));
    if (!remaining.length && replacementId && !closed) remaining.push(replacementId);
    job.Assignees = remaining.join(',');
    updates.push(job);
  });
  writeColumns_('Jobs', updates, ['Assignees']);
}

function deleteJob_(body) {
  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    if (body.confirmed !== true) return { ok: false, error: 'Confirm deletion' };
    var job = readColumns_('Jobs', ['JobID', 'Title']).rows.find(function (row) {
      return String(row.JobID) === String(body.jobId || '');
    });
    if (!job) return { ok: false, error: 'Job not found' };
    preserveCompletionNames_([job], null);
    SpreadsheetApp.flush();
    sheet_('Jobs').deleteRow(job._sheetRow);
    return { ok: true };
  });
}

// Fill missing snapshots before removing a source row, including pre-v1.4 check-offs.
function preserveCompletionNames_(jobs, workers) {
  var titles = new Map((jobs || []).map(function (row) { return [String(row.JobID), row.Title]; }));
  var names = new Map((workers || []).map(function (row) { return [String(row.WorkerID), row.Name]; }));
  var updates = [];
  readColumns_('Completions', ['JobID', 'WorkerID', 'JobTitle', 'WorkerName']).rows.forEach(function (row) {
    var patch = { _sheetRow: row._sheetRow };
    if (!row.JobTitle && titles.has(String(row.JobID))) patch.JobTitle = titles.get(String(row.JobID));
    if (!row.WorkerName && names.has(String(row.WorkerID))) patch.WorkerName = names.get(String(row.WorkerID));
    if (Object.keys(patch).length > 1) updates.push(patch);
  });
  writeColumns_('Completions', updates, ['JobTitle', 'WorkerName']);
}

function listItems_(tab, key) {
  return readColumns_(tab, [key, 'Name', 'DisplayName', 'Archived']).rows.filter(function (row) {
    return !/^(true|y)$/i.test(String(row.Archived).trim());
  }).map(function (row) {
    return { key: String(row[key] || ''), name: String(row.DisplayName || ''), row: row._sheetRow };
  });
}

function saveDisplayName_(body) {
  var tab = body.tab;
  if (tab !== 'Fields' && tab !== 'Equipment') return { ok: false, error: 'Unknown list' };
  var name = String(body.name || '').trim().slice(0, 120);
  if (!name) return { ok: false, error: 'Display name is required' };
  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    var key = tab === 'Fields' ? Merge.FIELD_KEY : Merge.EQUIPMENT_KEY;
    var rows = readColumns_(tab, [key, 'Name', 'DisplayName']).rows;
    var row = rows.find(function (item) {
      return body.key ? String(item[key]) === body.key : item._sheetRow === body.row && !item[key];
    });
    if (!row) return { ok: false, error: 'Refresh the list and try again' };
    row.DisplayName = name;
    if (tab === 'Equipment') row.DisplayNameEdited = 'Y';
    writeColumns_(tab, [row], tab === 'Equipment' ? ['DisplayName', 'DisplayNameEdited'] : ['DisplayName']);
    return { ok: true };
  });
}

function syncSnapshot_() {
  var row = readSettings_();
  return {
    syncRequested: syncRequested_(row.SyncRequested),
    lastDeereSyncAt: Recurrence.formatChicagoDisplay(row.LastDeereSyncAt),
    lastDeereSyncStatus: row.LastDeereSyncStatus ? (row.LastDeereSyncStatus === 'OK' ? 'OK' : 'Sync failed') : '',
    lastDeereSyncCounts: /^fields inserted=\d+ updated=\d+ missing=\d+; equipment inserted=\d+ updated=\d+ missing=\d+$/.test(String(row.LastDeereSyncCounts || '')) ? String(row.LastDeereSyncCounts) : ''
  };
}

function lists_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  return {
    ok: true,
    fields: listItems_('Fields', Merge.FIELD_KEY),
    equipment: listItems_('Equipment', Merge.EQUIPMENT_KEY),
    sync: syncSnapshot_()
  };
}

function completions_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  var jobs = {};
  readSheet_('Jobs').rows.forEach(function (row) { jobs[String(row.JobID || '')] = row; });
  var workers = {};
  readSheet_('Workers').rows.forEach(function (row) { workers[String(row.WorkerID || '')] = row; });
  var items = readSheet_('Completions').rows.map(function (row) {
    var job = jobs[String(row.JobID || '')] || {};
    var worker = workers[String(row.WorkerID || '')] || {};
    return {
      completionId: String(row.CompletionID || ''),
      jobId: String(row.JobID || ''),
      jobTitle: String(row.JobTitle || job.Title || ''),
      workerName: String(row.WorkerName || worker.Name || ''),
      completedAt: Recurrence.formatChicagoDisplay(row.CompletedAt),
      hoursAtCompletion: meterHours_(row.HoursAtCompletion),
      note: String(row.Note || ''),
      photoLink: String(row.PhotoLink || '')
    };
  });
  items.reverse();
  return { ok: true, completions: items.slice(0, 50) };
}

function requestSync_(body) {
  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    updateSettings_({ SyncRequested: 'TRUE' });
    return { ok: true, syncRequested: true };
  });
}

function syncRequested_(value) {
  var text = String(value == null ? '' : value).trim().toLowerCase();
  return text === 'true' || text === 'yes' || text === '1' || text === 'requested';
}

function secretOk_(got) {
  var want = PropertiesService.getScriptProperties().getProperty('SYNC_SECRET') || '';
  if (!want || got == null) return false;
  got = String(got);
  if (want.length !== got.length) return false;
  var diff = 0;
  for (var i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

function syncStatus_(body) {
  if (!secretOk_(body.secret)) return { ok: false, error: 'bad secret' };
  var snap = syncSnapshot_();
  snap.ok = true;
  return snap;
}

function normalizeIncoming_(raw, equipment) {
  if (!raw || typeof raw !== 'object') return null;
  var id = String(raw.deereId || raw.id || '').trim();
  if (!id || id.length > 80) return null;
  var item = {
    deereId: id,
    name: String(raw.name == null ? '' : raw.name).slice(0, 200),
    serial: String(raw.serial || '').slice(0, 120),
    archived: raw.archived === true || String(raw.archived).toLowerCase() === 'true'
  };
  if (equipment) {
    item.pin = String(raw.pin || '').slice(0, 120);
    item.vin = String(raw.vin || '').slice(0, 120);
    item.principalId = String(raw.principalId == null ? '' : raw.principalId).slice(0, 80);
    item.category = String(raw.category == null ? '' : raw.category).slice(0, 80);
    item.type = String(raw.type == null ? '' : raw.type).slice(0, 80);
    if (Object.prototype.hasOwnProperty.call(raw, 'engineHours')) {
      item.engineHours = meterHours_(raw.engineHours);
      item.engineHoursAt = item.engineHours === null ? '' : String(raw.engineHoursAt || '');
    }
    item.model = String(raw.model == null ? '' : raw.model).slice(0, 80);
    item.make = String(raw.make == null ? '' : raw.make).slice(0, 80);
  }
  return item;
}

function mergeTab_(tab, key, columns, incoming, nowIso) {
  var equipment = tab === 'Equipment';
  var normalized = [];
  (incoming || []).forEach(function (raw) {
    var item = normalizeIncoming_(raw, equipment);
    if (item) normalized.push(item);
  });
  var needed = [key, 'DisplayName'].concat(columns);
  if (equipment) needed.push('DisplayNameEdited');
  var existing = readColumns_(tab, needed).rows;
  var merged = Merge.mergeDeereRows(existing, normalized, {
    key: key,
    columns: columns,
    now: nowIso
  });
  var writes = merged.rows.map(function (row) {
    if (merged.displayNameWrites.has(row)) return row;
    var copy = Object.assign({}, row);
    delete copy.DisplayName;
    return copy;
  });
  writeColumns_(tab, writes, [key, 'DisplayName'].concat(columns));
  return { inserted: merged.inserted, updated: merged.updated, missing: merged.missing };
}

function syncUpsert_(body) {
  if (!secretOk_(body.secret)) return { ok: false, error: 'bad secret' };
  if (!Array.isArray(body.fields) || !Array.isArray(body.equipment)) {
    return { ok: false, error: 'fields and equipment must be lists' };
  }
  return withLock_(function () {
    var fieldRows = readColumns_('Fields', [Merge.FIELD_KEY]).rows;
    var equipmentRows = readColumns_('Equipment', [Merge.EQUIPMENT_KEY]).rows;
    if (Merge.emptyListWouldWipe(fieldRows, Merge.FIELD_KEY, body.fields) ||
        Merge.emptyListWouldWipe(equipmentRows, Merge.EQUIPMENT_KEY, body.equipment)) {
      return { ok: false, error: 'Refusing an empty Deere list while the sheet already has Deere ids' };
    }
    var nowIso = Recurrence.formatChicago(new Date());
    var fields = mergeTab_('Fields', Merge.FIELD_KEY, Merge.FIELD_COLUMNS, body.fields, nowIso);
    var equipment = mergeTab_('Equipment', Merge.EQUIPMENT_KEY, Merge.EQUIPMENT_COLUMNS, body.equipment, nowIso);
    var counts = 'fields inserted=' + fields.inserted + ' updated=' + fields.updated + ' missing=' + fields.missing +
      '; equipment inserted=' + equipment.inserted + ' updated=' + equipment.updated + ' missing=' + equipment.missing;
    updateSettings_({
      SyncRequested: '',
      LastDeereSyncAt: nowIso,
      LastDeereSyncStatus: 'OK',
      LastDeereSyncCounts: counts
    });
    return { ok: true, counts: counts };
  });
}

function sheetHeaders_(sh) {
  var width = Math.max(sh.getLastColumn(), 1);
  return sh.getRange(1, 1, 1, width).getValues()[0].map(function (cell) {
    return String(cell || '').trim();
  });
}

function ensureWorkerColumn_(sh, name, afterName) {
  var headers = sheetHeaders_(sh);
  if (headers.indexOf(name) !== -1) return headers;
  var after = headers.indexOf(afterName);
  if (after === -1) {
    sh.getRange(1, headers.length + 1).setValue(name);
  } else {
    sh.insertColumnAfter(after + 1);
    sh.getRange(1, after + 2).setValue(name);
  }
  headers = sheetHeaders_(sh);
  var col = headers.indexOf(name) + 1;
  if (col > 0) sh.getRange(1, col, sh.getMaxRows(), 1).setNumberFormat('@');
  return sheetHeaders_(sh);
}

function migratePins_(body) {
  if (!secretOk_(body.secret)) return { ok: false, error: 'bad secret' };
  return migrateWorkerPins_();
}

function migrateWorkerPins_() {
  return withLock_(function () {
    var sh = sheet_('Workers');
    ensureWorkerColumn_(sh, 'PinHash', 'Name');
    ensureWorkerColumn_(sh, 'FailedCount', 'Active');
    ensureWorkerColumn_(sh, 'LockedUntil', 'FailedCount');
    var headers = sheetHeaders_(sh);
    var index = {};
    headers.forEach(function (name, i) { if (name) index[name] = i + 1; });
    var lastRow = sh.getLastRow();
    var hashed = 0;
    var already = 0;
    var delays = {};
    var rawDelays = PropertiesService.getScriptProperties().getProperty('PIN_DELAYS');
    if (rawDelays) {
      try { delays = JSON.parse(rawDelays) || {}; } catch (err) { delays = {}; }
    }
    if (lastRow > 1) {
      var n = lastRow - 1;
      function col(name) {
        return sh.getRange(2, index[name], n, 1).getValues();
      }
      var ids = col('WorkerID');
      var roles = col('Role');
      var hashes = col('PinHash');
      var counts = col('FailedCount');
      var untils = col('LockedUntil');
      var pinCol = headers.indexOf('PIN');
      var pins = pinCol === -1 ? null : sh.getRange(2, pinCol + 1, n, 1).getValues();
      var nextHash = [];
      var nextCount = [];
      var nextUntil = [];
      for (var r = 0; r < n; r++) {
        if (String(roles[r][0]).toLowerCase() !== 'admin') {
          nextHash.push(['']);
          nextCount.push(['']);
          nextUntil.push(['']);
          continue;
        }
        var plan = Pins.migrateRow({
          PIN: pins ? pins[r][0] : '',
          PinHash: hashes[r][0]
        }, randomSalt_, digestHex_);
        if (plan.hashed) hashed += 1;
        else if (plan.pinHash) already += 1;
        nextHash.push([plan.pinHash]);
        var id = String(ids[r][0] || '');
        var count = counts[r][0];
        var until = untils[r][0];
        var saved = delays[id];
        if ((count === '' || count == null) && saved) count = saved.fails || 0;
        if ((until === '' || until == null) && saved) until = saved.lockedUntil || '';
        nextCount.push([count === '' || count == null ? '' : String(count)]);
        nextUntil.push([until === '' || until == null ? '' : String(until)]);
      }
      sh.getRange(2, index.PinHash, n, 1).setValues(nextHash);
      sh.getRange(2, index.FailedCount, n, 1).setValues(nextCount);
      sh.getRange(2, index.LockedUntil, n, 1).setValues(nextUntil);
    }
    headers = sheetHeaders_(sh);
    var pinAt = headers.indexOf('PIN');
    if (pinAt !== -1) sh.deleteColumn(pinAt + 1);
    PropertiesService.getScriptProperties().deleteProperty('PIN_DELAYS');
    return { ok: true, hashed: hashed, already: already, pinColumnRemoved: pinAt !== -1 };
  });
}

function syncReport_(body) {
  if (!secretOk_(body.secret)) return { ok: false, error: 'bad secret' };
  var status = String(body.status || 'error').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!status) status = 'error';
  return withLock_(function () {
    updateSettings_({
      SyncRequested: '',
      LastDeereSyncAt: Recurrence.formatChicago(new Date()),
      LastDeereSyncStatus: status
    });
    return { ok: true };
  });
}

function decodePhoto_(raw) {
  var text = String(raw || '').trim();
  if (!text) return null;
  var comma = text.indexOf(',');
  if (text.slice(0, 5) === 'data:' && comma !== -1) text = text.slice(comma + 1);
  text = text.replace(/\s/g, '');
  var bytes;
  try {
    bytes = Utilities.base64Decode(text);
  } catch (err) {
    throw new Error('Could not read the photo');
  }
  if (bytes.length > MAX_PHOTO_BYTES) throw new Error('Photo is larger than 3 MB');
  var kind = Photos.imageKind(bytes);
  if (!kind) throw new Error('Photo must be an image');
  return { bytes: bytes, kind: kind };
}

function parseCompletedAt_(value) {
  var now = Date.now();
  var parsed = value ? Date.parse(String(value)) : now;
  if (isNaN(parsed)) parsed = now;
  if (parsed > now + 5 * 60 * 1000) parsed = now;
  if (parsed < Date.UTC(2020, 0, 1)) parsed = now;
  return new Date(parsed);
}

function complete_(body) {
  var jobId = String(body.jobId || '').trim();
  if (!jobId) return { ok: false, error: 'Job not found' };
  var completionId = String(body.completionId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(completionId)) {
    return { ok: false, error: 'Bad completion id' };
  }
  var note = String(body.note == null ? '' : body.note).slice(0, 2000);
  var completedAt = parseCompletedAt_(body.completedAt);

  return withLock_(function () {
    var worker = requireWorker_(body);
    if (!worker) return { ok: false, error: 'Sign in again' };
    var existingRows = readColumns_('Completions', HEADERS.Completions).rows;
    for (var i = 0; i < existingRows.length; i++) {
      if (String(existingRows[i].CompletionID || '') !== completionId) continue;
      var verdict = Recurrence.sameWorkerCompletion({
        workerId: existingRows[i].WorkerID,
        jobId: existingRows[i].JobID
      }, worker.WorkerID, jobId);
      if (!verdict.ok) return { ok: false, error: verdict.error };
      var owned = findJob_(jobId);
      var due = owned ? reconcileSchedule_(owned, existingRows[i]) : '';
      return {
        ok: true,
        duplicate: true,
        completionId: completionId,
        photoLink: String(existingRows[i].PhotoLink || ''),
        nextDueDate: due
      };
    }

    var data = readColumns_('Jobs', HEADERS.Jobs);
    var job = null;
    for (var j = 0; j < data.rows.length; j++) {
      if (String(data.rows[j].JobID || '') === jobId) job = data.rows[j];
    }
    if (!job) return { ok: false, error: 'Job not found' };
    var admin = String(worker.Role).toLowerCase() === 'admin';
    if (!admin && Recurrence.assigneeIds(job.Assignees).indexOf(String(worker.WorkerID)) === -1) {
      return { ok: false, error: 'That job is not assigned to you' };
    }
    if (!Recurrence.isActiveValue(job.Active)) return { ok: false, error: 'That job is inactive' };
    var frequency = String(job.Frequency || '').trim().toLowerCase();
    if (['one-time', 'weekly', 'monthly', 'hours'].indexOf(frequency) === -1) {
      return { ok: false, error: 'Pick a frequency' };
    }

    var oneTime = frequency === 'one-time';
    if (oneTime && !Recurrence.validDueDate(job.DueDate)) return { ok: false, error: 'This job needs a due date' };
    var hourJob = frequency === 'hours';
    var baseline = meterHours_(job.LastDoneHours);
    var hours = null;
    if (hourJob) {
      if (!(meterHours_(job.IntervalHours) > 0)) return { ok: false, error: 'This job needs a positive hour interval' };
      var machine = machineFor_(readSheet_('Equipment').rows, job.EquipmentTag);
      if (!machine.DeereEquipmentId) return { ok: false, error: 'This job needs a machine' };
      var occurrence = 'hours:' + (baseline === null ? '' : baseline);
      if (body.scheduleKey != null && body.scheduleKey !== '' && body.scheduleKey !== occurrence) {
        return { ok: false, error: 'Service hours changed. Refresh My jobs before checking off again.' };
      }
      var reading = meterHours_(machine.EngineHours);
      var manual = admin && body.hoursAtCompletion !== undefined && body.hoursAtCompletion !== '';
      hours = manual ? meterHours_(body.hoursAtCompletion) : reading;
      if (hours === null) return { ok: false, error: 'Hours unavailable. Ask an admin to enter hours.' };
      if (!manual && hours <= (baseline || 0)) return { ok: false, error: 'No new engine hours are available' };
      if (baseline !== null && hours <= baseline) return { ok: false, error: 'Completion hours must exceed the last service reading' };
    }
    var period = oneTime || hourJob ? '' : Recurrence.formatYMD(Recurrence.periodStart(frequency, completedAt));
    var done = existingRows.find(function (row) {
      if (String(row.JobID) !== jobId) return false;
      if (hourJob) return row.JobFrequency === 'hours' && meterHours_(row.ScheduledBefore) === baseline;
      if (oneTime) return row.JobFrequency === 'one-time';
      if (row.JobFrequency && row.JobFrequency !== frequency) return false;
      if (!row.CompletedAt || isNaN(Date.parse(String(row.CompletedAt)))) return false;
      return Recurrence.formatYMD(Recurrence.periodStart(frequency, row.CompletedAt)) === period;
    });
    if (done) return { ok: true, duplicate: true, nextDueDate: reconcileSchedule_(job, done) };

    var scheduled = Recurrence.dateCellToDue(job.NextDueDate);
    if (!hourJob && typeof body.scheduleKey === 'string' && body.scheduleKey !== frequency + ':' + scheduled) {
      var alreadyDone = existingRows.some(function (row) {
        return String(row.JobID) === jobId && row.JobFrequency + ':' + Recurrence.dateCellToDue(row.ScheduledBefore) === body.scheduleKey;
      });
      if (alreadyDone) return { ok: true, duplicate: true, nextDueDate: scheduled };
      return { ok: false, error: 'This job changed. Refresh My jobs.' };
    }
    if (!oneTime && !hourJob && Recurrence.classifyJob(frequency, scheduled, completedAt) === 'upcoming') {
      return { ok: true, duplicate: true, nextDueDate: scheduled };
    }

    var photoLink = '';
    if (body.photoBase64) {
      var photo;
      try {
        photo = decodePhoto_(body.photoBase64);
      } catch (err) {
        return { ok: false, error: err && err.message ? err.message : 'Could not read the photo' };
      }
      if (photo) photoLink = savePhoto_(completionId, photo.bytes, photo.kind);
    }

    var nextDue = oneTime || hourJob ? '' : Recurrence.applyCompletion(frequency, completedAt, job.NextDueDate, false).nextDueDate;
    var entry = {
      CompletionID: completionId,
      JobID: jobId,
      JobTitle: String(job.Title || ''),
      WorkerID: String(worker.WorkerID),
      WorkerName: String(worker.Name || ''),
      CompletedAt: Recurrence.formatChicago(completedAt),
      Note: note,
      PhotoLink: photoLink,
      HoursAtCompletion: hours === null ? '' : hours,
      ScheduledBefore: hourJob ? (baseline === null ? '' : baseline) : Recurrence.dateCellToDue(job.NextDueDate),
      ScheduledAfter: nextDue,
      JobFrequency: frequency
    };
    Object.assign(entry, overviewCompletionNames_(job));
    writeColumns_('Completions', [entry], HEADERS.Completions);
    reconcileSchedule_(job, entry);
    return { ok: true, completionId: completionId, photoLink: photoLink, nextDueDate: nextDue };
  });
}


function editCompletionHours_(body) {
  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    var hours = meterHours_(body.hoursAtCompletion);
    if (hours === null) return { ok: false, error: 'Enter valid engine hours' };
    var entries = readColumns_('Completions', HEADERS.Completions).rows;
    var entry = entries.find(function (row) { return String(row.CompletionID) === String(body.completionId); });
    if (!entry || entry.JobFrequency !== 'hours') return { ok: false, error: 'Hours completion not found' };
    var latest = entries.slice().reverse().find(function (row) {
      return row.JobID === entry.JobID && row.JobFrequency === 'hours';
    });
    var job = readColumns_('Jobs', HEADERS.Jobs).rows.find(function (row) {
      return row.JobID === entry.JobID && row.Frequency === 'hours';
    });
    if (latest === entry && job && meterHours_(job.LastDoneHours) === meterHours_(entry.HoursAtCompletion)) {
      job.LastDoneHours = hours;
      writeColumns_('Jobs', [job], ['LastDoneHours']);
    }
    entry.HoursAtCompletion = hours;
    writeColumns_('Completions', [entry], ['HoursAtCompletion']);
    return { ok: true };
  });
}

function reconcileSchedule_(job, entry) {
  if (entry.JobFrequency === 'hours') {
    var hours = meterHours_(entry.HoursAtCompletion);
    if (job.Frequency === 'hours' && hours !== null && meterHours_(job.LastDoneHours) === meterHours_(entry.ScheduledBefore)) {
      var target = job._sheetRow ? job : readColumns_('Jobs', ['JobID']).rows.find(function (row) { return row.JobID === entry.JobID; });
      if (target) {
        target.LastDoneHours = hours;
        writeColumns_('Jobs', [target], ['LastDoneHours']);
      }
    }
    return '';
  }
  var current = Recurrence.dateCellToDue(job.NextDueDate);
  var after = Recurrence.dateCellToDue(entry.ScheduledAfter);
  if (after && current !== after && current === Recurrence.dateCellToDue(entry.ScheduledBefore) &&
      String(job.Frequency).trim().toLowerCase() === entry.JobFrequency) {
    job.NextDueDate = after;
    if (!job._sheetRow) {
      job = readColumns_('Jobs', ['JobID']).rows.find(function (row) { return row.JobID === entry.JobID; });
      if (!job) return current;
      job.NextDueDate = after;
    }
    writeColumns_('Jobs', [job], ['NextDueDate']);
    return after;
  }
  return current;
}
