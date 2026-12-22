const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Today = require('../docs/today');

const ed = fs.readFileSync(path.join(__dirname, '../docs/app.js'), 'utf8');
const end = /\s+boot\(\);\s*\}\)\(\);\s*$/;
assert.match(ed, end);
const source = ed.replace(end, [
  '',
  '  globalThis.harness = { route, screen, header, shell, freshOverview, state, alertUi, alertCtx };',
  '})();',
].join('\n'));

function node(tag) {
  return { tag, attrs: {}, children: [], textContent: '',
    setAttribute(key, value) { this.attrs[key] = value; },
    appendChild(child) { this.children.push(child); },
    addEventListener() {},
  };
}
function flatten(n) { return [n].concat(...(n.children || []).map(flatten)); }
function allText(n) { return flatten(n).map(x => x.textContent).join(' '); }
function setup(role = 'worker') {
  const context = vm.createContext({
    Today, AdminOverview: require('../docs/overview'), location: { hash: '#/' },
    window: { FARM_JOBS_API_URL: 'https://mock.invalid/api', crypto: { getRandomValues() {} } },
    navigator: { onLine: true, serviceWorker: {} },
    Notification: {}, PushManager: {}, localStorage: { length: 0 },
    document: { createElement: node, createTextNode: textContent => ({ textContent }) },
  });
  vm.runInContext(source, context);
  const h = context.harness;
  h.state.worker = { id: 'test-worker', name: 'Test Worker', role };
  h.state.db = {};
  h.state.roster = [];
  h.alertUi.ready = true;
  h.alertUi.publicKey = 'B' + 'a'.repeat(86);
  h.alertCtx.workerIds = ['test-worker'];
  h.alertCtx.binding = { install: 'test-install', assignment: true, morning: false };
  return { ...h, navigate(hash) { context.location.hash = hash; return h.screen(h.route()); } };
}

test('My Jobs, Upcoming and the due-today notification link do not render alert controls', () => {
  const ui = setup();
  for (const [hash, title] of [['#/', 'Today'], ['#/upcoming', 'Upcoming'], ['#/due-today', 'Today']]) {
    const view = ui.navigate(hash);
    assert.equal(flatten(view).find(n => n.tag === 'h2').textContent, title);
    assert.doesNotMatch(allText(view), /Alerts|Morning summary|New assignment/);
  }
});

test('Settings is reachable from navigation and renders the existing independent opt-in choices', () => {
  const ui = setup();
  const view = ui.navigate('#/settings');
  const link = flatten(ui.header(ui.route())).find(n => n.attrs?.href === '#/settings');
  assert.equal(link.textContent, 'Settings');
  assert.equal(link.attrs['aria-current'], 'page');
  assert.match(allText(view), /Settings.*Alerts.*New assignment.*Morning summary/);
  const switches = flatten(view).filter(n => n.attrs?.role === 'switch');
  assert.deepEqual(switches.map(n => n.checked), [true, false]);
  ui.state.online = false;
  const offline = flatten(ui.navigate('#/settings')).filter(n => n.attrs?.role === 'switch');
  assert.deepEqual(offline.map(n => [n.checked, n.disabled]), [[true, true], [false, true]]);
});

test('shared workers and signed-in admins cannot opt in on Settings', () => {
  const shared = setup();
  shared.alertCtx.shared = true;
  const sharedView = shared.navigate('#/settings');
  assert.match(allText(sharedView), /Alerts stay off on shared devices/);
  assert.equal(flatten(sharedView).filter(n => n.attrs?.role === 'switch').length, 0);
  const admin = setup('admin').navigate('#/settings');
  assert.match(allText(admin), /sign in as a worker/);
  assert.equal(flatten(admin).filter(n => n.attrs?.role === 'switch').length, 0);
});

for (const role of ['admin', 'worker']) {
  const admin = role === 'admin';
  test(role + ' navigation, Settings and job cards', () => {
    const ui = setup(role);
    const header = ui.header(ui.route());
    assert.deepEqual(flatten(header).filter(n => n.tag === 'a').map(n => n.textContent),
      admin ? ['All jobs', 'Upcoming', 'Admin', 'Settings'] : ['My jobs', 'Upcoming', 'Settings']);
    assert.doesNotMatch(allText(header), /Not you/);
    ui.alertCtx.binding = null;
    const settings = ui.navigate('#/settings');
    assert.equal(settings.children.at(-1).textContent, 'Not you?');
    if (!admin) assert.equal(flatten(settings).filter(n => n.className === 'check').length, 3);
    for (const name of ['home', 'upcoming', 'settings']) {
      const page = ui.shell({ name });
      assert.ok(!flatten(page).some(n => n.className === 'admin-tabs'));
      if (name !== 'settings') assert.equal(flatten(page).find(n => n.textContent === 'Refresh').className, 'text-button');
    }
    const job = { jobId: 'j', title: 'Fix', assignees: 'b,missing,a' };
    delete ui.state.jobs.workers;
    ui.state.jobs.items = [job];
    const card = () => allText(flatten(ui.navigate('#/upcoming')).find(n => n.attrs?.href === '#/job/j'));
    if (admin) assert.match(card(), /Unassigned/);
    ui.state.jobs.workers = [{ workerId: 'a', name: 'Al' }, { workerId: 'b', name: 'Bo' }];
    if (admin) assert.match(card(), /Fix For: Bo, Al/);
    else assert.doesNotMatch(card(), /For:|Unassigned/);
    job.assignees = '';
    if (admin) assert.match(card(), /Unassigned/);
  });

  test(role + ' job return link and completion controls', () => {
    const ui = setup(role);
    const back = admin ? '‹ Back to all jobs' : '‹ Back to my jobs';
    assert.match(allText(ui.navigate('#/job/j')), new RegExp(back));
    ui.state.jobs.items = [{ jobId: 'j', frequency: 'hours' }];
    const page = ui.navigate('#/job/j');
    assert.equal(page.children[0].textContent, back);
    assert.equal(page.children[0].attrs.href, '#/');
    const form = flatten(page).find(n => n.tag === 'form' && allText(n).includes('Check off'));
    const controls = form.children.map(n => n.attrs.name || n.textContent).filter(Boolean);
    assert.deepEqual(controls, [...(admin ? ['Hours at completion', 'hoursAtCompletion'] : []),
      'Check off', 'Note', 'note', 'Photo', 'photo']);
  });
}

test('admin tabs mark the active section and history and device settings start closed', () => {
  const ui = setup('admin');
  ui.state.admin = { jobs: [], workers: [{ name: 'Bo' }], blockHistory: [], completions: [{ jobTitle: 'Fix' }],
    fields: [], equipment: [], sync: {} };
  ui.state.devices = {};
  ui.state.overview = { ...ui.freshOverview(), rows: [] };
  for (const [name, label] of Object.entries({ adminJobs: 'Jobs', editJob: 'Jobs', people: 'People',
    editPerson: 'People', lists: 'Lists' })) {
    const page = ui.shell({ name });
    if (name === 'adminJobs') assert.match(allText(page), /0 completions/);
    const tabs = page.children[1];
    assert.equal(tabs.className, 'admin-tabs');
    assert.equal(tabs.attrs['aria-label'], 'Admin');
    assert.deepEqual(flatten(page).filter(n => n.attrs?.['aria-current'] === 'page').map(n => n.textContent), ['Admin', label]);
  }
  for (const [route, titles] of [['jobs', ['Recent block reports (0)', 'Recent check-offs (1)']],
    ['people', ['Crew device approval']]]) {
    const page = ui.navigate('#/admin/' + route);
    const panels = page.children.filter(n => n.tag === 'details');
    assert.deepEqual(panels.map(n => n.children[0].textContent), titles);
    assert.ok(panels.every(n => !('open' in n.attrs) && n.children[0].tag === 'summary'));
    if (route === 'people') assert.match(allText(page), /Add a person.*Bo.*Crew device approval/);
    else assert.match(allText(page), /None yet.*Fix/);
  }
});
