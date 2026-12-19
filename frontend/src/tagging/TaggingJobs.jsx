import { LABEL } from '../tagging/worksheetValues';
import { api } from '../api';
import { Pause, RefreshCw } from 'lucide-react';
import React from 'react';
export function TaggingJobs({ jobsOpen, setJobsOpen, data, handle, setModal, did }) {
  return (
    <div className={'jobs ' + (!jobsOpen ? 'collapsed' : '')}>
      <div className="jobs-title">
        <button onClick={() => setJobsOpen(!jobsOpen)}>{jobsOpen ? '收起任务' : '展开任务'}</button>
        <strong>执行任务</strong>
        <span>
          {data.jobs.filter((j) => ['running', 'queued'].includes(j.status)).length} 个运行 ·{' '}
          {data.jobs.filter((j) => !j.archived && j.status === 'partial').length} 个待处理
        </span>
      </div>
      <div className="jobs-scroll">
        {!data.jobs.length ? (
          <p>选定标签后安排打标，结果会逐步填入表格。</p>
        ) : (
          [...data.jobs]
            .filter((j) => !j.archived)
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
            .slice(0, 5)
            .map((j) => (
              <div className="job" key={j.id}>
                <div className="job-summary">
                  <span className={'job-state ' + j.status}>{LABEL[j.status]}</span>
                  <b>
                    {j.spec.kind === 'image_download'
                      ? '图片下载'
                      : j.spec.kind === 'text_facts'
                        ? '上传文字拆解'
                        : j.spec.columns.map((c) => c.definition.name).join('、')}
                  </b>
                  <span>
                    {j.spec.kind === 'image_download'
                      ? `${j.metrics.images_completed || 0}/${j.metrics.images_expected || 0} 张图片`
                      : `${j.completed_count ?? j.completed?.length ?? 0}/${j.expected_count ?? Object.keys(j.spec.expected || {}).length} 单元格`}
                  </span>
                  <span>
                    {j.spec.kind === 'image_download'
                      ? `失败 ${j.metrics.images_failed || 0} 张`
                      : `${j.spec.sample ? '抽样' : '直接执行'} · ${j.spec.product_count ?? j.spec.product_ids?.length ?? 0} 件`}
                  </span>
                </div>
                <div className="job-actions">
                  <small>
                    请求 {j.metrics.requests || 0} · 视觉 {j.metrics.vision_requests || 0} · 缓存{' '}
                    {j.metrics.cache_hits || 0}
                    {j.metrics.wall_seconds != null ? ` · ${j.metrics.wall_seconds.toFixed(1)}s` : ''}
                  </small>
                  {['queued', 'running'].includes(j.status) && (
                    <button onClick={() => handle(() => api(`/api/jobs/${j.id}/stop`, {}))}>
                      <Pause size={13} />
                      暂停
                    </button>
                  )}
                  {['queued', 'running', 'pausing'].includes(j.status) && (
                    <button onClick={() => handle(() => api(`/api/jobs/${j.id}/cancel`, {}))}>取消</button>
                  )}
                  {['partial', 'paused', 'interrupted'].includes(j.status) && (
                    <button onClick={() => handle(() => api(`/api/jobs/${j.id}/resume`, {}))}>
                      <RefreshCw size={13} />
                      继续
                    </button>
                  )}
                  <button
                    onClick={() => handle(async () => setModal({ job: await api('/api/jobs/' + j.id) }))}
                  >
                    详情
                  </button>
                  {!['queued', 'running', 'pausing', 'cancelling'].includes(j.status) && (
                    <button
                      onClick={() =>
                        handle(() =>
                          api(`/api/drafts/${did}/jobs/${j.id}/disposition`, {
                            action: 'archive',
                          })
                        )
                      }
                    >
                      归档
                    </button>
                  )}
                </div>
                {Object.keys(j.metrics.definition_gaps || {}).length > 0 && (
                  <div className="definition-gaps">
                    <b>待整理特征</b>
                    <span>
                      {Object.values(j.metrics.definition_gaps)
                        .map((g) => `${g.column_name}：${g.values.join('、')}`)
                        .join('；')}
                    </span>
                    <small>
                      这里只汇总，不会自动拆列。请在对话中选择需要保留的特征后，再生成一次变更提案。
                    </small>
                  </div>
                )}
              </div>
            ))
        )}
      </div>
    </div>
  );
}
