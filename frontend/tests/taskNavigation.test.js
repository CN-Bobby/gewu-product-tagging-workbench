import test from 'node:test';
import assert from 'node:assert/strict';
import {xjRouteSelection,xjListQuery,xjSaveIsCurrent} from '../src/xunlongjueState.js';
import {amazonRouteSelection,amazonJobInWorkspace} from '../src/amazonScraperState.js';

test('task routes select only the requested run',()=>{
 assert.equal(xjRouteSelection({view:'run',runId:'abc'}),'abc');
 assert.equal(xjRouteSelection({view:'history',runId:'abc'}),'');
 assert.equal(amazonRouteSelection({view:'run',runId:'job'}),'job');
 assert.equal(amazonRouteSelection({view:'new'}),'');
});
test('history queries include workspace and mutually exclusive scopes',()=>{
 const q=new URLSearchParams(xjListQuery({workspaceId:'p1',scope:'trashed',search:'abc',sort:'name',direction:'asc'}));
 assert.equal(q.get('workspace_id'),'p1');assert.equal(q.get('trashed'),'true');
 assert.equal(q.get('archived'),'false');assert.equal(q.get('search'),'abc');
});
test('late metadata saves cannot replace another selected detail',()=>{
 assert.equal(xjSaveIsCurrent('a','b'),false);assert.equal(xjSaveIsCurrent('a','a'),true);
});
test('legacy image jobs remain accessible without a selected project',()=>{
 assert.equal(amazonJobInWorkspace({},''),true);
 assert.equal(amazonJobInWorkspace({workspace_id:'p1'},'p2'),false);
 assert.equal(amazonJobInWorkspace({workspace_id:'p1'},'p1'),true);
});
