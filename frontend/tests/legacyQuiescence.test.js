import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {load,render} from './renderComponent.js';

test('old conversations remain accessible as read-only history',async()=>{
 const {Conversation}=await load('tagging/Conversation');
 const html=render(Conversation,{did:'d',agentMode:false,data:{},conversations:[{id:'a',name:'旧会话'}],activeMessages:[],modelOptions:[]});
 assert.match(html,/旧版标签对话仅用于查看历史记录/);
 assert.match(html,/旧会话/);
 assert.doesNotMatch(html,/textarea|发送消息|agent-panel/);
});

test('the Agent command surface never calls the retired conversation routes',()=>{
 const panel=readFileSync(new URL('../src/agentPanel.jsx',import.meta.url),'utf8');
 for(const legacy of ['/chat','chat/stop','chat/questions','/api/datasets/'])assert.ok(!panel.includes(legacy));
 assert.match(panel,/\/api\/agent\/sessions/);
});