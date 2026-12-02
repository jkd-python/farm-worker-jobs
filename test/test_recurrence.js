const test = require('node:test');
const assert = require('node:assert/strict');
const Recurrence = require('../apps-script/Recurrence.js');

test('Chicago midnight keeps the calendar date across CST, CDT, and the 2026 DST edges', () => {
  assert.equal(Recurrence.atChicago(2026, 12, 7, 0, 0, 0).toISOString(), '2026-12-07T06:00:00.000Z');
  assert.equal(Recurrence.atChicago(2026, 7, 15, 0, 0, 0).toISOString(), '2026-07-15T05:00:00.000Z');
  assert.equal(Recurrence.atChicago(2026, 3, 8, 0, 0, 0).toISOString(), '2026-03-08T06:00:00.000Z');
  assert.equal(Recurrence.atChicago(2026, 3, 9, 0, 0, 0).toISOString(), '2026-03-09T05:00:00.000Z');
  assert.equal(Recurrence.atChicago(2026, 11, 1, 0, 0, 0).toISOString(), '2026-11-01T05:00:00.000Z');
  assert.equal(Recurrence.atChicago(2026, 11, 2, 0, 0, 0).toISOString(), '2026-11-02T06:00:00.000Z');
});

test('format uses the Chicago calendar date, not the UTC date', () => {
  const evening = Recurrence.atChicago(2026, 12, 7, 22, 0, 0);
  assert.equal(evening.toISOString().slice(0, 10), '2026-12-08');
  assert.equal(Recurrence.formatYMD(evening), '2026-12-07');
  assert.equal(Recurrence.formatYMD(Recurrence.periodStart('weekly', evening)), '2026-12-07');

  const earlyUtc = new Date('2026-12-07T00:30:00.000Z');
  assert.equal(Recurrence.formatYMD(earlyUtc), '2026-12-06');
  assert.equal(Recurrence.formatYMD(Recurrence.periodStart('weekly', earlyUtc)), '2026-11-30');
});

test('sheet date cells become the intended due date', () => {
  assert.equal(Recurrence.dateCellToDue('2026-12-07'), '2026-12-07');
  assert.equal(Recurrence.dateCellToDue(new Date('2026-12-07T00:00:00.000Z')), '2026-12-07');
  assert.equal(Recurrence.dateCellToDue(new Date('2026-12-08T04:00:00.000Z')), '2026-12-07');
  assert.equal(Recurrence.dateCellToDue(''), '');
});

test('acceptance 4: a weekly job completed this week is due next Monday and not again this week', () => {
  const completed = Recurrence.atChicago(2026, 12, 2, 15, 0, 0);
  const next = Recurrence.nextDueAfterCompletion('weekly', completed, '2026-11-30');
  assert.equal(next, '2026-12-07');
  assert.equal(Recurrence.classifyJob('weekly', next, completed), 'upcoming');
  assert.equal(Recurrence.classifyJob('weekly', next, Recurrence.atChicago(2026, 12, 6, 23, 59, 59)), 'upcoming');
  assert.equal(Recurrence.classifyJob('weekly', next, Recurrence.atChicago(2026, 12, 7, 0, 0, 0)), 'due');
});

test('acceptance 5: a monthly job completed this month is due on the first of the next month', () => {
  const completed = Recurrence.atChicago(2026, 12, 15, 9, 30, 0);
  const next = Recurrence.nextDueAfterCompletion('monthly', completed, '2026-12-01');
  assert.equal(next, '2027-01-01');
  assert.equal(Recurrence.classifyJob('monthly', next, completed), 'upcoming');
  assert.equal(Recurrence.classifyJob('monthly', next, Recurrence.atChicago(2026, 12, 31, 23, 0, 0)), 'upcoming');
  assert.equal(Recurrence.classifyJob('monthly', next, Recurrence.atChicago(2027, 1, 1, 0, 0, 0)), 'due');
});

test('a missed job stays overdue until it is checked off', () => {
  const now = Recurrence.atChicago(2026, 12, 2, 10, 0, 0);
  assert.equal(Recurrence.classifyJob('weekly', '2026-11-16', now), 'overdue');
  assert.equal(Recurrence.classifyJob('monthly', '2026-11-01', now), 'overdue');
  assert.equal(Recurrence.classifyJob('weekly', '2026-11-30', now), 'due');
});

test('an overdue completion covers only that period, then the next one is scheduled', () => {
  const when = Recurrence.atChicago(2026, 12, 2, 10, 0, 0);
  const once = Recurrence.nextDueAfterCompletion('weekly', when, '2026-11-16');
  assert.equal(once, '2026-11-23');
  assert.equal(Recurrence.classifyJob('weekly', once, when), 'overdue');

  const twice = Recurrence.nextDueAfterCompletion('weekly', when, once);
  assert.equal(twice, '2026-11-30');
  assert.equal(Recurrence.classifyJob('weekly', twice, when), 'due');

  const current = Recurrence.nextDueAfterCompletion('weekly', when, twice);
  assert.equal(current, '2026-12-07');
  assert.equal(Recurrence.classifyJob('weekly', current, when), 'upcoming');
});

test('a second completion in the same period does not skip a future period', () => {
  const first = Recurrence.nextDueAfterCompletion('weekly', Recurrence.atChicago(2026, 12, 2, 10, 0, 0), '2026-11-30');
  assert.equal(first, '2026-12-07');
  const second = Recurrence.nextDueAfterCompletion('weekly', Recurrence.atChicago(2026, 12, 3, 18, 0, 0), first);
  assert.equal(second, '2026-12-07');

  const monthFirst = Recurrence.nextDueAfterCompletion('monthly', Recurrence.atChicago(2026, 12, 10, 8, 0, 0), '2026-12-01');
  assert.equal(monthFirst, '2027-01-01');
  const monthSecond = Recurrence.nextDueAfterCompletion('monthly', Recurrence.atChicago(2026, 12, 20, 8, 0, 0), monthFirst);
  assert.equal(monthSecond, '2027-01-01');
});

test('weekly boundaries are Monday 00:00 through Sunday in Chicago, including across DST', () => {
  const sundayNight = Recurrence.atChicago(2026, 12, 6, 23, 59, 59);
  assert.equal(Recurrence.formatYMD(Recurrence.periodStart('weekly', sundayNight)), '2026-11-30');
  const monday = Recurrence.atChicago(2026, 12, 7, 0, 0, 0);
  assert.equal(Recurrence.formatYMD(Recurrence.periodStart('weekly', monday)), '2026-12-07');

  const beforeSpring = Recurrence.atChicago(2026, 3, 8, 23, 30, 0);
  assert.equal(Recurrence.nextDueAfterCompletion('weekly', beforeSpring, '2026-03-02'), '2026-03-09');
  assert.equal(Recurrence.classifyJob('weekly', '2026-03-09', beforeSpring), 'upcoming');
  assert.equal(Recurrence.classifyJob('weekly', '2026-03-09', Recurrence.atChicago(2026, 3, 9, 0, 0, 0)), 'due');

  const fallSunday = Recurrence.atChicago(2026, 11, 1, 23, 30, 0);
  assert.equal(Recurrence.formatYMD(Recurrence.periodStart('weekly', fallSunday)), '2026-10-26');
  assert.equal(Recurrence.nextDueAfterCompletion('weekly', fallSunday, '2026-10-26'), '2026-11-02');
});

test('month edges, including a leap day, schedule the first of the next month', () => {
  assert.equal(
    Recurrence.nextDueAfterCompletion('monthly', Recurrence.atChicago(2026, 1, 31, 21, 0, 0), '2026-01-01'),
    '2026-02-01'
  );
  assert.equal(
    Recurrence.nextDueAfterCompletion('monthly', Recurrence.atChicago(2026, 12, 31, 23, 59, 0), '2026-12-01'),
    '2027-01-01'
  );
  assert.equal(
    Recurrence.nextDueAfterCompletion('monthly', Recurrence.atChicago(2028, 2, 29, 12, 0, 0), '2028-02-01'),
    '2028-03-01'
  );
  const late = Recurrence.atChicago(2027, 2, 2, 8, 0, 0);
  const onlyDecember = Recurrence.nextDueAfterCompletion('monthly', late, '2026-12-01');
  assert.equal(onlyDecember, '2027-01-01');
  assert.equal(Recurrence.classifyJob('monthly', onlyDecember, late), 'overdue');
});

test('completing exactly at the next Monday covers the overdue week only', () => {
  const monday = Recurrence.atChicago(2026, 12, 7, 0, 0, 0);
  const next = Recurrence.nextDueAfterCompletion('weekly', monday, '2026-11-30');
  assert.equal(next, '2026-12-07');
  assert.equal(Recurrence.classifyJob('weekly', next, monday), 'due');
});

test('a blank NextDueDate is due now and one completion schedules the following period', () => {
  const when = Recurrence.atChicago(2026, 12, 2, 12, 0, 0);
  assert.equal(Recurrence.classifyJob('weekly', '', when), 'due');
  assert.equal(Recurrence.nextDueAfterCompletion('weekly', when, ''), '2026-12-07');
});

test('a retried completion does not advance the due date again', () => {
  const completed = Recurrence.atChicago(2026, 11, 18, 10, 0, 0);
  const first = Recurrence.applyCompletion('weekly', completed, '2026-11-16', false);
  assert.equal(first.nextDueDate, '2026-11-23');
  assert.equal(first.changed, true);
  const again = Recurrence.applyCompletion('weekly', completed, first.nextDueDate, true);
  assert.equal(again.nextDueDate, '2026-11-23');
  assert.equal(again.changed, false);
});

test('changing frequency does not skip a period and undoing restores the date', () => {
  assert.equal(Recurrence.dueDateForFrequencyChange('monthly', '2026-11-30'), '2026-12-01');
  assert.equal(Recurrence.dueDateForFrequencyChange('weekly', '2026-12-01'), '2026-12-01');
  assert.equal(Recurrence.dueDateForFrequencyChange('monthly', '2026-12-01'), '2026-12-01');
});

test('check-off and sync times display in Central', () => {
  assert.equal(Recurrence.formatChicagoDisplay('2026-12-02T00:37:00.000Z'), 'Dec 1, 6:37 PM');
  assert.equal(Recurrence.formatChicagoDisplay('2026-07-15T17:00:00.000Z'), 'Jul 15, 12:00 PM');
  assert.equal(Recurrence.formatChicagoDisplay(''), '');
});

test('sign-in names keep a last initial and disambiguate collisions', () => {
  assert.equal(Recurrence.displayName('Jon Dickson'), 'Jon D.');
  assert.equal(Recurrence.displayName('Sam'), 'Sam');
  assert.equal(Recurrence.displayName('Test Worker 1'), 'Test W.');
  const mixed = Recurrence.pickerLabels([
    { workerId: 'w2', name: 'Test Worker' },
    { workerId: 'w1', name: 'Test Wilson' }
  ]);
  const mixedById = {};
  mixed.forEach(function (item) { mixedById[item.workerId] = item.name; });
  assert.equal(mixedById.w1, 'Test W.');
  assert.equal(mixedById.w2, 'Test W. (2)');
  const same = Recurrence.pickerLabels([
    { workerId: 'b', name: 'Test Worker' },
    { workerId: 'a', name: 'Test Worker' }
  ]);
  const sameById = {};
  same.forEach(function (item) { sameById[item.workerId] = item.name; });
  assert.equal(sameById.a, 'Test W.');
  assert.equal(sameById.b, 'Test W. (2)');
});

test('a completion id from another worker is refused', () => {
  assert.deepEqual(
    Recurrence.sameWorkerCompletion({ workerId: 'w_b', jobId: 'j1' }, 'w_a', 'j1').ok,
    false
  );
  assert.equal(
    Recurrence.sameWorkerCompletion({ workerId: 'w_a', jobId: 'j1' }, 'w_a', 'j1').duplicate,
    true
  );
});

test('the signed-in worker sees only their own due and overdue jobs', () => {
  const now = Recurrence.atChicago(2026, 12, 2, 12, 0, 0);
  const jobs = [
    { jobId: '1', title: 'Grease planter', frequency: 'weekly', assignees: 'w1', active: true, nextDueDate: '2026-11-30' },
    { jobId: '2', title: 'Other worker', frequency: 'weekly', assignees: 'w2', active: true, nextDueDate: '2026-11-30' },
    { jobId: '3', title: 'Shop monthly', frequency: 'monthly', assignees: 'w1', active: true, nextDueDate: '2026-12-01' },
    { jobId: '4', title: 'Already done', frequency: 'weekly', assignees: 'w1', active: true, nextDueDate: '2026-12-07' },
    { jobId: '5', title: 'Old weekly', frequency: 'weekly', assignees: 'w1', active: 'TRUE', nextDueDate: '2026-11-23' },
    { jobId: '6', title: 'Paused', frequency: 'Weekly', assignees: 'w1', active: false, nextDueDate: '2026-11-30' }
  ];
  const view = Recurrence.selectWorkerJobs(jobs, 'w1', now);
  assert.deepEqual(view.week.map(function (job) { return job.jobId; }), ['5', '1']);
  assert.equal(view.week[0].status, 'overdue');
  assert.equal(view.week[1].status, 'due');
  assert.deepEqual(view.month.map(function (job) { return job.jobId; }), ['3']);
  assert.equal(Recurrence.selectWorkerJobs(jobs, 'w2', now).week.length, 1);
  assert.equal(Recurrence.selectWorkerJobs(jobs, 'w2', now).week[0].jobId, '2');
});

test('one-time dates are real calendar dates and stay due through Chicago midnight', () => {
  assert.equal(Recurrence.validDueDate('2026-02-29'), '');
  assert.equal(Recurrence.validDueDate('2028-02-29'), '2028-02-29');
  const job = { assignees: 'w1', active: true, frequency: 'one-time', dueDate: '2026-12-01' };
  const due = new Date('2026-12-02T05:59:59Z');
  const overdue = new Date('2026-12-02T06:00:00Z');
  assert.equal(Recurrence.selectWorkerJobs([job], 'w1', due).oneTime[0].status, 'due');
  assert.equal(Recurrence.selectWorkerJobs([job], 'w1', overdue).oneTime[0].status, 'overdue');
  assert.equal(Recurrence.selectWorkerJobs([job], 'w2', overdue).oneTime.length, 0);
  assert.equal(Recurrence.selectWorkerJobs([{ ...job, completed: true }], 'w1', overdue).oneTime.length, 0);
});

test('shared assignments match exact trimmed worker ids', () => {
  const job = { assignees: 'w1, w10, w1', active: true, frequency: 'weekly', nextDueDate: '2026-11-30' };
  const now = new Date('2026-12-01T12:00:00Z');
  assert.deepEqual(Recurrence.assigneeIds(job.assignees), ['w1', 'w10']);
  assert.equal(Recurrence.selectWorkerJobs([job], 'w1', now).week.length, 1);
  assert.equal(Recurrence.selectWorkerJobs([job], 'w10', now).week.length, 1);
  assert.equal(Recurrence.selectWorkerJobs([job], 'w', now).week.length, 0);
});
