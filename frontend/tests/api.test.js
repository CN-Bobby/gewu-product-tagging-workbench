import test from 'node:test';
import assert from 'node:assert/strict';
import {api} from '../src/api.js';

test('explicit DELETE survives missing body, omitted methods infer GET and POST',async t=>{
 const calls=[];
 t.mock.method(globalThis,'fetch',async (path,init)=>{
   const request=new Request('http://localhost'+path,init);
   calls.push([request.method,await request.text(),request.headers.get('content-type')]);
   return new Response(null,{status:204});
 });
 assert.equal(await api('/settings/key',undefined,'DELETE'),null);
 await api('/history');
 await api('/run',{id:7});
 assert.deepEqual(calls,[['DELETE','',null],['GET','',null],['POST','{"id":7}','application/json']]);
});
test('service errors keep the message that the operator can act on',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({detail:{message:'正在使用'}},{status:409}));
 await assert.rejects(api('/key',undefined,'DELETE'),/正在使用/);
});
