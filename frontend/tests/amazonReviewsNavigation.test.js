import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewsVocPath, scopedAmazonItems, linkedAmazonWorkspace, amazonHistoryItems, attachAmazonRunWorkspace} from '../src/amazonReviewsVocState.js';

test('review goals have stable routes for new, history and exact runs', () => {
  assert.equal(reviewsVocPath('combined'), 'amazon-reviews-voc');
  assert.equal(reviewsVocPath('reviews_only', 'history'), 'amazon-reviews/history');
  assert.equal(reviewsVocPath('voc_only', 'run', 'run/a b'), 'amazon-voc/run/run%2Fa%20b');
});

test('legacy tasks remain accessible without assigning them to a workspace',()=>{
  const items=[{id:'a',workspace_id:'one'},{id:'b',workspace_id:'two'},{id:'legacy'}];
  assert.deepEqual(amazonHistoryItems(items,'one').map(x=>x.id),['a','legacy']);
  assert.deepEqual(amazonHistoryItems(items,'').map(x=>x.id),['legacy']);
});

test('VOC list rows inherit ownership only from their actual project',()=>{
  const rows=attachAmazonRunWorkspace([{id:'r',project_id:'p'},{id:'legacy',project_id:'old'}],
    [{id:'p',workspace_id:'one'}]);
  assert.equal(rows[0].workspace_id,'one');
  assert.equal(linkedAmazonWorkspace(rows[1]),'');
});

test('tasks are scoped to the selected workspace and linked runs identify their owner', () => {
  const items = [{id:'a',workspace_id:'one'}, {id:'b',workspace_id:'two'}, {id:'old'}];
  assert.deepEqual(scopedAmazonItems(items,'one').map(x=>x.id), ['a']);
  assert.deepEqual(scopedAmazonItems(items,'').map(x=>x.id), []);
  assert.equal(linkedAmazonWorkspace(items[1]), 'two');
});
