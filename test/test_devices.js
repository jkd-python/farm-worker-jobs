const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createContext, runInContext } = require('node:vm');
const { createHmac, createHash, randomUUID } = require('node:crypto');
const Recurrence = require('../apps-script/Recurrence');
const Pins = require('../apps-script/Pins');
const PinLock = require('../apps-script/PinLock');

function farm() {
  let clock = Date.parse('2026-12-04T15:00:00Z');
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  const props = new Map();
  const digest = value => createHash('sha256').update(value).digest('hex');
  const workers = [
    { WorkerID: 'jon', Name: 'Jon Dickson', Role: 'admin', Active: true, PinHash: Pins.hash('012345', '0123456789abcdef', digest) },
    { WorkerID: 'a', Name: 'Test Worker', Role: 'worker', Active: true },
    { WorkerID: 'b', Name: 'Other Worker', Role: 'worker', Active: true }
  ];
  let locked = false;
  const context = createContext({
    Date: FixedDate, Recurrence, Pins, PinLock,
    Utilities: {
      getUuid: randomUUID, DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeHmacSha256Signature: (value, key) => createHmac('sha256', key).update(value).digest(),
      computeDigest: (method, value) => createHash(method).update(value).digest(),
      base64EncodeWebSafe: value => Buffer.from(value).toString('base64url'),
      base64DecodeWebSafe: value => Buffer.from(value, 'base64url'),
      newBlob: value => ({ getDataAsString: () => value.toString() })
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => props.get(key) ?? null,
      setProperty: (key,value) => { assert(locked); props.set(key,value); },
      deleteProperty: key => { assert(locked); props.delete(key); },
      getProperties: () => Object.fromEntries(props)
    }) },
    SpreadsheetApp: { flush() {} },
    LockService: { getScriptLock: () => ({
      waitLock() { assert(!locked); locked = true; },
      releaseLock() { assert(locked); locked = false; }
    }) },
    ensureAppSecret_: () => 'test-secret',
    readSheet_: tab => ({ rows: tab === 'Workers' ? workers : [] }),
    readColumns_: tab => ({ rows: tab === 'Workers' ? workers : [] }),
    writeColumns_: () => {}
  });
  for (const file of ['Code.js', 'Devices.js']) {
    runInContext(readFileSync(join(__dirname, '../apps-script/', file), 'utf8'), context);
  }
  const call = (action, body = {}) => context.handle_({ action, ...body });
  const login = (workerId, options = {}) => call('login', { workerId, ...options });
  const admin = login('jon', { pin: '012345' }).token;
  assert.ok(admin);
  const asAdmin = (action, options = {}) => call(action, { ...options, token: admin });
  const issue = workerId => asAdmin('issueDeviceCode', { workerId });
  const enroll = (workerId, deviceLabel) => login(workerId, { enrollmentCode: issue(workerId).code, deviceLabel });
  return { workers, props, context, call, login, admin, asAdmin, issue, enroll, advance: ms => { clock += ms; } };
}

test('approval defaults off and cannot be enforced until every active crew member can sign in', () => {
  const f = farm();
  const legacy = f.login('a').token;
  assert.ok(legacy);
  assert.equal(f.asAdmin('listDevices').required, false);
  assert.match(f.asAdmin('setDeviceApproval', { required: true }).error, /Test W.*Other W/);
  assert.equal(f.enroll('a','Phone').ok, true);
  assert.match(f.asAdmin('setDeviceApproval', { required: true }).error, /Other W/);
  f.workers[2].Active = false;
  assert.equal(f.asAdmin('setDeviceApproval', { required: true }).ok, true);
  assert.equal(f.login('a').code, 'DEVICE_APPROVAL_REQUIRED');
  assert.equal(f.call('myJobs', { token: legacy }).error, 'Sign in again');
  assert.equal(f.login('jon', { pin: '012345' }).ok, true);
  assert.equal(f.asAdmin('setDeviceApproval', { required: false }).ok, true);
  assert.equal(f.login('a').ok, true);
});

test('codes are private, case insensitive, replaceable, expiring, worker-specific and one use', () => {
  const f = farm();
  const first = f.issue('a');
  assert.match(first.code, /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/);
  assert(!JSON.stringify([...f.props]).includes(first.code.replaceAll('-', '')));
  assert.equal(f.login('b', { enrollmentCode: first.code, deviceLabel: 'Other phone' }).ok, false);
  const second = f.issue('a');
  assert.equal(f.login('a', { enrollmentCode: first.code, deviceLabel: 'Phone' }).ok, false);
  f.advance(30 * 60 * 1000);
  assert.equal(f.login('a', { enrollmentCode: second.code, deviceLabel: 'Phone' }).ok, false);
  const third = f.issue('a');
  assert.equal(f.login('a', { enrollmentCode: third.code, deviceLabel: '' }).ok, false);
  const result = f.login('a', { enrollmentCode: third.code.replaceAll('-', ' ').toLowerCase(), deviceLabel: 'Phone' });
  assert.equal(result.ok, true);
  assert(!JSON.stringify([...f.props]).includes(result.deviceToken));
  assert.equal(f.login('a', { enrollmentCode: third.code, deviceLabel: 'Computer' }).ok, false);
  assert.equal(f.issue('jon').ok, false);
});

test('revocation invalidates issued sessions and credentials without affecting another device', () => {
  const f = farm();
  const phone = f.enroll('a','Phone');
  const shop = f.enroll('a','Shop computer');
  const saved = f.login('a', { deviceToken: phone.deviceToken });
  assert.equal(saved.ok, true);
  assert.equal(saved.deviceToken, undefined);
  assert.equal(f.login('b', { deviceToken: phone.deviceToken }).ok, false);
  const rows = f.asAdmin('listDevices').devices;
  const phoneRow = rows.find(x => x.label === 'Phone');
  assert.deepEqual(Object.keys(phoneRow).sort(), ['createdAt', 'deviceId', 'label', 'workerId']);
  assert.equal(f.call('revokeDevice', { token: saved.token, deviceId: phoneRow.deviceId }).error, 'Admin only');
  assert.equal(f.call('listDevices', { token:saved.token }).ok, false);
  assert.equal(f.call('issueDeviceCode', { token:saved.token, workerId:'a' }).ok, false);
  assert.equal(f.call('setDeviceApproval', { token:saved.token, required:true }).ok, false);
  const forged = Buffer.from(saved.token, 'base64url').toString().replace(phoneRow.deviceId, shop.deviceToken.split('.')[0]);
  assert.equal(f.context.verifyToken_(Buffer.from(forged).toString('base64url')), null);
  assert.equal(f.asAdmin('revokeDevice', { deviceId: phoneRow.deviceId }).ok, true);
  assert.equal(f.call('myJobs', { token: saved.token }).error, 'Sign in again');
  assert.equal(f.call('complete', { token: saved.token, jobId:'example', completionId:'queued-offline' }).error, 'Sign in again');
  assert.equal(f.login('a', { deviceToken: phone.deviceToken }).code, 'DEVICE_APPROVAL_REQUIRED');
  assert.equal(f.login('a', { deviceToken: shop.deviceToken }).ok, true);
});
