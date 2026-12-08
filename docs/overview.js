var AdminOverview = (function () {
  var central = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago',
    year: 'numeric', month: '2-digit', day: '2-digit' });
  var dateLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC',
    year: 'numeric', month: 'short', day: 'numeric' });

  function parse(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
    var date = new Date(value + 'T00:00:00Z');
    return isFinite(date) && date.toISOString().slice(0, 10) === value ? date : null;
  }
  function week(now, last) {
    var p = Object.fromEntries(central.formatToParts(now).map(function (x) { return [x.type, x.value]; }));
    var date = parse(p.year + '-' + p.month + '-' + p.day);
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7 - (last ? 7 : 0));
    var from = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() + 6);
    return { from: from, to: date.toISOString().slice(0, 10) };
  }
  function validRange(from, to) { return !!(parse(from) && parse(to) && from <= to); }
  function label(from, to) {
    if (!validRange(from,to)) return '';
    return dateLabel.format(parse(from)) + ' to ' + dateLabel.format(parse(to));
  }
  function snapshot(jobs, now, describe) {
    var counts = { open: 0, overdue: 0, blocked: 0 };
    jobs.forEach(function (job) {
      if (!job.active || job.completed) return;
      counts.open++;
      if (describe(job, now).status === 'overdue') counts.overdue++;
      if (job.blocked) counts.blocked++;
    });
    return counts;
  }

  var pageSize = 100;
  function page(rows, limit) {
    rows = Array.isArray(rows) ? rows : [];
    var shown = rows.slice(0, limit);
    return { rows: shown, remaining: rows.length - shown.length };
  }
  return { week: week, validRange: validRange, label: label, snapshot: snapshot, page: page, pageSize: pageSize };
})();
if (typeof module !== 'undefined') module.exports = AdminOverview;
