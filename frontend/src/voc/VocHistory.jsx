import { reviewsVocPath, linkedAmazonWorkspace } from '../amazonReviewsVocState';
import { STATUS, dateText } from '../voc/presentation';
import React from 'react';
export function VocHistory({ runs, onNavigate, loading }) {
  return (
    <section className="av-card av-history">
      <h2>VOC 任务记录</h2>
      {runs.length ? (
        runs.map((item) => (
          <button key={item.id} onClick={() => onNavigate?.(reviewsVocPath('voc_only', 'run', item.id))}>
            <span>
              {!linkedAmazonWorkspace(item) && '未关联项目 · '}
              {STATUS[item.status] || item.status}
            </span>
            <small>
              {item.project_name} · {item.id}
            </small>
            <time>{dateText(item.created_at)}</time>
          </button>
        ))
      ) : (
        <p>{loading ? '正在读取任务' : '当前项目暂无 VOC 任务。'}</p>
      )}
    </section>
  );
}
