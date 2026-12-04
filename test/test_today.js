const test = require('node:test');
const assert = require('node:assert/strict');
const Today = require('../docs/today');

const at = date => new Date(date + 'T18:00:00Z');
const monthly = { frequency: 'monthly', calendarDue: '2026-12-01', nextDueDate: '2026-12-01' };

test('Dec 31 monthly job is visible early, due only on Dec 31, and late after Chicago midnight', () => {
  for (const [now, status, canCheckOff] of [
    ['2026-12-01T05:59:59Z', 'later', false], // Still Nov 30 in Chicago
    ['2026-12-01T06:00:00Z', 'later', true],
    ['2026-12-04T18:00:00Z', 'later', true],
    ['2026-12-31T05:59:59Z', 'week', true], // Still Dec 30 in Chicago
    ['2026-12-31T06:00:00Z', 'today', true],
    ['2027-01-01T05:59:59Z', 'today', true],
    ['2027-01-01T06:00:00Z', 'overdue', true]
  ]) {
    const job = Today.describe(monthly, new Date(now));
    assert.equal(job.displayDue, '2026-12-31', now);
    assert.equal(job.status, status, now);
    assert.equal(job.canCheckOff, canCheckOff, now);
    assert.equal(job.nextDueDate, '2026-12-01', 'Do not change the schedule key');
  }
});

test('month end handles short months, leap years and an explicit month-end anchor', () => {
  for (const [anchor, due] of [
    ['2027-02-01', '2027-02-28'],
    ['2028-02-01', '2028-02-29'],
    ['2027-04-01', '2027-04-30'],
    ['2027-05-31', '2027-05-31']
  ]) {
    const job = { frequency: 'monthly', calendarDue: anchor };
    const view = Today.describe(job, at(due));
    assert.equal(view.displayDue, due);
    assert.equal(view.status, 'today');
  }
});

test('weekly jobs show Sunday and can be checked off from Monday even if an anchor is midweek', () => {
  const job = { frequency: 'weekly', calendarDue: '2026-12-02', nextDueDate: '2026-12-02' };
  for (const [date, status, allowed] of [
    ['2026-11-29', 'week', false],
    ['2026-11-30', 'week', true],
    ['2026-12-06', 'today', true],
    ['2026-12-07', 'overdue', true]
  ]) {
    const view = Today.describe(job, at(date));
    assert.equal(view.displayDue, '2026-12-06', date);
    assert.equal(view.status, status, date);
    assert.equal(view.canCheckOff, allowed, date);
    assert.equal(view.nextDueDate, '2026-12-02', date);
  }
});

test('group sorts nearby jobs and retains every later assignment in Upcoming', () => {
  const now = new Date('2026-12-02T05:30:00Z'); // Still Dec 1 in Chicago
  const jobs = [
    { dueDate: '2026-12-01', equipmentLabel: 'Z', title: 'Z' },
    { dueDate: '2026-12-01', fieldLabel: 'A', title: 'A' },
    { frequency: 'weekly', calendarDue: '2026-11-23', title: 'Late' },
    { frequency: 'weekly', calendarDue: '2026-11-30', title: 'Current week' },
    { ...monthly, title: 'Current month' },
    { calendarDue: '2026-12-08', title: 'Edge' },
    { calendarDue: '2026-12-09', title: 'Later' },
    { frequency: 'one-time', title: 'Needs date' },
    { frequency: 'one-time', dueDate: '2026-12-01', completed: true, title: 'Already done' }
  ];
  const groups = Today.group(jobs, now);
  const titles = key => groups[key].map(job => job.title);
  assert.deepEqual(titles('overdue'), ['Late']);
  assert.deepEqual(titles('today'), ['A', 'Z']);
  assert.deepEqual(titles('week'), ['Current week', 'Edge']);
  assert.deepEqual(titles('later'), ['Later', 'Current month']);
  assert.deepEqual(titles('unscheduled'), ['Needs date']);
  assert.equal(Today.describe(jobs[0], at('2026-11-30')).canCheckOff, true, 'One-time jobs still allow early check-off');
  assert.equal(Today.formatDue('2026-12-31'), 'Thu, Dec 31, 2026');
  assert.equal(Today.formatDue('2026-02-30'), '');
});

test('hour thresholds are retained but engine-hour warnings are not calendar dates', () => {
  const now = new Date();
  const job = { frequency: 'hours', lastDoneHours: 100, intervalHours: 50 };
  const status = engineHours => Today.describe({ ...job, engineHours }, now).status;
  assert.equal(status(null), 'unavailable');
  assert.equal(status(144.99), 'serviceLater');
  assert.equal(status(145), 'serviceSoon');
  assert.equal(status(150), 'overdue');
  assert.equal(status(151), 'overdue');
  const groups = Today.group([{ ...job, engineHours: 145 }], now);
  assert.equal(groups.today.length, 0);
  assert.equal(groups.serviceSoon.length, 1);
});
