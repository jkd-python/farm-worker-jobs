// Recurrence for weekly (Monday–Sunday) and monthly jobs in America/Chicago.
// A completion covers one period only: the period NextDueDate already points
// at. If that period is still ahead of the completion, the date stays put
// (a second check-off in the same period must not skip a week or a month).
// If the job is due or overdue, the date moves exactly one period forward.

var Recurrence = (function () {
  var TZ = 'America/Chicago';

  function pad(n) {
    n = String(n);
    return n.length < 2 ? '0' + n : n;
  }

  function addCalendarDays(year, month, day, delta) {
    var t = new Date(Date.UTC(year, month - 1, day + delta));
    return {
      year: t.getUTCFullYear(),
      month: t.getUTCMonth() + 1,
      day: t.getUTCDate()
    };
  }

  function tzOffsetMs(utcDate) {
    var named = new Intl.DateTimeFormat('en-US', {
      timeZone: TZ,
      timeZoneName: 'longOffset',
      year: 'numeric'
    }).formatToParts(utcDate);
    var label = '';
    for (var i = 0; i < named.length; i++) {
      if (named[i].type === 'timeZoneName') label = named[i].value;
    }
    var match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(label);
    if (match) {
      var sign = match[1] === '-' ? -1 : 1;
      return sign * ((Number(match[2]) * 60) + Number(match[3] || 0)) * 60 * 1000;
    }
    var parts = chicagoParts(utcDate);
    var asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    return asUtc - utcDate.getTime();
  }

  function chicagoParts(date) {
    var map = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(date).forEach(function (part) {
      map[part.type] = part.value;
    });
    var hour = Number(map.hour);
    if (hour === 24) hour = 0;
    return {
      year: Number(map.year),
      month: Number(map.month),
      day: Number(map.day),
      hour: hour,
      minute: Number(map.minute),
      second: Number(map.second)
    };
  }

  function zonedTimeToUtc(year, month, day, hour, minute, second) {
    var utc = Date.UTC(year, month - 1, day, hour || 0, minute || 0, second || 0);
    var offset = tzOffsetMs(new Date(utc));
    var result = utc - offset;
    var offset2 = tzOffsetMs(new Date(result));
    if (offset2 !== offset) result = utc - offset2;
    return new Date(result);
  }

  function atChicago(year, month, day, hour, minute, second) {
    return zonedTimeToUtc(year, month, day, hour || 0, minute || 0, second || 0);
  }

  function formatYMD(date) {
    var parts = chicagoParts(date);
    return parts.year + '-' + pad(parts.month) + '-' + pad(parts.day);
  }

  function isDate(value) {
    return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime());
  }

  // Sheet date-only cells often come back as midnight UTC. That instant is
  // the previous evening in Chicago, so use the UTC calendar date for those.
  function dateCellToDue(value) {
    if (isDate(value)) {
      if (value.getUTCHours() === 0 && value.getUTCMinutes() === 0 && value.getUTCSeconds() === 0 && value.getUTCMilliseconds() === 0) {
        return value.getUTCFullYear() + '-' + pad(value.getUTCMonth() + 1) + '-' + pad(value.getUTCDate());
      }
      return formatYMD(value);
    }
    var text = String(value == null ? '' : value).trim();
    var match = /^(\d{4}-\d{2}-\d{2})$/.exec(text);
    if (match) return match[1];
    if (!text) return '';
    var parsed = Date.parse(text);
    if (isNaN(parsed)) return '';
    return formatYMD(new Date(parsed));
  }

  function validDueDate(value) {
    var text = isDate(value) ? dateCellToDue(value) : String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
    var date = new Date(text + 'T00:00:00Z');
    return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : '';
  }

  function classifyOneTime(due, now) {
    return due < formatYMD(now) ? 'overdue' : 'due';
  }

  function parseWhen(value) {
    if (isDate(value)) return new Date(value.getTime());
    if (typeof value === 'number' && isFinite(value)) return new Date(value);
    var text = String(value == null ? '' : value).trim();
    var day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (day) return zonedTimeToUtc(Number(day[1]), Number(day[2]), Number(day[3]), 0, 0, 0);
    var parsed = Date.parse(text);
    if (isNaN(parsed)) throw new Error('Bad date: ' + text);
    return new Date(parsed);
  }

  function normalizeFrequency(frequency) {
    var value = String(frequency || '').trim().toLowerCase();
    if (value !== 'weekly' && value !== 'monthly') {
      throw new Error('Frequency must be weekly or monthly');
    }
    return value;
  }

  function periodStart(frequency, when) {
    var freq = normalizeFrequency(frequency);
    var instant = parseWhen(when);
    var parts = chicagoParts(instant);
    if (freq === 'monthly') return zonedTimeToUtc(parts.year, parts.month, 1, 0, 0, 0);
    var sun0 = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
    var daysSinceMonday = (sun0 + 6) % 7;
    var monday = addCalendarDays(parts.year, parts.month, parts.day, -daysSinceMonday);
    return zonedTimeToUtc(monday.year, monday.month, monday.day, 0, 0, 0);
  }

  function nextPeriodStart(frequency, periodStartInstant) {
    var freq = normalizeFrequency(frequency);
    var parts = chicagoParts(periodStartInstant);
    if (freq === 'monthly') {
      var month = parts.month + 1;
      var year = parts.year;
      if (month === 13) {
        month = 1;
        year += 1;
      }
      return zonedTimeToUtc(year, month, 1, 0, 0, 0);
    }
    var next = addCalendarDays(parts.year, parts.month, parts.day, 7);
    return zonedTimeToUtc(next.year, next.month, next.day, 0, 0, 0);
  }

  function classifyJob(frequency, nextDue, now) {
    var freq = normalizeFrequency(frequency);
    var dueText = dateCellToDue(nextDue);
    if (!dueText) return 'due';
    var dueStart = periodStart(freq, dueText).getTime();
    var nowStart = periodStart(freq, now).getTime();
    if (dueStart > nowStart) return 'upcoming';
    if (dueStart < nowStart) return 'overdue';
    return 'due';
  }

  function nextDueAfterCompletion(frequency, completedAt, currentNextDue) {
    var freq = normalizeFrequency(frequency);
    var completionStart = periodStart(freq, completedAt);
    var dueText = dateCellToDue(currentNextDue);
    var scheduledStart = dueText ? periodStart(freq, dueText) : completionStart;
    if (scheduledStart.getTime() > completionStart.getTime()) return formatYMD(scheduledStart);
    return formatYMD(nextPeriodStart(freq, scheduledStart));
  }

  function isActiveValue(value) {
    if (value === true) return true;
    var text = String(value == null ? '' : value).trim().toLowerCase();
    return text === 'true' || text === 'yes' || text === 'y' || text === '1';
  }

  function formatChicago(value) {
    if (value == null || value === '') return '';
    var date = isDate(value) ? new Date(value.getTime()) : null;
    if (!date) {
      var parsed = Date.parse(String(value));
      if (isNaN(parsed)) return String(value);
      date = new Date(parsed);
    }
    var parts = chicagoParts(date);
    var total = Math.round(tzOffsetMs(date) / 60000);
    var sign = total >= 0 ? '+' : '-';
    var abs = Math.abs(total);
    return parts.year + '-' + pad(parts.month) + '-' + pad(parts.day) +
      'T' + pad(parts.hour) + ':' + pad(parts.minute) + ':' + pad(parts.second) +
      sign + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60);
  }

  // A repeat of the same completion must not move NextDueDate.
  function applyCompletion(frequency, completedAt, currentNextDue, isDuplicate) {
    var current = dateCellToDue(currentNextDue);
    if (isDuplicate) return { nextDueDate: current, changed: false };
    return { nextDueDate: nextDueAfterCompletion(frequency, completedAt, currentNextDue), changed: true };
  }

  // Weekly keeps the current due date so a job is never due later, and
  // switching back does not skip. Monthly uses the 1st on or after that date.
  function dueDateForFrequencyChange(newFrequency, currentNextDue) {
    var freq = normalizeFrequency(newFrequency);
    var due = dateCellToDue(currentNextDue);
    if (!due) return formatYMD(periodStart(freq, new Date()));
    if (freq === 'weekly') return due;
    var monthStart = periodStart('monthly', due);
    if (formatYMD(monthStart) === due) return due;
    return formatYMD(nextPeriodStart('monthly', monthStart));
  }

  function formatChicagoDisplay(value) {
    if (value == null || value === '') return '';
    var date = isDate(value) ? new Date(value.getTime()) : null;
    if (!date) {
      var parsed = Date.parse(String(value));
      if (isNaN(parsed)) return String(value);
      date = new Date(parsed);
    }
    var parts = chicagoParts(date);
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var hour = parts.hour;
    var suffix = hour >= 12 ? 'PM' : 'AM';
    var hour12 = hour % 12;
    if (hour12 === 0) hour12 = 12;
    return months[parts.month - 1] + ' ' + parts.day + ', ' + hour12 + ':' + pad(parts.minute) + ' ' + suffix;
  }

  function nameParts(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    var first = parts.length ? parts[0] : '';
    var last = '';
    for (var i = parts.length - 1; i >= 1; i--) {
      var letters = parts[i].replace(/[^A-Za-z]/g, '');
      if (letters) {
        last = letters;
        break;
      }
    }
    return { first: first, last: last };
  }

  function labelAt(first, last, length) {
    if (!last) return first;
    return first + ' ' + last.slice(0, length) + '.';
  }

  function pickerLabels(workers) {
    var counts = new Map();
    var entries = (workers || []).slice().sort(function (a, b) {
      return String(a.workerId).localeCompare(String(b.workerId));
    }).map(function (worker) { return { worker: worker, parts: nameParts(worker.name) }; });
    return entries.map(function (entry) {
      var worker = entry.worker;
      var parts = entry.parts;
      var length = 1;
      var peers = entries.filter(function (other) {
        return other !== entry && other.worker.role === worker.role &&
          other.parts.first.toLowerCase() === parts.first.toLowerCase() &&
          other.parts.last.toLowerCase() !== parts.last.toLowerCase();
      });
      while (length < parts.last.length && peers.some(function (other) {
        return other.parts.last.slice(0, length).toLowerCase() === parts.last.slice(0, length).toLowerCase();
      })) length++;
      var label = labelAt(parts.first, parts.last, length);
      var key = worker.role + ':' + label;
      var count = (counts.get(key) || 0) + 1;
      counts.set(key, count);
      return { workerId: worker.workerId, name: count === 1 ? label : label + ' (' + count + ')', role: worker.role };
    });
  }

  // A repeat is ok only for the same worker and the same job.
  function sameWorkerCompletion(existing, callerWorkerId, jobId) {
    if (!existing) return { ok: true, duplicate: false };
    if (String(existing.workerId) !== String(callerWorkerId) || String(existing.jobId) !== String(jobId)) {
      return { ok: false, error: 'That check-off belongs to someone else' };
    }
    return { ok: true, duplicate: true };
  }

  function assigneeIds(value) {
    return Array.from(new Set(String(value || '').split(',').map(function (id) {
      return id.trim();
    }).filter(Boolean)));
  }

  function selectWorkerJobs(jobs, workerId, now) {
    var week = [];
    var month = [];
    var oneTime = [];
    (jobs || []).forEach(function (job) {
      if (!job || assigneeIds(job.assignees).indexOf(String(workerId)) === -1) return;
      if (!isActiveValue(job.active)) return;
      if (job.frequency === 'one-time') {
        if (!job.completed && validDueDate(job.dueDate)) {
          oneTime.push(Object.assign({}, job, { status: classifyOneTime(job.dueDate, now) }));
        }
        return;
      }
      var freq;
      try {
        freq = normalizeFrequency(job.frequency);
      } catch (err) {
        return;
      }
      var status = classifyJob(freq, job.nextDueDate, now);
      if (status === 'upcoming') return;
      var copy = {};
      Object.keys(job).forEach(function (key) { copy[key] = job[key]; });
      copy.frequency = freq;
      copy.status = status;
      if (freq === 'weekly') week.push(copy);
      else month.push(copy);
    });
    function rank(status) { return status === 'overdue' ? 0 : 1; }
    function byStatus(a, b) {
      var diff = rank(a.status) - rank(b.status);
      if (diff) return diff;
      return String(a.title || '').localeCompare(String(b.title || ''));
    }
    week.sort(byStatus);
    month.sort(byStatus);
    oneTime.sort(byStatus);
    return { week: week, month: month, oneTime: oneTime };
  }

  return {
    TZ: TZ,
    atChicago: atChicago,
    formatYMD: formatYMD,
    dateCellToDue: dateCellToDue,
    validDueDate: validDueDate,
    classifyOneTime: classifyOneTime,
    periodStart: periodStart,
    classifyJob: classifyJob,
    nextDueAfterCompletion: nextDueAfterCompletion,
    applyCompletion: applyCompletion,
    dueDateForFrequencyChange: dueDateForFrequencyChange,
    formatChicago: formatChicago,
    formatChicagoDisplay: formatChicagoDisplay,
    displayName: function (name) {
      var parts = nameParts(name);
      return labelAt(parts.first, parts.last, 1);
    },
    pickerLabels: pickerLabels,
    sameWorkerCompletion: sameWorkerCompletion,
    isActiveValue: isActiveValue,
    assigneeIds: assigneeIds,
    selectWorkerJobs: selectWorkerJobs
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Recurrence;
}
