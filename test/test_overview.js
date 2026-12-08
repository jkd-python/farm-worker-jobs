const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Overview = require('../docs/overview');
const Today = require('../docs/today');

test('the default and previous week are Monday to Sunday in Chicago through DST', () => {
  assert.deepEqual(Overview.week(new Date('2026-03-09T04:59:59Z'), false),
    {from:'2026-03-02',to:'2026-03-08'});
  assert.deepEqual(Overview.week(new Date('2026-03-09T05:00:00Z'),false),
    {from:'2026-03-09',to:'2026-03-15'});
  assert.deepEqual(Overview.week(new Date('2026-03-09T05:00:00Z'),true),
    {from:'2026-03-02',to:'2026-03-08'});
  assert.equal(Overview.validRange('2026-02-29','2026-03-09'),false);
  assert.equal(Overview.validRange('2026-03-10','2026-03-09'),false);
});

test('overdue and blocked are subsets, not totals to add; completed or inactive excluded', () => {
  const jobs=[
    {active:true,frequency:'one-time',dueDate:'2026-12-01',blocked:true},
    {active:true,frequency:'one-time',dueDate:'2026-12-25'},
    {active:true,frequency:'one-time',dueDate:'2026-12-01',completed:true},
    {active:false,frequency:'one-time',dueDate:'2026-12-01',blocked:true}
  ];
  assert.deepEqual(Overview.snapshot(jobs,new Date('2026-12-04T12:00:00Z'),Today.describe),
    {open:2,overdue:1,blocked:1});
});

test('long completion lists can show every result on the page without an export', () => {
  const rows = Array.from({length:253}, (_, i) => ({job:'Job ' + (i + 1)}));
  assert.deepEqual(Overview.page(null, Overview.pageSize), {rows:[], remaining:0});
  const first = Overview.page(rows, Overview.pageSize);
  assert.equal(first.rows.length, 100);
  assert.equal(first.remaining, 153);
  const next = Overview.page(rows, 2 * Overview.pageSize);
  assert.equal(next.rows[199].job, 'Job 200');
  assert.equal(next.remaining, 53);
  assert.deepEqual(Overview.page(rows, 3 * Overview.pageSize), {rows, remaining:0});
  assert.equal(Overview.csv, undefined);
  const app = fs.readFileSync(path.join(__dirname,'../docs/app.js'),'utf8');
  assert.doesNotMatch(app, /downloadOverview|text\/csv|Download completion CSV/i);
  assert.match(app, /Show more completions/);
});

test('offline asset list and HTML load the same version of the overview', () => {
  const html=fs.readFileSync(path.join(__dirname,'../docs/index.html'),'utf8');
  const sw=fs.readFileSync(path.join(__dirname,'../docs/sw.js'),'utf8');
  const version=html.match(/<meta name="farm-jobs-release" content="([\d.]+)">/)[1];
  assert.ok(html.includes('overview.js?v='+version));
  assert.ok(sw.includes("'overview.js'"));
});
