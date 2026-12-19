import React, { useEffect, useState } from 'react';
import { AmazonReviews } from './amazonReviews';
import { AmazonVOC } from './amazonVoc';
import { reviewsVocPath } from './amazonReviewsVocState';
import { useTaskDraft } from './workbenchDraft';
import './amazonReviewsVoc.css';

const GOALS = [
  ['combined', '采集并分析'],
  ['reviews_only', '仅采集评论'],
  ['voc_only', '仅 VOC 分析'],
];

export function AmazonReviewsVoc({
  api,
  workspaceId = '',
  route,
  onNavigate,
  onOpenSettings,
  onWorkspaceChange,
  initialNotice = '',
  onNoticeConsumed,
}) {
  const goal = route?.goal || 'combined';
  const view = route?.view || 'new';
  const [translateEnabled, setTranslateEnabled] = useTaskDraft(workspaceId, 'reviews.translate', true);
  const [forceRefresh, setForceRefresh] = useState(false);
  useEffect(() => {
    setForceRefresh(false);
  }, [workspaceId, goal]);
  const navigate = (nextView, id = '') => onNavigate?.(reviewsVocPath(goal, nextView, id));
  return (
    <div className="arv-workbench">
      <nav className="arv-toolbar" aria-label="评论与 VOC 工作台">
        <strong>评论与 VOC</strong>
        <div className="arv-tabs">
          {GOALS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={goal === value}
              onClick={() => onNavigate?.(reviewsVocPath(value))}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="arv-nav">
          <button type="button" aria-pressed={view === 'new'} onClick={() => navigate('new')}>
            新建任务
          </button>
          <button
            type="button"
            aria-pressed={view === 'history' || view === 'run'}
            onClick={() => navigate('history')}
          >
            任务记录
          </button>
        </div>
      </nav>
      {view === 'new' && (
        <div className="arv-options">
          {goal !== 'voc_only' && (
            <label>
              <input
                type="checkbox"
                checked={translateEnabled}
                onChange={(e) => setTranslateEnabled(e.target.checked)}
              />
              翻译评论
            </label>
          )}
          <details className="arv-advanced">
            <summary>高级设置</summary>
            <label>
              <input
                type="checkbox"
                checked={forceRefresh}
                onChange={(e) => setForceRefresh(e.target.checked)}
              />
              强制刷新缓存
            </label>
          </details>
        </div>
      )}
      {goal === 'voc_only' ? (
        <AmazonVOC
          key={'voc:' + workspaceId}
          api={api}
          workspaceId={workspaceId}
          route={route}
          forceRefresh={forceRefresh}
          onSubmitted={() => setForceRefresh(false)}
          onNavigate={onNavigate}
          onOpenSettings={onOpenSettings}
          onWorkspaceChange={onWorkspaceChange}
          initialNotice={initialNotice}
          onNoticeConsumed={onNoticeConsumed}
        />
      ) : (
        <AmazonReviews
          key={'reviews:' + workspaceId}
          api={api}
          workspaceId={workspaceId}
          route={route}
          workflowMode={goal}
          translateEnabled={translateEnabled}
          forceRefresh={forceRefresh}
          onSubmitted={() => setForceRefresh(false)}
          onNavigate={onNavigate}
          onOpenSettings={onOpenSettings}
          onWorkspaceChange={onWorkspaceChange}
        />
      )}
    </div>
  );
}
