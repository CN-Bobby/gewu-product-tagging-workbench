import test from 'node:test';
import assert from 'node:assert/strict';
import { api, formPost } from '../src/api.js';

test('explicit DELETE survives missing body, omitted methods infer GET and POST', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    const request = new Request('http://localhost' + path, init);
    calls.push([request.method, await request.text(), request.headers.get('content-type')]);
    return new Response(null, { status: 204 });
  });
  assert.equal(await api('/settings/key', undefined, 'DELETE'), null);
  await api('/history');
  await api('/run', { id: 7 });
  assert.deepEqual(calls, [
    ['DELETE', '', null],
    ['GET', '', null],
    ['POST', '{"id":7}', 'application/json'],
  ]);
});
test('service errors keep the message that the operator can act on', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: { message: '正在使用' } }, { status: 409 })
  );
  await assert.rejects(api('/key', undefined, 'DELETE'), /正在使用/);
});

test('uploads keep the browser generated multipart boundary and avoid JSON headers', async (t) => {
  const form = new FormData();
  form.append('sheet', '产品');
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(options.body, form);
    assert.equal(options.method, 'POST');
    assert.equal(options.headers, undefined);
    return Response.json({ ok: true });
  });
  assert.deepEqual(await formPost('/upload', form), { ok: true });
});

test('validation preserves every keyword error', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ detail: { errors: ['站点无效', '商品为空'] } }, { status: 400 })
  );
  await assert.rejects(api('/plan', {}), (error) => {
    assert.deepEqual(error.errors, ['站点无效', '商品为空']);
    return true;
  });
});
