const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const Today = require('../docs/today.js');
const Recurrence = require('../apps-script/Recurrence.js');

function fixture() {
  const data = {};
  const cfg = new Map([['ALERT_DISPATCH_SECRET', 's'.repeat(32)], ['ALERT_VAPID_PUBLIC', 'B'+'a'.repeat(86)]]);
  const id = 'a'.repeat(32), key = 'b'.repeat(64), device = 'c'.repeat(32);
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', keys: { p256dh: 'A'.repeat(87), auth: 'A'.repeat(22) } };
  const worker = { WorkerID: 'a', Role: 'worker', Active: 'TRUE' };
  let required = false;
  let now = Date.parse('2026-12-31T12:29:00Z');
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const c = vm.createContext({
    Date: Clock, console, DEVICE_PREFIX:'device:', Recurrence,
    PropertiesService:{ getScriptProperties:() => ({
      getProperty:k=>cfg.get(k)??null, setProperty:(k,v)=>cfg.set(k,v),
      getProperties:()=>Object.fromEntries(cfg), deleteProperty:k=>cfg.delete(k)
    }) },
    Utilities:{ newBlob:payload=>({getDataAsString:()=>payload}), base64DecodeWebSafe:token=>token.replace(/=+$/, '') === 'bound' ? 'a|worker|expiry|'+device+'|signature' : 'a|worker|expiry|signature',
      formatDate:(value,zone,fmt) => {
        const p=Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(value).map(x=>[x.type,x.value]));
        return fmt === 'yyyy-MM-dd' ? [p.year,p.month,p.day].join('-') : fmt==='HH'?p.hour:p.minute;
      } },
    withLock_:fn=>fn(), requireWorker_:b=>['bound','legacy'].includes(b.token)?worker:null,
    sameSecret_:(a,b)=>a===b,digestHex_:s=>createHash('sha256').update(s).digest('hex'),
    readColumns_:()=>({rows:[worker]}), allJobViews_:()=>data.jobs||[], deviceRequired_:()=>required
  });
  vm.runInContext(readFileSync(join(__dirname,'../apps-script/Alerts.js'),'utf8'),c);
  return {c,cfg,data,device,id,key,sub,skip:n=>{now+=n*60000;}, require:() => {required=true;},
    save:opts=>c.alertSave_({token:'legacy',install:id,stopKey:key,personal:true,subscription:sub,assignment:true,morning:true,...opts}),
    batch:()=>c.alertBatch_({secret:'s'.repeat(32)}).deliveries };
}
const obj=(v)=>JSON.parse(JSON.stringify(v));

test('registration is off until configured, requires crew authentication and personal confirmation', () => {
  const x=fixture();
  assert.equal(x.save({token:'none'}).ok,false);
  assert.equal(x.save({personal:false}).ok,false);
  assert.equal(x.save({subscription:{...x.sub,endpoint:'https://fcm.googleapis.com.evil.test/push'}}).ok,false);
  assert.equal(x.save({subscription:{...x.sub,endpoint:'https://fcm.googleapis.com@evil.test/push'}}).ok,false);
  assert.equal(x.save().ok,true);
  x.cfg.delete('ALERT_DISPATCH_SECRET');
  assert.equal(x.save().ok,false);
});

test('batches actual new assignments after two minutes; never alerts routine edits or the actor', () => {
  const x=fixture();
  x.save({morning:false});
  x.data.jobs=[{active:true,jobId:'j1',assignees:'a'},{active:true,jobId:'j2',assignees:'a'},{active:true,jobId:'j3',assignees:'a'}];
  x.c.alertRecordAssignment_('admin',['a'],['a'],'j2',true);
  x.c.alertRecordAssignment_('a',[],['a'],'j2',true);
  assert.equal(x.cfg.has('alert_queue:a'),false);
  x.c.alertRecordAssignment_('admin',[],['a'],'j1',true);
  x.skip(1);
  x.c.alertRecordAssignment_('admin',[],['a'],'j2',true);
  x.c.alertRecordAssignment_('admin',[],['a'],'j3',false);
  x.skip(1);
  assert.equal(x.batch().length,0);
  x.skip(1);
  const alerts=x.batch();
  assert.equal(alerts.length,1);
  assert.equal(alerts[0].kind,'assignment');
  assert.equal(alerts[0].count,2);
  assert.equal(alerts[0].job,'');
  assert.equal(x.batch().length,0);
});

test('morning summary matches Today on month end, excludes overdue/service and runs once', () => {
  const x=fixture(); x.save();
  x.data.jobs=[
    {active:true,jobId:'month',frequency:'monthly',calendarDue:'2026-12-01',assignees:'a'},
    {active:true,jobId:'overdue',frequency:'one-time',dueDate:'2026-12-30',assignees:'a'},
    {active:true,jobId:'one',frequency:'one-time',dueDate:'2026-12-31',assignees:'a'},
    {active:true,jobId:'service',frequency:'hours',engineHours:99,intervalHours:100,assignees:'a'},
    {active:true,jobId:'done',frequency:'one-time',dueDate:'2026-12-31',completed:true,assignees:'a'}];
  assert.equal(x.batch().length,0);
  x.skip(1);
  const count=Today.group(x.data.jobs,new Date('2026-12-31T12:30:00Z')).today.length;
  assert.deepEqual(obj(x.batch()).map(({kind,count,job})=>[kind,count,job]),[['morning',count,'']]);
  assert.equal(count,2);
  assert.equal(x.batch().length,0);
});

test('revocation, approval enforcement and scoped stop suppress queued alerts', () => {
  const x=fixture(); x.cfg.set('device:'+x.device,JSON.stringify({workerId:'a'}));
  x.save({token:'bound',morning:false});
  x.data.jobs=[{active:true,jobId:'j1',assignees:'a'}];
  x.c.alertRecordAssignment_('admin',[],['a'],'j1',true);
  x.cfg.delete('device:'+x.device);
  x.skip(2);
  assert.equal(x.batch().length,0);
  assert.equal(x.cfg.has('alert_device:'+x.id),false);
  x.save({morning:false});
  x.c.alertStop_({install:x.id,stopKey:'c'.repeat(64)});
  assert.equal(x.cfg.has('alert_device:'+x.id),true);
  x.c.alertStop_({install:x.id,stopKey:x.key});
  assert.equal(x.cfg.has('alert_device:'+x.id),false);
  x.save({morning:false});
  x.require();
  x.c.alertRecordAssignment_('admin',[],['a'],'j1',true);
  x.skip(2);
  assert.equal(x.batch().length,0);
});

test('morning does not send when today has only overdue and service jobs', () => {
  const x=fixture(); x.save();
  x.data.jobs=[{active:true,jobId:'overdue',frequency:'one-time',dueDate:'2026-12-30',assignees:'a'},
    {active:true,jobId:'service',frequency:'hours',engineHours:99,intervalHours:100,assignees:'a'}];
  x.skip(1);
  assert.equal(x.batch().length,0);
});

function browserAlerts(ctx) {
  const values = new Map();
  const localStorage = {
    get length() { return values.size; }, key: i => [...values.keys()][i],
    getItem: key => values.get(key), setItem: (key, val) => values.set(key,val)
  };
  const c = vm.createContext({ navigator: { onLine: true }, localStorage });
  const app = readFileSync(join(__dirname,'../docs/app.js'),'utf8');
  vm.runInContext(app.replace(/^  boot\(\);$/m, `
    render = function () {};
    saveAlertContext = function () { return Promise.resolve(); };
    alertUi.ready = true;
    alertRoster = [{workerId:'admin',role:'admin'},{workerId:'jon',role:'worker'},{workerId:'crew',role:'worker'}];
    this.browser = {
      setContext(ctx) { alertCtx = ctx; },
      use(role, id) { state.worker = {role,id}; alertWorkerReady(); },
      confirm: confirmLegacyAlerts,
      context() { return alertCtx; }
    };
  `),c);
  if (ctx) c.browser.setContext(ctx);
  return { ...c.browser, localStorage };
}

test('a separate Admin account does not make a worker browser shared in either sign-in order', () => {
  for (const accounts of [[['admin','admin'],['worker','jon']],[['worker','jon'],['admin','admin']]]) {
    const x = browserAlerts();
    for (const account of accounts) x.use(...account);
    assert.deepEqual(obj(x.context().workerIds), ['jon']);
    assert.equal(x.context().shared, false);
  }
});

test('second worker remains blocked across role switches, including a legacy approved crew login', () => {
  const x = browserAlerts();
  x.use('worker','jon');
  x.use('admin','admin');
  x.use('worker','crew');
  x.use('worker','jon');
  assert.equal(x.context().shared, true);
  const y = browserAlerts({first:'admin', shared:true, stopped:[]});
  y.localStorage.setItem('farm-jobs-device:crew','opaque');
  y.use('admin','admin');
  y.use('worker','jon');
  y.confirm();
  assert.equal(y.context().shared, true);
});

test('an old shared flag can be explicitly reset after Admin signs in, without touching other browser data', () => {
  const x = browserAlerts({first:'admin', shared:true, stopped:[]});
  x.localStorage.setItem('unrelated-checkoffs','keep');
  x.use('worker','jon');
  x.confirm();
  assert.equal(x.context().shared,true);
  x.use('admin','admin');
  x.use('worker','jon');
  x.confirm();
  assert.equal(x.context().shared,false);
  assert.deepEqual(obj(x.context().workerIds),['jon']);
  assert.equal(x.localStorage.getItem('unrelated-checkoffs'),'keep');
});

test('unrecognized remembered accounts keep legacy recovery blocked', () => {
  const x = browserAlerts({first:'unknown', shared:true, stopped:[]});
  x.use('admin','admin');
  x.use('worker','jon');
  x.confirm();
  assert.equal(x.context().shared,true);
});
