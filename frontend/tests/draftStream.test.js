import test from 'node:test';
import assert from 'node:assert/strict';
import { watchDraft } from '../src/tagging/draftStream.js';

test('the worksheet keeps receiving draft events with either conversation panel and closes on navigation', () => {
  let url,
    source,
    closed = false,
    reloads = 0;
  let draft = { columns: [], jobs: [] },
    visible = [];
  const close = watchDraft({
    did: 'd',
    cursor: 17,
    open: (path) => {
      url = path;
      return (source = {
        close() {
          closed = true;
        },
      });
    },
    setData: (fn) => (draft = fn(draft)),
    setVisible: (fn) => (visible = fn(visible)),
    reload: () => reloads++,
    setConnection: () => {},
    onError: assert.fail,
  });
  assert.equal(url, '/api/drafts/d/events?after=17');
  function send(kind, payload) {
    source.onmessage({ data: JSON.stringify({ kind, payload }) });
  }
  send('column', { id: 'a' });
  send('column', { id: 'a' });
  send('job', { id: 'j', status: 'running' });
  assert.deepEqual(visible, ['a']);
  assert.equal(draft.jobs[0].status, 'running');
  send('reload');
  assert.equal(reloads, 1);
  close();
  assert.equal(closed, true);
  send('job', { id: 'j', status: 'late' });
  assert.equal(draft.jobs[0].status, 'running');
});
