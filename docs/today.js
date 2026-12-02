var Today = (function () {
  var chicago = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
  });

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
        view.hoursRemaining <= job.intervalHours / 10 ? 'today' : 'later';
      return view;
    }
    var parts = Object.fromEntries(chicago.formatToParts(now).map(function (part) { return [part.type, part.value]; }));
    var date = parts.year + '-' + parts.month + '-' + parts.day;
    var end = new Date(Date.parse(date + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
    view.displayDue = job.dueDate || job.calendarDue || job.nextDueDate || date;
    if (job.frequency === 'weekly' || job.frequency === 'monthly') {
      var start = new Date(view.displayDue + 'T00:00:00Z');
      var deadline = new Date(start);
      if (job.frequency === 'weekly') {
        deadline.setUTCDate(start.getUTCDate() + (7 - start.getUTCDay()) % 7);
      } else {
        deadline.setUTCMonth(start.getUTCMonth() + 1, 0);
      }
      var lastDay = deadline.toISOString().slice(0, 10);
      if (view.displayDue <= date && date <= lastDay) {
        view.displayDue = lastDay;
        view.status = 'today';
        return view;
      }
    }
    view.status = view.displayDue < date ? 'overdue' : view.displayDue === date ? 'today' :
      view.displayDue <= end ? 'week' : 'later';
    return view;
  }

  function group(jobs, now) {
    var groups = { overdue: [], today: [], week: [], unavailable: [] };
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

  return { group: group, describe: describe };
})();
if (typeof module !== 'undefined') module.exports = Today;
