import test from 'node:test';
import assert from 'node:assert/strict';
import {load,render} from './renderComponent.js';
import {runPresentation,xjListQuery} from '../src/xunlongjueState.js';

test('new scans render all eight policy inputs and preset management in collapsed sections',async()=>{
 const {Xunlongjue}=await load('Xunlongjue');
 const html=render(Xunlongjue,{route:{view:'new'},workspaceId:'a'});
 for(const label of ['类目名称','操作人','最大节点数','近6月均销门槛','最大层级','销量下降容忍','价格下降容忍','最低 R²','批量','最大尝试次数','最大数据滞后月','应用预设'])assert.ok(html.includes(label),label);
 assert.equal((html.match(/<details class="xj-advanced"/g)||[]).length,2);
 assert.doesNotMatch(html,/<details[^>]* open/);
});

test('history has server filters and offers restoration for trashed runs',async()=>{
 const {ScanHistory}=await load('scan/ScanHistory');
 const options={workspaceId:'p',search:'test',status:'paused',scope:'trashed',sort:'created_at',direction:'desc'};
 const query=new URLSearchParams(xjListQuery(options));
 assert.equal(query.get('trashed'),'true');
 assert.equal(query.get('archived'),'false');
 const html=render(ScanHistory,{...options,runs:[{id:'x1',status:'paused',trashed:true}],selectedIds:['x1'],routeId:'x1',visibleIds:['x1']});
 for(const label of ['搜索任务','状态筛选','任务范围','排序字段','切换排序方向','批量恢复'])assert.ok(html.includes(label),label);
});

test('a run with incomplete results offers a rerun but a different project cannot see the report',async()=>{
 const {ScanReport}=await load('scan/ScanReport');
 const run={id:'x1',category:'电暖器',status:'PARTIAL_DONE',incomplete:true};
 const props={detail:run,selectedRun:run,selectedPresentation:runPresentation(run),visibleRun:run};
 const html=render(ScanReport,props);
 assert.match(html,/扫描结果不完整，需重新运行或续跑/);
 assert.match(html,/复制参数到新扫描/);
 const other=render(ScanReport,{...props,visibleRun:null});
 assert.match(other,/该任务属于其他项目/);
 assert.doesNotMatch(other,/电暖器/);
});