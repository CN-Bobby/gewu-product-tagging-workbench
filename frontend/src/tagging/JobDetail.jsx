import { LABEL, pretty } from '../tagging/worksheetValues';
import React from 'react';
export function JobDetail({ modal }) {
  return (
    <>
      <p>
        {LABEL[modal.job.status]} · {modal.job.id}
      </p>
      {Object.keys(modal.job.metrics.definition_gaps || {}).length > 0 && (
        <>
          <h4>待整理特征（未自动拆列）</h4>
          <pre>{pretty(modal.job.metrics.definition_gaps)}</pre>
        </>
      )}
      <h4>计时与请求</h4>
      <pre>{pretty(modal.job.metrics)}</pre>
      <p>
        model_seconds 为并发请求累计等待，wall_seconds 为墙钟用时，两者不能相减。vision_seconds
        是其中视觉部分。
      </p>
      <h4>失败项</h4>
      <pre>{pretty(modal.job.errors)}</pre>
      <h4>执行时冻结的规则</h4>
      <pre>{pretty(modal.job.spec.columns)}</pre>
    </>
  );
}
