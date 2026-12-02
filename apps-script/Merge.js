// Upsert Deere rows by id. Only Deere-sourced columns are written.
// A row that disappears is kept and marked MissingInDeere.

var Merge = (function () {
  var FIELD_KEY = 'DeereFieldId';
  var EQUIPMENT_KEY = 'DeereEquipmentId';
  var FIELD_COLUMNS = ['Name', 'Archived', 'LastSyncedAt'];
  var EQUIPMENT_COLUMNS = ['PrincipalId', 'Name', 'Category', 'Type', 'Archived', 'LastSyncedAt', 'Model', 'EngineHours', 'EngineHoursAt'];

  function text(value) {
    if (value == null) return '';
    return String(value).trim();
  }

  function clone(row) {
    var copy = {};
    Object.keys(row || {}).forEach(function (key) { copy[key] = row[key]; });
    return copy;
  }

  function archivedCell(value) {
    if (value === true) return 'TRUE';
    var raw = String(value == null ? '' : value).trim().toLowerCase();
    if (raw === 'true' || raw === 'yes' || raw === '1') return 'TRUE';
    return 'FALSE';
  }

  function columnValues(inc, nowIso) {
    return {
      Name: inc.name == null ? '' : String(inc.name),
      PrincipalId: inc.principalId == null ? '' : String(inc.principalId),
      Category: inc.category == null ? '' : String(inc.category),
      Model: inc.model == null ? '' : String(inc.model),
      Type: inc.type == null ? '' : String(inc.type),
      Archived: archivedCell(inc.archived),
      LastSyncedAt: nowIso
    };
  }

  function applyDeere(row, inc, columns, nowIso) {
    var values = columnValues(inc, nowIso);
    if (Object.prototype.hasOwnProperty.call(inc, 'engineHours') &&
        (!row.EngineHoursAt || !inc.engineHoursAt || Date.parse(inc.engineHoursAt) >= Date.parse(row.EngineHoursAt))) {
      values.EngineHours = inc.engineHours == null ? '' : inc.engineHours;
      values.EngineHoursAt = inc.engineHoursAt || '';
    }
    columns.forEach(function (column) {
      if (Object.prototype.hasOwnProperty.call(values, column)) row[column] = values[column];
    });
    return row;
  }

  function emptyListWouldWipe(existing, key, incoming) {
    var hasIncoming = (incoming || []).some(function (row) {
      return row && String(row.deereId || row.id || '').trim();
    });
    if (hasIncoming) return false;
    return (existing || []).some(function (row) {
      return String(row[key] || '').trim();
    });
  }

  function cleanedName(row, key) {
    var name = text(row.name);
    [row.deereId, row.principalId, row.serial].forEach(function (identifier) {
      if (identifier) name = name.split(String(identifier)).join('');
    });
    name = name.replace(/\([^)]*\)/g, ' ')
      .replace(/\b(?:serial(?:\s+(?:number|no\.?))?|s\/?n|pin|vin)\s*[:#=-]?\s*[\w-]+/gi, ' ')
      .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, ' ')
      .replace(/\b(?=[a-z0-9]*\d)[a-z0-9]{13,}\b/gi, ' ')
      .replace(/\b(?:john\s+deere|deere)\b/gi, ' ');
    if (key === EQUIPMENT_KEY) {
      name = name.replace(/\b\w*\d\w*\b/g, ' ');
      var suffix = name.search(/\s+[|–—-]\s+/);
      if (suffix >= 0) name = name.slice(0, suffix);
    }
    return name.replace(/\s+/g, ' ').trim().replace(/^[,;:| /]+|[,;:| /]+$/g, '')
      || (key === FIELD_KEY ? 'Unnamed field' : 'Unnamed equipment');
  }

  function cleanEquipmentLabel(value, identifiers) {
    var name = text(value);
    var original = name;
    name = name
      .replace(/\b(?:serial(?:\s+(?:number|no\.?))?|s\/?n|(?:equipment|machine|asset|principal)\s+id|pin|vin|guid|uuid|id|hash|sha(?:-?(?:1|256|512)))\s*(?:[:=#]\s*|\s+|-\s*)[\w-]+/gi, ' ');
    identifiers.forEach(function (identifier) {
      if (!identifier) return;
      var escaped = String(identifier).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      name = name.replace(new RegExp('(^|[^a-z0-9])' + escaped + '(?=$|[^a-z0-9])', 'gi'), '$1 ');
    });
    name = name.replace(/_/g, ' ').replace(/\b(\d{4})\d{6}\b/g, '$1')
      .replace(/\b(\d[RM]\s+\d{3})\d{6}\b/gi, '$1')
      .replace(/_/g, ' ');
    var stripped = stripEquipmentTokens(name);
    if (stripped === original) return original;
    return stripped
      .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, ' ')
      .replace(/\s+/g, ' ').replace(/^[\s,;:|/–—-]+|[\s,;:|/–—-]+$/g, '').trim();
  }

  function stripEquipmentTokens(name) {
    return name
      .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, ' ')
      .replace(/\b(?:[\da-f]{32}|[\da-f]{40}|[\da-f]{64}|[\da-f]{128})\b/gi, ' ')
      .replace(/\b(?=[a-z0-9]{17}\b)(?=[a-z0-9]*[a-z])\d[a-z0-9]{16}\b/gi, ' ');
  }

  function equipmentDisplayName(row) {
    var identifiers = [row.deereId, row.principalId, row.serial, row.pin, row.vin];
    var raw = text(row.name);
    var model = cleanEquipmentLabel(row.model, identifiers);
    var type = cleanEquipmentLabel(row.type, identifiers);
    var escapedType = type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    var modelLabel = model;
    if (model && type && !new RegExp('(^|[^a-z0-9])' + escapedType + '(?=$|[^a-z0-9])', 'i').test(model)) {
      modelLabel += ' ' + type;
    }
    return cleanEquipmentLabel(raw, identifiers) || modelLabel ||
      cleanEquipmentLabel(row.category, identifiers) ||
      cleanEquipmentLabel(row.type, identifiers) ||
      // A name made entirely of identifiers still needs a safe label.
      (raw ? 'Equipment' : 'Unnamed equipment');
  }

  function needsEquipmentName(row, inc) {
    if (/^y$/i.test(text(row.DisplayNameEdited))) return false;
    var current = text(row.DisplayName);
    if (!current || current === 'Unnamed equipment' || current === 'Equipment') return true;
    var previous = {
      name: row.Name, deereId: row[EQUIPMENT_KEY], principalId: row.PrincipalId, category: row.Category, type: row.Type, model: row.Model
    };
    var oldDefault = cleanedName(previous, EQUIPMENT_KEY);
    return current !== cleanEquipmentLabel(current, []) || current === oldDefault || current === cleanedName(inc, EQUIPMENT_KEY) ||
      current === equipmentDisplayName(previous) ||
      [previous.category, previous.type, inc.category, inc.type].some(function (label) {
        return current === cleanEquipmentLabel(label, []);
      });
  }

  function mergeDeereRows(existing, incoming, options) {
    var key = options.key;
    var columns = options.columns;
    var nowIso = options.now;
    var byId = Object.create(null);
    (incoming || []).forEach(function (inc) {
      if (!inc) return;
      var id = text(inc.deereId);
      if (!id) return;
      byId[id] = inc;
    });

    var displayNameWrites = new Set();
    var consumed = Object.create(null);
    var updated = 0;
    var missing = 0;
    var rows = (existing || []).map(function (row) {
      var copy = clone(row);
      var id = text(copy[key]);
      if (!id) return copy;
      var inc = byId[id];
      if (!inc) {
        if (columns.indexOf('Archived') !== -1) copy.Archived = 'MissingInDeere';
        if (columns.indexOf('LastSyncedAt') !== -1) copy.LastSyncedAt = nowIso;
        missing += 1;
        return copy;
      }
      consumed[id] = true;
      updated += 1;
      if (key === EQUIPMENT_KEY && needsEquipmentName(copy, inc)) {
        var name = equipmentDisplayName(inc);
        if (name !== copy.DisplayName) {
          copy.DisplayName = name;
          displayNameWrites.add(copy);
        }
      }
      return applyDeere(copy, inc, columns, nowIso);
    });

    Object.keys(byId).forEach(function (id) {
      if (consumed[id]) return;
      var inc = byId[id];
      var name = text(inc.name);
      if (!name) return;
      for (var i = 0; i < rows.length; i++) {
        if (text(rows[i][key])) continue;
        if (text(rows[i].Name) !== name) continue;
        rows[i][key] = id;
        if (!text(rows[i].DisplayName) && (key !== EQUIPMENT_KEY || !/^y$/i.test(text(rows[i].DisplayNameEdited)))) {
          rows[i].DisplayName = key === EQUIPMENT_KEY ? equipmentDisplayName(inc) : cleanedName(inc, key);
          displayNameWrites.add(rows[i]);
        }
        applyDeere(rows[i], inc, columns, nowIso);
        consumed[id] = true;
        updated += 1;
        break;
      }
    });

    var inserted = 0;
    Object.keys(byId).forEach(function (id) {
      if (consumed[id]) return;
      var row = {};
      row[key] = id;
      row.DisplayName = key === EQUIPMENT_KEY ? equipmentDisplayName(byId[id]) : cleanedName(byId[id], key);
      displayNameWrites.add(row);
      applyDeere(row, byId[id], columns, nowIso);
      rows.push(row);
      inserted += 1;
    });

    return { rows: rows, displayNameWrites: displayNameWrites, inserted: inserted, updated: updated, missing: missing };
  }

  // Cells a sync may write. Anything else on the row stays on the sheet.
  function writePlan(rows, key, columns) {
    var cols = [key].concat(columns);
    var plan = [];
    (rows || []).forEach(function (row) {
      cols.forEach(function (col) {
        plan.push({
          sheetRow: row._sheetRow || null,
          column: col,
          value: row[col] == null ? '' : row[col]
        });
      });
    });
    return plan;
  }

  // One setValues per contiguous run of rows in a single column.
  function columnRanges(entries) {
    var byColumn = {};
    (entries || []).forEach(function (entry) {
      if (!byColumn[entry.column]) byColumn[entry.column] = [];
      byColumn[entry.column].push(entry);
    });
    var ranges = [];
    Object.keys(byColumn).forEach(function (column) {
      var cells = byColumn[column].slice().sort(function (a, b) { return a.sheetRow - b.sheetRow; });
      var start = null;
      var prev = null;
      var values = [];
      cells.forEach(function (cell) {
        if (start == null) {
          start = cell.sheetRow;
          prev = cell.sheetRow;
          values = [cell.value];
          return;
        }
        if (cell.sheetRow === prev + 1) {
          values.push(cell.value);
          prev = cell.sheetRow;
          return;
        }
        ranges.push({ column: column, startRow: start, values: values });
        start = cell.sheetRow;
        prev = cell.sheetRow;
        values = [cell.value];
      });
      if (start != null) ranges.push({ column: column, startRow: start, values: values });
    });
    return ranges;
  }

  return {
    FIELD_KEY: FIELD_KEY,
    EQUIPMENT_KEY: EQUIPMENT_KEY,
    FIELD_COLUMNS: FIELD_COLUMNS,
    EQUIPMENT_COLUMNS: EQUIPMENT_COLUMNS,
    cleanedName: cleanedName,
    equipmentDisplayName: equipmentDisplayName,
    mergeDeereRows: mergeDeereRows,
    emptyListWouldWipe: emptyListWouldWipe,
    writePlan: writePlan,
    columnRanges: columnRanges
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Merge;
}
