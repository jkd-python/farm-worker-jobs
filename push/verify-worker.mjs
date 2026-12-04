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
assert.equal(called[1][1].redirect,'error');
assert.equal(called[1][1].headers['Content-Encoding'],'aes128gcm');
assert.ok(called[1][1].headers.Authorization.startsWith('vapid '));
assert.ok(called[1][1].body instanceof Uint8Array);
assert.deepEqual(JSON.parse(called[2][1].body).expired,[{install,endpointHash}]);
console.log('Dispatcher encrypted the alert, rejected an unsupported host, and pruned a gone endpoint.');

const sent=[];
await dispatch(env,async (url, init)=>{
  sent.push([url,init]);
  if (sent.length===1) return Response.json({ok:true,deliveries:[
    {install,endpointHash,kind:'evening',count:3,completed:2,attention:1,cleared:0,sub:valid,ack:'good-ack'},
    {install:'c'.repeat(32),endpointHash,kind:'evening',count:1,completed:0,attention:1,cleared:0,sub:valid,ack:'bad-ack'}]});
  if(sent.length===2) return new Response(null,{status:201});
  if(sent.length===3) return new Response(null,{status:500});
  return Response.json({ok:true});
}, (sub, payload)=>{
  const message=JSON.parse(payload);
  assert.deepEqual(Object.keys(message),['install','kind','count','completed','attention','cleared']);
  return { endpoint:sub.endpoint, headers:{}, body:new Uint8Array(1) };
});
assert.equal(sent.length,4);
assert.equal(JSON.parse(sent[3][1].body).action,'digestAccept');
assert.deepEqual(JSON.parse(sent[3][1].body).accepted,[{install,endpointHash,ack:'good-ack'}]);
console.log('Evening dispatcher acknowledges accepted delivery only and emits counts only.');
