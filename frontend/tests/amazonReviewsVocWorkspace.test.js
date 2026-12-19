import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
const wrapper=read('amazonReviewsVoc.jsx');
const reviews=read('amazonReviews.jsx');
const voc=read('amazonVoc.jsx');

test('the shell workspace and route are passed to both workflows',()=>{
  assert.match(wrapper,/<AmazonReviews[^>]+workspaceId=\{workspaceId\} route=\{route\}/);
  assert.match(wrapper,/<AmazonVOC[^>]+workspaceId=\{workspaceId\} route=\{route\}/);
  assert.doesNotMatch(wrapper,/api\('\/api\/projects'/);
});
test('review input defaults to ASIN and submit requires a workspace',()=>{
  assert.match(reviews,/useTaskDraft\(workspaceId,'reviews.mode','asins'\)/);
  assert.match(reviews,/const canSubmit=!!workspaceId/);
  assert.match(reviews,/autoJobRef.current=workflowMode==='combined'\?created.id/);
});
test('VOC has no undefined credential helper and protects asynchronous event loads',()=>{
  assert.doesNotMatch(voc,/credentialsOf\(/);
  assert.match(voc,/generation!==eventRequestRef.current/);
  assert.match(voc,/amazonHistoryItems\(attachAmazonRunWorkspace\(value,projectList\),workspaceId\)/);
});
