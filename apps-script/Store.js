function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Bind this script to the Farm Worker Jobs spreadsheet, then run setup.');
  var sh = ss.getSheetByName(name);
  if (!sh) throw new Error('Missing the ' + name + ' tab. Run setup() in Apps Script.');
  return sh;
}

function readSheet_(name) {
  var sh = sheet_(name);
  var lastRow = sh.getLastRow();
  var lastCol = sh.getLastColumn();
  if (lastCol < 1) return { headers: [], rows: [] };
  var values = sh.getRange(1, 1, Math.max(lastRow, 1), lastCol).getValues();
  var headers = values[0].map(function (cell) { return String(cell || '').trim(); });
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = {};
    var empty = true;
    for (var c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      row[headers[c]] = values[r][c];
      if (values[r][c] !== '' && values[r][c] != null) empty = false;
    }
    if (!empty) rows.push(row);
  }
  return { headers: headers, rows: rows };
}

function cellValue_(value) {
  if (value == null || value === '') return '';
  if (Object.prototype.toString.call(value) === '[object Date]') return value.toISOString();
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  var text = String(value);
  if (/^[=+\-@]/.test(text)) return "'" + text;
  return text;
}

function writeSheet_(name, rows) {
  var sh = sheet_(name);
  var width = Math.max(sh.getLastColumn(), 1);
  var headers = sh.getRange(1, 1, 1, width).getValues()[0].map(function (cell) {
    return String(cell || '').trim();
  });
  var lastRow = sh.getLastRow();
  if (lastRow > 1) sh.getRange(2, 1, lastRow - 1, width).clearContent();
  if (!rows || !rows.length) return;
  var values = rows.map(function (row) {
    return headers.map(function (header) {
      if (!header) return '';
      return cellValue_(row[header]);
    });
  });
  sh.getRange(2, 1, values.length, width).setNumberFormat('@');
  sh.getRange(2, 1, values.length, width).setValues(values);
}

function readSettings_() {
  var data = readSheet_('Settings');
  return data.rows.length ? data.rows[0] : {};
}

function updateSettings_(patch) {
  var data = readSheet_('Settings');
  var row = data.rows.length ? data.rows[0] : {};
  Object.keys(patch).forEach(function (key) { row[key] = patch[key]; });
  var rows = data.rows.length ? data.rows.slice() : [row];
  rows[0] = row;
  writeSheet_('Settings', rows);
}

function ensureAppSecret_() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('APP_SECRET')) {
    props.setProperty('APP_SECRET', Utilities.getUuid() + Utilities.getUuid());
  }
  return props.getProperty('APP_SECRET');
}

function ensurePhotosFolder_() {
  var props = PropertiesService.getScriptProperties();
  var existingId = props.getProperty('JOB_PHOTOS_FOLDER_ID');
  if (existingId) {
    try {
      var existing = DriveApp.getFolderById(existingId);
      if (!existing.isTrashed()) return existing;
    } catch (err) {
      // Create a new folder below.
    }
  }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var file = DriveApp.getFileById(ss.getId());
  var parents = file.getParents();
  var parent = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  var found = parent.getFoldersByName('Job Photos');
  var folder = found.hasNext() ? found.next() : parent.createFolder('Job Photos');
  props.setProperty('JOB_PHOTOS_FOLDER_ID', folder.getId());
  return folder;
}

function savePhoto_(completionId, bytes) {
  var folder = ensurePhotosFolder_();
  var safe = String(completionId || '').replace(/[^A-Za-z0-9_-]/g, '');
  var blob = Utilities.newBlob(bytes, 'image/jpeg', (safe || 'photo') + '.jpg');
  var file = folder.createFile(blob);
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (err) {
    console.error(err);
  }
  return file.getUrl();
}
