import test from 'node:test';
import assert from 'node:assert/strict';
import {load,render} from './renderComponent.js';
import {parseWorkbenchRoute} from '../src/workbenchFlow.js';
import {pollOwnedTask} from '../src/pollOwnedTask.js';

test('review inputs default to ASIN, while the standalone VOC path only asks for a file',async()=>{
 const {AmazonReviewsVoc}=await load('amazonReviewsVoc');
 for(const page of ['amazon-reviews-voc','amazon-reviews','amazon-voc']){
  const html=render(AmazonReviewsVoc,{route:parseWorkbenchRoute('#/'+page)});
  if(page==='amazon-voc'){
    assert.match(html,/type="file"/);
    assert.match(html,/上传并开始分析/);
    assert.doesNotMatch(html,/ar-form-card/);
  }else{
    assert.match(html,/指定 ASIN/);
    assert.match(html,/<textarea/);
    assert.match(html,/class="ar-primary" disabled/);
    assert.match(html,page==='amazon-reviews'?/开始采集评论/:/采集并分析评论/);
  }
 }
});

test('linked histories switch to the owner before publishing a task and ignore a wrong id',async()=>{
 async function poll(item,workspaceId){
   const events=[];
   const stop=pollOwnedTask({load:async()=>item,id:'run',workspaceId,onWorkspaceChange:id=>events.push(id),update:fn=>events.push(fn([{id:'run',stale:true}])),setError:assert.fail,delay:10000});
   await new Promise(resolve=>setImmediate(resolve));
   stop();
   return events;
 }
 const item={id:'run',workspace_id:'b'};
 assert.deepEqual(await poll(item,'a'),['b']);
 assert.deepEqual(await poll(item,'b'),['b',[item]]);
 assert.deepEqual(await poll({...item,id:'wrong'},'b'),[]);
});