var Today = (function () {
  var chicago = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  var dateLabel = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
  });

  function isoDay(date) {
    return date.toISOString().slice(0, 10);
  }

  function addDays(date, days) {
    var copy = new Date(date);
    copy.setUTCDate(copy.getUTCDate() + days);
    return copy;
  }

  function parseDay(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
    var date = new Date(value + 'T00:00:00Z');
    return !isNaN(date.getTime()) && isoDay(date) === value ? date : null;
  }

  function formatDue(value) {
    var date = parseDay(value);
    return date ? dateLabel.format(date) : '';
  }

  function describe(job, now) {
    var view = Object.assign({}, job);
    if (job.frequency === 'hours') {
      if (job.engineHours == null || !(job.intervalHours > 0)) {
        view.status = 'unavailable';
        return view;
      }
      var remaining = (job.lastDoneHours || 0) + job.intervalHours - job.engineHours;
      // Normalize floating-point noise around exact meter thresholds.
      view.hoursRemaining = Number(remaining.toFixed(8));
      view.status = view.hoursRemaining <= 0 ? 'overdue' :
        view.hoursRemaining <= job.intervalHours / 10 ? 'serviceSoon' : 'serviceLater';
      return view;
    }
    var parts = Object.fromEntries(chicago.formatToParts(now).map(function (part) { return [part.type, part.value]; }));
    var date = parts.year + '-' + parts.month + '-' + parts.day;
    var end = isoDay(addDays(parseDay(date), 7));
    var recurring = job.frequency === 'weekly' || job.frequency === 'monthly';
    // Recurring jobs store a period anchor, not a deadline. Keep it intact
    // for completion matching, and compute the same deadline in every bucket.
    var anchor = recurring ? job.calendarDue || job.nextDueDate || date : job.dueDate || job.calendarDue || job.nextDueDate;
    var deadline = parseDay(anchor);
    view.canCheckOff = false;
    if (!deadline) {
      view.displayDue = '';
      view.status = 'unscheduled';
      return view;
    }
    var opens = null;
    if (job.frequency === 'weekly') {
      deadline = addDays(deadline, (7 - deadline.getUTCDay()) % 7);
      opens = isoDay(addDays(deadline, -6));
    } else if (job.frequency === 'monthly') {
      opens = anchor.slice(0, 7) + '-01';
      deadline.setUTCMonth(deadline.getUTCMonth() + 1, 0);
    }
    view.opensOn = opens;
    view.canCheckOff = !job.completed && (!opens || opens <= date);
    view.displayDue = isoDay(deadline);
    view.status = job.completed ? 'done' : view.displayDue < date ? 'overdue' :
      view.displayDue === date ? 'today' : view.displayDue <= end ? 'week' : 'later';
    return view;
  }

  function group(jobs, now) {
    var groups = { overdue: [], today: [], week: [], later: [], serviceSoon: [], serviceLater: [], unavailable: [], unscheduled: [] };
    jobs.forEach(function (job) {
      var view = describe(job, now);
      if (groups[view.status]) groups[view.status].push(view);
    });
    Object.keys(groups).forEach(function (key) {
      groups[key].sort(function (a, b) {
        return String(a.displayDue || '9999').localeCompare(String(b.displayDue || '9999')) ||
          ((a.hoursRemaining || 0) - (b.hoursRemaining || 0)) ||
          String(a.fieldLabel || a.equipmentLabel || '').localeCompare(String(b.fieldLabel || b.equipmentLabel || '')) ||
          String(a.title || '').localeCompare(String(b.title || ''));
      });
    });
    return groups;
  }

  return { group: group, describe: describe, formatDue: formatDue };
})();
if (typeof module !== 'undefined') module.exports = Today;
