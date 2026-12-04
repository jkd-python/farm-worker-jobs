const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const Recurrence = require('../apps-script/Recurrence.js');

function setup() {
  let now = Date.parse('2026-12-04T00:29:00Z');
  const secret='s'.repeat(32), install='a'.repeat(32), stopKey='b'.repeat(64);
  const admin={WorkerID:'admin',Role:'admin',PinHash:'current',Active:'TRUE'};
  const crew={WorkerID:'crew',Role:'worker',Active:'TRUE'};
  const cfg=new Map([['ALERT_DISPATCH_SECRET',secret],['ALERT_VAPID_PUBLIC','B'+'a'.repeat(86)]]);
  const sub={endpoint:'https://fcm.googleapis.com/fcm/send/test',keys:{p256dh:'B'.repeat(87),auth:'A'.repeat(22)}};
  const work={jobs:[],completions:[]};
  class Clock extends Date { constructor(...a) {super(...(a.length?a:[now]));} static now(){return now;} }
  const c=vm.createContext({
    Recurrence,Date:Clock,console,DEVICE_PREFIX:'d:',
    digestHex_:x=>createHash('sha256').update(String(x)).digest('hex'),sameSecret_:(a,b)=>a===b,
    Utility: null,
    Utilities:{
      newBlob:x=>({getDataAsString:()=>x}), base64DecodeWebSafe:()=> 'admin|admin|expiry|signature',
      formatDate:(d,_z,f)=>{
        const text=Recurrence.formatChicago(d);
        return f==='yyyy-MM-dd'?text.slice(0,10):f==='HH'?text.slice(11,13):text.slice(14,16);
      }
    },
    PropertiesService:{getScriptProperties:()=>({
      getProperty:k=>cfg.get(k)??null,setProperty:(k,v)=>cfg.set(k,v),deleteProperty:k=>cfg.delete(k),
      getProperties:()=>Object.fromEntries(cfg),setProperties:obj=>Object.entries(obj).forEach(([k,v])=>cfg.set(k,v))
    })},
    readColumns_:n=>({rows:n==='Workers'?[admin,crew]:work.completions}), allJobViews_:()=>work.jobs,
    requireWorker_:b=>b.token==='admin'?admin:b.token==='crew'?crew:null,
    requireAdmin_:b=>b.token==='admin'?{worker:admin}:{error:'Admin only'},
    withLock_:fn=>fn(),deviceRequired_:()=>false
  });
  ['Alerts.js','Digest.js'].forEach(f=>vm.runInContext(readFileSync(join(__dirname,'../apps-script',f),'utf8'),c));
  return {c,cfg,work,admin,install,stopKey,
    set:iso=>{now=Date.parse(iso);},
    register:patch=>c.alertSave_({token:'admin',personal:true,install,stopKey,subscription:sub,evening:true,...patch}),
    batch:()=>c.alertBatch_({secret}).deliveries,
    accept:row=>c.digestAccept_({secret,accepted:[row]}).accepted,
    view:(patch={})=>c.digestView_({token:'admin',install,stopKey,...patch}),
    stop:()=>c.alertStop_({install,stopKey})};
}
const completed=(t,title)=>({CompletedAt:t,JobTitle:title});

test('evening is admin-only, does not turn on by default, and enforces opt-in',()=>{
  const x=setup();
  assert.equal(x.c.alertInfo_({token:'crew'}).evening,false);
  assert.equal(x.c.alertInfo_({token:'admin'}).evening,true);
  assert.equal(x.register({token:'crew'}).ok,false);
  assert.equal(x.register({personal:false}).ok,false);
  assert.equal(x.register({evening:false}).ok,false);
  assert.equal(x.register().ok,true);
  assert.equal(x.c.alertBatch_({secret:'bad'}).ok,false);
  assert.equal(x.view({token:'crew'}).ok,false);
  assert.equal(x.view({stopKey:'x'.repeat(64)}).summary,null);
});

test('cutoffs are exclusive then inclusive, with once-only claims and private accepted details',()=>{
  const x=setup();x.register();
  x.work.completions=[completed('2026-12-03T00:30:00Z','prior boundary'),
    completed('2026-12-03T00:31:00Z','inside window'),completed('2026-12-04T00:30:00Z','included cutoff'),
    completed('2026-12-04T00:31:00Z','next evening')];
  assert.equal(x.batch().length,0);
  x.set('2026-12-04T00:30:00Z');
  const a=x.batch()[0];
  assert.equal(a.completed,2);
  assert.equal(a.kind,'evening');
  assert.equal(x.batch().length,0);
  assert.equal(x.view().summary,null);
  assert.equal(x.accept({...a,ack:'wrong'}),0);
  assert.equal(x.accept(a),1);
  assert.deepEqual(Array.from(x.view().summary.completions.map(x=>x.title)),['included cutoff','inside window']);
  x.set('2026-12-05T00:30:00Z');
  const b=x.batch()[0];
  assert.equal(b.completed,1);
  x.accept(b);
  assert.equal(x.view().summary.completions[0].title,'next evening');
});

test('failed send keeps changes for the next evening and does not retry the same night',()=>{
  const x=setup();x.register();
  x.work.completions=[completed('2026-12-03T18:00:00Z','missed'),completed('2026-12-04T18:00:00Z','new')];
  x.set('2026-12-04T00:30:00Z');
  assert.equal(x.batch()[0].completed,1);
  x.set('2026-12-04T00:35:00Z');
  assert.equal(x.batch().length,0);
  x.set('2026-12-05T00:30:00Z');
  const next=x.batch()[0];
  assert.equal(next.completed,2);
  x.accept(next);
  x.set('2026-12-06T00:30:00Z');
  assert.equal(x.batch().length,0);
});

test('deduplicates overdue and blocked, suppresses unchanged work, and detects a cleared block',()=>{
  const x=setup();x.register();
  let blocked='first-block';
  x.c.blockRows_=()=>[]; x.c.blockIndex_=()=>Object.create(null);
  x.c.blockOccurrence_=()=> 'one-time'; x.c.blockDone_=()=>false;
  x.c.blockActive_=()=>blocked?{ReportID:blocked}:null;
  x.work.jobs=[{active:true,jobId:'j1',title:'Private title',frequency:'one-time',dueDate:'2026-11-01'}];
  x.set('2026-12-04T00:30:00Z');
  const first=x.batch()[0];assert.equal(first.attention,1);x.accept(first);
  assert.equal(x.view().summary.attention[0].blocked,true);
  assert.equal(x.view().summary.attention[0].overdue,true);
  x.set('2026-12-05T00:30:00Z');
  assert.equal(x.batch().length,0);
  blocked='';
  x.work.jobs[0].completed=true;
  x.set('2026-12-06T00:30:00Z');
  const cleared=x.batch()[0];
  assert.equal(cleared.attention,0);
  assert.equal(cleared.cleared,1);
  assert.equal(cleared.completed,0);
});

test('admin PIN rotation and scoped sign-out invalidate evening delivery and detail',()=>{
  const x=setup();x.register();
  x.admin.PinHash='rotated';
  x.work.completions=[completed('2026-12-03T18:00:00Z','not delivered')];
  x.set('2026-12-04T00:30:00Z');
  assert.equal(x.batch().length,0);
  assert.equal(x.view().summary,null);
  assert.equal(x.register().ok,true);
  assert.equal(x.stop().ok,true);
  assert.equal(x.cfg.has('alert_device:'+x.install),false);
});

test('evening stays at 6:30 p.m. local across spring and autumn DST',()=>{
  const x=setup();
  assert.equal(new Date(x.c.digestCutoff_('2026-03-07')).toISOString(),'2026-03-08T00:30:00.000Z');
  assert.equal(new Date(x.c.digestCutoff_('2026-03-08')).toISOString(),'2026-03-08T23:30:00.000Z');
  assert.equal(new Date(x.c.digestCutoff_('2026-11-01')).toISOString(),'2026-11-02T00:30:00.000Z');
});
