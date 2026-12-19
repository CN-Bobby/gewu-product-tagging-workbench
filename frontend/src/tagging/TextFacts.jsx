import { LABEL, pretty } from '../tagging/worksheetValues';
import { api } from '../api';
import React from 'react';
export function TextFacts({ importTask, imageDownload, version, handle, did, setNotice, table }) {
  return (
    <>
      <p>工作台默认文本模型会整理 SKU 与详细参数的属性列。原文保留；同名属性按来源分列，缺失值留空。</p>
      {importTask && (
        <p>
          文字属性：{importTask.metrics?.attributes_completed || 0}/
          {importTask.metrics?.attributes_expected || 0} 完成
        </p>
      )}
      {imageDownload.total > 0 && (
        <p>
          图片：{imageDownload.saved}/{imageDownload.total} 已下载 · 尚缺 {imageDownload.missing}
          {imageDownload.job
            ? ` · 最近下载任务${LABEL[imageDownload.job.status] || imageDownload.job.status}`
            : ''}
        </p>
      )}
      {!version && (
        <button
          disabled={imageDownload.active}
          onClick={() =>
            handle(async () => {
              const task = await api(`/api/drafts/${did}/text-records/extract`, {});
              setNotice(`已安排导入整理任务 ${task.id}；成功项会复用。`);
            })
          }
        >
          提取／重试属性与图片
        </button>
      )}
      {table.rows.map((r) => (
        <details key={r.id}>
          <summary>
            {r.anchor} · {r.text_record ? LABEL[r.text_record.status] : '尚未提取'}
          </summary>
          {r.text_record?.error && <p>{r.text_record.error}</p>}
          <pre>{pretty(r.text_record?.content)}</pre>
          <h4>原文与来源</h4>
          <pre>{pretty(r.text_record?.source || r.fields)}</pre>
        </details>
      ))}
    </>
  );
}
