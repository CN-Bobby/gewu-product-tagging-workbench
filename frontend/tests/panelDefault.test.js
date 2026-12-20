import test from 'node:test';
import assert from 'node:assert/strict';
import {MAIN_NAV_ITEMS, parseWorkbenchRoute, selectedNavigationId, navigationPageLabel} from '../src/workbenchFlow.js';
import {load,render} from './renderComponent.js';

test('navigation shows the approved workflow with separate project and usage routes',async()=>{
  const {WorkbenchNavigation}=await load('workbenchNavigation');
  const labels=['总览','商品打标','选品档案','关键词调研','Amazon 评论 + VOC','Amazon 图片采集','寻龙诀','选品雷达','榜单监控','总设置'];
  assert.deepEqual(MAIN_NAV_ITEMS.map(item=>item.label),labels);
  for(const {path,id,label} of MAIN_NAV_ITEMS){
    assert.equal(parseWorkbenchRoute('#/'+path).page,id);
    const html=render(WorkbenchNavigation,{page:id});
    assert.ok(html.includes('aria-current="page">'+label+'</button>'));
    assert.ok(html.includes('当前：'+label));
  }
  assert.equal(navigationPageLabel('projects'),'项目资料');
  assert.equal(navigationPageLabel('usage'),'用量统计');
});

test('all review and VOC deep links highlight the same navigation entry',()=>{
  for(const page of ['amazon-reviews','amazon-reviews-voc','amazon-voc']){
    const route=parseWorkbenchRoute('#/'+page+'/run/abc%201');
    assert.equal(route.runId,'abc 1');
    assert.equal(selectedNavigationId(route.page),'amazon-reviews-voc');
  }
});

test('archive exposes distinct overview, sample, review and VOC routes',()=>{
  for(const view of ['overview','samples','reviews','voc']){
    const route=parseWorkbenchRoute('#/product-archive/a/'+view);
    assert.equal(route.archiveId,'a');
    assert.equal(route.archiveView,view);
  }
});

test('selection radar and rank monitor expose their own routes',()=>{
  assert.equal(parseWorkbenchRoute('#/selection-radar').page,'selection-radar');
  assert.equal(parseWorkbenchRoute('#/selection-radar/all').tab,'all');
  assert.equal(parseWorkbenchRoute('#/rank-monitor').page,'rank-monitor');
  assert.equal(parseWorkbenchRoute('#/settings/workbench').section,'workbench');
});

test('each configuration deep link shows exactly one service and a return action',async()=>{
 const {GlobalSettings}=await load('workbenchPages');
 for(const section of ['models','sellersprite','sorftime','brightdata','workbench']){
  const html=render(GlobalSettings,{section});
  assert.ok(html.includes('返回上一页'));
  assert.equal((html.match(/<section hidden=""/g)||[]).length,4);
 }
});
