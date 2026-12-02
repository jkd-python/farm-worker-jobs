const test = require('node:test');
const assert = require('node:assert/strict');
const Merge = require('../apps-script/Merge.js');

const fieldOptions = {
  key: Merge.FIELD_KEY,
  columns: Merge.FIELD_COLUMNS,
  now: '2026-12-01T18:00:00.000Z'
};

function fieldRow(extra) {
  return Object.assign({
    DeereFieldId: '',
    Name: '',
    Archived: '',
    LastSyncedAt: '',
    Notes: '',
    DisplayName: ''
  }, extra);
}

test('a sync write plan names only Deere columns', () => {
  const merged = Merge.mergeDeereRows([
    {
      _sheetRow: 2,
      DeereFieldId: 'field-1',
      Name: 'Plot',
      Archived: 'FALSE',
      LastSyncedAt: '',
      Notes: '=HYPERLINK("https://example.test")',
      DisplayName: 'the plot',
      '': 'blank header'
    }
  ], [
    { deereId: 'field-1', name: 'Plot', archived: false }
  ], fieldOptions);
  const plan = Merge.writePlan(merged.rows, Merge.FIELD_KEY, Merge.FIELD_COLUMNS);
  const columns = plan.map(function (cell) { return cell.column; });
  assert.deepEqual(columns, ['DeereFieldId', 'Name', 'Archived', 'LastSyncedAt']);
  assert.equal(plan.some(function (cell) { return cell.column === 'Notes' || cell.column === 'DisplayName' || cell.column === ''; }), false);
  assert.equal(plan[0].sheetRow, 2);
});

test('owned-column writes batch contiguous rows and split gaps', () => {
  const ranges = Merge.columnRanges([
    { sheetRow: 2, column: 'Name', value: 'A' },
    { sheetRow: 4, column: 'Name', value: 'C' },
    { sheetRow: 3, column: 'Name', value: 'B' },
    { sheetRow: 2, column: 'Archived', value: 'FALSE' }
  ]);
  const name = ranges.filter(function (range) { return range.column === 'Name'; });
  assert.equal(name.length, 1);
  assert.equal(name[0].startRow, 2);
  assert.deepEqual(name[0].values, ['A', 'B', 'C']);
  const archived = ranges.filter(function (range) { return range.column === 'Archived'; });
  assert.deepEqual(archived[0].values, ['FALSE']);
  const gapped = Merge.columnRanges([
    { sheetRow: 2, column: 'Name', value: 'A' },
    { sheetRow: 5, column: 'Name', value: 'E' }
  ]);
  assert.equal(gapped.length, 2);
});

test('sync columns are the Deere columns only', () => {
  assert.deepEqual(Merge.FIELD_COLUMNS, ['Name', 'Archived', 'LastSyncedAt']);
  assert.deepEqual(Merge.EQUIPMENT_COLUMNS, ['PrincipalId', 'Name', 'Category', 'Type', 'Archived', 'LastSyncedAt', 'Model', 'EngineHours', 'EngineHoursAt']);
  assert.equal(Merge.FIELD_COLUMNS.indexOf('Notes'), -1);
  assert.equal(Merge.FIELD_COLUMNS.indexOf('DisplayName'), -1);
  assert.equal(Merge.EQUIPMENT_COLUMNS.indexOf('Notes'), -1);
});

test('the first sync writes the Deere id onto a placeholder with the same name and keeps hand-added columns', () => {
  const existing = [
    fieldRow({
      Name: "Home Farm - NE Qrtr.",
      Notes: 'wet spot',
      DisplayName: 'NE',
      Soil: 'loam'
    })
  ];
  const incoming = [{
    deereId: '090dbefc-7d8f-4cef-b23a-ea073bf6dadc',
    name: "Home Farm - NE Qrtr.",
    archived: false,
    notes: 'from-deere-should-not-land',
    Notes: 'hack',
    DisplayName: 'nope'
  }];
  const result = Merge.mergeDeereRows(existing, incoming, fieldOptions);
  assert.equal(result.rows.length, 1);
  assert.equal(result.inserted, 0);
  assert.equal(result.updated, 1);
  assert.equal(result.rows[0].DeereFieldId, '090dbefc-7d8f-4cef-b23a-ea073bf6dadc');
  assert.equal(result.rows[0].Notes, 'wet spot');
  assert.equal(result.rows[0].DisplayName, 'NE');
  assert.equal(result.rows[0].Soil, 'loam');
  assert.equal(result.rows[0].Archived, 'FALSE');
  assert.equal(result.rows[0].LastSyncedAt, fieldOptions.now);
});

test('running the sync again does not duplicate rows and hand-added Notes still survive', () => {
  const first = Merge.mergeDeereRows([
    fieldRow({ Name: 'Plot', Notes: 'keep me', DisplayName: 'the plot' }),
    fieldRow({ Name: '---', Notes: 'odd name' })
  ], [
    { deereId: 'field-plot', name: 'Plot', archived: false },
    { deereId: 'field-dash', name: '---', archived: false }
  ], fieldOptions);

  const second = Merge.mergeDeereRows(first.rows, [
    { deereId: 'field-plot', name: 'Plot renamed in Ops Center', archived: true, Notes: 'overwrite' },
    { deereId: 'field-dash', name: '---', archived: false }
  ], Object.assign({}, fieldOptions, { now: '2026-12-02T18:00:00.000Z' }));

  assert.equal(second.rows.length, 2);
  assert.equal(second.inserted, 0);
  assert.equal(second.missing, 0);
  assert.equal(second.rows[0].DeereFieldId, 'field-plot');
  assert.equal(second.rows[0].Name, 'Plot renamed in Ops Center');
  assert.equal(second.rows[0].Notes, 'keep me');
  assert.equal(second.rows[0].DisplayName, 'the plot');
  assert.equal(second.rows[0].Archived, 'TRUE');
  assert.equal(second.rows[0].LastSyncedAt, '2026-12-02T18:00:00.000Z');
  assert.equal(second.rows[1].Notes, 'odd name');
});

test('a field that vanishes is marked MissingInDeere and is not deleted', () => {
  const existing = [
    fieldRow({
      DeereFieldId: 'still-here',
      Name: 'Plot',
      Notes: 'a'
    }),
    fieldRow({
      DeereFieldId: 'gone',
      Name: 'Old lease',
      Notes: 'do not lose',
      DisplayName: 'Old'
    })
  ];
  const result = Merge.mergeDeereRows(existing, [
    { deereId: 'still-here', name: 'Plot', archived: false }
  ], fieldOptions);
  assert.equal(result.rows.length, 2);
  assert.equal(result.missing, 1);
  assert.equal(result.rows[1].DeereFieldId, 'gone');
  assert.equal(result.rows[1].Name, 'Old lease');
  assert.equal(result.rows[1].Archived, 'MissingInDeere');
  assert.equal(result.rows[1].Notes, 'do not lose');
  assert.equal(result.rows[1].DisplayName, 'Old');
});

test('a placeholder that Deere did not return stays put and is not marked missing', () => {
  const result = Merge.mergeDeereRows([
    fieldRow({ Name: 'Plot', Notes: 'x' })
  ], [
    { deereId: 'other', name: 'Somewhere else', archived: false }
  ], fieldOptions);
  assert.equal(result.rows.length, 2);
  assert.equal(result.missing, 0);
  assert.equal(result.rows[0].DeereFieldId, '');
  assert.equal(result.rows[0].Name, 'Plot');
  assert.equal(result.rows[0].Notes, 'x');
  assert.notEqual(result.rows[0].Archived, 'MissingInDeere');
  assert.equal(result.rows[1].DeereFieldId, 'other');
  assert.equal(result.inserted, 1);
});

test('duplicate ids in one payload collapse to one row, last value wins', () => {
  const result = Merge.mergeDeereRows([], [
    { deereId: 'a', name: 'One', archived: false },
    { deereId: 'a', name: 'Two', archived: true }
  ], fieldOptions);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].Name, 'Two');
  assert.equal(result.rows[0].Archived, 'TRUE');
});

test('a row marked missing is restored in place when Deere sends it again', () => {
  const existing = [
    fieldRow({
      DeereFieldId: 'a',
      Name: 'Plot',
      Archived: 'MissingInDeere',
      Notes: 'still here'
    })
  ];
  const result = Merge.mergeDeereRows(existing, [
    { deereId: 'a', name: 'Plot', archived: false }
  ], fieldOptions);
  assert.equal(result.rows.length, 1);
  assert.equal(result.inserted, 0);
  assert.equal(result.rows[0].Archived, 'FALSE');
  assert.equal(result.rows[0].Notes, 'still here');
});

test('equipment upsert updates only Deere columns and keeps Notes', () => {
  const options = {
    key: Merge.EQUIPMENT_KEY,
    columns: Merge.EQUIPMENT_COLUMNS,
    now: '2026-12-01T18:00:00.000Z'
  };
  const existing = [{
    DeereEquipmentId: 'm1',
    PrincipalId: 'old',
    Name: '8420',
    Category: 'Tractor',
    Type: '4WD',
    Archived: 'FALSE',
    LastSyncedAt: '',
    Notes: 'leaks oil',
    DisplayName: 'Big green',
    Hours: '1200'
  }];
  const once = Merge.mergeDeereRows(existing, [{
    deereId: 'm1',
    principalId: 'p9',
    name: '8420R',
    category: 'Tractor',
    type: 'Row crop',
    archived: false,
    Notes: 'nope'
  }], options);
  const twice = Merge.mergeDeereRows(once.rows, [{
    deereId: 'm1',
    principalId: 'p9',
    name: '8420R',
    category: 'Tractor',
    type: 'Row crop',
    archived: false
  }], options);

  assert.equal(twice.rows.length, 1);
  assert.equal(twice.inserted, 0);
  assert.equal(twice.rows[0].Name, '8420R');
  assert.equal(twice.rows[0].PrincipalId, 'p9');
  assert.equal(twice.rows[0].Category, 'Tractor');
  assert.equal(twice.rows[0].Type, 'Row crop');
  assert.equal(twice.rows[0].Notes, 'leaks oil');
  assert.equal(twice.rows[0].DisplayName, 'Big green');
  assert.equal(twice.rows[0].Hours, '1200');
});

test('an empty Deere list must not be applied over rows that already have ids', () => {
  assert.equal(Merge.emptyListWouldWipe([
    { DeereFieldId: 'abc', Name: 'Plot' }
  ], 'DeereFieldId', []), true);
  assert.equal(Merge.emptyListWouldWipe([
    { DeereFieldId: '', Name: 'Plot' }
  ], 'DeereFieldId', []), false);
  assert.equal(Merge.emptyListWouldWipe([
    { DeereFieldId: 'abc', Name: 'Plot' }
  ], 'DeereFieldId', [{ deereId: 'abc', name: 'Plot' }]), false);
});

test('thirty-one fields stay thirty-one fields on a second run', () => {
  const names = [];
  for (var i = 0; i < 31; i++) names.push('Field ' + i);
  const incoming = names.map(function (name, index) {
    return { deereId: 'id-' + index, name: name, archived: false };
  });
  const first = Merge.mergeDeereRows(names.map(function (name) {
    return fieldRow({ Name: name, Notes: name === 'Field 0' ? 'hand' : '' });
  }), incoming, fieldOptions);
  const second = Merge.mergeDeereRows(first.rows, incoming, fieldOptions);
  assert.equal(first.rows.length, 31);
  assert.equal(second.rows.length, 31);
  assert.equal(second.inserted, 0);
  assert.equal(second.missing, 0);
  assert.equal(second.rows[0].Notes, 'hand');
  const ids = second.rows.map(function (row) { return row.DeereFieldId; });
  assert.equal(new Set(ids).size, 31);
});


test('equipment removes identifiers but preserves make, model, unit numbers, and parentheses', () => {
  const guid = '090dbefc-7d8f-4cef-b23a-ea073bf6dadc';
  const hash = 'cafebabe'.repeat(8);
  const name = 'John Deere 1770 Planter (Unit 4)';
  assert.equal(Merge.equipmentDisplayName({
    name: name + ' (S/N ABC123) - PIN: 1RW12345678901234 | ' + guid + ' ' + hash
  }), name);
  assert.equal(Merge.equipmentDisplayName({ name: 'John Deere 8R 410 / Unit #2' }), 'John Deere 8R 410 / Unit #2');
  assert.equal(Merge.equipmentDisplayName({ name: '8420' }), '8420');
  assert.equal(Merge.equipmentDisplayName({ name: 'Deere Model 99 QZ-1', serial: 'QZ-1' }), 'Deere Model 99');
  assert.equal(Merge.equipmentDisplayName({ name: guid, category: 'Tractor' }), 'Tractor');
  assert.equal(Merge.equipmentDisplayName({ name: '', type: 'Drawn planter' }), 'Drawn planter');
  assert.equal(Merge.equipmentDisplayName({ name: '' }), 'Unnamed equipment');
});

test('equipment repairs legacy defaults and preserves edits and notes on resync', () => {
  const options = { key: Merge.EQUIPMENT_KEY, columns: Merge.EQUIPMENT_COLUMNS, now: fieldOptions.now };
  const incoming = [
    { deereId: 'm1', name: '8420' },
    { deereId: 'm2', name: 'John Deere 1770 Planter (Unit 4)' },
    { deereId: 'm3', name: 'John Deere 9R 590' }
  ];
  const old = [
    { DeereEquipmentId: 'm1', Name: '8420', DisplayName: 'Unnamed equipment', Notes: 'keep' },
    { DeereEquipmentId: 'm2', Name: incoming[1].name, DisplayName: 'Planter' },
    { DeereEquipmentId: 'm3', Name: incoming[2].name, DisplayName: 'Unnamed equipment', DisplayNameEdited: 'Y' }
  ];
  const first = Merge.mergeDeereRows(old, incoming, options);
  assert.deepEqual(first.rows.map(row => row.DisplayName), ['8420', incoming[1].name, 'Unnamed equipment']);
  assert.equal(first.rows[0].Notes, 'keep');
  assert.equal(first.displayNameWrites.size, 2);
  const second = Merge.mergeDeereRows(first.rows, incoming, options);
  assert.equal(second.rows.length, 3);
  assert.equal(second.displayNameWrites.size, 0);
});

test('equipment uses model and type only when the nickname is unusable', () => {
  const serial = 'SYNTHETIC123456789';
  const cases = [
    [{ name: serial, serial, model: 'S780', type: 'Combine', make: 'John Deere' }, 'S780 Combine'],
    [{ name: serial, pin: serial, model: '8345RT', type: 'Track Tractor' }, '8345RT Track Tractor'],
    [{ name: serial, serial, model: 'S780 Combine', type: 'Combine' }, 'S780 Combine'],
    [{ name: '', model: 'S780 cOmBiNe', type: 'Combine' }, 'S780 cOmBiNe'],
    [{ name: '', model: 'S780', category: 'Harvester' }, 'S780'],
    [{ name: 'JD 9570 #1', model: '9570', type: 'Combine' }, 'JD 9570 #1'],
    [{ name: 'JD1770NT Planter', model: '1770NT', type: 'Planter' }, 'JD1770NT Planter'],
    [{ name: '8420', model: '8420', type: 'Tractor' }, '8420'],
    [{ name: '', category: 'Harvester', type: 'Combine' }, 'Harvester'],
    [{ name: serial, serial }, 'Equipment'],
    [{ name: '  ' }, 'Unnamed equipment']
  ];
  cases.forEach(([row, expected]) => assert.equal(Merge.equipmentDisplayName(row), expected));
});

test('equipment refreshes generic defaults with model, persists it, and respects edits', () => {
  const options = { key: Merge.EQUIPMENT_KEY, columns: Merge.EQUIPMENT_COLUMNS, now: fieldOptions.now };
  const defaults = ['Combine', 'Harvester', 'Equipment', 'Unnamed equipment'];
  const existing = defaults.flatMap((DisplayName, index) => [
    { DeereEquipmentId: 'm' + index, Name: '', Category: 'Harvester', Type: 'Combine', Model: 'S780', DisplayName },
    { DeereEquipmentId: 'edited' + index, Name: '', Category: 'Harvester', Type: 'Combine', Model: 'S780', DisplayName, DisplayNameEdited: 'Y' }
  ]);
  existing.push({ DeereEquipmentId: 'old-model', Name: '', Model: 'S770', Type: 'Combine', DisplayName: 'S770 Combine' });
  const incoming = existing.map(row => ({ deereId: row.DeereEquipmentId, name: '', model: 'S780', category: 'Harvester', type: 'Combine' }));
  const first = Merge.mergeDeereRows(existing, incoming, options);
  first.rows.forEach((row, index) => {
    assert.equal(row.DisplayName, row.DisplayNameEdited === 'Y' ? existing[index].DisplayName : 'S780 Combine');
    assert.equal(row.Model, 'S780');
  });
  assert.equal(first.displayNameWrites.size, 5);
  const plan = Merge.writePlan(first.rows, Merge.EQUIPMENT_KEY, Merge.EQUIPMENT_COLUMNS);
  assert.ok(plan.some(cell => cell.column === 'Model' && cell.value === 'S780'));
  assert.equal(plan.some(cell => cell.column === 'DisplayName'), false);
  const second = Merge.mergeDeereRows(first.rows, incoming, options);
  assert.equal(second.displayNameWrites.size, 0);
});

test('engine readings preserve zero and reject an older telemetry timestamp', () => {
  const options = { key: Merge.EQUIPMENT_KEY, columns: Merge.EQUIPMENT_COLUMNS, now: '2026-12-02T12:00:00Z' };
  const initial = [{ DeereEquipmentId: 'm', Name: 'Tractor' }];
  const current = Merge.mergeDeereRows(initial, [{ deereId: 'm', name: 'Tractor',
    engineHours: 0, engineHoursAt: '2026-12-02T11:00:00Z' }], options);
  assert.equal(current.rows[0].EngineHours, 0);
  const stale = Merge.mergeDeereRows(current.rows, [{ deereId: 'm', name: 'Tractor',
    engineHours: 12, engineHoursAt: '2026-12-02T10:00:00Z' }], options);
  assert.equal(stale.rows[0].EngineHours, 0);
  assert.equal(stale.rows[0].EngineHoursAt, '2026-12-02T11:00:00Z');
});

test('equipment names strip attached serial suffixes without losing the Deere model', () => {
  assert.equal(Merge.equipmentDisplayName({ name: '4930013217' }), '4930');
  assert.equal(Merge.equipmentDisplayName({ name: 'Dickson_8R 370185393' }), 'Dickson 8R 370');
});
