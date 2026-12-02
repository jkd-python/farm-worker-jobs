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

function headerIndex_(sh) {
  var width = Math.max(sh.getLastColumn(), 1);
  var headers = sh.getRange(1, 1, 1, width).getValues()[0].map(function (cell) {
    return String(cell || '').trim();
  });
  var index = {};
  headers.forEach(function (name, i) {
    if (name && index[name] == null) index[name] = i + 1;
  });
  return index;
}

function readColumns_(name, columns) {
  var sh = sheet_(name);
  var index = headerIndex_(sh);
  columns.forEach(function (col) {
    if (!index[col]) throw new Error('Missing column ' + col + ' on ' + name);
  });
  var lastRow = sh.getLastRow();
  var rows = [];
  if (lastRow < 2) return { rows: rows };
  var cols = {};
  columns.forEach(function (col) {
    cols[col] = sh.getRange(2, index[col], lastRow - 1, 1).getValues();
  });
  for (var r = 0; r < lastRow - 1; r++) {
    var row = { _sheetRow: r + 2 };
    var empty = true;
    columns.forEach(function (col) {
      var value = cols[col][r][0];
      row[col] = value;
      if (value !== '' && value != null) empty = false;
    });
    if (!empty) rows.push(row);
  }
  return { rows: rows };
}

// Writes named columns only, one setValues per contiguous run of rows.
// Other columns, blank headers, and formulas stay.
function writeColumns_(name, rows, columns) {
  var sh = sheet_(name);
  var index = headerIndex_(sh);
  var nextRow = Math.max(sh.getLastRow(), 1) + 1;
  var entries = [];
  (rows || []).forEach(function (row) {
    var sheetRow = row._sheetRow || nextRow++;
    columns.forEach(function (col) {
      if (!index[col]) return;
      if (!Object.prototype.hasOwnProperty.call(row, col)) return;
      entries.push({ sheetRow: sheetRow, column: col, value: cellValue_(row[col]) });
    });
  });
  Merge.columnRanges(entries).forEach(function (range) {
    var col = index[range.column];
    if (!col) return;
    var grid = range.values.map(function (value) { return [value]; });
    sh.getRange(range.startRow, col, grid.length, 1).setValues(grid);
  });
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

function savePhoto_(completionId, bytes, kind) {
  var folder = ensurePhotosFolder_();
  var safe = String(completionId || '').replace(/[^A-Za-z0-9_-]/g, '');
  var blob = Utilities.newBlob(bytes, kind.mime, (safe || 'photo') + '.' + kind.ext);
  var file = folder.createFile(blob);
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (err) {
    console.error(err);
  }
  return file.getUrl();
}
