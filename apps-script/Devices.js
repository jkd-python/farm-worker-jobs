// Device credentials and enrollments are private Script Properties, not sheet rows.
var DEVICE_PREFIX = 'FARM_CREW_DEVICE_';
var ENROLL_PREFIX = 'FARM_CREW_ENROLL_';
var DEVICE_REQUIRED = 'FARM_CREW_DEVICES_REQUIRED';
var ENROLL_MS = 30 * 60 * 1000;
var MAX_CREW_DEVICES = 12;

function deviceProps_() {
  return PropertiesService.getScriptProperties();
}

function deviceRequired_() {
  return deviceProps_().getProperty(DEVICE_REQUIRED) === 'true';
}

function deviceRecord_(key) {
  return readDeviceRecord_(deviceProps_().getProperty(key));
}

function readDeviceRecord_(value) {
  if (!value) return null;
  try { return JSON.parse(value); } catch (err) { return null; }
}

function deviceMac_(purpose, workerId, value) {
  return hmacHex_(purpose + '|' + workerId + '|' + value, ensureAppSecret_());
}

function deviceRandom_(purpose, workerId) {
  return deviceMac_(purpose, workerId, Utilities.getUuid() + '|' + Utilities.getUuid() + '|' + Date.now());
}

function deviceRows_(workerId) {
  var values = deviceProps_().getProperties();
  return Object.keys(values).filter(function (key) {
    return key.indexOf(DEVICE_PREFIX) === 0;
  }).map(function (key) {
    var row = readDeviceRecord_(values[key]);
    if (row) row.deviceId = key.slice(DEVICE_PREFIX.length);
    return row;
  }).filter(function (row) {
    return row && (!workerId || row.workerId === workerId);
  });
}

function deviceApprovalNeeded_(message) {
  return {
    ok: false,
    code: 'DEVICE_APPROVAL_REQUIRED',
    error: message || 'This device needs approval. Ask an admin for a setup code.'
  };
}

function crewDeviceLogin_(worker, body) {
  var workerId = String(worker.WorkerID);
  var code = String(body.enrollmentCode || '').replace(/[\s-]/g, '').toUpperCase();
  if (code) {
    var key = ENROLL_PREFIX + workerId;
    var enrollment = deviceRecord_(key);
    if (!enrollment || !(Number(enrollment.expiresAt) > Date.now()) || !/^[0-9A-F]{16}$/.test(code) ||
        !sameSecret_(deviceMac_('crew enrollment', workerId, code), enrollment.codeHash)) {
      return deviceApprovalNeeded_('That setup code is incorrect, expired, or already used. Ask an admin for a new code.');
    }
    var label = String(body.deviceLabel || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 60);
    if (!label) return deviceApprovalNeeded_('Name this device, for example Shop computer or My phone.');
    if (deviceRows_(workerId).length >= MAX_CREW_DEVICES) {
      return deviceApprovalNeeded_('This account has too many approved devices. Ask an admin to remove an unused one.');
    }
    var deviceId = deviceRandom_('crew device id', workerId).slice(0, 32);
    var secret = deviceRandom_('crew device credential', workerId);
    var props = deviceProps_();
    // Consume the code before saving the credential: a partial write cannot make it reusable.
    props.deleteProperty(key);
    props.setProperty(DEVICE_PREFIX + deviceId, JSON.stringify({
      workerId: workerId,
      label: label,
      createdAt: new Date().toISOString(),
      tokenHash: deviceMac_('crew device token', workerId, deviceId + '.' + secret)
    }));
    return { ok: true, token: signToken_(worker, deviceId), worker: publicWorker_(worker), deviceToken: deviceId + '.' + secret };
  }

  var token = String(body.deviceToken || '');
  if (token) {
    if (!/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(token)) return deviceApprovalNeeded_();
    var id = token.split('.')[0];
    var device = deviceRecord_(DEVICE_PREFIX + id);
    if (!device || device.workerId !== workerId ||
        !sameSecret_(deviceMac_('crew device token', workerId, token), device.tokenHash)) {
      return deviceApprovalNeeded_('This device is no longer approved. Ask an admin for a new setup code.');
    }
    return { ok: true, token: signToken_(worker, id), worker: publicWorker_(worker) };
  }
  if (deviceRequired_()) return deviceApprovalNeeded_();
  return { ok: true, token: signToken_(worker), worker: publicWorker_(worker) };
}

function listDevices_(body) {
  var gate = requireAdmin_(body);
  if (gate.error) return { ok: false, error: gate.error };
  return { ok: true, required: deviceRequired_(), devices: deviceRows_().map(function (row) {
    return { deviceId: row.deviceId, workerId: row.workerId, label: row.label, createdAt: row.createdAt };
  }) };
}

function issueDeviceCode_(body) {
  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    var worker = findWorker_(String(body.workerId || '').trim());
    if (!worker || !Recurrence.isActiveValue(worker.Active) || Recurrence.isActiveValue(worker.Deleted) ||
        String(worker.Role).toLowerCase() !== 'worker') return { ok: false, error: 'Pick an active crew member' };
    var workerId = String(worker.WorkerID);
    var code = deviceRandom_('new crew setup code', workerId).slice(0, 16).toUpperCase();
    var expiresAt = Date.now() + ENROLL_MS;
    deviceProps_().setProperty(ENROLL_PREFIX + workerId, JSON.stringify({
      codeHash: deviceMac_('crew enrollment', workerId, code), expiresAt: expiresAt
    }));
    return { ok: true, code: code.match(/.{4}/g).join('-'), expiresAt: new Date(expiresAt).toISOString() };
  });
}

function revokeDevice_(body) {
  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    var id = String(body.deviceId || '');
    if (!/^[a-f0-9]{32}$/.test(id)) return { ok: false, error: 'Device not found' };
    deviceProps_().deleteProperty(DEVICE_PREFIX + id);
    return { ok: true };
  });
}

function setDeviceApproval_(body) {
  return withLock_(function () {
    var gate = requireAdmin_(body);
    if (gate.error) return { ok: false, error: gate.error };
    if (typeof body.required !== 'boolean') return { ok: false, error: 'Set approval to on or off' };
    if (body.required && !deviceRequired_()) {
      var approved = new Set(deviceRows_().map(function (row) { return row.workerId; }));
      var missing = readColumns_('Workers', workerAuthCols_()).rows.filter(function (row) {
        return String(row.Role).toLowerCase() === 'worker' && Recurrence.isActiveValue(row.Active) &&
          !Recurrence.isActiveValue(row.Deleted) && !approved.has(String(row.WorkerID));
      });
      if (missing.length) {
        return { ok: false, error: 'Approve at least one device first for: ' + missing.map(function (row) {
          return Recurrence.displayName(row.Name);
        }).join(', ') + '.' };
      }
    }
    deviceProps_().setProperty(DEVICE_REQUIRED, String(body.required));
    return { ok: true, required: body.required };
  });
}

// The caller already holds the script lock.
function clearWorkerDevices_(workerId) {
  var props = deviceProps_();
  props.deleteProperty(ENROLL_PREFIX + workerId);
  deviceRows_(workerId).forEach(function (row) { props.deleteProperty(DEVICE_PREFIX + row.deviceId); });
}
