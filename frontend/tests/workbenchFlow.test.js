import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseWorkbenchRoute,mergeTaskPage,taskGroup} from '../src/workbenchFlow.js';
import {draftKey,readDraft,writeDraft} from '../src/workbenchDraft.js';
test('new, history and task deep links are distinct and decode once',()=>{
  for(const page of ['keyword','amazon-scraper','xunlongjue','amazon-reviews','amazon-reviews-voc','amazon-voc']){
    assert.equal(parseWorkbenchRoute('#/'+page).view,'new');
    assert.equal(parseWorkbenchRoute('#/'+page+'/history').view,'history');
    const route=parseWorkbenchRoute('#/'+page+'/run/a%2Fb');
    assert.equal(route.view,'run');assert.equal(route.runId,'a/b');
  }
  assert.equal(parseWorkbenchRoute('#/keyword/queue').view,'history');
  assert.equal(parseWorkbenchRoute('#/amazon-voc/run/42').goal,'voc_only');
  assert.equal(taskGroup('amazon-reviews'),taskGroup('amazon-voc'));
  assert.equal(parseWorkbenchRoute('#/projects/a/folders/reviews').folderKind,'reviews');
  assert.equal(parseWorkbenchRoute('#/product-archive/a/samples').archiveView,'samples');
  assert.equal(parseWorkbenchRoute('#/settings/sorftime').section,'sorftime');
  assert.equal(parseWorkbenchRoute('#/selection-radar').page,'selection-radar');
  assert.equal(parseWorkbenchRoute('#/selection-radar/all').tab,'all');
  assert.equal(parseWorkbenchRoute('#/rank-monitor').page,'rank-monitor');
  assert.equal(parseWorkbenchRoute('#/broken').page,'home');
});
test('polling refreshes the first page without dropping loaded history',()=>{
 const old=[{id:'a',status:'running'},{id:'b'}];
 assert.deepEqual(mergeTaskPage(old,[{id:'c'},{id:'a',status:'done'}],false,true),[{id:'c'},{id:'a',status:'done'},{id:'b'}]);
 assert.deepEqual(mergeTaskPage(old,[],false,false),[]);
});
test('session form fields are project-scoped, transient secrets are excluded',()=>{
 const items=new Map();globalThis.sessionStorage={getItem:key=>items.get(key),setItem:(k,v)=>items.set(k,v)};
 const a=draftKey('a','keyword.form'), b=draftKey('b','keyword.form');
 writeDraft(a,{asins:['a'],credential_id:'private',planHash:'stale',apiKey:'secret',inner:{password:'secret'}});
 assert.deepEqual(readDraft(a,null),{asins:['a'],inner:{}});
 assert.equal(readDraft(b,null),null);
 items.set(b,'{');
 assert.equal(readDraft(b,'default'),'default');
});
