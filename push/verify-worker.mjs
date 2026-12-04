import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import webPush from 'web-push';
import { dispatch } from './worker.js';

const receiver=createECDH('prime256v1');
receiver.generateKeys();
const vapid=webPush.generateVAPIDKeys();
const valid={endpoint:'https://fcm.googleapis.com/fcm/send/test',keys:{
  p256dh:receiver.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')
}};
const install='a'.repeat(32), endpointHash='b'.repeat(64);
const env={APPS_SCRIPT_URL:'https://script.google.com/macros/s/TEST/exec',ALERT_DISPATCH_SECRET:'s'.repeat(32),
  VAPID_PUBLIC_KEY:vapid.publicKey,VAPID_PRIVATE_KEY:vapid.privateKey,VAPID_SUBJECT:'mailto:tests@example.com'};
const called=[];
await dispatch(env,async (url, init)=>{
  called.push([url,init]);
  if (called.length===1) return Response.json({ok:true,deliveries:[
    {install,endpointHash,kind:'assignment',count:1,sub:valid,job:'j_test'},
    {install,endpointHash,kind:'morning',count:2,sub:{...valid,endpoint:'https://not-allowed.example/push'}}
  ]});
  if(called.length===2) return new Response(null,{status:410});
  return Response.json({ok:true});
});
assert.equal(called.length,3);
assert.equal(called[1][0],valid.endpoint);
assert.equal(called[1][1].redirect,'manual');
assert.equal(new Request(called[1][0],called[1][1]).redirect,'manual');
const redirectedCalls=[];
let redirectedWarning;
const originalWarn=console.warn;
try {
  console.warn=(...args)=>{redirectedWarning=args.join(' ');};
  await dispatch(env,async (url,init)=>{
    redirectedCalls.push(url);
    if (redirectedCalls.length===1) return Response.json({ok:true,deliveries:[
      {install,endpointHash,kind:'assignment',count:1,sub:valid,job:'j_test'}
    ]});
    assert.equal(init.redirect,'manual');
    return new Response(null,{status:302,headers:{Location:'https://not-allowed.example/push'}});
  });
} finally { console.warn=originalWarn; }
assert.deepEqual(redirectedCalls,[env.APPS_SCRIPT_URL,valid.endpoint]);
assert.equal(redirectedWarning,'Farm Jobs push failed: 302');
assert.equal(called[1][1].headers['Content-Encoding'],'aes128gcm');
assert.ok(called[1][1].headers.Authorization.startsWith('vapid '));
assert.ok(called[1][1].body instanceof Uint8Array);
assert.deepEqual(JSON.parse(called[2][1].body).expired,[{install,endpointHash}]);
console.log('Dispatcher encrypted the alert, rejected an unsupported host, refused a redirect, and pruned a gone endpoint.');

const diagnostics=[];
const originalInfo=console.info;
try {
  console.info=(event,detail)=>diagnostics.push([event,JSON.parse(detail)]);
  const enabled={...env,PUSH_DIAGNOSTICS:'1'};
  await dispatch(enabled, async (url)=>url===env.APPS_SCRIPT_URL
    ? Response.json({ok:true,deliveries:[{install,endpointHash,kind:'assignment',count:1,sub:valid}]})
    : new Response(null,{status:201}));
  await dispatch(enabled, async ()=>Response.json({ok:true,deliveries:[]}));
  const row={install,endpointHash,kind:'assignment',count:1,sub:valid};
  const originalDiagnosticWarn=console.warn;
  try {
    console.warn=()=>{};
    await dispatch(enabled, async (url)=>url===env.APPS_SCRIPT_URL
      ? Response.json({ok:true,deliveries:[row]}) : new Response(null,{status:403}));
    await dispatch(enabled, async (url)=> {
      if (url===env.APPS_SCRIPT_URL) return Response.json({ok:true,deliveries:[row]});
      throw new DOMException('synthetic timeout','TimeoutError');
    });
    await dispatch(env, async ()=>Response.json({ok:true,deliveries:[]}));
  } finally { console.warn=originalDiagnosticWarn; }
} finally { console.info=originalInfo; }
assert.equal(diagnostics.length,4);
assert.deepEqual(diagnostics[0],['Farm Jobs push dispatch',{phase:'complete',candidates:1,eligible:1,attempted:1,accepted:1,rejected:0,expired:0,exceptions:0,statuses:{201:1}}]);
assert.deepEqual(diagnostics[1][1],{phase:'complete',candidates:0,eligible:0,attempted:0,accepted:0,rejected:0,expired:0,exceptions:0,statuses:{}});
assert.deepEqual(diagnostics[2][1],{phase:'complete',candidates:1,eligible:1,attempted:1,accepted:0,rejected:1,expired:0,exceptions:0,statuses:{403:1}});
assert.deepEqual(diagnostics[3][1],{phase:'complete',candidates:1,eligible:1,attempted:1,accepted:0,rejected:0,expired:0,exceptions:1,statuses:{}});
assert.ok(!JSON.stringify(diagnostics).includes(valid.endpoint));
assert.ok(!JSON.stringify(diagnostics).includes(install));
