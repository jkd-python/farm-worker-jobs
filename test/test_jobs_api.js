const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Recurrence = require('../apps-script/Recurrence');
const Merge = require('../apps-script/Merge');
const { HEADERS } = require('../apps-script/Setup');

function fixture() {
  const now = Recurrence.atChicago(2026, 12, 1, 12).getTime();
  let clock = now;
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  const tabs = {
    Workers: [
      { WorkerID: 'admin', Name: 'Admin', Role: 'admin', Active: 'TRUE' },
      { WorkerID: 'a', Name: 'Worker A', Role: 'worker', Active: 'TRUE' },
      { WorkerID: 'b', Name: 'Worker B', Role: 'worker', Active: 'TRUE' },
      { WorkerID: 'c', Name: 'Worker C', Role: 'worker', Active: 'TRUE' }
    ],
    Jobs: [
      { JobID: 'shared', Title: 'Shared job', Frequency: 'weekly', Assignees: 'a, b', Active: 'TRUE' },
      { JobID: 'solo', Title: 'Solo job', Frequency: 'weekly', Assignees: 'a', Active: 'TRUE' }
    ],
    Completions: [],
    Fields: [],
    Equipment: [],
    JobBlocks: []
  };
  const context = vm.createContext({
    Date: FixedDate, Recurrence, HEADERS, Merge,
    Utilities: { getUuid: () => 'test-uuid-123456789' },
    readSheet_: tab => ({ rows: tabs[tab].map(row => ({ ...row })) }),
    readColumns_: (tab, columns) => ({
      rows: tabs[tab].map((row, index) => ({
        _sheetRow: index + 2, ...Object.fromEntries(columns.map(column => [column, row[column] ?? '']))
      }))
    }),
    writeColumns_: (tab, rows, columns) => rows.forEach(row => {
      const target = row._sheetRow ? tabs[tab][row._sheetRow - 2] : {};
      for (const column of columns) if (Object.hasOwn(row, column)) target[column] = row[column];
      if (!row._sheetRow) tabs[tab].push(target);
    }),
    sheet_: tab => ({ deleteRow: index => tabs[tab].splice(index - 2, 1),
      getParent: () => ({ getSheetByName: name => tabs[name] ? {} : null,
        insertSheet: name => {
          assert.equal(name, 'JobBlocks');
          tabs[name] = [];
          return { getRange: () => ({ setValues(values) { assert.equal(values[0][0], 'ReportID'); } }), setFrozenRows() {} };
        }
      })
    }),
    PropertiesService: { getScriptProperties: () => ({
      getProperty: () => null, getProperties: () => ({}), deleteProperty() {}
    }) },
    SpreadsheetApp: { flush() {}, getActiveSpreadsheet: () => ({getSheetByName: name => tabs[name] ? {} : null}) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Code.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Devices.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../apps-script/Overview.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Blocks.js'), 'utf8'), context);
  context.ensureAppSecret_ = () => 'test-signing-key';
  context.hmacHex_ = (value, key) => require('node:crypto').createHmac('sha256', key).update(value).digest('hex');
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../apps-script/Alerts.js"), "utf8"), context);
  // Tokens stand in for authenticated worker IDs. Production auth is outside this fixture.
  context.requireWorker_ = body => tabs.Workers.find(worker => worker.WorkerID === body.token);
  return {
    context,
    tabs,
    call: (action, token, body = {}) => context.handle_({ action, token, ...body }),
    nextWeek: () => { clock += 7 * 24 * 60 * 60 * 1000; }
  };
}

test('app lists hide archived equipment and fields while existing jobs retain their labels', () => {
  const { tabs, context } = fixture();
  context.readSettings_ = () => ({});
  const archivedValues = [true, 'TRUE', 'true', 'Y', '  tRuE  ', ' y '];
  const visibleValues = ['', false, 'FALSE', 'NO', 0, '0', 'MissingInDeere'];
  for (const [tab, key] of [['Equipment', 'DeereEquipmentId'], ['Fields', 'DeereFieldId']]) {
    archivedValues.forEach((Archived, index) => tabs[tab].push({
      [key]: `archived-${index}`, DisplayName: `${tab} archived ${index}`, Archived
    }));
    visibleValues.forEach((Archived, index) => tabs[tab].push({
      [key]: `visible-${index}`, DisplayName: `${tab} visible ${index}`, Archived
    }));
  }
  tabs.Jobs[0].EquipmentTag = 'archived-0';
  tabs.Jobs[0].FieldTag = 'archived-1';
  const before = JSON.stringify(tabs);

  const lists = context.lists_({ token: 'admin' });
  assert.equal(lists.ok, true);
  for (const items of [lists.equipment, lists.fields]) {
    assert.deepEqual(Array.from(items, item => item.key), visibleValues.map((_, index) => `visible-${index}`));
    assert.equal(items[0].row, archivedValues.length + 2);
  }
  const job = context.allJobViews_().find(item => item.jobId === 'shared');
  assert.equal(job.equipmentLabel, 'Equipment archived 0');
  assert.equal(job.fieldLabel, 'Fields archived 1');
  assert.equal(JSON.stringify(tabs), before);
});

test('shared check-off counts once for everyone and stale copies cannot complete the next period', () => {
  const { tabs, call, nextWeek } = fixture();
  const shared = worker => call('myJobs', worker).week.find(job => job.jobId === 'shared');
  assert.ok(shared('a'));
  assert.ok(shared('b'));
  assert.equal(shared('c'), undefined);
  const checkOff = { jobId: 'shared', scheduleKey: 'weekly:' };
  assert.equal(call('complete', 'c', { ...checkOff, completionId: 'check-cccc' }).ok, false);
  assert.equal(call('complete', 'a', { ...checkOff, completionId: 'check-aaaa' }).ok, true);
  assert.equal(shared('a'), undefined);
  assert.equal(shared('b'), undefined);
  nextWeek();
  assert.ok(shared('b'));
  assert.equal(call('complete', 'b', { ...checkOff, completionId: 'check-bbbb' }).duplicate, true);
  assert.ok(shared('b'));
  assert.equal(tabs.Completions.length, 1);
  assert.equal(tabs.Completions[0].WorkerName, 'Worker A');
  assert.equal(tabs.Completions[0].JobTitle, 'Shared job');
});

test('permanent deletes preserve legacy history and keep surviving assignees', () => {
  const { tabs, call } = fixture();
  tabs.Completions.push({ CompletionID: 'legacy-check', JobID: 'shared', WorkerID: 'a', CompletedAt: '2020-01-01T12:00:00Z' });

  assert.equal(call('deleteWorker', 'admin', { workerId: 'a' }).ok, false);
  assert.equal(call('deleteJob', 'admin', { jobId: 'shared' }).ok, false);
  assert.equal(call('deleteWorker', 'admin', { workerId: 'admin', confirmed: true }).ok, false);
  assert.equal(call('deleteWorker', 'b', { workerId: 'a', confirmed: true }).ok, false);
  assert.equal(tabs.Workers.length, 4);
  assert.equal(tabs.Jobs.length, 2);

  assert.equal(call('deleteWorker', 'admin', { workerId: 'a', assignee: 'c', confirmed: true }).ok, true);
  assert.equal(tabs.Workers.some(row => row.WorkerID === 'a'), false);
  assert.equal(tabs.Jobs[0].Assignees, 'b');
  assert.equal(tabs.Jobs[1].Assignees, 'c');
  assert.equal(call('deleteJob', 'admin', { jobId: 'shared', confirmed: true }).ok, true);
  assert.equal(tabs.Jobs.some(row => row.JobID === 'shared'), false);

  const history = call('completions', 'admin').completions[0];
  assert.equal(history.workerName, 'Worker A');
  assert.equal(history.jobTitle, 'Shared job');
  assert.equal(tabs.Completions[0].WorkerName, 'Worker A');
  assert.equal(tabs.Completions[0].JobTitle, 'Shared job');
});


test('equipment sync preserves model through normalization and sheet writes', () => {
  const { tabs, context } = fixture();
  tabs.Equipment.push({
    DeereEquipmentId: 'machine-test', Name: '', Category: 'Combine',
    Type: 'Combine', DisplayName: 'Combine'
  });
  const identifier = 'SYNTHETIC123456789';
  context.mergeTab_('Equipment', Merge.EQUIPMENT_KEY, Merge.EQUIPMENT_COLUMNS, [{
    deereId: 'machine-test', name: identifier, serial: identifier,
    category: 'Combine', type: 'Combine', model: 'S780', make: 'John Deere'
  }], '2026-12-01T18:00:00.000Z');
  assert.equal(tabs.Equipment.length, 1);
  assert.equal(tabs.Equipment[0].DisplayName, 'S780 Combine');
  assert.equal(tabs.Equipment[0].Model, 'S780');
});

test('incoming equipment model and make use bounded strings and stay off fields', () => {
  const { context } = fixture();
  const raw = { deereId: 'machine-test', model: 'M'.repeat(81), make: 'B'.repeat(81) };
  const equipment = context.normalizeIncoming_(raw, true);
  assert.equal(equipment.model, 'M'.repeat(80));
  assert.equal(equipment.make, 'B'.repeat(80));
  const blank = context.normalizeIncoming_({ deereId: 'machine-test', model: null }, true);
  assert.equal(blank.model, '');
  assert.equal(blank.make, '');
  const field = context.normalizeIncoming_(raw, false);
  assert.equal(Object.hasOwn(field, 'model'), false);
  assert.equal(Object.hasOwn(field, 'make'), false);
});

test('hours validation, shared completion, manual fallback and admin correction', () => {
  const { tabs, call } = fixture();
  tabs.Equipment.push({ DeereEquipmentId: 'm', DisplayName: 'Tractor', EngineHours: '100' });
  const input = { title: 'Service', frequency: 'hours', assignees: 'a,b' };
  assert.equal(call('saveJob', 'admin', { ...input, intervalHours: 100 }).ok, false);
  assert.equal(call('saveJob', 'admin', { ...input, equipmentTag: 'm', intervalHours: 0 }).ok, false);
  const { jobId } = call('saveJob', 'admin', { ...input, equipmentTag: 'm', intervalHours: 100 });
  assert.ok(jobId);
  const job = tabs.Jobs.find(row => row.JobID === jobId);
  const view = worker => call('myJobs', worker).jobs.find(item => item.jobId === jobId);
  assert.equal(view('a').engineHours, 100);
  assert.equal(view('b').intervalHours, 100);
  assert.equal(view('c'), undefined);
  assert.equal(view('admin').equipmentLabel, 'Tractor');
  const check = { jobId, scheduleKey: 'hours:', completionId: 'hours-first' };
  assert.equal(call('complete', 'a', { ...check, hoursAtCompletion: 999 }).ok, true);
  assert.equal(tabs.Completions[0].HoursAtCompletion, 100);
  assert.equal(tabs.Completions[0].WorkerName, 'Worker A');
  assert.equal(view('b').lastDoneHours, 100);
  assert.equal(call('complete', 'b', { ...check, completionId: 'hours-retry' }).ok, false);
  assert.equal(call('editCompletionHours', 'a', { completionId: check.completionId, hoursAtCompletion: 90 }).ok, false);
  assert.equal(call('editCompletionHours', 'admin', { completionId: check.completionId, hoursAtCompletion: 90 }).ok, true);
  assert.equal(job.LastDoneHours, 90);
  tabs.Equipment[0].EngineHours = '';
  assert.equal(view('a').engineHours, null);
  const manual = { jobId, scheduleKey: 'hours:90', completionId: 'hours-manual', hoursAtCompletion: 200 };
  assert.equal(call('complete', 'a', manual).ok, false);
  assert.equal(call('complete', 'admin', manual).ok, true);
  assert.equal(job.LastDoneHours, 200);
  assert.equal(tabs.Completions[1].HoursAtCompletion, 200);
});

test('completion overview is admin only and filters recorded dates at Chicago midnight', () => {
  const { call, tabs } = fixture();
  tabs.Fields.push({DeereFieldId:'field-private',DisplayName:'South 80'});
  tabs.Equipment.push({DeereEquipmentId:'equipment-private',DisplayName:'Shop tractor'});
  Object.assign(tabs.Jobs[0],{FieldTag:'field-private',EquipmentTag:'equipment-private'});
  tabs.Completions.push(
    {JobID:'shared',WorkerID:'b',CompletionID:'omit-id',PhotoLink:'https://unused.example',CompletedAt:'2026-11-30T05:59:00Z',JobTitle:'Early not in range',JobFrequency:'weekly'},
    {JobID:'shared',WorkerID:'b',CompletedAt:'2026-11-30T06:00:00Z',JobTitle:'First',JobFrequency:'weekly',Note:'Note'},
    {JobID:'shared',WorkerID:'a',CompletedAt:'2026-12-07T05:59:59Z',JobTitle:'Last',JobFrequency:'weekly',OverviewSnapshot:'v1',FieldDisplayAtCompletion:'',EquipmentDisplayAtCompletion:'Old display'},
    {JobID:'shared',WorkerID:'a',CompletedAt:'2026-12-07T06:00:00Z',JobTitle:'Late not in range',JobFrequency:'weekly'}
  );
  const bounds={from:'2026-11-30',to:'2026-12-06'};
  assert.equal(call('completionOverview','b',bounds).ok,false);
  assert.equal(call('completionOverview','admin',{from:'2026-11-31',to:'2026-12-06'}).ok,false);
  assert.equal(call('completionOverview','admin',{from:bounds.to,to:bounds.from}).ok,false);
  const out=call('completionOverview','admin',bounds);
  assert.equal(out.ok,true);
  assert.equal(out.completions.length,2);
  assert.equal(out.completions[0].job,'Last');
  assert.equal(out.completions[0].field,'');
  assert.equal(out.completions[0].equipment,'Old display');
  assert.equal(out.completions[1].worker,'Worker B');
  assert.equal(out.completions[1].field,'South 80');
  assert.equal(out.completions[1].equipment,'Shop tractor');
  assert.match(out.completions[1].completedAt,/2026-11-30T00:00:00-06:00/);
  for (const value of ['field-private','equipment-private','omit-id','unused.example','completionId','jobId','workerId','photoLink']) {
    assert.equal(JSON.stringify(out).includes(value),false,value);
  }
});

test('new check-offs snapshot display names and do not change when the job is edited', () => {
  const { call, tabs } = fixture();
  tabs.Fields.push({DeereFieldId:'fa',DisplayName:'Old field'});
  tabs.Equipment.push({DeereEquipmentId:'eq',DisplayName:'Old equipment'});
  Object.assign(tabs.Jobs[0],{FieldTag:'fa',EquipmentTag:'eq'});
  assert.equal(call('complete','a',{jobId:'shared',completionId:'report_test_001'}).ok,true);
  assert.equal(tabs.Completions[0].OverviewSnapshot,'v1');
  tabs.Fields[0].DisplayName='Changed field';
  tabs.Equipment[0].DisplayName='Changed equipment';
  const item=call('completionOverview','admin',{from:'2026-12-01',to:'2026-12-01'}).completions[0];
  assert.equal(item.field,'Old field');
  assert.equal(item.equipment,'Old equipment');
});

function blockInput(view, id, options) {
  return { jobId: view.jobId, jobTitle: view.title, occurrence: view.blockKey, proof: view.blockProof,
    reportId: id, reason: 'weather', note: 'Too wet at the gate.', ...options };
}

test('blocked is shared by assignees, keeps due dates, first reason wins and normal completion still succeeds', () => {
  const { call, tabs } = fixture();
  const before = call('myJobs','a').jobs.find(j=>j.jobId==='shared');
  const b = call('myJobs','b').jobs.find(j=>j.jobId==='shared');
  const first = blockInput(before,'report_0001');
  assert.equal(call('saveBlock','b',first).ok,false,'proof is bound to assignee');
  assert.equal(call('saveBlock','a',blockInput(before,'report_other',{reason:'other',note:' '})).ok,false);
  assert.equal(call('saveBlock','a',first).outcome,'blocked');
  assert.equal(call('saveBlock','a',first).outcome,'blocked','retry is idempotent');
  assert.equal(tabs.JobBlocks.length,1);
  const afterB = call('myJobs','b').jobs.find(j=>j.jobId==='shared');
  assert.equal(afterB.blocked.reason,'Too wet / weather');
  assert.equal(afterB.nextDueDate,b.nextDueDate);
  assert.equal(afterB.blocked.canClear,false);
  assert.equal(call('clearBlock','b',{jobId:'shared',blockId:first.reportId}).ok,false);
  assert.equal(call('saveBlock','b',blockInput(b,'report_0002',{reason:'part'})).outcome,'already-blocked');
  assert.equal(tabs.JobBlocks.length,2);
  assert.equal(call('listJobs','b').ok,false);
  assert.equal(call('listJobs','admin').blockHistory.length,2);
  assert.equal(call('complete','b',{jobId:'shared',completionId:'complete_0001'}).ok,true);
  assert.equal(call('myJobs','a').jobs.find(j=>j.jobId==='shared').blocked,undefined);
  assert.equal(call('saveBlock','a',blockInput(before,'report_late')).outcome,'done');
  assert.equal(tabs.Completions.length,1);
});

test('the reporter or admin can clear; reports from a prior week cannot block the new occurrence', () => {
  const {call,nextWeek,tabs}=fixture();
  const job=call('myJobs','a').jobs.find(j=>j.jobId==='solo');
  const i=blockInput(job,'report_roll');
  call('saveBlock','a',i);
  assert.equal(call('clearBlock','a',{jobId:'solo',blockId:i.reportId}).ok,true);
  assert.equal(call('myJobs','a').jobs.find(j=>j.jobId==='solo').blocked,undefined);
  call('saveBlock','a',blockInput(job,'report_roll_2'));
  nextWeek();
  assert.equal(call('myJobs','a').jobs.find(j=>j.jobId==='solo').blocked,undefined);
  assert.equal(call('saveBlock','a',blockInput(job,'report_stale')).outcome,'stale');
  tabs.Jobs.splice(tabs.Jobs.findIndex(row=>row.JobID==='solo'),1);
  assert.equal(call('saveBlock','a',blockInput(job,'report_deleted')).outcome,'removed');
  assert.ok(call('listJobs','admin').blockHistory.some(row=>row.title==='Solo job' && row.outcome.includes('gone')));
});

test('engine-hour block survives calendar rollover, admin can clear, and reassignment keeps the block', () => {
  const { call,tabs,nextWeek } = fixture();
  tabs.Jobs.push({JobID:'engine',Title:'Hours job',Frequency:'hours',Assignees:'a',Active:'TRUE',LastDoneHours:25});
  const before=call('myJobs','a').jobs.find(j=>j.jobId==='engine');
  assert.equal(call('saveBlock','a',blockInput(before,'report_engine')).outcome,'blocked');
  nextWeek();
  tabs.Jobs.find(j=>j.JobID==='engine').Assignees='b';
  tabs.Jobs.find(j=>j.JobID==='engine').LastDoneHours=26;
  const b=call('myJobs','b').jobs.find(j=>j.jobId==='engine');
  assert.equal(b.blocked.reason,'Too wet / weather');
  assert.equal(call('clearBlock','admin',{jobId:'engine',blockId:b.blocked.id}).ok,true);
  assert.equal(call('myJobs','b').jobs.find(j=>j.jobId==='engine').blocked,undefined);
  assert.equal(call('saveBlock','a',blockInput(before,'report_reassigned')).outcome,'reassigned');
});

test('a deployed web app can open the blocker log through the Jobs store without an active spreadsheet', () => {
  const { context, tabs } = fixture();
  context.SpreadsheetApp.getActiveSpreadsheet = () => { throw Error('No active spreadsheet in this deployment'); };
  delete tabs.JobBlocks;
  assert.equal(context.blockRows_().length, 0);
  context.ensureBlockTab_();
  assert.ok(tabs.JobBlocks);
  assert.equal(context.blockRows_().length, 0);
});
