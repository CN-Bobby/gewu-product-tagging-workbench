import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {load,render} from './renderComponent.js';
import {DEFAULT_PANEL, PANEL} from '../src/agentState.js';

test('pending approvals are visible inside Agent and block switching to legacy chat',async()=>{
  const {Conversation}=await load('tagging/Conversation');
  const {ProposalInbox}=await load('tagging/ProposalInbox');
  const item={id:'one',title:'当前提案',changes:[]};
  const proposalInbox=createElement(ProposalInbox,{currentProposal:item,otherPending:[{...item,id:'two',title:'其他提案'}],proposalUsesVisual:()=>false,data:{columns:[],rows:[]}});
  const html=render(Conversation,{did:'d',agentMode:DEFAULT_PANEL===PANEL.AGENT,initialThreads:[],currentProposal:item,proposalInbox});
  assert.match(html,/disabled="" title="请先处理待确认提案"/);
  assert.match(html,/agent-proposal-inbox[\s\S]*当前提案[\s\S]*其他提案/);
  assert.doesNotMatch(html,/旧版标签对话/);
});