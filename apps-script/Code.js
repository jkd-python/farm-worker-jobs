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
    '<p>Open the GitHub Pages site (the docs folder), not this URL. Phones install that site. This address only stores data.</p>' +
    '</body></html>'
  ).setTitle('Farm Worker Jobs API');
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) return json_({ ok: false, error: 'Empty request' });
    var body = JSON.parse(e.postData.contents);
    return json_(handle_(body || {}));
  } catch (err) {
    var message = err && err.message ? String(err.message) : 'Server error';
    if (message.indexOf('JSON') !== -1) message = 'Bad JSON';
    console.error(err);
    return json_({ ok: false, error: message });
  }
}

function handle_(body) {
  var action = String(body.action || '');
  if (action === 'signInWorkers') return signInWorkers_();
  if (action === 'login') return login_(body);
  if (action === 'clearLock') return clearLock_(body);
  if (action === 'myJobs') return myJobs_(body);
  if (action === 'complete') return complete_(body);
  if (action === 'listJobs') return listJobs_(body);
  if (action === 'saveJob') return saveJob_(body);
  if (action === 'listWorkers') return listWorkers_(body);
  if (action === 'saveWorker') return saveWorker_(body);
  if (action === 'lists') return lists_(body);
  if (action === 'completions') return completions_(body);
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
    return fn();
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
    name: String(row.Name || ''),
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

function signToken_(worker) {
  var exp = Date.now() + TOKEN_MS;
  var payload = String(worker.WorkerID) + '|' + String(worker.Role || '').toLowerCase() + '|' + exp;
  var sig = hmacHex_(payload, ensureAppSecret_());
  return Utilities.base64EncodeWebSafe(payload + '|' + sig).replace(/=+$/, '');
}

function verifyToken_(token) {
  if (!token) return null;
  var raw;
  try {
    var padded = String(token);
    while (padded.length % 4 !== 0) padded += '=';
    raw = Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString();
  } catch (err) {
    return null;
  }
  var parts = raw.split('|');
  if (parts.length !== 4) return null;
  var payload = parts[0] + '|' + parts[1] + '|' + parts[2];
  var expected = hmacHex_(payload, ensureAppSecret_());
  if (expected.length !== parts[3].length) return null;
  var diff = 0;
  for (var i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ parts[3].charCodeAt(i);
  if (diff !== 0) return null;
  if (!(Number(parts[2]) > Date.now())) return null;
  var worker = findWorker_(parts[0]);
  if (!worker || !Recurrence.isActiveValue(worker.Active)) return null;
  if (String(worker.Role || '').toLowerCase() !== parts[1]) return null;
  return worker;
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
      return String(rows[i].DisplayName || rows[i].Name || wanted);
    }
  }
  return wanted;
}

function jobView_(row, fields, equipment) {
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
    assignee: String(row.Assignee || ''),
    active: Recurrence.isActiveValue(row.Active),
    nextDueDate: nextDue,
    notes: String(row.Notes || '')
  };
  if (frequency === 'weekly' || frequency === 'monthly') {
    view.status = Recurrence.classifyJob(frequency, nextDue, new Date());
  } else {
    view.status = '';
  }
  return view;
}

function allJobViews_() {
  var fields = readSheet_('Fields').rows;
  var equipment = readSheet_('Equipment').rows;
  return readSheet_('Jobs').rows.map(function (row) {
    return jobView_(row, fields, equipment);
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
  return ['WorkerID', 'Name', 'PinHash', 'Role', 'Active', 'FailedCount', 'LockedUntil'];
}

function signInWorkers_() {
  var rows = [];
  readColumns_('Workers', ['WorkerID', 'Name', 'Active']).rows.forEach(function (row) {
    if (!Recurrence.isActiveValue(row.Active)) return;
    var workerId = String(row.WorkerID || '');
    if (!workerId) return;
    rows.push({ workerId: workerId, name: String(row.Name || '') });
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
    if (!worker) return { ok: false, error: 'Wrong PIN' };
    var gate = PinLock.check({ [workerId]: { fails: Number(worker.FailedCount) || 0, lockedUntil: Number(worker.LockedUntil) || 0 } }, workerId, now);
    if (!gate.ok) return { ok: false, error: gate.error };
    var checked = Pins.check(pin, worker.PinHash, digestHex_);
    var okPin = Recurrence.isActiveValue(worker.Active) && checked.ok;
    if (!okPin) {
      var next = PinLock.fail({ [workerId]: { fails: Number(worker.FailedCount) || 0, lockedUntil: Number(worker.LockedUntil) || 0 } }, workerId, now);
      worker.FailedCount = String(next[workerId].fails);
      worker.LockedUntil = String(next[workerId].lockedUntil);
      writeColumns_('Workers', [worker], ['FailedCount', 'LockedUntil']);
      return { ok: false, error: 'Wrong PIN' };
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
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  var workerId = String(body.workerId || '').trim();
  return withLock_(function () {
    var row = null;
    readColumns_('Workers', ['WorkerID', 'FailedCount', 'LockedUntil']).rows.forEach(function (item) {
      if (String(item.WorkerID || '') === workerId) row = item;
    });
    if (!row) return { ok: false, error: 'Worker not found' };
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
  var view = Recurrence.selectWorkerJobs(allJobViews_(), worker.WorkerID, new Date());
  return {
    ok: true,
    worker: publicWorker_(worker),
    week: view.week,
    month: view.month,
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
  return { ok: true, jobs: allJobViews_() };
}

function saveJob_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  var title = String(body.title || '').trim();
  if (!title) return { ok: false, error: 'Title is required' };
  title = title.slice(0, 200);
  var frequency = String(body.frequency || '').trim().toLowerCase();
  if (frequency !== 'weekly' && frequency !== 'monthly') {
    return { ok: false, error: 'Frequency must be weekly or monthly' };
  }
  var assignee = String(body.assignee || '').trim();
  if (!findWorker_(assignee)) return { ok: false, error: 'Pick a worker' };
  var fieldTag = String(body.fieldTag || '').trim().slice(0, 120);
  var equipmentTag = String(body.equipmentTag || '').trim().slice(0, 120);
  var notes = String(body.notes == null ? '' : body.notes).slice(0, 2000);
  var active = activeCell_(body.active);
  var requestedId = String(body.jobId || '').trim();

  return withLock_(function () {
    var data = readColumns_('Jobs', HEADERS.Jobs);
    if (!requestedId) {
      var id = 'j_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
      var created = {
        JobID: id,
        Title: title,
        Frequency: frequency,
        FieldTag: fieldTag,
        EquipmentTag: equipmentTag,
        Assignee: assignee,
        Active: active,
        NextDueDate: Recurrence.formatYMD(Recurrence.periodStart(frequency, new Date())),
        Notes: notes
      };
      writeColumns_('Jobs', [created], HEADERS.Jobs);
      return { ok: true, jobId: id };
    }
    var row = null;
    for (var i = 0; i < data.rows.length; i++) {
      if (String(data.rows[i].JobID || '') === requestedId) row = data.rows[i];
    }
    if (!row) return { ok: false, error: 'Job not found' };
    var oldFrequency = String(row.Frequency || '').trim().toLowerCase();
    row.Title = title;
    row.Frequency = frequency;
    row.FieldTag = fieldTag;
    row.EquipmentTag = equipmentTag;
    row.Assignee = assignee;
    row.Active = active;
    row.Notes = notes;
    if (oldFrequency !== frequency) {
      row.NextDueDate = Recurrence.dueDateForFrequencyChange(frequency, row.NextDueDate);
    } else {
      var due = Recurrence.dateCellToDue(row.NextDueDate);
      row.NextDueDate = due || Recurrence.formatYMD(Recurrence.periodStart(frequency, new Date()));
    }
    writeColumns_('Jobs', [row], HEADERS.Jobs);
    return { ok: true, jobId: requestedId };
  });
}

function listWorkers_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  var workers = readSheet_('Workers').rows.map(function (row) {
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
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  var name = String(body.name || '').trim();
  if (!name) return { ok: false, error: 'Name is required' };
  name = name.slice(0, 80);
  var requestedId = String(body.workerId || '').trim();
  var pin = pinString_(body.pin);
  var keepPin = !!(requestedId && !pin);
  if (!keepPin && !PinLock.validPin(pin)) return { ok: false, error: 'PIN must be 6 digits' };
  var role = String(body.role || '').trim().toLowerCase();
  if (role !== 'admin' && role !== 'worker') return { ok: false, error: 'Role must be admin or worker' };
  var active = activeCell_(body.active);

  return withLock_(function () {
    var rows = readColumns_('Workers', HEADERS.Workers).rows;
    for (var i = 0; i < rows.length; i++) {
      var otherId = String(rows[i].WorkerID || '');
      if (keepPin || (requestedId && otherId === requestedId)) continue;
      if (active === 'TRUE' && Recurrence.isActiveValue(rows[i].Active) && Pins.verify(pin, rows[i].PinHash, digestHex_)) {
        return { ok: false, error: 'That PIN is already used by an active worker' };
      }
    }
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
        PinHash: Pins.hash(pin, randomSalt_(), digestHex_),
        Role: role,
        Active: active,
        FailedCount: '0',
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
      row.PinHash = Pins.hash(pin, randomSalt_(), digestHex_);
      row.FailedCount = '0';
      row.LockedUntil = '';
    }
    row.Role = role;
    row.Active = active;
    writeColumns_('Workers', [row], HEADERS.Workers);
    return { ok: true, workerId: requestedId };
  });
}

function mapField_(row) {
  return {
    deereId: String(row.DeereFieldId || ''),
    name: String(row.Name || ''),
    displayName: String(row.DisplayName || ''),
    archived: String(row.Archived || ''),
    lastSyncedAt: Recurrence.formatChicagoDisplay(row.LastSyncedAt),
    notes: String(row.Notes || '')
  };
}

function mapEquipment_(row) {
  return {
    deereId: String(row.DeereEquipmentId || ''),
    principalId: String(row.PrincipalId || ''),
    name: String(row.Name || ''),
    category: String(row.Category || ''),
    type: String(row.Type || ''),
    archived: String(row.Archived || ''),
    lastSyncedAt: Recurrence.formatChicagoDisplay(row.LastSyncedAt),
    notes: String(row.Notes || ''),
    displayName: String(row.DisplayName || '')
  };
}

function syncSnapshot_() {
  var row = readSettings_();
  return {
    syncRequested: syncRequested_(row.SyncRequested),
    lastDeereSyncAt: Recurrence.formatChicagoDisplay(row.LastDeereSyncAt),
    lastDeereSyncStatus: String(row.LastDeereSyncStatus || ''),
    lastDeereSyncCounts: String(row.LastDeereSyncCounts || '')
  };
}

function lists_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  return {
    ok: true,
    fields: readSheet_('Fields').rows.map(mapField_),
    equipment: readSheet_('Equipment').rows.map(mapEquipment_),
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
      jobTitle: String(job.Title || ''),
      workerName: String(worker.Name || ''),
      completedAt: Recurrence.formatChicagoDisplay(row.CompletedAt),
      note: String(row.Note || ''),
      photoLink: String(row.PhotoLink || '')
    };
  });
  items.reverse();
  return { ok: true, completions: items.slice(0, 50) };
}

function requestSync_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  return withLock_(function () {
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
    archived: raw.archived === true || String(raw.archived).toLowerCase() === 'true'
  };
  if (equipment) {
    item.principalId = String(raw.principalId == null ? '' : raw.principalId).slice(0, 80);
    item.category = String(raw.category == null ? '' : raw.category).slice(0, 80);
    item.type = String(raw.type == null ? '' : raw.type).slice(0, 80);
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
  var needed = [key].concat(columns);
  var existing = readColumns_(tab, needed).rows;
  var merged = Merge.mergeDeereRows(existing, normalized, {
    key: key,
    columns: columns,
    now: nowIso
  });
  writeColumns_(tab, merged.rows, [key].concat(columns));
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
      var hashes = col('PinHash');
      var counts = col('FailedCount');
      var untils = col('LockedUntil');
      var pinCol = headers.indexOf('PIN');
      var pins = pinCol === -1 ? null : sh.getRange(2, pinCol + 1, n, 1).getValues();
      var nextHash = [];
      var nextCount = [];
      var nextUntil = [];
      for (var r = 0; r < n; r++) {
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

function stampJobDates_(rows) {
  rows.forEach(function (row) {
    var due = Recurrence.dateCellToDue(row.NextDueDate);
    if (due) row.NextDueDate = due;
  });
  return rows;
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
  var worker = requireWorker_(body);
  if (!worker) return { ok: false, error: 'Sign in again' };
  var jobId = String(body.jobId || '').trim();
  if (!jobId) return { ok: false, error: 'Job not found' };
  var completionId = String(body.completionId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(completionId)) {
    return { ok: false, error: 'Bad completion id' };
  }
  var note = String(body.note == null ? '' : body.note).slice(0, 2000);
  var completedAt = parseCompletedAt_(body.completedAt);

  return withLock_(function () {
    var existingRows = readColumns_('Completions', HEADERS.Completions).rows;
    for (var i = 0; i < existingRows.length; i++) {
      if (String(existingRows[i].CompletionID || '') !== completionId) continue;
      var verdict = Recurrence.sameWorkerCompletion({
        workerId: existingRows[i].WorkerID,
        jobId: existingRows[i].JobID
      }, worker.WorkerID, jobId);
      if (!verdict.ok) return { ok: false, error: verdict.error };
      var owned = findJob_(jobId);
      if (!owned || String(owned.Assignee || '') !== String(worker.WorkerID)) {
        return { ok: false, error: 'That job is not assigned to you' };
      }
      var repeat = Recurrence.applyCompletion(owned.Frequency, existingRows[i].CompletedAt, owned.NextDueDate, true);
      return {
        ok: true,
        duplicate: true,
        completionId: completionId,
        photoLink: String(existingRows[i].PhotoLink || ''),
        nextDueDate: repeat.nextDueDate
      };
    }

    var data = readColumns_('Jobs', HEADERS.Jobs);
    var job = null;
    for (var j = 0; j < data.rows.length; j++) {
      if (String(data.rows[j].JobID || '') === jobId) job = data.rows[j];
    }
    if (!job) return { ok: false, error: 'Job not found' };
    if (String(job.Assignee || '') !== String(worker.WorkerID)) {
      return { ok: false, error: 'That job is not assigned to you' };
    }
    if (!Recurrence.isActiveValue(job.Active)) return { ok: false, error: 'That job is inactive' };
    var frequency = String(job.Frequency || '').trim().toLowerCase();
    if (frequency !== 'weekly' && frequency !== 'monthly') {
      return { ok: false, error: 'Frequency must be weekly or monthly' };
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

    var outcome = Recurrence.applyCompletion(frequency, completedAt, job.NextDueDate, false);
    var nextDue = outcome.nextDueDate;
    writeColumns_('Completions', [{
      CompletionID: completionId,
      JobID: jobId,
      WorkerID: String(worker.WorkerID),
      CompletedAt: Recurrence.formatChicago(completedAt),
      Note: note,
      PhotoLink: photoLink
    }], HEADERS.Completions);
    job.NextDueDate = nextDue;
    writeColumns_('Jobs', [job], HEADERS.Jobs);
    return { ok: true, completionId: completionId, photoLink: photoLink, nextDueDate: nextDue };
  });
}

