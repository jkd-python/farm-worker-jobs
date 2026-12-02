const test = require('node:test');
const assert = require('node:assert/strict');
const Today = require('../docs/today');

test('Today uses Chicago dates and sorts by date, then location', () => {
  const now = new Date('2026-12-02T05:30:00Z');
  const jobs = [
    { dueDate: '2026-12-01', equipmentLabel: 'Z', title: 'Z' },
    { dueDate: '2026-12-01', fieldLabel: 'A', title: 'A' },
    { frequency: 'weekly', calendarDue: '2026-11-23', title: 'Late' },
    { frequency: 'weekly', calendarDue: '2026-11-30', title: 'Current week' },
    { frequency: 'monthly', calendarDue: '2026-12-01', title: 'Current month' },
    { calendarDue: '2026-12-08', title: 'Edge' },
    { calendarDue: '2026-12-09', title: 'Later' }
  ];
  const groups = Today.group(jobs, now);
  assert.deepEqual(groups.overdue.map(job => job.title), ['Late']);
  assert.deepEqual(groups.today.map(job => job.title), ['A', 'Z', 'Current week', 'Current month']);
  assert.deepEqual(groups.week.map(job => job.title), ['Edge']);
});

test('hour thresholds and missing telemetry', () => {
  const now = new Date();
  const job = { frequency: 'hours', lastDoneHours: 100, intervalHours: 50 };
  const status = engineHours => Today.describe({ ...job, engineHours }, now).status;
  assert.equal(status(null), 'unavailable');
  assert.equal(status(144.99), 'later');
  assert.equal(status(145), 'today');
  assert.equal(status(150), 'overdue');
  assert.equal(status(151), 'overdue');
});
