// Tabs, headers, the 31 Ops Center placeholder fields, and the Job Photos folder.
// Field names are copied from spec section 9. Do not add names.

var FIELD_NAMES = [
  "Alver's Half",
  "Alver's Qrtr.",
  "Berg's Qrtr.",
  "Berg's South",
  "Berndt Half",
  "Bratholt Half",
  "Bratholt Qrtr.",
  "Bucannans",
  "Hansen Qrtr.",
  "Holes",
  "Home Farm - 80",
  "Home Farm - NE Qrtr.",
  "Home Farm - S. Half",
  "Home Farm - W. Creek",
  "Judisch Half",
  "Judisch Qrtr.",
  "Leidal - Amels",
  "Leidal - Wedbergs",
  "Leidal Half",
  "Leidal Home Qrtr.",
  "Leidal Qrtr.-Martins",
  "Martin Half",
  "Merrigans",
  "Nelson's",
  "Plot",
  "Town Qrtr",
  "Widley East Qrtr",
  "Widley Home Qrtr",
  "Widley North Qrtr.",
  "Widley South Qrtr.",
  "---"
];

var HEADERS = {
  Workers: ['WorkerID', 'Name', 'PinHash', 'Role', 'Active', 'FailedCount', 'LockedUntil', 'Deleted'],
  Fields: ['DeereFieldId', 'Name', 'Archived', 'LastSyncedAt', 'Notes', 'DisplayName'],
  Equipment: ['DeereEquipmentId', 'PrincipalId', 'Name', 'Category', 'Type', 'Archived', 'LastSyncedAt', 'Notes', 'DisplayName'],
  Jobs: ['JobID', 'Title', 'Frequency', 'FieldTag', 'EquipmentTag', 'Assignee', 'Active', 'NextDueDate', 'Notes', 'DueDate'],
  Completions: ['CompletionID', 'JobID', 'WorkerID', 'CompletedAt', 'Note', 'PhotoLink', 'WorkerName', 'ScheduledBefore', 'ScheduledAfter', 'JobFrequency'],
  Settings: ['SyncRequested', 'LastDeereSyncAt', 'LastDeereSyncStatus', 'LastDeereSyncCounts']
};

var TAB_ORDER = ['Workers', 'Fields', 'Equipment', 'Jobs', 'Completions', 'Settings'];

function ensureHeaders_(sh, headers) {
  var width = sh.getLastColumn();
  var current = [];
  if (width > 0) {
    current = sh.getRange(1, 1, 1, width).getValues()[0].map(function (cell) {
      return String(cell || '').trim();
    });
  }
  if (current.some(Boolean)) {
    var missing = headers.filter(function (header) { return current.indexOf(header) < 0; });
    if (missing.length) {
      var end = width + missing.length;
      if (end > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), end - sh.getMaxColumns());
      sh.getRange(1, width + 1, sh.getMaxRows(), missing.length).setNumberFormat('@');
      sh.getRange(1, width + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    }
    sh.setFrozenRows(1);
    return;
  }
  sh.clear();
  sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.getRange(1, 1, Math.max(sh.getMaxRows(), 2), headers.length).setNumberFormat('@');
}

function seedFieldsIfEmpty_(sh) {
  if (sh.getLastRow() > 1) return false;
  var width = HEADERS.Fields.length;
  var rows = FIELD_NAMES.map(function (name) {
    var row = [];
    for (var i = 0; i < width; i++) row.push('');
    row[1] = name;
    row[HEADERS.Fields.indexOf('DisplayName')] = name;
    return row;
  });
  sh.getRange(2, 1, rows.length, width).setNumberFormat('@');
  sh.getRange(2, 1, rows.length, width).setValues(rows);
  return true;
}

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Open the script from the Farm Worker Jobs spreadsheet and run setup there.');
  ss.setSpreadsheetTimeZone('America/Chicago');

  TAB_ORDER.forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    ensureHeaders_(sh, HEADERS[name]);
    sh.getRange(1, 1, Math.max(sh.getMaxRows(), 2), HEADERS[name].length).setNumberFormat('@');
  });

  var leftover = ss.getSheetByName('Sheet1');
  if (leftover && ss.getSheets().length > 1 && leftover.getLastRow() === 0) {
    ss.deleteSheet(leftover);
  }

  TAB_ORDER.forEach(function (name, index) {
    ss.setActiveSheet(ss.getSheetByName(name));
    ss.moveActiveSheet(index + 1);
  });

  var seeded = seedFieldsIfEmpty_(ss.getSheetByName('Fields'));
  // Backfill only during the upgrade. Sync never rewrites a saved display name.
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('APP_SCHEMA') !== '1.3') {
    migrateWorkerPins_();
    backfillNames_('Fields', Merge.FIELD_KEY);
    backfillNames_('Equipment', Merge.EQUIPMENT_KEY);
    props.setProperty('APP_SCHEMA', '1.3');
  }
  var settings = ss.getSheetByName('Settings');
  if (settings.getLastRow() < 2) {
    settings.getRange(2, 1, 1, HEADERS.Settings.length).setNumberFormat('@');
    settings.getRange(2, 1, 1, HEADERS.Settings.length).setValues([['', '', '', '']]);
  }

  var folder = ensurePhotosFolder_();
  ensureAppSecret_();
  var summary = [
    'Tabs and headers are ready.',
    seeded ? 'Seeded ' + FIELD_NAMES.length + ' placeholder fields.' : 'Fields already had rows, so nothing was reseeded.',
    'Job Photos folder: ' + folder.getUrl(),
    'Add workers on the Workers tab, then set Script Property SYNC_SECRET before the Deere sync.'
  ].join(' ');
  Logger.log(summary);
  return summary;
}

function backfillNames_(tab, key) {
  var rows = readColumns_(tab, HEADERS[tab]).rows.filter(function (row) {
    return String(row.DisplayName || '').trim() === '' && (row.Name || row[key]);
  });
  rows.forEach(function (row) {
    row.DisplayName = Merge.cleanedName({ name: row.Name, deereId: row[key], principalId: row.PrincipalId }, key);
  });
  writeColumns_(tab, rows, ['DisplayName']);
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Farm Jobs').addItem('Run setup', 'setup').addToUi();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { FIELD_NAMES: FIELD_NAMES, HEADERS: HEADERS, TAB_ORDER: TAB_ORDER };
}
