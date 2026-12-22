(function () {
  var MAX_PHOTO = 3 * 1024 * 1024;
  var state = {
    db: null,
    token: '',
    worker: null,
    jobs: { items: [] },
    pending: [],
    blockNotices: [],
    online: navigator.onLine,
    notice: '',
    error: '',
    keepNotice: false,
    flushing: null,
    busy: false,
    admin: null,
    overview: null,
    adminLoading: false,
    adminFailed: false,
    previewUrl: '',
    picked: null,
    roster: null,
    rosterLoading: false,
    rosterFailed: false,
    enrollment: false,
    enrollmentLabel: '',
    devices: null,
    deviceLoading: false,
    deviceError: '',
    deviceBusy: false,
    deviceCode: null
  };

  function apiUrl() {
    var url = String(window.FARM_JOBS_API_URL || '').trim();
    if (!/^https:\/\//.test(url)) return '';
    return url;
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value == null ? '' : String(value);
      else if (key === 'htmlFor') node.htmlFor = value;
      else if (key === 'value') node.value = value == null ? '' : value;
      else if (key === 'checked') node.checked = !!value;
      else if (key === 'selected') { if (value) node.selected = true; }
      else if (key === 'hidden' || key === 'disabled') node[key] = !!value;
      else if (key.indexOf('on') === 0 && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (value != null && value !== false) node.setAttribute(key, value);
    });
    (children || []).forEach(function (child) {
      if (child == null || child === false) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function route() {
    var parts = location.hash.replace(/^#/, '').split('/').filter(Boolean);
    if (!parts.length) return { name: 'home' };
    if (parts[0] === 'upcoming') return { name: 'upcoming' };
    if (parts[0] === 'settings' && parts.length === 1) return { name: 'settings' };
    if (parts[0] === 'job' && parts[1]) return { name: 'job', id: decodeURIComponent(parts[1]) };
    if (parts[0] === 'admin' && parts[1] === 'jobs') return { name: 'adminJobs' };
    if (parts[0] === 'admin' && parts[1] === 'job') {
      return { name: 'editJob', id: parts[2] && parts[2] !== 'new' ? decodeURIComponent(parts[2]) : '' };
    }
    if (parts[0] === 'admin' && parts[1] === 'people') return { name: 'people' };
    if (parts[0] === 'admin' && parts[1] === 'person') {
      return { name: 'editPerson', id: parts[2] && parts[2] !== 'new' ? decodeURIComponent(parts[2]) : '' };
    }
    if (parts[0] === 'admin' && parts[1] === 'lists') return { name: 'lists' };
    return { name: 'home' };
  }

  function isAdmin() {
    return state.worker && state.worker.role === 'admin';
  }

  function myPending() {
    if (!state.worker) return [];
    return state.pending.filter(function (item) { return item.workerId === state.worker.id; });
  }

  function pendingFor(jobId) {
    var items = myPending();
    for (var i = 0; i < items.length; i++) {
      if (items[i].jobId === jobId) return items[i];
    }
    return null;
  }

  function bannerText() {
    var waiting = myPending().filter(function (item) { return !item.error; });
    var noun = waiting.some(function (item) { return !!item.kind; }) ? 'job update' : 'check-off';
    if (!state.online) {
      if (waiting.length) {
        return 'Offline. ' + waiting.length + ' ' + noun + (waiting.length === 1 ? '' : 's') + ' will sync within a minute of reconnecting.';
      }
      return 'Offline. You can still check jobs off. They sync when you reconnect.';
    }
    if (waiting.length) return 'Waiting to sync ' + waiting.length + ' ' + noun + (waiting.length === 1 ? '' : 's') + '.';
    return '';
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error('no indexedDB'));
        return;
      }
      var request = indexedDB.open('farm-jobs', 1);
      request.onupgradeneeded = function () {
        if (!request.result.objectStoreNames.contains('kv')) request.result.createObjectStore('kv');
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
    });
  }

  function idbGet(key) {
    return new Promise(function (resolve, reject) {
      if (!state.db) { resolve(null); return; }
      var request = state.db.transaction('kv', 'readonly').objectStore('kv').get(key);
      request.onsuccess = function () { resolve(request.result == null ? null : request.result); };
      request.onerror = function () { reject(request.error); };
    });
  }

  function idbSet(key, value) {
    return new Promise(function (resolve, reject) {
      if (!state.db) { resolve(); return; }
      var tx = state.db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
    });
  }

  function saveSession() {
    if (!state.token) return idbSet('session', null);
    return idbSet('session', { token: state.token, worker: state.worker });
  }

  function api(body) {
    var url = apiUrl();
    if (!url) return Promise.reject(new Error('Set the Apps Script URL in docs/config.js.'));
    return fetch(url, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(function (response) {
      return response.text();
    }).then(function (text) {
      var cleaned = String(text || '').replace(/^\)\]\}',?\n/, '');
      try {
        return JSON.parse(cleaned);
      } catch (err) {
        throw new Error('The server did not return JSON. Check that the web app is deployed as Anyone.');
      }
    });
  }

  function newId(prefix) {
    var alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
    var out = prefix;
    var bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    for (var j = 0; j < bytes.length; j++) out += alphabet[bytes[j] % alphabet.length];
    return out;
  }

  function registerSw() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
    navigator.serviceWorker.register('./sw.js').catch(function () {});
  }

  function updateBanner() {
    var node = document.querySelector('[data-banner]');
    if (!node) return;
    var text = bannerText();
    node.textContent = text;
    node.hidden = !text;
  }

  function render(force) {
    var active = document.activeElement;
    // The PIN field is focused on the sign-in screen. A refresh after a
    // correct PIN has to be allowed to leave that screen.
    var typing = !force && active && active.name !== 'pin' && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
    if (typing) {
      updateBanner();
      return;
    }
    var root = document.getElementById('app');
    clear(root);
    var current = route();
    if (current.name.indexOf('admin') === 0 || current.name === 'people' || current.name === 'editPerson' || current.name === 'editJob' || current.name === 'lists') {
      if (!isAdmin()) current = { name: 'home' };
    }
    root.appendChild(shell(current));
    if (location.hash === '#/due-today' && alertUi.jump !== location.hash) {
      var dueGroup = document.querySelector('.today-section.today');
      if (dueGroup && dueGroup.scrollIntoView) { alertUi.jump = location.hash; dueGroup.scrollIntoView(); }
    }
    var pin = document.querySelector('input[name="pin"]');
    if (pin) pin.focus();
  }

  function shell(current) {
    var kids = [header(current)];
    var tab = adminTab(current);
    if (tab) {
      kids.push(el('nav', { class: 'admin-tabs', 'aria-label': 'Admin' }, ['Jobs', 'People', 'Lists'].map(function (label) {
        return el('a', { href: '#/admin/' + label.toLowerCase(), text: label, 'aria-current': label === tab ? 'page' : null });
      })));
    }
    var banner = bannerText();
    if (banner) kids.push(el('div', { class: 'banner', 'data-banner': '1', text: banner }));
    else kids.push(el('div', { class: 'banner', 'data-banner': '1', hidden: true }));
    var blockUpdates = blockNoticeBanner();
    if (blockUpdates) kids.push(blockUpdates);
    if (state.notice) kids.push(el('div', { class: 'notice', text: state.notice }));
    if (state.error) kids.push(el('div', { class: 'error', text: state.error }));
    kids.push(screen(current));
    return el('main', { class: 'app' }, kids);
  }

  function adminTab(current) {
    return isAdmin() && { adminJobs: 'Jobs', editJob: 'Jobs', people: 'People', editPerson: 'People', lists: 'Lists' }[current.name];
  }

  function header(current) {
    var nav = [];
    if (state.worker) {
      nav.push(el('a', { href: '#/', text: isAdmin() ? 'All jobs' : 'My jobs', 'aria-current': current.name === 'home' ? 'page' : null }));
      nav.push(el('a', { href: '#/upcoming', text: 'Upcoming', 'aria-current': current.name === 'upcoming' ? 'page' : null }));
      if (isAdmin()) {
        nav.push(el('a', { href: '#/admin/jobs', text: 'Admin', 'aria-current': adminTab(current) ? 'page' : null }));
      }
      nav.push(el('a', { href: '#/settings', text: 'Settings', 'aria-current': current.name === 'settings' ? 'page' : null }));
    }
    return el('header', {}, [
      el('div', { class: 'header-inner' }, [
        el('img', { class: 'logo', src: 'logo.png', alt: 'Dickson Farm, Hunter, ND', width: '59', height: '52' }),
        state.worker ? el('p', { text: state.worker.name + (isAdmin() ? ' · admin' : '') }) : null,
        nav.length ? el('nav', {}, nav) : null
      ])
    ]);
  }

  function screen(current) {
    if (!apiUrl()) return setupScreen();
    if (state.enrollment && state.picked && state.picked.role === 'worker') return enrollmentScreen();
    if (!state.worker) return loginScreen();
    if (current.name === 'job') return jobScreen(current.id);
    if (current.name === 'upcoming') return homeScreen(true);
    if (current.name === 'settings') return settingsScreen();
    if (current.name === 'adminJobs') return adminJobsScreen();
    if (current.name === 'editJob') return editJobScreen(current.id);
    if (current.name === 'people') return peopleScreen();
    if (current.name === 'editPerson') return editPersonScreen(current.id);
    if (current.name === 'lists') return listsScreen();
    return homeScreen();
  }

  var expandedPanels = {};
  function adminPanel(key, title, content) {
    return el('details', {
      open: expandedPanels[key],
      onToggle: function (event) {
        if (event.target.isConnected) expandedPanels[key] = event.target.open;
      }
    }, [el('summary', { class: 'tap', text: title }), content]);
  }

  function settingsScreen() {
    return el('div', {}, [
      el('h2', { text: 'Settings' }),
      isAdmin() ? el('section', { class: 'card' }, [
        el('h3', { text: 'Alerts' }),
        el('p', { class: 'meta', text: 'To manage alerts, sign in as a worker on your personal device.' })
      ]) : alertsPanel(),
      el('button', { class: 'text-button', type: 'button', text: 'Not you?', onClick: function () { forgetWorker(); signOut(); } })
    ]);
  }

  function setupScreen() {
    return el('section', { class: 'setup' }, [
      el('h2', { text: 'Almost ready' }),
      el('p', { text: 'This phone app needs the Apps Script web app URL. Put it in docs/config.js as window.FARM_JOBS_API_URL, then reload. The README has the full deploy steps.' })
    ]);
  }

  function loadPicked() {
    try {
      var raw = localStorage.getItem('farm-jobs-worker');
      var picked = raw ? JSON.parse(raw) : null;
      return picked && picked.role ? picked : null;
    } catch (err) {
      return null;
    }
  }

  // Store credentials per person so the same browser can be shared safely.
  // This identifies an approved app installation, not the physical hardware.
  var volatileDeviceTokens = Object.create(null);

  function deviceKey(workerId) {
    return 'farm-jobs-device:' + encodeURIComponent(workerId);
  }

  function readDeviceToken(workerId) {
    var key = deviceKey(workerId);
    try { return localStorage.getItem(key) || volatileDeviceTokens[key] || ''; }
    catch (err) { return volatileDeviceTokens[key] || ''; }
  }

  function saveDeviceToken(workerId, token) {
    var key = deviceKey(workerId);
    volatileDeviceTokens[key] = token;
    try {
      localStorage.setItem(key, token);
      return true;
    } catch (err) { return false; }
  }

  function approvalRequired(result) {
    return result.code === 'DEVICE_APPROVAL_REQUIRED' || result.code === 'DEVICE_REVOKED';
  }

  function rememberWorker(worker) {
    state.enrollment = false;
    state.enrollmentLabel = '';
    state.picked = { workerId: worker.workerId, name: worker.name, role: worker.role };
    try { localStorage.setItem('farm-jobs-worker', JSON.stringify(state.picked)); } catch (err) {}
    if (worker.role === 'admin') render(true);
    else signIn('');
  }

  function forgetWorker() {
    state.enrollment = false;
    state.enrollmentLabel = '';
    state.picked = null;
    state.roster = null;
    state.rosterFailed = false;
    try { localStorage.removeItem('farm-jobs-worker'); } catch (err) {}
    render(true);
  }

  function loadRoster() {
    if (state.rosterLoading) return;
    state.rosterLoading = true;
    api({ action: 'signInWorkers' }).then(function (result) {
      state.rosterLoading = false;
      if (!result.ok) {
        state.rosterFailed = true;
        state.error = result.error || 'Could not load names';
        render();
        return;
      }
      state.roster = result.workers || [];
      render();
    }).catch(function (err) {
      state.rosterLoading = false;
      state.rosterFailed = true;
      state.error = '';
      render();
    });
  }

  function rosterScreen() {
    if (!state.online && !state.roster) return el('section', {}, [
      el('h2', { text: 'Who are you?' }),
      el('p', { text: 'Connect to the internet to load names.' })
    ]);
    if (state.rosterFailed) {
      return el('section', {}, [
        el('h2', { text: 'Who are you?' }),
        el('p', { text: 'Could not load names.' }),
        el('button', { class: 'secondary', type: 'button', text: 'Try again', onClick: function () {
          state.rosterFailed = false;
          state.error = '';
          render(true);
        } })
      ]);
    }
    if (!state.roster && !state.rosterLoading) loadRoster();
    var buttons = (state.roster || []).map(function (worker) {
      return el('button', {
        class: 'secondary',
        type: 'button',
        text: worker.role === 'admin' ? 'Admin · ' + worker.name : worker.name,
        disabled: state.busy,
        onClick: function () { rememberWorker(worker); }
      });
    });
    return el('section', {}, [
      el('h2', { text: 'Who are you?' }),
      state.rosterLoading && !state.roster ? el('p', { text: 'Loading…' }) : null
    ].concat(buttons.length ? buttons : []));
  }

  function loginScreen() {
    if (state.busy && state.picked && state.picked.role !== 'admin') return el('p', { text: 'Signing in…' });
    if (!state.picked || state.picked.role !== 'admin') return rosterScreen();
    return el('section', {}, [
      el('h2', { text: 'Admin · ' + state.picked.name }),
      el('form', { onSubmit: onPin }, [
        el('label', { htmlFor: 'pin', text: '6-digit admin PIN' }),
        el('input', { id: 'pin', name: 'pin', type: 'password', inputmode: 'numeric', pattern: '[0-9]{6}', autocomplete: 'off', maxlength: '6', required: 'required' }),
        el('button', { class: 'primary', type: 'submit', text: state.busy ? 'Checking…' : 'Sign in', disabled: state.busy })
      ]),
      el('button', { class: 'text-button', type: 'button', text: 'Not you?', onClick: forgetWorker })
    ]);
  }

  function onPin(event) {
    event.preventDefault();
    signIn(event.target.elements.pin.value);
  }

  function enrollmentScreen() {
    return el('section', {}, [
      el('h2', { text: 'Approve this device' }),
      el('p', { text: 'For ' + state.picked.name + '. Ask an admin for a one-time setup code. This browser will remember the approval.' }),
      !state.online ? el('p', { text: 'Connect to the internet to approve this device.' }) : null,
      el('form', { onSubmit: function (event) {
        event.preventDefault();
        var fields = event.target.elements;
        state.enrollmentLabel = fields.deviceLabel.value.trim();
        var code = fields.enrollmentCode.value.trim();
        if (!code || !state.enrollmentLabel) {
          state.error = 'Enter the setup code and a name for this device.';
          render(true);
          return;
        }
        signIn('', code, state.enrollmentLabel);
      } }, [
        el('label', { htmlFor: 'enrollmentCode', text: 'One-time setup code' }),
        el('input', { id: 'enrollmentCode', name: 'enrollmentCode', type: 'text',
          autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false',
          maxlength: '128', required: 'required', disabled: state.busy }),
        el('label', { htmlFor: 'deviceLabel', text: 'Device name (for example, Shop computer)' }),
        el('input', { id: 'deviceLabel', name: 'deviceLabel', maxlength: '64', required: 'required',
          value: state.enrollmentLabel, disabled: state.busy }),
        el('button', { class: 'primary', type: 'submit', text: state.busy ? 'Approving…' : 'Approve device',
          disabled: state.busy || !state.online })
      ]),
      el('button', { class: 'text-button', type: 'button', text: state.worker ? 'Back to my jobs' : 'Not you?',
        disabled: state.busy, onClick: function () {
          state.error = '';
          if (!state.worker) { forgetWorker(); return; }
          state.enrollment = false;
          state.enrollmentLabel = '';
          render(true);
        } })
    ]);
  }

  function signIn(pin, enrollmentCode, deviceLabel) {
    if (state.busy || !state.picked || !state.online) return;
    var picked = state.picked;
    var approving = !!enrollmentCode;
    state.busy = true;
    state.error = '';
    var request = { action: 'login', workerId: picked.workerId, pin: pin };
    if (picked.role === 'worker') {
      if (approving) {
        request.enrollmentCode = enrollmentCode;
        request.deviceLabel = deviceLabel;
      } else {
        var deviceToken = readDeviceToken(picked.workerId);
        if (deviceToken) request.deviceToken = deviceToken;
      }
    }
    // Remove the code from the screen during submission; never keep it in app state.
    render(true);
    api(request).then(function (result) {
      state.busy = false;
      if (picked !== state.picked) { render(true); return; }
      if (!result.ok) {
        if (approvalRequired(result) && picked.role === 'worker') {
          // Keep a rejected credential until enrollment replaces it so reload
          // cannot silently fall back to optional legacy sign-in.
          state.enrollment = true;
        }
        state.error = result.error || (approving ? 'Could not approve this device. Ask an admin for a new code if yours expired.' : 'Could not sign in');
        render(true);
        return;
      }
      if (approving && !result.deviceToken) {
        state.error = 'This server cannot approve devices yet. Ask an admin to update the app server.';
        render(true);
        return;
      }
      if (picked.role === 'worker' && result.deviceToken) {
        var saved = saveDeviceToken(picked.workerId, result.deviceToken);
        state.notice = saved ? 'This device is approved.' : 'Approved for this session. This browser could not remember the approval.';
      }
      state.enrollment = false;
      state.enrollmentLabel = '';
      state.token = result.token;
      state.worker = result.worker;
      alertWorkerReady();
      if (!isAdmin() && location.hash.indexOf('#/admin/') === 0) location.hash = '#/';
      if (state.jobs.workerId !== state.worker.id) state.jobs = { items: [] };
      render(true);
      return saveSession().then(refreshJobs).then(flush);
    }).catch(function (err) {
      state.busy = false;
      if (picked !== state.picked) { render(true); return; }
      state.error = err.message || 'Could not reach the server';
      render(true);
    });
  }

  function rejectSession(result) {
    if (result.error !== 'Sign in again' && !approvalRequired(result)) return false;
    stopAlerts();
    alertUi.publicKey = '';
    alertUi.checked = false;
    state.token = '';
    state.worker = null;
    state.overview = null;
    state.admin = null;
    state.adminFailed = false;
    state.devices = null;
    state.deviceCode = null;
    state.jobs = { items: [] };
    state.notice = '';
    saveSession();
    idbSet('jobs', null);
    if (state.picked && state.picked.role === 'worker') {
      if (approvalRequired(result)) {
        state.enrollment = true;
        state.error = result.error || 'This device needs to be approved again.';
      } else if (!state.enrollment) signIn('');
    }
    render(true);
    return true;
  }

  function signOut() {
    expandedPanels = {};
    stopAlerts();
    alertUi.publicKey = '';
    alertUi.checked = false;
    state.token = '';
    state.worker = null;
    state.overview = null;
    state.jobs = { items: [] };
    state.workerFilter = '';
    state.admin = null;
    state.adminFailed = false;
    state.enrollment = false;
    state.enrollmentLabel = '';
    state.devices = null;
    state.deviceError = '';
    state.deviceCode = null;
    state.notice = '';
    state.error = '';
    saveSession();
    idbSet('jobs', null);
    if (location.hash && location.hash !== '#/' && location.hash !== '#') location.hash = '#/';
    else render(true);
  }

  function homeScreen(upcoming) {
    var jobs = (state.jobs.items || []).filter(function (job) {
      return !isAdmin() || !state.workerFilter || String(job.assignees || job.assignee || '').split(',').includes(state.workerFilter);
    });
    var names = Object.create(null);
    if (isAdmin()) {
      (state.jobs.workers || []).forEach(function (worker) { names[worker.workerId] = worker.name; });
    }
    var groups = Today.group(jobs, new Date());
    var sections = upcoming ? [
      ['week', 'Next 7 days'],
      ['later', 'Later'],
      ['serviceLater', 'Later service'],
      ['unscheduled', 'No due date']
    ] : [
      ['overdue', 'Overdue'],
      ['today', 'Due today'],
      ['serviceSoon', 'Service due soon'],
      ['week', 'Next 7 days'],
      ['unavailable', 'Hours unavailable']
    ];
    var visible = sections.filter(function (section) { return groups[section[0]].length; });
    var filter = isAdmin() ? el('div', {}, [
      el('label', { htmlFor: 'today-worker', text: 'Worker' }),
      el('select', { id: 'today-worker', onChange: function (event) {
        state.workerFilter = event.target.value;
        render(true);
      } }, [el('option', { value: '', text: 'All workers' })].concat((state.jobs.workers || []).map(function (worker) {
        return el('option', { value: worker.workerId, text: worker.name, selected: worker.workerId === state.workerFilter });
      })))
    ]) : null;
    return el('div', {}, [
      el('h2', { text: upcoming ? 'Upcoming' : 'Today' }),
      filter,
      visible.length ? el('div', {}, visible.map(function (section) {
        return el('section', { class: 'today-section ' + section[0] }, [
          el('h3', { text: section[1] }),
          el('div', {}, groups[section[0]].map(function (job) { return jobCard(job, names); }))
        ]);
      })) : el('p', { class: 'meta', text: upcoming ? 'No upcoming jobs.' : 'No jobs due in the next 7 days.' }),
      !upcoming && state.online && state.worker && state.worker.role === 'worker' && state.picked && !readDeviceToken(state.worker.id)
        ? el('button', { class: 'secondary', type: 'button', text: 'Approve this device', onClick: function () {
          state.error = '';
          state.enrollment = true;
          render(true);
        } }) : null,
      !upcoming && (groups.later.length || groups.serviceLater.length || groups.unscheduled.length)
        ? el('a', { class: 'tap', href: '#/upcoming', text: 'View all upcoming jobs' }) : null,
      el('button', { class: 'text-button', type: 'button', text: 'Refresh', onClick: function () { refreshJobs(); } })
    ]);
  }

  function jobCard(job, names) {
    var pending = pendingFor(job.jobId);
    var bits = [el('strong', { text: job.title || 'Job' })];
    if (isAdmin()) {
      var assigned = assignedIds(job).map(function (id) { return names[id]; }).filter(Boolean).join(', ');
      bits.push(el('div', { class: 'meta', text: assigned ? 'For: ' + assigned : 'Unassigned' }));
    }
    if (job.fieldLabel) bits.push(el('div', { class: 'meta', text: 'Field: ' + job.fieldLabel }));
    if (job.equipmentLabel) bits.push(el('div', { class: 'meta', text: 'Equipment: ' + job.equipmentLabel }));
    bits.push(el('div', { class: 'tag ' + (job.status === 'overdue' ? 'overdue' : ''), text: statusLine(job) }));
    var blocked = blockBadge(job, pending);
    if (blocked) bits.push(blocked);
    if (pending && (!pending.kind || pending.error)) bits.push(el('div', { class: 'meta', text: pending.error || 'Waiting to sync' }));
    return el('a', { class: 'card ' + (job.status || ''), href: '#/job/' + encodeURIComponent(job.jobId) }, bits);
  }

  function findJob(id) {
    var lists = (state.jobs.items || []).map(function (job) { return Today.describe(job, new Date()); });
    for (var i = 0; i < lists.length; i++) {
      if (lists[i].jobId === id) return lists[i];
    }
    return null;
  }

  var blockReasons = { weather: 'Too wet / weather', part: 'Waiting on a part',
    equipment: 'Equipment down', person: 'Waiting on someone', other: 'Other' };

  function blockBadge(job, pending) {
    if (pending && pending.kind === 'block' && !pending.error) return el('span', { class: 'tag block-tag', text: 'Block report waiting to sync' });
    if (pending && pending.kind === 'clearBlock' && !pending.error) return el('span', { class: 'tag block-tag', text: 'Clearing block when online' });
    return job.blocked ? el('span', { class: 'tag block-tag', text: 'Blocked · ' + job.blocked.reason }) : null;
  }
  function blockPanel(job, pending) {
    if (!job.blockKey || !job.blockProof) return null;
    if (job.blocked) {
      return el('section', { class: 'card', 'aria-label': 'Blocked job' }, [
        blockBadge(job, pending),
        job.blocked.note ? el('p', { text: job.blocked.note }) : null,
        job.blocked.canClear ? el('button', { class: 'secondary', type: 'button', text: 'Clear block',
          disabled: !!pending, onClick: function () { queueBlock(job, '', '', job.blocked.id); } }) : null
      ]);
    }
    if (pending) return blockBadge(job, pending);
    return el('details', { class: 'card' }, [
      el('summary', { class: 'tap', text: 'Can’t do it' }),
      el('form', { onSubmit: function (e) {
        e.preventDefault();
        queueBlock(job, e.target.elements.reason.value, e.target.elements.blockNote.value);
      } }, [
        el('label', { htmlFor: 'block-reason', text: 'Why is this job blocked?' }),
        el('select', { id: 'block-reason', name: 'reason', required: true, onChange: function (e) {
          e.target.form.elements.blockNote.required = e.target.value === 'other';
        } }, [el('option', { value: '', text: 'Choose a reason' })].concat(Object.keys(blockReasons).map(function (key) {
          return el('option', { value: key, text: blockReasons[key] });
        }))),
        el('label', { htmlFor: 'block-note', text: 'Note (required for Other)' }),
        el('textarea', { id: 'block-note', name: 'blockNote', maxlength: 240 }),
        el('button', { class: 'secondary', type: 'submit', text: 'Report blocked' })
      ])
    ]);
  }
  function queueBlock(job, reason, note, blockId) {
    if (!state.worker || pendingFor(job.jobId)) return;
    if (!state.db) {
      state.error = 'This browser can’t save the report. Allow storage or use another device.';
      render(true);
      return;
    }
    var item = { id: newId('b_'), jobId: job.jobId, workerId: state.worker.id,
      kind: blockId ? 'clearBlock' : 'block', blockId: blockId || '', reason: reason,
      note: String(note || '').trim().slice(0, 240), occurrence: job.blockKey, proof: job.blockProof, jobTitle: job.title, error: '' };
    if (!blockId && (!Object.prototype.hasOwnProperty.call(blockReasons, reason) || reason === 'other' && !item.note)) {
      state.error = 'Choose a reason. Add a note for Other.';
      var area = document.querySelector('details[open] form');
      if (area) {
        var existing = area.querySelector('.block-form-error');
        if (!existing) area.appendChild(el('p', { class: 'error block-form-error', role: 'alert', text: state.error }));
      }
      return;
    }
    state.error = '';
    state.pending.push(item);
    idbSet('queue', state.pending).then(function () {
      state.notice = state.online ? 'Saving block report…' : 'Saved on this phone. It will sync when you reconnect.';
      render(true);
      return flush();
    }).catch(function () {
      state.pending = state.pending.filter(function (queued) { return queued.id !== item.id; });
      state.error = 'Could not save the block report on this phone.';
      render(true);
    });
  }
  function blockNoticeBanner() {
    if (!state.worker) return null;
    var mine = state.blockNotices.filter(function (item) { return item.worker === state.worker.id; });
    if (!mine.length) return null;
    return el('div', { class: 'notice', role: 'status' }, [
      el('ul', {}, mine.map(function (item) { return el('li', { text: item.text }); })),
      el('button', { class: 'text-button', type: 'button', text: 'Dismiss block updates', onClick: function () {
        state.blockNotices = state.blockNotices.filter(function (item) { return item.worker !== state.worker.id; });
        idbSet('blockNotices', state.blockNotices).then(function () { render(true); });
      } })
    ]);
  }

  function jobScreen(id) {
    var jobsLabel = isAdmin() ? 'All jobs' : 'My jobs';
    var back = el('a', { class: 'tap', href: '#/', text: '‹ Back to ' + jobsLabel.toLowerCase() });
    var job = findJob(id);
    if (!job) {
      return el('section', {}, [
        el('h2', { text: 'Job' }),
        el('p', { text: 'That job is not on this phone. Open ' + jobsLabel + ' once while you have a signal.' }),
        back
      ]);
    }
    var pending = pendingFor(job.jobId);
    var preview = el('img', { class: 'preview', alt: '', hidden: true });
    var file = el('input', { id: 'photo', name: 'photo', type: 'file', accept: 'image/*' });
    file.addEventListener('change', function () {
      var picked = file.files && file.files[0];
      if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
      if (!picked) {
        preview.hidden = true;
        preview.removeAttribute('src');
        preview.alt = '';
        return;
      }
      state.previewUrl = URL.createObjectURL(picked);
      preview.src = state.previewUrl;
      preview.alt = 'Photo preview';
      preview.hidden = false;
    });
    return el('section', {}, [
      back,
      el('h2', { text: job.title || 'Job' }),
      el('p', { class: 'tag ' + (job.status === 'overdue' ? 'overdue' : ''), text: statusLine(job) }),
      job.fieldLabel ? el('p', { text: 'Field: ' + job.fieldLabel }) : null,
      job.equipmentLabel ? el('p', { text: 'Equipment: ' + job.equipmentLabel }) : null,
      job.notes ? el('p', { class: 'meta', text: job.notes }) : null,
      job.opensOn && !job.canCheckOff
        ? el('p', { class: 'meta', text: 'Check-off opens ' + Today.formatDue(job.opensOn) + '.' }) : null,
      blockPanel(job, pending),
      pending && pending.error ? el('div', { class: 'error', text: pending.error }) : null,
      pending && !pending.error ? el('p', { text: 'Saved on this phone. Waiting to sync.' }) : null,
      el('form', { onSubmit: function (event) { onComplete(event, job, file); } }, [
        job.frequency === 'hours' && isAdmin() ? el('label', { htmlFor: 'completion-hours', text: 'Hours at completion' }) : null,
        job.frequency === 'hours' && isAdmin() ? el('input', { id: 'completion-hours', name: 'hoursAtCompletion',
          type: 'number', min: '0', step: 'any', placeholder: job.engineHours,
          required: job.engineHours == null }) : null,
        el('button', {
          class: 'primary',
          type: 'submit',
          text: state.busy ? 'Saving…' : 'Check off',
          disabled: state.busy || (pending && !pending.error) || (job.frequency === 'hours' ? job.status === 'serviceLater' || (job.status === 'unavailable' && !isAdmin()) : !job.canCheckOff)
        }),
        el('label', { htmlFor: 'note', text: 'Note' }),
        el('textarea', { id: 'note', name: 'note', maxlength: '2000' }),
        el('label', { class: 'tap', htmlFor: 'photo', text: 'Photo' }),
        file,
        preview
      ]),
      pending && pending.error ? el('div', { class: 'row-actions' }, [
        el('button', { class: 'text-button', type: 'button', text: 'Try again', onClick: function () { retryPending(pending.id); } }),
        el('button', { class: 'text-button', type: 'button', text: 'Discard', onClick: function () { discardPending(pending.id); } })
      ]) : null
    ]);
  }

  function statusLine(job) {
    if (job.frequency === 'hours') {
      if (job.status === 'unavailable') return 'hours unavailable';
      if (job.status === 'overdue') return 'Service due · ' + job.engineHours + ' hrs';
      return 'due in ' + Number(Math.max(job.hoursRemaining, 0.01).toFixed(2)) + ' hrs';
    }
    if (job.status === 'done') return 'Completed';
    if (!job.displayDue) return 'No due date';
    return (job.status === 'overdue' ? 'Overdue · ' : 'Due ') + Today.formatDue(job.displayDue);
  }

  function onComplete(event, job, fileInput) {
    event.preventDefault();
    if (state.busy) return;
    var picked = fileInput.files && fileInput.files[0];
    if (picked && picked.size > 15 * 1024 * 1024) {
      state.error = 'That photo is too large to shrink on this phone.';
      render(true);
      return;
    }
    state.busy = true;
    state.error = '';
    var item = {
      id: newId('c_'),
      workerId: state.worker.id,
      jobId: job.jobId,
      scheduleKey: job.frequency === 'hours' ? 'hours:' + (job.lastDoneHours == null ? '' : job.lastDoneHours) : job.frequency + ':' + (job.nextDueDate || ''),
      hoursAtCompletion: event.target.elements.hoursAtCompletion ? event.target.elements.hoursAtCompletion.value : undefined,
      note: String(event.target.note.value || '').slice(0, 2000),
      completedAt: new Date().toISOString(),
      photoBase64: '',
      error: ''
    };
    var ready = picked ? assertImage(picked).then(function () {
      return resizePhoto(picked).then(blobToBase64);
    }) : Promise.resolve('');
    ready.then(function (photo) {
      if (photo && Math.floor(photo.length * 3 / 4) > MAX_PHOTO) {
        throw new Error('Photo is still over 3 MB. Try another one.');
      }
      item.photoBase64 = photo || '';
      state.pending.push(item);
      state.notice = 'Saved on this phone. It will show up on the sheet when you have a signal.';
      state.keepNotice = true;
      return idbSet('queue', state.pending);
    }).then(function () {
      state.busy = false;
      if (location.hash !== '#/' && location.hash !== '') location.hash = '#/';
      else render(true);
      flush();
    }).catch(function (err) {
      state.busy = false;
      state.error = err.message || 'Could not save that check-off';
      render(true);
    });
  }

  function imageMagic(bytes) {
    if (!bytes || bytes.length < 3) return false;
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true;
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return true;
    return false;
  }

  function assertImage(file) {
    return new Promise(function (resolve, reject) {
      var type = String(file.type || '');
      if (type && type.indexOf('image/') !== 0) {
        reject(new Error('Choose an image file.'));
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        if (!imageMagic(new Uint8Array(reader.result))) reject(new Error('Choose an image file.'));
        else resolve();
      };
      reader.onerror = function () { reject(new Error('Choose an image file.')); };
      reader.readAsArrayBuffer(file.slice(0, 16));
    });
  }

  function resizePhoto(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var image = new Image();
      image.onload = function () {
        URL.revokeObjectURL(url);
        var edge = Math.max(image.width, image.height) || 1;
        var scale = Math.min(1, 2000 / edge);
        shrink(image, scale, 0.85).then(resolve, reject);
      };
      image.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('Could not read that photo. Try taking it with the camera.'));
      };
      image.src = url;
    });
  }

  function drawBlob(image, scale, quality) {
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (!blob) reject(new Error('Could not shrink the photo'));
        else resolve(blob);
      }, 'image/jpeg', quality);
    });
  }

  function shrink(image, scale, quality) {
    return drawBlob(image, scale, quality).then(function (blob) {
      if (blob.size <= MAX_PHOTO) return blob;
      if (quality > 0.5) return shrink(image, scale, Math.round((quality - 0.1) * 10) / 10);
      if (scale > 0.4) return shrink(image, scale * 0.8, 0.6);
      throw new Error('Photo is still over 3 MB. Try another one.');
    });
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var text = String(reader.result || '');
        var comma = text.indexOf(',');
        resolve(comma >= 0 ? text.slice(comma + 1) : text);
      };
      reader.onerror = function () { reject(new Error('Could not read the photo')); };
      reader.readAsDataURL(blob);
    });
  }

  function retryPending(id) {
    state.pending.forEach(function (item) {
      if (item.id === id) item.error = '';
    });
    idbSet('queue', state.pending).then(function () { flush(); render(true); });
  }

  function discardPending(id) {
    state.pending = state.pending.filter(function (item) { return item.id !== id; });
    idbSet('queue', state.pending).then(function () { render(true); });
  }

  function refreshJobs() {
    if (!state.token || !state.online) return Promise.resolve();
    var token = state.token;
    return api({ action: 'myJobs', token: token }).then(function (result) {
      if (token !== state.token) return;
      if (!result.ok) {
        if (rejectSession(result)) return;
        state.error = result.error || 'Could not load jobs';
        render();
        return;
      }
      state.worker = result.worker || state.worker;
      state.jobs = { version: 15, workerId: state.worker.id, items: result.jobs || (result.week || []).concat(result.month || [], result.oneTime || []), workers: result.workers || [] };
      return idbSet('jobs', state.jobs);
    }).then(function () { render(); }).catch(function () { updateBanner(); });
  }

  function flush() {
    if (!state.online || !state.token || !state.worker || state.enrollment) {
      updateBanner();
      return Promise.resolve();
    }
    if (state.flushing) return state.flushing;
    state.flushing = drain().finally(function () { state.flushing = null; });
    return state.flushing;
  }

  function drain() {
    var item = null;
    for (var i = 0; i < state.pending.length; i++) {
      var candidate = state.pending[i];
      if (candidate.error) continue;
      if (!state.worker || candidate.workerId !== state.worker.id) continue;
      item = candidate;
      break;
    }
    if (!item) {
      updateBanner();
      return Promise.resolve();
    }
    var token = state.token;
    var request = item.kind === 'block' ? { action: 'saveBlock', token: token, reportId: item.id, jobId: item.jobId,
      occurrence: item.occurrence, proof: item.proof, jobTitle: item.jobTitle, reason: item.reason, note: item.note } :
      item.kind === 'clearBlock' ? { action: 'clearBlock', token: token, blockId: item.blockId, jobId: item.jobId } : {
      action: 'complete',
      token: token,
      completionId: item.id,
      jobId: item.jobId,
      scheduleKey: item.scheduleKey,
      hoursAtCompletion: item.hoursAtCompletion,
      note: item.note,
      completedAt: item.completedAt,
      photoBase64: item.photoBase64 || ''
    };
    return api(request).then(function (result) {
      if (!result.ok) {
        if (result.error === 'Sign in again' || approvalRequired(result)) {
          if (token !== state.token) return drain();
          rejectSession(result);
          return;
        }
        item.error = result.error || 'Could not save';
        return idbSet('queue', state.pending).then(function () {
          render();
          return drain();
        });
      }
      var saveOutcome = Promise.resolve();
      if (item.kind) {
        state.blockNotices = state.blockNotices.filter(function (n) { return n.id !== item.id; }).concat([
          { id: item.id, worker: item.workerId, text: (item.jobTitle || 'Job') + ': ' + (result.notice || 'Saved.') }
        ]).slice(-30);
        saveOutcome = idbSet('blockNotices', state.blockNotices);
        if (isAdmin()) state.admin = null;
        state.notice = '';
      } else state.notice = 'Checked off.';
      return saveOutcome.then(function () {
        state.pending = state.pending.filter(function (queued) { return queued.id !== item.id; });
        return idbSet('queue', state.pending);
      }).then(refreshJobs).then(drain);
    }).catch(function () {
      updateBanner();
    });
  }

  function needAdmin() {
    if (!isAdmin()) return el('p', { text: 'Admin sign-in required.' });
    if (!state.online) return el('p', { text: 'Admin changes need a signal.' });
    if (state.adminFailed) {
      return el('div', {}, [
        el('p', { text: 'Could not load admin data.' }),
        el('button', { class: 'secondary', type: 'button', text: 'Try again', onClick: function () {
          state.adminFailed = false;
          state.error = '';
          render(true);
        } })
      ]);
    }
    if (!state.admin && !state.adminLoading) loadAdmin();
    if (!state.admin) return el('p', { text: 'Loading…' });
    return null;
  }

  function loadAdmin() {
    if (state.adminLoading || state.admin || !state.token) return;
    state.adminLoading = true;
    var token = state.token;
    Promise.all([
      api({ action: 'listJobs', token: state.token }),
      api({ action: 'listWorkers', token: state.token }),
      api({ action: 'lists', token: state.token }),
      api({ action: 'completions', token: state.token })
    ]).then(function (parts) {
      state.adminLoading = false;
      if (token !== state.token) return;
      var bad = null;
      parts.forEach(function (part) { if (!part.ok && !bad) bad = part; });
      if (bad) {
        if (bad.error === 'Sign in again') {
          state.token = '';
          state.worker = null;
          saveSession();
        }
        state.adminFailed = true;
        state.error = bad.error || 'Could not load admin data';
        render();
        return;
      }
      state.admin = {
        jobs: parts[0].jobs || [],
        blockAvailable: Array.isArray(parts[0].blockHistory),
        workers: parts[1].workers || [],
        fields: parts[2].fields || [],
        equipment: parts[2].equipment || [],
        sync: parts[2].sync || {},
        completions: parts[3].completions || [],
        blockHistory: parts[0].blockHistory || []
      };
      render();
    }).catch(function (err) {
      state.adminLoading = false;
      if (token !== state.token) return;
      state.adminFailed = true;
      state.error = err.message || 'Could not load admin data';
      render();
    });
  }

  function freshOverview() {
    return { token: state.token, range: AdminOverview.week(new Date(), false), preset: 'this',
      rows: null, failed: '', loading: false, seq: 0, blockedOnly: false, visibleLimit: AdminOverview.pageSize };
  }

  function loadOverview(view) {
    var sequence = ++view.seq, token = view.token;
    view.loading = true;
    view.rows = null;
    view.visibleLimit = AdminOverview.pageSize;
    view.failed = '';
    api({ action: 'completionOverview', token: token, from: view.range.from, to: view.range.to }).then(function (res) {
      if (view !== state.overview || token !== state.token || sequence !== view.seq) return;
      view.loading = false;
      if (!res.ok) {
        if (rejectSession(res)) return;
        view.failed = res.error === 'Unknown action' ? 'Completion reporting is not available on this server yet.' :
          res.error || 'Could not load completions.';
      } else view.rows = Array.isArray(res.completions) ? res.completions : [];
      render();
    }).catch(function () {
      if (view !== state.overview || token !== state.token || sequence !== view.seq) return;
      view.loading = false;
      view.failed = 'Could not load completions. Try refreshing.';
      render();
    });
  }


  function overviewPanel() {
    if (!state.overview || state.overview.token !== state.token) state.overview = freshOverview();
    var view = state.overview;
    if (!view.loading && !view.rows && !view.failed) loadOverview(view);
    var now = AdminOverview.snapshot(state.admin.jobs, new Date(), Today.describe);
    var visible = AdminOverview.page(view.rows, view.visibleLimit);
    function change(from, to, preset) {
      if (!AdminOverview.validRange(from, to)) {
        var error = document.getElementById('completion-range-error');
        if (error) error.textContent = 'Choose a real start and end date, in order.';
        return;
      }
      view.range = { from: from, to: to };
      view.preset = preset;
      loadOverview(view);
      render(true);
    }
    function preset(name) {
      var weeks = AdminOverview.week(new Date(), name === 'last');
      change(weeks.from, weeks.to, name);
    }
    return el('section', { 'aria-label': 'Admin overview' }, [
      el('section', { class: 'card', 'aria-label': 'Open jobs now' }, [
        el('h3', { text: 'Now' }),
        el('p', {}, [el('strong', { class: 'overview-count', text: now.open }), ' open']),
        el('p', { class: now.overdue ? 'tag overdue' : 'meta', text: now.overdue + ' of these are overdue' }),
        state.admin.blockAvailable ? el('p', { class: 'meta', text: now.blocked + ' of these are blocked' }) : null,
        state.admin.blockAvailable ? el('label', {}, [el('input', { type: 'checkbox', checked: view.blockedOnly,
          onChange: function (e) { view.blockedOnly = e.target.checked; render(true); } }), ' Show only blocked jobs below']) : null,
        el('button', { class: 'secondary', type: 'button', text: 'Refresh overview', onClick: function () {
          loadOverview(view); state.admin = null; render(true);
        } })
      ]),
      el('section', { class: 'card overview-completed', 'aria-label': 'Completed jobs' }, [
        el('h3', { text: 'Completed · ' + AdminOverview.label(view.range.from, view.range.to) }),
        el('p', { class: 'meta', text: view.preset === 'custom' ? 'Central time · selected dates' : 'Mon–Sun, Central' }),
        el('div', { class: 'row-actions' }, [
          el('button', { class: 'secondary', type: 'button', 'aria-pressed': view.preset === 'this' ? 'true' : 'false', text: 'This week', onClick: function () { preset('this'); } }),
          el('button', { class: 'secondary', type: 'button', 'aria-pressed': view.preset === 'last' ? 'true' : 'false', text: 'Last week', onClick: function () { preset('last'); } })
        ]),
        el('form', { onSubmit: function (event) {
          event.preventDefault();
          var f = event.target.elements;
          change(f.rangeStart.value, f.rangeEnd.value, 'custom');
        } }, [
          el('label', { htmlFor: 'completion-from', text: 'From' }),
          el('input', { id: 'completion-from', name:'rangeStart', type:'date', required:true, value:view.range.from }),
          el('label', { htmlFor: 'completion-to', text: 'To' }),
          el('input', { id: 'completion-to', name:'rangeEnd', type:'date', required:true, value:view.range.to }),
          el('button', { class:'secondary', type:'submit', text:'Apply dates' }),
          el('p', { id:'completion-range-error', class:'error', role:'alert' })
        ]),
        view.loading ? el('p', { role:'status', text:'Loading completions…' }) : null,
        view.failed ? el('p', { class:'error', role:'status', text:view.failed }) : null,
        view.rows ? el('p', { role:'status', text: view.rows.length + (view.rows.length === 1 ? ' completion' : ' completions') }) : null,
        visible.rows.length ? el('ul', {}, visible.rows.map(function (row) {
          return el('li', { class:'list-line' }, [el('strong', { text:row.job || 'Job' }),
            el('small', { text:[row.worker, row.completedLabel].filter(Boolean).join(' · ') }),
            row.field || row.equipment ? el('small', { text:[row.field,row.equipment].filter(Boolean).join(' · ') }) : null,
            row.note ? el('small', { text:row.note }) : null]);
        })) : null,
        visible.remaining ? el('button', { class:'secondary', type:'button',
          text:'Show more completions (' + visible.remaining + ' remaining)',
          onClick:function () { view.visibleLimit += AdminOverview.pageSize; render(true); } }) : null
      ])
    ]);
  }

  function adminJobsScreen() {
    var hold = needAdmin();
    if (hold) return el('section', {}, [hold]);
    var workers = Object.create(null);
    state.admin.workers.forEach(function (worker) { workers[worker.workerId] = worker.name; });
    var panel = overviewPanel();
    var shownJobs = state.admin.blockAvailable && state.overview.blockedOnly ? state.admin.jobs.filter(function (j) { return j.blocked; }) : state.admin.jobs;
    return el('section', {}, [
      el('h2', { text: 'Jobs' }),
      panel,
      el('a', { class: 'tap', href: '#/admin/job/new', text: 'Add a job' }),
      el('div', {}, shownJobs.map(function (job) {
        var names = assignedIds(job).map(function (id) { return workers[id]; }).filter(Boolean);
        return el('a', { class: 'card', href: '#/admin/job/' + encodeURIComponent(job.jobId) }, [
          el('strong', { text: job.title }),
          el('div', { class: 'meta', text: (job.frequency === 'hours' ? 'Every ' + job.intervalHours + ' engine hours' : job.frequency) + ' · ' + (names.join(', ') || 'Unassigned') + (job.active ? '' : ' · inactive') }),
          el('div', { class: 'meta', text: statusLine(Today.describe(job, new Date())) }),
          blockBadge(job)
        ]);
      })),
      adminPanel('blockHistory', 'Recent block reports (' + state.admin.blockHistory.length + ')',
        state.admin.blockHistory.length ? el('div', {}, state.admin.blockHistory.map(function (entry) {
          return el('div', { class: 'list-line' }, [
            el('strong', { text: (entry.title || 'Job') + ' · ' + entry.reason }),
            el('small', { text: entry.worker + ' · ' + entry.reportedAt }),
            el('small', { text: entry.outcome }), entry.note ? el('small', { text: entry.note }) : null
          ]);
        })) : el('p', { class: 'meta', text: 'None yet.' })),
      adminPanel('completions', 'Recent check-offs (' + state.admin.completions.length + ')',
        state.admin.completions.length ? el('div', {}, state.admin.completions.map(completionLine)) : el('p', { class: 'meta', text: 'None yet.' }))
    ]);
  }

  function completionLine(item) {
    var link = /^https:\/\//i.test(item.photoLink || '') ? item.photoLink : '';
    return el('div', { class: 'list-line' }, [
      el('strong', { text: item.jobTitle || 'Job' }),
      el('small', { text: (item.workerName || '') + (item.completedAt ? ' · ' + item.completedAt : '') }),
      item.hoursAtCompletion != null ? el('form', { onSubmit: function (event) {
        event.preventDefault();
        adminUpdate({ action: 'editCompletionHours', completionId: item.completionId,
          hoursAtCompletion: event.target.elements.hours.value }, 'Completion hours saved.');
      } }, [
        el('label', { class: 'hours-edit', text: 'Hours at completion' }, [
          el('input', { name: 'hours', type: 'number', min: '0', step: 'any', required: true, value: item.hoursAtCompletion })
        ]),
        el('button', { class: 'secondary', type: 'submit', text: 'Save hours' })
      ]) : null,
      item.note ? el('small', { text: item.note }) : null,
      link ? el('a', { class: 'tap', href: link, target: '_blank', rel: 'noopener', text: 'Photo' }) : null
    ]);
  }

  function editJobScreen(id) {
    var hold = needAdmin();
    if (hold) return el('section', {}, [hold]);
    var job = null;
    if (id) {
      state.admin.jobs.forEach(function (item) { if (item.jobId === id) job = item; });
      if (!job) return el('section', {}, [el('p', { text: 'That job was not found.' })]);
    }
    job = job || { title: '', frequency: 'weekly', fieldTag: '', equipmentTag: '', assignees: '', active: true, notes: '' };
    return el('section', {}, [
      el('h2', { text: id ? 'Edit job' : 'Add a job' }),
      job.blocked ? blockPanel(job, pendingFor(job.jobId)) : null,
      el('form', { onSubmit: function (event) { saveJob(event, id); } }, [
        el('label', { htmlFor: 'title', text: 'Title' }),
        el('input', { id: 'title', name: 'title', required: 'required', maxlength: '200', value: job.title }),
        el('label', { htmlFor: 'frequency', text: 'Frequency' }),
        el('select', { id: 'frequency', name: 'frequency', onChange: jobTiming }, [
          el('option', { value: 'one-time', text: 'One-time', selected: job.frequency === 'one-time' }),
          el('option', { value: 'weekly', text: 'Weekly', selected: job.frequency === 'weekly' ? 'selected' : null }),
          el('option', { value: 'monthly', text: 'Monthly', selected: job.frequency === 'monthly' ? 'selected' : null }),
          el('option', { value: 'hours', text: 'Every N engine hours', selected: job.frequency === 'hours' })
        ]),
        el('div', { class: 'due-date', hidden: job.frequency !== 'one-time' }, [
          el('label', { htmlFor: 'dueDate', text: 'Due date' }),
          el('input', { id: 'dueDate', name: 'dueDate', type: 'date', value: job.dueDate, required: job.frequency === 'one-time' })
        ]),
        el('div', { class: 'hour-interval', hidden: job.frequency !== 'hours' }, [
          el('label', { htmlFor: 'intervalHours', text: 'Interval (engine hours)' }),
          el('input', { id: 'intervalHours', name: 'intervalHours', type: 'number', step: 'any', min: '0',
            value: job.intervalHours, required: job.frequency === 'hours' })
        ]),
        el('label', { htmlFor: 'fieldTag', text: 'Field' }),
        tagSelect('fieldTag', state.admin.fields, job.fieldTag),
        el('label', { htmlFor: 'equipmentTag', text: 'Equipment' }),
        tagSelect('equipmentTag', state.admin.equipment, job.equipmentTag, job.frequency === 'hours'),
        assigneePicker(job),
        el('label', { class: 'check', htmlFor: 'active' }, [
          el('input', { id: 'active', name: 'active', type: 'checkbox', checked: !!job.active }),
          'Active'
        ]),
        el('label', { htmlFor: 'notes', text: 'Notes' }),
        el('textarea', { id: 'notes', name: 'notes', maxlength: '2000', value: job.notes }),
        el('button', { class: 'primary', type: 'submit', text: 'Save job' })
      ]),
      id ? deleteControl('job', job.title, { action: 'deleteJob', jobId: id }, '#/admin/jobs') : null
    ]);
  }

  function jobTiming(event) {
    var oneTime = event.target.value === 'one-time';
    var form = event.target.form;
    form.querySelector('.due-date').hidden = !oneTime;
    form.elements.dueDate.required = oneTime;
    var hours = event.target.value === 'hours';
    form.querySelector('.hour-interval').hidden = !hours;
    form.elements.intervalHours.required = hours;
    form.elements.equipmentTag.required = hours;
  }

  function tagSelect(id, rows, selected, required) {
    var options = [el('option', { value: '', text: 'None' })];
    rows.forEach(function (row) {
      if (!row.key || !row.name) return;
      options.push(el('option', { value: row.key, text: row.name, selected: row.key === selected }));
    });
    if (selected && !rows.some(function (row) { return row.key === selected && row.name; })) {
      options.push(el('option', { value: selected, text: 'Current tag unavailable', selected: true }));
    }
    return el('select', { id: id, name: id, required: required }, options);
  }

  function assignedIds(job) {
    return String(job.assignees || '').split(',').filter(Boolean);
  }

  function assigneePicker(job) {
    var selected = assignedIds(job);
    var workers = state.admin.workers.filter(function (worker) {
      return worker.active || selected.indexOf(worker.workerId) !== -1;
    });
    return el('fieldset', { class: 'assignees' }, [
      el('legend', { text: 'Assignees' }),
      el('p', { class: 'meta', text: 'Leave all names unchecked to keep the job Unassigned.' })
    ].concat(workers.map(function (worker) {
      return el('label', { class: 'check' }, [
        el('input', { type: 'checkbox', name: 'assignees', value: worker.workerId,
          checked: selected.indexOf(worker.workerId) !== -1 }),
        worker.name + (worker.active ? '' : ' (inactive)')
      ]);
    })));
  }

  function assigneeOptions(excluding) {
    return [el('option', { value: '', text: 'Unassigned' })].concat(state.admin.workers.filter(function (worker) {
      return worker.workerId !== excluding && worker.active;
    }).map(function (worker) {
      return el('option', { value: worker.workerId, text: worker.name });
    }));
  }

  function saveJob(event, id) {
    event.preventDefault();
    var form = event.target;
    if (form.frequency.value === 'hours' && !(Number(form.intervalHours.value) > 0)) {
      form.intervalHours.setCustomValidity('Enter a positive interval');
      form.intervalHours.reportValidity();
      form.intervalHours.addEventListener('input', function () { form.intervalHours.setCustomValidity(''); }, { once: true });
      return;
    }
    api({
      action: 'saveJob',
      token: state.token,
      jobId: id,
      title: form.title.value,
      frequency: form.frequency.value,
      dueDate: form.dueDate.value,
      intervalHours: form.intervalHours.value,
      fieldTag: form.fieldTag.value,
      equipmentTag: form.equipmentTag.value,
      assignees: new FormData(form).getAll('assignees').join(','),
      active: form.active.checked,
      notes: form.notes.value
    }).then(function (result) {
      if (!result.ok) {
        state.error = result.error || 'Could not save the job';
        render(true);
        return;
      }
      state.admin = null;
      state.notice = 'Saved.';
      state.keepNotice = true;
      location.hash = '#/admin/jobs';
    }).catch(function (err) {
      state.error = err.message || 'Could not save the job';
      render(true);
    });
  }

  function loadDevices() {
    if (state.deviceLoading || state.devices || state.deviceError || !isAdmin() || !state.online) return;
    var token = state.token;
    state.deviceLoading = true;
    api({ action: 'listDevices', token: token }).then(function (result) {
      if (token !== state.token) return;
      if (!result.ok) {
        if (rejectSession(result)) return;
        throw new Error(result.error === 'Unknown action'
          ? 'Device approval will be available after the app server is updated.'
          : result.error || 'Could not load devices.');
      }
      state.devices = { required: !!result.required, devices: result.devices || [] };
    }).catch(function (err) {
      if (token === state.token) state.deviceError = err.message || 'Could not load devices.';
    }).finally(function () {
      state.deviceLoading = false;
      render();
    });
  }

  function deviceAction(request, success) {
    if (state.deviceBusy || !isAdmin() || !state.online) return;
    var token = state.token;
    state.deviceBusy = true;
    state.error = '';
    state.notice = '';
    state.deviceCode = null;
    request.token = token;
    render(true);
    api(request).then(function (result) {
      if (token !== state.token) return;
      if (!result.ok) {
        if (rejectSession(result)) return;
        throw new Error(result.error || 'Could not save device settings.');
      }
      success(result);
    }).catch(function (err) {
      if (token === state.token) state.error = err.message || 'Could not save device settings.';
    }).finally(function () {
      state.deviceBusy = false;
      render(true);
    });
  }

  function deviceDate(value) {
    if (!value) return '';
    var date = new Date(value);
    if (isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
    }).format(date);
  }

  function deviceStatus() {
    if (state.devices) return null;
    loadDevices();
    if (!state.deviceError) return el('p', { text: 'Loading device approval…' });
    return el('div', {}, [
      el('p', { text: state.deviceError }),
      el('button', { class: 'secondary', type: 'button', text: 'Retry loading devices', onClick: function () {
        state.deviceError = '';
        render(true);
      } })
    ]);
  }

  function deviceSettings() {
    var loading = deviceStatus();
    if (loading) return loading;
    var required = state.devices.required;
    return el('section', {}, [
      el('p', { text: required
        ? 'On. Crew members need an approved browser or app installation. Admins still use their PIN.'
        : 'Off. Open a crew member above to issue a setup code. Have everyone approve their browser or app installation before requiring approval.' }),
      el('div', { class: 'row-actions' }, [
        el('button', { class: 'secondary', type: 'button', disabled: state.deviceBusy,
          text: required ? 'Turn off required device approval' : 'Require approved crew devices', onClick: function () {
            if (!window.confirm(required
              ? 'Allow crew to sign in without an approved device?'
              : 'Require approval on every crew phone and computer? Each worker needs at least one approved device. Admin PIN sign-in is unchanged.')) return;
            deviceAction({ action: 'setDeviceApproval', required: !required }, function (result) {
              state.devices.required = typeof result.required === 'boolean' ? result.required : !required;
              state.notice = state.devices.required ? 'Crew device approval is now required.' : 'Crew device approval is optional.';
            });
          } }),
        el('button', { class: 'text-button', type: 'button', text: 'Refresh devices', disabled: state.deviceBusy,
          onClick: function () {
            state.devices = null;
            state.deviceError = '';
            render(true);
          } })
      ])
    ]);
  }

  function workerDevices(worker) {
    var loading = deviceStatus();
    if (loading) return el('section', {}, [el('h3', { text: 'Approved devices' }), loading]);
    var devices = state.devices.devices.filter(function (device) { return device.workerId === worker.workerId; });
    var code = state.deviceCode && state.deviceCode.workerId === worker.workerId ? state.deviceCode : null;
    return el('section', {}, [
      el('h3', { text: 'Approved devices' }),
      el('button', { class: 'text-button', type: 'button', text: 'Refresh approved devices', disabled: state.deviceBusy,
        onClick: function () {
          state.devices = null;
          state.deviceError = '';
          state.deviceCode = null;
          render(true);
        } }),
      devices.length ? el('ul', {}, devices.map(function (device) {
        var approved = deviceDate(device.createdAt);
        return el('li', {}, [
          el('span', { text: (device.label || 'Unnamed device') + (approved ? ' · Approved ' + approved : '') }),
          el('button', { class: 'text-button', type: 'button', text: 'Revoke', disabled: state.deviceBusy,
            'aria-label': 'Revoke ' + (device.label || 'unnamed device'), onClick: function () {
              if (!window.confirm('Revoke ' + (device.label || 'this device') + ' for ' + worker.name + '? It will need a new code to regain access.')) return;
              deviceAction({ action: 'revokeDevice', deviceId: device.deviceId }, function () {
                state.devices.devices = state.devices.devices.filter(function (entry) { return entry.deviceId !== device.deviceId; });
                state.notice = 'Device revoked.';
              });
            } })
        ]);
      })) : el('p', { text: 'No approved devices yet.' }),
      worker.active ? el('button', { class: 'secondary', type: 'button', text: 'Issue one-time setup code', disabled: state.deviceBusy,
        onClick: function () {
          deviceAction({ action: 'issueDeviceCode', workerId: worker.workerId }, function (result) {
            var current = route();
            if (current.name !== 'editPerson' || current.id !== worker.workerId) return;
            state.deviceCode = { workerId: worker.workerId, code: result.code, expiresAt: result.expiresAt };
          });
        } }) : null,
      code ? el('div', { class: 'notice', 'aria-live': 'polite' }, [
        el('strong', { text: code.code }),
        el('p', { text: 'Give this code privately to ' + worker.name + '. It can be used once.' +
          (code.expiresAt ? ' Expires ' + deviceDate(code.expiresAt) + '.' : '') }),
        el('button', { class: 'text-button', type: 'button', text: 'Hide code', onClick: function () {
          state.deviceCode = null;
          render(true);
        } })
      ]) : null
    ]);
  }

  function peopleScreen() {
    var hold = needAdmin();
    if (hold) return el('section', {}, [hold]);
    return el('section', {}, [
      el('h2', { text: 'People' }),
      el('a', { class: 'tap', href: '#/admin/person/new', text: 'Add a person' }),
      el('div', {}, state.admin.workers.map(function (worker) {
        return el('a', { class: 'card', href: '#/admin/person/' + encodeURIComponent(worker.workerId) }, [
          el('strong', { text: worker.name }),
          el('div', { class: 'meta', text: worker.role + (worker.active ? '' : ' · inactive') })
        ]);
      })),
      adminPanel('devices', 'Crew device approval', deviceSettings())
    ]);
  }

  function editPersonScreen(id) {
    var hold = needAdmin();
    if (hold) return el('section', {}, [hold]);
    var worker = { name: '', pin: '', role: 'worker', active: true };
    if (id) {
      var found = null;
      state.admin.workers.forEach(function (item) { if (item.workerId === id) found = item; });
      if (!found) return el('section', {}, [el('p', { text: 'That person was not found.' })]);
      worker = found;
    }
    return el('section', {}, [
      el('h2', { text: id ? 'Edit person' : 'Add a person' }),
      el('form', { onSubmit: function (event) { savePerson(event, id); } }, [
        el('label', { htmlFor: 'name', text: 'Name' }),
        el('input', { id: 'name', name: 'name', required: 'required', maxlength: '80', value: worker.name }),
        el('label', { htmlFor: 'role', text: 'Role' }),
        el('select', { id: 'role', name: 'role', onChange: function (event) {
          var form = event.target.form;
          var admin = event.target.value === 'admin';
          form.querySelector('.admin-pin').hidden = !admin;
          form.elements.pin.disabled = !admin;
          form.elements.pin.required = admin && worker.role !== 'admin';
        } }, [
          el('option', { value: 'worker', text: 'Worker', selected: worker.role !== 'admin' }),
          el('option', { value: 'admin', text: 'Admin', selected: worker.role === 'admin' })
        ]),
        el('div', { class: 'admin-pin', hidden: worker.role !== 'admin' }, [
          el('label', { htmlFor: 'personPin', text: worker.role === 'admin' ? 'New admin PIN (optional)' : 'Admin PIN' }),
          el('input', { id: 'personPin', name: 'pin', type: 'password', inputmode: 'numeric',
            pattern: '[0-9]{6}', maxlength: '6', autocomplete: 'new-password', disabled: worker.role !== 'admin' })
        ]),
        el('label', { class: 'check', htmlFor: 'personActive' }, [
          el('input', { id: 'personActive', name: 'active', type: 'checkbox', checked: !!worker.active }),
          'Active'
        ]),
        el('button', { class: 'primary', type: 'submit', text: 'Save person' }),
        id && worker.role === 'admin' ? el('button', { class: 'secondary', type: 'button', text: 'Clear PIN delay', onClick: function () { clearLock(id); } }) : null
      ]),
      id && worker.role === 'worker' ? workerDevices(worker) : null,
      id && id !== state.worker.id ? deleteControl('worker', worker.name,
        { action: 'deleteWorker', workerId: worker.workerId }, '#/admin/people') : null
    ]);
  }

  function deleteControl(kind, name, request, destination) {
    var worker = kind === 'worker';
    var cancel = el('button', { class: 'secondary', type: 'button', text: 'Cancel', autofocus: true,
      onClick: function () { dialog.close(); } });
    var submit = el('button', { class: 'danger', type: 'submit', text: 'Delete' });
    var dialog = el('dialog', { class: 'delete-dialog', 'aria-labelledby': 'delete-heading' }, [
      el('h2', { id: 'delete-heading', text: 'Delete ' + name + '?' }),
      el('p', { text: 'This permanently deletes the ' + kind + '. Check-offs stay in history.' }),
      el('form', { onSubmit: function (event) {
        event.preventDefault();
        submit.disabled = true;
        cancel.disabled = true;
        var body = Object.assign({ confirmed: true }, request);
        if (worker) body.assignee = event.target.elements.reassign.value;
        adminUpdate(body, worker ? 'Worker deleted.' : 'Job deleted.', destination);
      } }, [
        worker ? el('label', { htmlFor: 'reassign', text: 'Move open jobs with no other assignees to' }) : null,
        worker ? el('select', { id: 'reassign', name: 'reassign' }, assigneeOptions(request.workerId)) : null,
        el('div', { class: 'row-actions' }, [cancel, submit])
      ])
    ]);
    dialog.addEventListener('cancel', function (event) {
      if (submit.disabled) event.preventDefault();
    });
    return el('div', {}, [
      el('button', { class: 'secondary', type: 'button', text: 'Delete ' + kind,
        onClick: function () { dialog.showModal(); } }),
      dialog
    ]);
  }

  function adminUpdate(body, notice, destination) {
    body.token = state.token;
    api(body).then(function (result) {
      if (!result.ok) throw new Error(result.error || 'Could not save');
      state.admin = null;
      state.error = '';
      state.notice = notice;
      if (body.action === 'editCompletionHours') refreshJobs();
      if (destination) {
        state.keepNotice = true;
        location.hash = destination;
      } else render(true);
    }).catch(function (err) {
      state.error = err.message || 'Could not save';
      render(true);
    });
  }

  function clearLock(id) {
    api({ action: 'clearLock', token: state.token, workerId: id }).then(function (result) {
      if (!result.ok) {
        state.error = result.error || 'Could not clear the lock';
        render(true);
        return;
      }
      state.notice = 'Lock cleared.';
      render(true);
    }).catch(function (err) {
      state.error = err.message || 'Could not clear the lock';
      render(true);
    });
  }

  function savePerson(event, id) {
    event.preventDefault();
    var form = event.target;
    api({
      action: 'saveWorker',
      token: state.token,
      workerId: id,
      name: form.name.value,
      pin: form.role.value === 'admin' ? form.elements.pin.value : '',
      role: form.role.value,
      active: form.active.checked
    }).then(function (result) {
      if (!result.ok) {
        state.error = result.error || 'Could not save that person';
        render(true);
        return;
      }
      state.admin = null;
      state.notice = 'Saved.';
      state.keepNotice = true;
      location.hash = '#/admin/people';
    }).catch(function (err) {
      state.error = err.message || 'Could not save that person';
      render(true);
    });
  }

  function listsScreen() {
    var hold = needAdmin();
    if (hold) return el('section', {}, [hold]);
    var sync = state.admin.sync || {};
    return el('section', {}, [
      el('h2', { text: 'Lists' }),
      el('button', { class: 'primary', type: 'button', text: 'Sync from Deere', onClick: requestSync }),
      el('p', { class: 'meta', text: syncLine(sync) }),
      el('h2', { text: 'Fields' }),
      el('div', {}, state.admin.fields.map(function (row) { return listLine('Fields', row); })),
      el('h2', { text: 'Equipment' }),
      state.admin.equipment.length ? el('div', {}, state.admin.equipment.map(function (row) { return listLine('Equipment', row); })) : el('p', { class: 'meta', text: 'None yet. They show up after the first sync.' })
    ]);
  }

  function listLine(tab, row) {
    var inputId = tab + '-name-' + row.row;
    return el('form', { class: 'list-line', onSubmit: function (event) {
      event.preventDefault();
      adminUpdate({ action: 'saveDisplayName', tab: tab, key: row.key, row: row.row,
        name: event.target.elements.displayName.value }, 'Display name saved.');
    } }, [
      el('label', { htmlFor: inputId, text: 'Display name' }),
      el('input', { id: inputId, name: 'displayName', value: row.name, required: true, maxlength: '120' }),
      el('button', { class: 'secondary', type: 'submit', text: 'Save name' })
    ]);
  }

  function syncLine(sync) {
    if (!sync.lastDeereSyncAt && !sync.syncRequested) return 'No sync yet.';
    var parts = [];
    if (sync.syncRequested) parts.push('Sync requested');
    if (sync.lastDeereSyncAt) parts.push('Last sync ' + sync.lastDeereSyncAt);
    if (sync.lastDeereSyncStatus) parts.push(sync.lastDeereSyncStatus);
    if (sync.lastDeereSyncCounts) parts.push(sync.lastDeereSyncCounts);
    return parts.join(' · ');
  }

  function requestSync() {
    api({ action: 'requestSync', token: state.token }).then(function (result) {
      if (!result.ok) {
        state.error = result.error || 'Could not request a sync';
        render(true);
        return;
      }
      state.notice = 'Sync requested. The shop computer picks it up on its next check.';
      state.admin = null;
      render(true);
    }).catch(function (err) {
      state.error = err.message || 'Could not request a sync';
      render(true);
    });
  }

  // This metadata is separate from saved check-offs and never clears the jobs queue.
  var alertCtx = { workerIds: [], shared: false, binding: null, stopped: [] };
  var alertUi = { publicKey: '', checked: false, loading: false, ready: false, busy: false, message: '', jump: '' };

  function alertSupported() {
    return typeof Notification !== 'undefined' && typeof PushManager !== 'undefined' &&
      !!navigator.serviceWorker && !!(window.crypto && window.crypto.getRandomValues);
  }

  function alertRandom() {
    return Array.from(window.crypto.getRandomValues(new Uint8Array(16)), function (n) {
      return n.toString(16).padStart(2, '0');
    }).join('');
  }

  function saveAlertContext() {
    // A worker switch also takes effect in other open copies of the application.
    try { localStorage.setItem('farm-jobs-alert-context', JSON.stringify(alertCtx)); } catch (_) {}
    return idbSet('alerts', alertCtx);
  }

  var alertUnsubscribing = Promise.resolve();
  function stopAlerts() {
    var old = alertCtx.binding;
    alertCtx.binding = null;
    if (old) {
      alertCtx.stopped = (alertCtx.stopped || []).concat([{ install: old.install, stopKey: old.stopKey }]);
      if (navigator.serviceWorker) {
        alertUnsubscribing = navigator.serviceWorker.getRegistration().then(function (reg) {
          if (!reg) return;
          if (reg.getNotifications) reg.getNotifications().then(function (notes) {
            notes.filter(function (n) { return n.data && n.data.install === old.install; })
              .forEach(function (n) { n.close(); });
          }).catch(function () {});
          return reg.pushManager && reg.pushManager.getSubscription().then(function (sub) {
            if (sub && !alertCtx.binding) return sub.unsubscribe();
          });
        }).catch(function () {});
      }
    }
    saveAlertContext().then(flushStoppedAlerts).catch(function () {});
  }

  var alertStopFlush = null;
  function flushStoppedAlerts() {
    if (alertStopFlush || !state.online || !alertCtx.stopped.length) return alertStopFlush;
    var stop = alertCtx.stopped[0];
    alertStopFlush = api(Object.assign({ action: 'alertStop' }, stop)).then(function (response) {
      if (!response.ok) return;
      alertCtx.stopped = alertCtx.stopped.filter(function (entry) { return entry.install !== stop.install; });
      return saveAlertContext().then(function () {
        alertStopFlush = null;
        return flushStoppedAlerts();
      });
    }).catch(function () {}).finally(function () { alertStopFlush = null; });
    return alertStopFlush;
  }

  var ALERT_WORKER_PREFIX = 'farm-jobs-alert-worker:';
  function rememberAlertWorker(id) {
    try { localStorage.setItem(ALERT_WORKER_PREFIX + encodeURIComponent(id), '1'); } catch (_) {}
    if (!Array.isArray(alertCtx.workerIds)) {
      var seen = alertCtx.observedWorkers || [];
      if (seen.indexOf(id) === -1) {
        alertCtx.observedWorkers = seen.concat(id);
        saveAlertContext().catch(function () {});
      }
    }
  }

  function alertStoredAccounts(prefix) {
    var ids = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        if (key && key.indexOf(prefix) === 0 && localStorage.getItem(key)) {
          ids.push(decodeURIComponent(key.slice(prefix.length)));
        }
      }
    } catch (_) {}
    return ids;
  }

  // Older previews stored one ID with no role and a sticky shared flag. Keep
  // ambiguous histories blocked; an admin can confirm a legacy phone only
  // after the roster rules out any other locally remembered worker.
  function alertHistory(ctx, worker, roster, devices) {
    var legacy = !Array.isArray(ctx.workerIds);
    var ids = (legacy ? ctx.observedWorkers || [] : ctx.workerIds).concat(alertStoredAccounts(ALERT_WORKER_PREFIX));
    var unknown = false;
    (devices || []).concat(legacy && ctx.first ? [ctx.first] : []).forEach(function (id) {
      if (id === worker) return;
      var account = roster && roster.find(function (person) { return person.workerId === id; });
      if (account && account.role === 'worker') ids.push(id);
      else if (!account || account.role !== 'admin') unknown = true;
    });
    if (worker) ids.push(worker);
    ids = ids.filter(function (id, index) { return ids.indexOf(id) === index; });
    return {
      legacy: legacy, ids: ids, unknown: unknown,
      shared: ids.length > 1 || (!legacy && ctx.shared === true)
    };
  }

  var alertRoster = null;
  var alertRosterRequest = false;
  function loadAlertRoster() {
    if (alertRosterRequest || !state.online) return;
    alertRosterRequest = true;
    api({ action: 'signInWorkers' }).then(function (res) {
      if (res.ok && Array.isArray(res.workers)) {
        alertRoster = res.workers;
        alertWorkerReady();
        render();
      }
    }).catch(function () {}).finally(function () { alertRosterRequest = false; });
  }

  function confirmLegacyAlerts() {
    if (!state.worker || state.worker.role !== 'worker' || !state.online || !alertRoster) return;
    var history = alertHistory(alertCtx, state.worker.id, alertRoster, alertStoredAccounts('farm-jobs-device:'));
    if (!history.legacy || !alertCtx.legacyAdmin || !alertCtx.shared || history.shared || history.unknown) return;
    alertCtx.workerIds = history.ids;
    delete alertCtx.first;
    delete alertCtx.observedWorkers;
    delete alertCtx.legacyAdmin;
    alertCtx.shared = false;
    saveAlertContext().catch(function () {});
    alertWorkerReady();
    render(true);
  }

  function alertWorkerReady() {
    if (!state.worker || !alertUi.ready) return;
    var id = state.worker.id;
    if (alertCtx.binding && alertCtx.binding.worker !== id) stopAlerts();
    if (state.worker.role === 'admin') {
      if (!Array.isArray(alertCtx.workerIds) && alertCtx.shared && !alertCtx.legacyAdmin) {
        alertCtx.legacyAdmin = true;
        saveAlertContext().catch(function () {});
      }
      return;
    }
    if (state.worker.role !== 'worker') return;
    rememberAlertWorker(id);
    var devices = alertStoredAccounts('farm-jobs-device:');
    var history = alertHistory(alertCtx, id, alertRoster, devices);
    if (!alertRoster && (history.unknown || (history.legacy && alertCtx.shared))) loadAlertRoster();
    if (history.shared || (!history.legacy && history.unknown)) {
      // Block unresolved legacy device credentials until the roster arrives,
      // but only mark new history permanently shared for known worker IDs.
      if (history.shared && (history.legacy || !alertCtx.shared)) {
        alertCtx.workerIds = history.ids;
        alertCtx.shared = true;
        delete alertCtx.first;
        delete alertCtx.observedWorkers;
        delete alertCtx.legacyAdmin;
        stopAlerts();
      }
      return;
    }
    if (history.legacy) {
      if (history.unknown || alertCtx.shared) return;
      alertCtx.workerIds = history.ids;
      alertCtx.shared = false;
      delete alertCtx.first;
      delete alertCtx.observedWorkers;
      saveAlertContext().catch(function () {});
    } else if (alertCtx.workerIds.length !== history.ids.length) {
      alertCtx.workerIds = history.ids;
      saveAlertContext().catch(function () {});
    }
    if (alertUi.loading || alertUi.checked || !state.online || !alertSupported() ||
        !state.db || state.worker.role !== 'worker' || alertCtx.shared) return;
    alertUi.loading = true;
    var currentToken = state.token;
    api({ action: 'alertInfo', token: currentToken }).then(function (res) {
      if (res.ok && state.token === currentToken) { alertUi.publicKey = res.publicKey || ''; alertUi.checked = true; }
    }).catch(function () {}).finally(function () {
      alertUi.loading = false;
      render();
    });
  }

  function alertPublicKey(value) {
    var text = value.replace(/-/g, '+').replace(/_/g, '/');
    while (text.length % 4) text += '=';
    return Uint8Array.from(atob(text), function (c) { return c.charCodeAt(0); });
  }

  function alertEligible(worker) {
    var history = alertHistory(alertCtx, worker, alertRoster, alertStoredAccounts('farm-jobs-device:'));
    return !history.shared && !history.unknown && !alertCtx.shared;
  }

  function changeAlert(kind, enabled, personal) {
    if (!state.online || !state.worker || state.worker.role !== 'worker' || !state.db || alertUi.busy ||
        !alertUi.publicKey || !alertEligible(state.worker.id)) return;
    var token = state.token, worker = state.worker.id, present = alertCtx.binding;
    if (enabled && !present && !personal) {
      alertUi.message = 'Confirm this is your personal device first.';
      render(true);
      return;
    }
    var next = Object.assign({ worker: worker, install: alertRandom(), stopKey: alertRandom() + alertRandom(),
      assignment: false, morning: false }, present || {});
    next[kind] = enabled;
    if (!next.assignment && !next.morning) {
      stopAlerts();
      alertUi.message = 'Alerts are off.';
      render(true);
      return;
    }

    // Request on the gesture itself, before any await.
    var decision = Notification.permission === 'default' && enabled ?
      Notification.requestPermission() : Promise.resolve(Notification.permission);
    alertUi.busy = true;
    alertUi.message = '';
    render(true);
    var timedOut;
    var ready = Promise.race([navigator.serviceWorker.ready, new Promise(function (_, reject) {
      timedOut = setTimeout(function () { reject(new Error('Reopen Farm Jobs and try again.')); }, 8000);
    })]);
    // Attach a handler immediately; permission dialogs may remain open for a while.
    ready.catch(function () {});
    Promise.resolve(decision).then(function (permission) {
      if (permission !== 'granted') {
        stopAlerts();
        throw new Error('Alerts are off. Allow notifications in your phone or browser settings to turn them on.');
      }
      return ready;
    }).then(function (reg) {
      return alertUnsubscribing.then(function () {
        return reg.pushManager.getSubscription();
      }).then(function (sub) {
        return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: alertPublicKey(alertUi.publicKey) });
      });
    }).then(function (sub) {
      if (state.token !== token || !alertEligible(worker)) return;
      return api({ action: 'alertSave', token: token, install: next.install, stopKey: next.stopKey,
        personal: true, assignment: next.assignment, morning: next.morning, subscription: sub.toJSON() })
        .then(function (result) {
          if (!result.ok) throw new Error(result.error || 'Could not save alerts.');
          if (state.token !== token || !alertEligible(worker)) {
            alertCtx.stopped.push({ install: next.install, stopKey: next.stopKey });
            return saveAlertContext().then(flushStoppedAlerts);
          }
          alertCtx.binding = next;
          return saveAlertContext();
        });
    }).catch(function (err) {
      alertUi.message = err.message || 'Could not save alerts. Try again.';
    }).finally(function () {
      clearTimeout(timedOut);
      alertUi.busy = false;
      render(true);
    });
  }

  function alertsPanel() {
    if (!state.worker || state.worker.role !== 'worker' || !alertUi.ready) return null;
    var title = el('h3', { text: 'Alerts' });
    var history = alertHistory(alertCtx, state.worker.id, alertRoster, alertStoredAccounts('farm-jobs-device:'));
    if (history.legacy && alertCtx.shared && !history.shared && !history.unknown && state.online && alertRoster) {
      if (alertCtx.legacyAdmin) return el('section', { class: 'card' }, [title,
        el('p', { text: 'An older preview marked this browser as shared. Confirm only if no other worker uses it.' }),
        el('button', { class: 'secondary', type: 'button', text: 'Re-confirm my personal device', onClick: confirmLegacyAlerts })]);
      return el('section', { class: 'card' }, [title,
        el('p', { text: 'Alerts are off. If this is your personal phone, sign in as Admin once in this browser, then switch back to your worker account to re-confirm it.' })]);
    }
    if (alertCtx.shared || history.shared || history.unknown) return el('section', { class: 'card' }, [title,
      el('p', { text: 'Alerts stay off on shared devices.' })]);
    if (!alertSupported() || !state.db) return el('section', { class: 'card' }, [title,
      el('p', { text: 'Alerts aren’t available in this browser. On iPhone or iPad, open Farm Jobs from your Home Screen.' })]);
    if (!alertUi.publicKey) return el('section', { class: 'card' }, [title,
      el('p', { text: state.online ? 'Alerts aren’t available yet.' : 'Go online to set up alerts.' })]);
    var binding = alertCtx.binding || {};
    var confirmation = el('input', { type: 'checkbox', disabled: alertUi.busy || !state.online });
    function toggle(key, label) {
      return el('label', { class: 'check' }, [el('input', { type: 'checkbox', role: 'switch', checked: !!binding[key],
        disabled: alertUi.busy || !state.online,
        onChange: function (event) { changeAlert(key, event.target.checked, confirmation.checked); }
      }), ' ' + label]);
    }
    return el('section', { class: 'card', 'aria-label': 'Alerts' }, [
      title, binding.install ? null : el('label', { class: 'check' }, [confirmation, ' This is my personal device']),
      toggle('assignment', 'New assignment'), toggle('morning', 'Morning summary (6:30 a.m. Central)'),
      el('p', { class: 'meta', role: 'status', text: alertUi.message || (state.online ? 'Alerts show counts, not job names.' : 'Go online to change alerts.') })
    ]);
  }

  function boot() {
    state.picked = loadPicked();
    registerSw();
    window.addEventListener('hashchange', function () {
      alertUi.jump = '';
      state.deviceCode = null;
      if (!state.keepNotice) state.notice = '';
      state.keepNotice = false;
      state.error = '';
      render(true);
    });
    window.addEventListener('online', function () {
      state.online = true;
      alertWorkerReady();
      flushStoppedAlerts();
      if (!state.worker) {
        state.rosterFailed = false;
        if (state.picked && state.picked.role === 'worker' && !state.enrollment) signIn('');
        render(true);
      }
      else if (state.enrollment || route().name === 'settings') render(true);
      flush();
      refreshJobs();
    });
    window.addEventListener('storage', function (event) {
      if (!event.key || !event.newValue) return;
      if (event.key.indexOf(ALERT_WORKER_PREFIX) === 0) {
        alertWorkerReady();
        render();
      } else if (event.key === 'farm-jobs-alert-context') {
        try { alertCtx = JSON.parse(event.newValue); render(); } catch (_) {}
      }
    });
    window.addEventListener('offline', function () {
      state.online = false;
      if (route().name === 'settings') render(true);
      else updateBanner();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        state.online = true;
        flush();
        refreshJobs();
      }
    });
    setInterval(function () {
      flush();
      var screenName = route().name;
      if ((screenName === 'home' || screenName === 'upcoming') && document.visibilityState === 'visible') {
        if (state.online) refreshJobs();
        else render();
      }
    }, 15000);

    openDb().then(function (db) {
      state.db = db;
      return Promise.all([idbGet('session'), idbGet('jobs'), idbGet('queue'), idbGet('alerts'), idbGet('blockNotices')]);
    }).then(function (loaded) {
      var session = loaded[0];
      var jobs = loaded[1];
      var queue = loaded[2];
      if (loaded[3]) alertCtx = loaded[3];
      if (Array.isArray(loaded[4])) state.blockNotices = loaded[4];
      if (session && session.token && session.worker && state.picked && state.picked.workerId === session.worker.id) {
        state.token = session.token;
        state.worker = session.worker;
      }
      if (jobs && [13, 14, 15].includes(jobs.version) && state.worker && jobs.workerId === state.worker.id) {
        state.jobs = jobs.version === 15 ? jobs : Object.assign({}, jobs, {
          items: (jobs.week || []).concat(jobs.month || [], jobs.oneTime || [])
        });
      }
      if (Array.isArray(queue)) state.pending = queue;
    }).catch(function () {}).then(function () {
      alertUi.ready = true;
      alertWorkerReady();
      flushStoppedAlerts();
      render(true);
      if (state.token && state.online) refreshJobs();
      else if (state.online && state.picked && state.picked.role === 'worker') signIn('');
      flush();
    });
  }

  boot();
})();
