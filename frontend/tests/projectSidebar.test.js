import test from 'node:test';
import assert from 'node:assert/strict';
import {load, render} from './renderComponent.js';

test('collapsed library shortcut stays accessible separately from the expand button',async()=>{
  const {ProjectSidebar}=await load('projectSidebar');
  const props={route:{page:'projects'}};
  const collapsed=render(ProjectSidebar,props);
  assert.match(collapsed,/aria-label="展开项目树"/);
  assert.match(collapsed,/<button[^>]+class="ps-collapsed-library active"[^>]+aria-label="项目资料"[^>]+aria-current="page"/);
  globalThis.window={matchMedia:()=>({matches:false})};
  globalThis.localStorage.getItem=()=> 'true';
  const expanded=render(ProjectSidebar,props);
  assert.match(expanded,/aria-label="折叠项目树"/);
  assert.match(expanded,/<button[^>]+class="ps-all active"/);
  assert.doesNotMatch(expanded,/ps-collapsed-library/);
});