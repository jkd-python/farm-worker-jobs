const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const docs = path.join(__dirname, '../docs');
const html = fs.readFileSync(path.join(docs, 'index.html'), 'utf8');
const versionJs = fs.readFileSync(path.join(docs, 'version.js'), 'utf8');
const sw = fs.readFileSync(path.join(docs, 'sw.js'), 'utf8');
const release = html.match(/<meta name="farm-jobs-release" content="([0-9.]+)">/)[1];
const scope = 'https://farm.test/farm-worker-jobs/';

function setupWorker(versionHtml = html, redirected = false) {
  const listeners = {};
  const requested = [];
  const deleted = [];
  const cached = [];
  let activated = false;
  const data = { redirected, text: async () => versionHtml };
  const cache = {
    addAll: async (requests) => requested.push(...requests),
    match: async (request) => {
      const href = String(request.url || request);
      cached.push(href);
      if (href === scope) return data;
    }
  };
  const self = {
    location: new URL(scope + 'sw.js'),
    registration: { scope },
    addEventListener: (event, fn) => { listeners[event] = fn; },
    skipWaiting: () => { activated = true; },
    clients: { claim: async () => {} }
  };
  const caches = {
    open: async () => cache,
    keys: async () => ['another-site', 'farm-jobs-v10', 'farm-jobs-v' + release],
    delete: async name => deleted.push(name)
  };
  vm.runInNewContext(sw, {
    URL, self, caches,
    Request: class { constructor(url, opts) { this.url = url; this.cache = opts.cache; this.redirect = opts.redirect; } },
    fetch: async () => { throw new Error('offline'); }
  });
  return {
    requested, deleted, cached,
    didActivate: () => activated,
    lifecycle(event) {
      let result;
      listeners[event]({ waitUntil(promise) { result = promise; } });
      return result;
    },
    getRequest(url, mode = 'cors') {
      let result;
      listeners.fetch({ request: { method: 'GET', url, mode }, respondWith(promise) { result = promise; } });
      return result;
    },
  };
}

test('offline shell labels its own release and precaches matching versioned resources', async () => {
  assert.match(html, new RegExp('<small>Farm Jobs v' + release.replaceAll('.', '\\.') + '</small>'));
  const worker = setupWorker();
  await worker.lifecycle('install');
  assert.equal(worker.didActivate(), true);
  const requests = worker.requested.map(x => x.url);
  for (const name of ['app.js', 'today.js', 'config.js', 'styles.css', 'version.js']) {
    assert.ok(html.includes('="' + name + '?v=' + release + '"'), name);
    assert.ok(requests.includes('./' + name + '?v=' + release), name);
  }
  assert.ok(worker.requested.every(x => x.cache === 'reload' && x.redirect === 'error'));
  assert.ok(requests.includes(scope));
  assert.ok(!requests.includes('./index.html'), 'Cloudflare redirects index.html');
  const shell = await worker.getRequest(scope, 'navigate');
  assert.equal(await shell.text(), html);
  assert.equal(await (await worker.getRequest(scope + 'index.html', 'navigate')).text(), html);
  assert.equal(worker.getRequest(scope + '?release-check=1'), undefined, 'canonical release check must reach the network');
  assert.equal(worker.getRequest(scope + 'index.html?release-check=1'), undefined, 'latest release must bypass the cache');
  await worker.lifecycle('activate');
  assert.deepEqual(worker.deleted, ['farm-jobs-v10']);
});

test('a redirected cached shell cannot activate or be served to a navigation', async () => {
  const worker = setupWorker(html, true);
  await assert.rejects(worker.lifecycle('install'), /direct cached shell/);
  assert.equal(worker.didActivate(), false);
  await assert.rejects(worker.getRequest(scope, 'navigate'), /offline/);
});

test('mismatched server HTML cannot activate a release', async () => {
  const worker = setupWorker(html.replace(release, '0.0.1'));
  await assert.rejects(worker.lifecycle('install'), /not in sync/);
  assert.equal(worker.didActivate(), false);
});

function setupPage(remote) {
  const status = { hidden: true, textContent: '' };
  const listeners = {};
  const fetches = [];
  let updateRequests = 0;
  const navigator = {
    onLine: false,
    serviceWorker: {
      getRegistration: async () => ({ update: async () => { updateRequests++; } })
    }
  };
  const document = {
    baseURI: scope,
    querySelector: () => ({ content: release }),
    getElementById: () => status,
    addEventListener: (name, handler) => { listeners[name] = handler; }
  };
  vm.runInNewContext(versionJs, {
    URL, navigator, document,
    window: { addEventListener: (name, handler) => { listeners[name] = handler; } },
    DOMParser: class {
      parseFromString(value) { return { querySelector: () => value ? { content: value } : null }; }
    },
    fetch: async (url, options) => {
      fetches.push([url, options.cache]);
      return { ok: true, text: async () => remote };
    }
  });
  return { navigator, status, listeners, fetches, updateRequests: () => updateRequests };
}

test('latest release notice activates when online and never replaces the running label', async () => {
  const major = Number(release.split('.')[0]);
  const next = (major + 1) + '.0.0';
  const page = setupPage(next);
  assert.equal(page.fetches.length, 0);
  assert.equal(page.status.hidden, true);
  page.navigator.onLine = true;
  page.listeners.online();
  await new Promise(setImmediate);
  assert.deepEqual(page.fetches, [[scope + '?release-check=1', 'no-store']]);
  assert.equal(page.status.hidden, false);
  assert.ok(page.status.textContent.includes('Update available (v' + next + ')'));
  assert.equal(page.updateRequests(), 1);
  page.navigator.onLine = false;
  page.listeners.offline();
  assert.equal(page.status.hidden, true);
});

test('same, older, and invalid release markers do not show an update', async () => {
  for (const marker of [release, '0.0.0', 'not a version', null]) {
    const page = setupPage(marker);
    page.navigator.onLine = true;
    page.listeners.online();
    await new Promise(setImmediate);
    assert.equal(page.status.hidden, true);
    assert.equal(page.updateRequests(), 0);
  }
});

test('service worker shows count-only alerts and ignores a signed-out worker', async () => {
  const listeners = {}, shown = [], opened = [];
  const self = {
    registration: { scope, showNotification: async (title, details) => shown.push([title, details]) },
    addEventListener: (name, fn) => { listeners[name] = fn; },
    clients: { matchAll: async () => [], openWindow: async url => { opened.push(url); } }
  };
  const c = vm.createContext({ URL, self });
  vm.runInContext(sw,c);
  let binding = { install:'a'.repeat(32), assignment:true, morning:true };
  c.readAlertBinding = async () => binding;
  function fire(name, fields) {
    let ran;
    listeners[name]({ ...fields, waitUntil: promise => { ran = promise; } });
    return ran;
  }
  const payload = { install: binding.install, kind:'assignment', count:1, job:'j_abc', title:'Private job name' };
  await fire('push',{data:{json:()=>payload}});
  assert.equal(shown[0][0],'Farm Jobs');
  assert.equal(shown[0][1].body,'1 new job');
  assert.equal(JSON.stringify(shown).includes('Private job name'),false);
  const notification = { close() {}, data:shown[0][1].data };
  await fire('notificationclick',{notification});
  assert.equal(opened[0],scope+'#/job/j_abc');
  binding = null;
  await fire('push',{data:{json:()=>payload}});
  assert.equal(shown.length,1);
  await fire('notificationclick',{notification});
  assert.equal(opened[1],scope+'#/');
});

test('evening push shows only approved counts and opens the admin digest without switching accounts', async () => {
  const handlers={},shown=[],opened=[];
  const self={
    registration:{scope,showNotification:async (title,details) => shown.push([title,details])},
    addEventListener:(name,fn)=>{handlers[name]=fn;},
    clients:{matchAll:async()=>[],openWindow:async url=>opened.push(url)}
  };
  const ctx=vm.createContext({URL,self});
  vm.runInContext(sw,ctx);
  const install='a'.repeat(32);
  let binding={install,evening:true};
  ctx.readAlertBinding=async()=>binding;
  function event(type,data) {let p;handlers[type]({...data,waitUntil:promise=>{p=promise;}});return p;}
  await event('push',{data:{json:()=>({install,kind:'evening',count:5,completed:3,attention:2,cleared:0,title:'private title'})}});
  assert.equal(shown[0][1].body,'3 completed, 2 need attention');
  assert.equal(JSON.stringify(shown).includes('private title'),false);
  await event('push',{data:{json:()=>({install,kind:'evening',count:1,completed:0,attention:0,cleared:1})}});
  assert.equal(shown[1][1].body,'1 block cleared');
  const notification={close(){},data:shown[0][1].data};
  await event('notificationclick',{notification});
  assert.equal(opened[0],scope+'#/admin/digest');
  binding={install,evening:false};
  await event('notificationclick',{notification});
  assert.equal(opened[1],scope+'#/');
});
