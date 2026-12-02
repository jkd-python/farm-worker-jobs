(function () {
  var MAX_PHOTO = 3 * 1024 * 1024;
  var state = {
    db: null,
    token: '',
    worker: null,
    jobs: { week: [], month: [] },
    pending: [],
    online: navigator.onLine,
    notice: '',
    error: '',
    keepNotice: false,
    flushing: null,
    busy: false,
    admin: null,
    adminLoading: false,
    adminFailed: false,
    previewUrl: '',
    picked: null,
    roster: null,
    rosterLoading: false,
    rosterFailed: false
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
    if (!state.online) {
      if (waiting.length) {
        return 'Offline. ' + waiting.length + ' check-off' + (waiting.length === 1 ? '' : 's') + ' will sync within a minute of reconnecting.';
      }
      return 'Offline. You can still check jobs off. They sync when you reconnect.';
    }
    if (waiting.length) return 'Waiting to sync ' + waiting.length + ' check-off' + (waiting.length === 1 ? '' : 's') + '.';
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
    var pin = document.querySelector('input[name="pin"]');
    if (pin) pin.focus();
  }

  function shell(current) {
    var kids = [header()];
    var banner = bannerText();
    if (banner) kids.push(el('div', { class: 'banner', 'data-banner': '1', text: banner }));
    else kids.push(el('div', { class: 'banner', 'data-banner': '1', hidden: true }));
    if (state.notice) kids.push(el('div', { class: 'notice', text: state.notice }));
    if (state.error) kids.push(el('div', { class: 'error', text: state.error }));
    kids.push(screen(current));
    return el('main', { class: 'app' }, kids);
  }

  function header() {
    var nav = [];
    if (state.worker) {
      nav.push(el('a', { href: '#/', text: 'My jobs' }));
      if (isAdmin()) {
        nav.push(el('a', { href: '#/admin/jobs', text: 'Jobs' }));
        nav.push(el('a', { href: '#/admin/people', text: 'People' }));
        nav.push(el('a', { href: '#/admin/lists', text: 'Lists' }));
      }
      nav.push(el('button', { class: 'text-button', type: 'button', text: 'Sign out', onClick: signOut }));
    }
    return el('header', {}, [
      el('div', { class: 'header-inner' }, [
        el('img', { class: 'logo', src: 'logo.png', alt: 'Dickson Farm, Hunter, ND', width: '82', height: '72' }),
        state.worker ? el('p', { text: state.worker.name + (isAdmin() ? ' · admin' : '') }) : null,
        nav.length ? el('nav', {}, nav) : null
      ])
    ]);
  }

  function screen(current) {
    if (!apiUrl()) return setupScreen();
    if (!state.worker) return loginScreen();
    if (current.name === 'job') return jobScreen(current.id);
    if (current.name === 'adminJobs') return adminJobsScreen();
    if (current.name === 'editJob') return editJobScreen(current.id);
    if (current.name === 'people') return peopleScreen();
    if (current.name === 'editPerson') return editPersonScreen(current.id);
    if (current.name === 'lists') return listsScreen();
    return homeScreen();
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
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  function rememberWorker(worker) {
    state.picked = { workerId: worker.workerId, name: worker.name };
    try { localStorage.setItem('farm-jobs-worker', JSON.stringify(state.picked)); } catch (err) {}
    render(true);
  }

  function forgetWorker() {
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
      state.error = err.message || 'Could not load names';
      render();
    });
  }

  function rosterScreen() {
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
        text: worker.name,
        onClick: function () { rememberWorker(worker); }
      });
    });
    return el('section', {}, [
      el('h2', { text: 'Who are you?' }),
      state.rosterLoading && !state.roster ? el('p', { text: 'Loading…' }) : null
    ].concat(buttons.length ? buttons : []));
  }

  function loginScreen() {
    if (!state.picked) return rosterScreen();
    return el('section', {}, [
      el('h2', { text: state.picked.name }),
      el('form', { onSubmit: onPin }, [
        el('label', { htmlFor: 'pin', text: 'PIN' }),
        el('input', { id: 'pin', name: 'pin', inputmode: 'numeric', autocomplete: 'off', maxlength: '6', required: 'required' }),
        el('button', { class: 'primary', type: 'submit', text: state.busy ? 'Checking…' : 'Sign in', disabled: state.busy })
      ]),
      el('button', { class: 'text-button', type: 'button', text: 'Not you?', onClick: forgetWorker })
    ]);
  }

  function onPin(event) {
    event.preventDefault();
    if (state.busy || !state.picked) return;
    var pin = String(event.target.pin.value || '').replace(/\s+/g, '');
    state.busy = true;
    state.error = '';
    render(true);
    api({ action: 'login', workerId: state.picked.workerId, pin: pin }).then(function (result) {
      state.busy = false;
      if (!result.ok) {
        state.error = result.error || 'Wrong PIN';
        render(true);
        return;
      }
      state.token = result.token;
      state.worker = result.worker;
      return saveSession().then(refreshJobs).then(flush);
    }).catch(function (err) {
      state.busy = false;
      state.error = err.message || 'Could not reach the server';
      render(true);
    });
  }

  function signOut() {
    state.token = '';
    state.worker = null;
    state.jobs = { week: [], month: [] };
    state.admin = null;
    state.adminFailed = false;
    state.notice = '';
    state.error = '';
    saveSession();
    idbSet('jobs', null);
    if (location.hash && location.hash !== '#/' && location.hash !== '#') location.hash = '#/';
    else render(true);
  }

  function homeScreen() {
    var week = state.jobs.week || [];
    var month = state.jobs.month || [];
    return el('div', {}, [
      el('section', {}, [
        el('h2', { text: 'This week' }),
        week.length ? el('div', {}, week.map(jobCard)) : el('p', { class: 'meta', text: 'Nothing due this week.' })
      ]),
      el('section', {}, [
        el('h2', { text: 'This month' }),
        month.length ? el('div', {}, month.map(jobCard)) : el('p', { class: 'meta', text: 'Nothing due this month.' })
      ]),
      el('button', { class: 'secondary', type: 'button', text: 'Refresh', onClick: function () { refreshJobs(); } })
    ]);
  }

  function jobCard(job) {
    var pending = pendingFor(job.jobId);
    var bits = [el('strong', { text: job.title || 'Job' })];
    if (job.fieldLabel) bits.push(el('div', { class: 'meta', text: 'Field: ' + job.fieldLabel }));
    if (job.equipmentLabel) bits.push(el('div', { class: 'meta', text: 'Equipment: ' + job.equipmentLabel }));
    bits.push(el('div', { class: 'tag ' + (job.status === 'overdue' ? 'overdue' : ''), text: job.status === 'overdue' ? 'Overdue' : 'Due' }));
    if (pending) bits.push(el('div', { class: 'meta', text: pending.error || 'Waiting to sync' }));
    return el('a', { class: 'card ' + (job.status || ''), href: '#/job/' + encodeURIComponent(job.jobId) }, bits);
  }

  function findJob(id) {
    var lists = (state.jobs.week || []).concat(state.jobs.month || []);
    for (var i = 0; i < lists.length; i++) {
      if (lists[i].jobId === id) return lists[i];
    }
    return null;
  }

  function jobScreen(id) {
    var job = findJob(id);
    if (!job) {
      return el('section', {}, [
        el('h2', { text: 'Job' }),
        el('p', { text: 'That job is not on this phone. Open My jobs once while you have a signal.' }),
        el('a', { class: 'tap', href: '#/', text: 'Back to my jobs' })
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
      el('h2', { text: job.title || 'Job' }),
      el('p', { class: 'tag ' + (job.status === 'overdue' ? 'overdue' : ''), text: statusLine(job) }),
      job.fieldLabel ? el('p', { text: 'Field: ' + job.fieldLabel }) : null,
      job.equipmentLabel ? el('p', { text: 'Equipment: ' + job.equipmentLabel }) : null,
      job.notes ? el('p', { class: 'meta', text: job.notes }) : null,
      pending && pending.error ? el('div', { class: 'error', text: pending.error }) : null,
      pending && !pending.error ? el('p', { text: 'Saved on this phone. Waiting to sync.' }) : null,
      el('form', { onSubmit: function (event) { onComplete(event, job, file); } }, [
        el('label', { htmlFor: 'note', text: 'Note' }),
        el('textarea', { id: 'note', name: 'note', maxlength: '2000' }),
        el('label', { class: 'tap', htmlFor: 'photo', text: 'Photo' }),
        file,
        preview,
        el('button', {
          class: 'primary',
          type: 'submit',
          text: state.busy ? 'Saving…' : 'Check off',
          disabled: state.busy || (pending && !pending.error)
        })
      ]),
      pending && pending.error ? el('div', { class: 'row-actions' }, [
        el('button', { class: 'text-button', type: 'button', text: 'Try again', onClick: function () { retryPending(pending.id); } }),
        el('button', { class: 'text-button', type: 'button', text: 'Discard', onClick: function () { discardPending(pending.id); } })
      ]) : null
    ]);
  }

  function statusLine(job) {
    if (job.frequency === 'monthly') return job.status === 'overdue' ? 'Overdue monthly job' : 'Due this month';
    return job.status === 'overdue' ? 'Overdue weekly job' : 'Due this week';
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
    return api({ action: 'myJobs', token: state.token }).then(function (result) {
      if (!result.ok) {
        if (result.error === 'Sign in again') {
          state.token = '';
          state.worker = null;
          saveSession();
        } else state.error = result.error || 'Could not load jobs';
        render();
        return;
      }
      state.worker = result.worker || state.worker;
      state.jobs = { workerId: state.worker.id, week: result.week || [], month: result.month || [] };
      return idbSet('jobs', state.jobs);
    }).then(function () { render(); }).catch(function () { updateBanner(); });
  }

  function flush() {
    if (!state.online || !state.token || !state.worker) {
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
    return api({
      action: 'complete',
      token: state.token,
      completionId: item.id,
      jobId: item.jobId,
      note: item.note,
      completedAt: item.completedAt,
      photoBase64: item.photoBase64 || ''
    }).then(function (result) {
      if (!result.ok) {
        if (result.error === 'Sign in again') {
          state.token = '';
          state.worker = null;
          saveSession();
          render(true);
          return;
        }
        item.error = result.error || 'Could not save';
        return idbSet('queue', state.pending).then(function () {
          render();
          return drain();
        });
      }
      state.pending = state.pending.filter(function (queued) { return queued.id !== item.id; });
      state.notice = 'Checked off.';
      return idbSet('queue', state.pending).then(refreshJobs).then(drain);
    }).catch(function () {
      updateBanner();
    });
  }

  function needAdmin() {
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
    Promise.all([
      api({ action: 'listJobs', token: state.token }),
      api({ action: 'listWorkers', token: state.token }),
      api({ action: 'lists', token: state.token }),
      api({ action: 'completions', token: state.token })
    ]).then(function (parts) {
      state.adminLoading = false;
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
        workers: parts[1].workers || [],
        fields: parts[2].fields || [],
        equipment: parts[2].equipment || [],
        sync: parts[2].sync || {},
        completions: parts[3].completions || []
      };
      render();
    }).catch(function (err) {
      state.adminLoading = false;
      state.adminFailed = true;
      state.error = err.message || 'Could not load admin data';
      render();
    });
  }

  function adminJobsScreen() {
    var hold = needAdmin();
    if (hold) return el('section', {}, [hold]);
    var workers = {};
    state.admin.workers.forEach(function (worker) { workers[worker.workerId] = worker.name; });
    return el('section', {}, [
      el('h2', { text: 'Jobs' }),
      el('a', { class: 'tap', href: '#/admin/job/new', text: 'Add a job' }),
      el('div', {}, state.admin.jobs.map(function (job) {
        return el('a', { class: 'card', href: '#/admin/job/' + encodeURIComponent(job.jobId) }, [
          el('strong', { text: job.title }),
          el('div', { class: 'meta', text: job.frequency + ' · ' + (workers[job.assignee] || 'unassigned') + (job.active ? '' : ' · inactive') }),
          el('div', { class: 'meta', text: 'Next due ' + (job.nextDueDate || '—') + (job.status ? ' · ' + job.status : '') })
        ]);
      })),
      el('h2', { text: 'Recent check-offs' }),
      state.admin.completions.length ? el('div', {}, state.admin.completions.map(completionLine)) : el('p', { class: 'meta', text: 'None yet.' })
    ]);
  }

  function completionLine(item) {
    var link = /^https:\/\//i.test(item.photoLink || '') ? item.photoLink : '';
    return el('div', { class: 'list-line' }, [
      el('strong', { text: item.jobTitle || item.jobId }),
      el('small', { text: (item.workerName || '') + (item.completedAt ? ' · ' + item.completedAt : '') }),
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
    job = job || { title: '', frequency: 'weekly', fieldTag: '', equipmentTag: '', assignee: '', active: true, notes: '' };
    return el('section', {}, [
      el('h2', { text: id ? 'Edit job' : 'Add a job' }),
      el('form', { onSubmit: function (event) { saveJob(event, id); } }, [
        el('label', { htmlFor: 'title', text: 'Title' }),
        el('input', { id: 'title', name: 'title', required: 'required', maxlength: '200', value: job.title }),
        el('label', { htmlFor: 'frequency', text: 'Frequency' }),
        el('select', { id: 'frequency', name: 'frequency' }, [
          el('option', { value: 'weekly', text: 'Weekly', selected: job.frequency === 'weekly' ? 'selected' : null }),
          el('option', { value: 'monthly', text: 'Monthly', selected: job.frequency === 'monthly' ? 'selected' : null })
        ]),
        el('label', { htmlFor: 'fieldTag', text: 'Field tag' }),
        el('input', { id: 'fieldTag', name: 'fieldTag', list: 'field-tags', value: job.fieldTag, placeholder: 'Deere field id' }),
        dataList('field-tags', state.admin.fields),
        el('label', { htmlFor: 'equipmentTag', text: 'Equipment tag' }),
        el('input', { id: 'equipmentTag', name: 'equipmentTag', list: 'equipment-tags', value: job.equipmentTag, placeholder: 'Deere id, or Combine / Planter / Sprayer / Tractor' }),
        dataList('equipment-tags', state.admin.equipment),
        el('label', { htmlFor: 'assignee', text: 'Assignee' }),
        el('select', { id: 'assignee', name: 'assignee', required: 'required' }, state.admin.workers.map(function (worker) {
          return el('option', {
            value: worker.workerId,
            text: worker.name + (worker.active ? '' : ' (inactive)'),
            selected: worker.workerId === job.assignee ? 'selected' : null
          });
        })),
        el('label', { class: 'check', htmlFor: 'active' }, [
          el('input', { id: 'active', name: 'active', type: 'checkbox', checked: !!job.active }),
          'Active'
        ]),
        el('label', { htmlFor: 'notes', text: 'Notes' }),
        el('textarea', { id: 'notes', name: 'notes', maxlength: '2000', value: job.notes }),
        el('button', { class: 'primary', type: 'submit', text: 'Save job' })
      ])
    ]);
  }

  function dataList(id, rows) {
    return el('datalist', { id: id }, (rows || []).map(function (row) {
      var value = row.deereId || row.name;
      var label = row.displayName || row.name || row.deereId;
      if (!value) return null;
      return el('option', { value: value, label: label });
    }));
  }

  function saveJob(event, id) {
    event.preventDefault();
    var form = event.target;
    api({
      action: 'saveJob',
      token: state.token,
      jobId: id,
      title: form.title.value,
      frequency: form.frequency.value,
      fieldTag: form.fieldTag.value,
      equipmentTag: form.equipmentTag.value,
      assignee: form.assignee.value,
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
      }))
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
        el('label', { htmlFor: 'personPin', text: 'PIN' }),
        el('input', {
          id: 'personPin',
          name: 'pin',
          inputmode: 'numeric',
          maxlength: '6',
          value: '',
          placeholder: id ? 'New 6-digit PIN, or leave blank' : '6 digits',
          required: id ? null : 'required'
        }),
        el('label', { htmlFor: 'role', text: 'Role' }),
        el('select', { id: 'role', name: 'role' }, [
          el('option', { value: 'worker', text: 'Worker', selected: worker.role !== 'admin' ? 'selected' : null }),
          el('option', { value: 'admin', text: 'Admin', selected: worker.role === 'admin' ? 'selected' : null })
        ]),
        el('label', { class: 'check', htmlFor: 'personActive' }, [
          el('input', { id: 'personActive', name: 'active', type: 'checkbox', checked: !!worker.active }),
          'Active'
        ]),
        el('button', { class: 'primary', type: 'submit', text: 'Save person' }),
        id ? el('button', { class: 'secondary', type: 'button', text: 'Clear lock', onClick: function () { clearLock(id); } }) : null
      ])
    ]);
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
    var pin = String(form.pin.value || '').replace(/\s+/g, '');
    if (!(id && !pin) && !/^\d{6}$/.test(pin)) {
      state.error = 'PIN must be 6 digits';
      render(true);
      return;
    }
    api({
      action: 'saveWorker',
      token: state.token,
      workerId: id,
      name: form.name.value,
      pin: form.pin.value,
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
      el('p', { class: 'meta', text: 'Fields and equipment come from Deere. This screen does not edit them.' }),
      el('button', { class: 'primary', type: 'button', text: 'Sync from Deere', onClick: requestSync }),
      el('p', { class: 'meta', text: syncLine(sync) }),
      el('h2', { text: 'Fields' }),
      el('div', {}, state.admin.fields.map(listLine)),
      el('h2', { text: 'Equipment' }),
      state.admin.equipment.length ? el('div', {}, state.admin.equipment.map(listLine)) : el('p', { class: 'meta', text: 'None yet. They show up after the first sync.' })
    ]);
  }

  function listLine(row) {
    var name = row.displayName || row.name || row.deereId || 'Unnamed';
    var bits = [name];
    if (row.archived && String(row.archived).toUpperCase() !== 'FALSE') bits.push(row.archived);
    if (row.category) bits.push(row.category);
    if (row.deereId) bits.push(row.deereId);
    return el('div', { class: 'list-line' }, [
      el('strong', { text: name }),
      el('small', { text: bits.slice(1).join(' · ') }),
      row.notes ? el('small', { text: 'Notes: ' + row.notes }) : null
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

  function boot() {
    state.picked = loadPicked();
    registerSw();
    window.addEventListener('hashchange', function () {
      if (!state.keepNotice) state.notice = '';
      state.keepNotice = false;
      state.error = '';
      render(true);
    });
    window.addEventListener('online', function () {
      state.online = true;
      flush();
      refreshJobs();
    });
    window.addEventListener('offline', function () {
      state.online = false;
      updateBanner();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        state.online = true;
        flush();
        refreshJobs();
      }
    });
    setInterval(function () { flush(); }, 15000);

    openDb().then(function (db) {
      state.db = db;
      return Promise.all([idbGet('session'), idbGet('jobs'), idbGet('queue')]);
    }).then(function (loaded) {
      var session = loaded[0];
      var jobs = loaded[1];
      var queue = loaded[2];
      if (session && session.token && session.worker) {
        state.token = session.token;
        state.worker = session.worker;
      }
      if (jobs && state.worker && jobs.workerId === state.worker.id) {
        state.jobs = jobs;
      }
      if (Array.isArray(queue)) state.pending = queue;
    }).catch(function () {}).then(function () {
      render(true);
      if (state.token && state.online) refreshJobs();
      flush();
    });
  }

  boot();
})();
