const test = require('node:test');
const assert = require('node:assert/strict');
const Setup = require('../apps-script/Setup.js');
const Merge = require('../apps-script/Merge.js');

// Spec section 9, including the sentence period after the last item.
const SPEC_LIST = "Alver's Half; Alver's Qrtr.; Berg's Qrtr.; Berg's South; Berndt Half; Bratholt Half; Bratholt Qrtr.; Bucannans; Hansen Qrtr.; Holes; Home Farm - 80; Home Farm - NE Qrtr.; Home Farm - S. Half; Home Farm - W. Creek; Judisch Half; Judisch Qrtr.; Leidal - Amels; Leidal - Wedbergs; Leidal Half; Leidal Home Qrtr.; Leidal Qrtr.-Martins; Martin Half; Merrigans; Nelson's; Plot; Town Qrtr; Widley East Qrtr; Widley Home Qrtr; Widley North Qrtr.; Widley South Qrtr.; and ---.";

function namesFromSpec(sentence) {
  const parts = sentence.split(';').map(function (part) { return part.trim(); }).filter(Boolean);
  parts[parts.length - 1] = parts[parts.length - 1].replace(/^and\s+/, '').replace(/\.$/, '');
  return parts;
}

test('setup seeds the 31 Ops Center names and no others', () => {
  const expected = namesFromSpec(SPEC_LIST);
  assert.equal(expected.length, 31);
  assert.deepEqual(Setup.FIELD_NAMES, expected);
  assert.equal(Setup.FIELD_NAMES[24], 'Plot');
  assert.equal(Setup.FIELD_NAMES[30], '---');
  assert.equal(Setup.FIELD_NAMES.indexOf("Widley North Qrtr."), 28);
  assert.equal(Setup.FIELD_NAMES.indexOf('Widley East Qrtr'), 26);
});

test('tab headers match spec section 4 and hand-added columns sit outside the sync set', () => {
  assert.deepEqual(Setup.HEADERS.Workers, ['WorkerID', 'Name', 'PinHash', 'Role', 'Active', 'FailedCount', 'LockedUntil', 'Deleted']);
  assert.deepEqual(Setup.HEADERS.Fields, ['DeereFieldId', 'Name', 'Archived', 'LastSyncedAt', 'Notes', 'DisplayName']);
  assert.deepEqual(Setup.HEADERS.Equipment, ['DeereEquipmentId', 'PrincipalId', 'Name', 'Category', 'Type', 'Archived', 'LastSyncedAt', 'Notes', 'DisplayName', 'DisplayNameEdited', 'Model', 'EngineHours', 'EngineHoursAt']);
  assert.deepEqual(Setup.HEADERS.Jobs, ['JobID', 'Title', 'Frequency', 'FieldTag', 'EquipmentTag', 'Assignees', 'Active', 'NextDueDate', 'Notes', 'DueDate', 'IntervalHours', 'LastDoneHours']);
  assert.deepEqual(Setup.HEADERS.Completions.slice(0,12), ['CompletionID', 'JobID', 'WorkerID', 'CompletedAt', 'Note', 'PhotoLink', 'WorkerName', 'ScheduledBefore', 'ScheduledAfter', 'JobFrequency', 'JobTitle', 'HoursAtCompletion']);
  assert.deepEqual(Setup.HEADERS.Completions.slice(12), ['FieldDisplayAtCompletion', 'EquipmentDisplayAtCompletion', 'OverviewSnapshot']);
  assert.deepEqual(Setup.HEADERS.Settings, ['SyncRequested', 'LastDeereSyncAt', 'LastDeereSyncStatus', 'LastDeereSyncCounts']);
  assert.deepEqual(Setup.TAB_ORDER, ['Workers', 'Fields', 'Equipment', 'Jobs', 'Completions', 'Settings']);

  Merge.FIELD_COLUMNS.forEach(function (column) {
    assert.ok(Setup.HEADERS.Fields.indexOf(column) !== -1);
  });
  Merge.EQUIPMENT_COLUMNS.forEach(function (column) {
    assert.ok(Setup.HEADERS.Equipment.indexOf(column) !== -1);
  });
  assert.ok(Merge.FIELD_COLUMNS.indexOf('Notes') === -1);
  assert.ok(Merge.EQUIPMENT_COLUMNS.indexOf('DisplayName') === -1);
});
