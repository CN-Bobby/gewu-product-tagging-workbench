import test from 'node:test';
import assert from 'node:assert/strict';
import {downloadTaskFile} from '../src/xunlongjueDownload.js';

test('download failures surface a retryable error before creating a file',async()=>{
 const original=globalThis.fetch;
 try{
  globalThis.fetch=async()=>({ok:false,json:async()=>({detail:'报告尚未生成'})});
  await assert.rejects(downloadTaskFile('/report','report.html'),/报告尚未生成/);
  globalThis.fetch=async()=>({ok:false,json:async()=>{throw Error('invalid')}});
  await assert.rejects(downloadTaskFile('/report','report.html'),/下载失败，请重试/);
 }finally{globalThis.fetch=original}
});
