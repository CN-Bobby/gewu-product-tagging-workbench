import { reviewsVocPath, linkedAmazonWorkspace } from '../amazonReviewsVocState';
import { STATUS, dateText } from '../reviews/presentation';
import React from 'react';
export function ReviewHistory({ historyJobs, onNavigate, workflowMode }) {
  return (
    <section className="ar-card ar-history-list">
      <h2>评论任务记录</h2>
      {historyJobs.length ? (
        historyJobs.map((job) => (
          <button key={job.id} onClick={() => onNavigate?.(reviewsVocPath(workflowMode, 'run', job.id))}>
            {!linkedAmazonWorkspace(job) && '未关联项目 · '}
            {STATUS[job.status] || job.status} · {job.site || 'Amazon'} ·{' '}
            {job.display_name || job.node_id || job.asins?.[0] || job.id.slice(0, 8)} ·{' '}
            {dateText(job.created_at)}
          </button>
        ))
      ) : (
        <p>当前项目暂无此类评论任务。</p>
      )}
    </section>
  );
}
