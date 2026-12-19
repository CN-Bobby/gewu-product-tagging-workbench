import {
  RefreshCw,
  CircleAlert,
  ArrowRight,
  Pause,
  ArrowDownToLine,
  LoaderCircle,
  BookOpenCheck,
} from 'lucide-react';
import { STATUS, dateText, MODE_LABEL, API } from '../reviews/presentation';
import {
  amazonVocRunHash,
  isAmazonReviewsVocEligible,
  isAmazonReviewsVocPartial,
} from '../amazonReviewsState';
import React from 'react';
const collectionSourceLabel = (source) =>
  source === 'auto'
    ? '自动（Woot → Sorftime）'
    : source === 'woot'
      ? '仅 Woot'
      : source === 'brightdata'
        ? 'Bright Data'
        : 'Sorftime MCP';
function itemAsin(item) {
  return item.asin || item.product_id || item.id || '—';
}
function itemTitle(item) {
  return item.product_title || item.title || item.name || '';
}
function itemCount(item) {
  return item.review_count ?? item.reviews_count ?? item.count ?? item.total_reviews ?? null;
}
function durationText(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '—';
  const s = Math.floor(n);
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}
export function ReviewResults({
  refreshJobs,
  setError,
  selected,
  status,
  progress,
  mode,
  site,
  errors,
  onNavigate,
  canCancel,
  act,
  busy,
  canRetry,
  canDownload,
  workflowMode,
  sendToVoc,
  handoffPendingId,
  items,
  loading,
}) {
  return (
    <section className="ar-card ar-job-card">
      <div className="ar-card-title">
        <div>
          <h2>任务进度</h2>
        </div>
        <button
          className="ar-icon-button"
          onClick={() => refreshJobs().catch((e) => setError(e.message))}
          aria-label="刷新任务列表"
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {selected ? (
        <>
          <div className="ar-job-summary">
            <div className="ar-job-line">
              <span className={'ar-status ' + status}>{STATUS[status] || status || '未知'}</span>
              <b>
                {progress.total
                  ? `${progress.done} / ${progress.total} 个商品已处理`
                  : selected.display_name || '评论采集'}
              </b>
              <small>
                创建 {dateText(selected.created_at || selected.created_at_utc)}
                {selected.finished_at
                  ? ` · 完成 ${dateText(selected.finished_at)} · 执行 ${durationText(selected.total_duration_seconds ?? selected.duration_seconds)}`
                  : ''}
              </small>
            </div>
            {progress.total > 0 && (
              <div className="ar-progress">
                <i style={{ width: `${progress.pct}%` }} />
              </div>
            )}
            <div className="ar-job-meta">
              <span>{MODE_LABEL[selected.mode] || selected.mode || MODE_LABEL[mode]}</span>
              <span>{selected.site || selected.amz_site || site}</span>
              <span>{collectionSourceLabel(selected.collection_source)}</span>
              {selected.collection_source === 'auto' && selected.collection_sources && (
                <span>
                  Woot {selected.collection_sources.woot_asins || 0} 个 · Sorftime{' '}
                  {selected.collection_sources.sorftime_asins || 0} 个（自动回退{' '}
                  {selected.collection_sources.auto_fallback_asins || 0} 个）
                </span>
              )}
              {progress.label && <span>{progress.label}</span>}
              {selected.review_count != null && <span>{selected.review_count} 条评论</span>}
              {selected.metrics && (
                <span>
                  {selected.metrics.review_tool_calls || 0} 次评论接口请求 · 缓存命中{' '}
                  {selected.metrics.cached_review_requests || 0} 次
                </span>
              )}
            </div>
          </div>
          {selected.usage_ledger && (
            <details className="ar-usage-ledger">
              <summary>费用与请求账本 · 实际费用未知</summary>
              <pre>{JSON.stringify(selected.usage_ledger, null, 2)}</pre>
            </details>
          )}
          {selected.error && (
            <div className="ar-job-error">
              <CircleAlert size={15} />
              {typeof selected.error === 'string' ? selected.error : JSON.stringify(selected.error)}
            </div>
          )}
          {errors.length > 0 && (
            <details className="ar-errors">
              <summary>失败详情 · {errors.length}</summary>
              {errors.map((item, index) => (
                <p key={index}>{typeof item === 'string' ? item : JSON.stringify(item)}</p>
              ))}
            </details>
          )}
          <div className="ar-job-actions">
            {selected.voc_handoff?.run_id && (
              <button onClick={() => onNavigate?.(amazonVocRunHash(selected.voc_handoff.run_id))}>
                <ArrowRight size={14} />
                查看关联 VOC
              </button>
            )}
            {canCancel && (
              <button onClick={() => act('cancel')} disabled={busy}>
                <Pause size={14} />
                取消任务
              </button>
            )}
            {canRetry && (
              <button onClick={() => act('retry')} disabled={busy}>
                <RefreshCw size={14} />
                重试失败项
              </button>
            )}
            {canDownload && (
              <a href={`${API}/jobs/${encodeURIComponent(selected.id)}/download`}>
                <ArrowDownToLine size={14} />
                下载结果
              </a>
            )}
            {(workflowMode !== 'combined' || selected.voc_handoff?.status === 'failed') &&
              isAmazonReviewsVocEligible(selected) && (
                <button
                  className="ar-primary"
                  onClick={sendToVoc}
                  disabled={busy || handoffPendingId === selected.id}
                >
                  {handoffPendingId === selected.id ? (
                    <LoaderCircle className="ar-spin" size={14} />
                  ) : (
                    <ArrowRight size={14} />
                  )}
                  {selected.voc_handoff?.status === 'failed'
                    ? '重试启动 VOC'
                    : '我已核对 Excel，确认并启动 VOC'}
                </button>
              )}
          </div>
          {canDownload &&
            isAmazonReviewsVocPartial(selected) &&
            !selected.voc_handoff &&
            Number(selected.review_count) > 0 && (
              <p className="ar-help ar-voc-partial-warning" role="note">
                该评论任务有失败 ASIN；送入 VOC 时只分析已成功导出的评论，不包含失败 ASIN。
              </p>
            )}
          {items.length > 0 ? (
            <div className="ar-items">
              <div className="ar-items-heading">
                <b>商品进度</b>
                <small>{items.length} 个 ASIN</small>
              </div>
              {items.map((item, index) => (
                <article className="ar-item" key={itemAsin(item) + '-' + index}>
                  <div>
                    <b>{itemAsin(item)}</b>
                    <small>{itemTitle(item) || '商品标题未返回'}</small>
                    {item.collection_source && (
                      <small>来源：{collectionSourceLabel(item.collection_source)}</small>
                    )}
                  </div>
                  <span className={'ar-item-status ' + (item.status || '')}>
                    {STATUS[item.status] || item.status || '待处理'}
                  </span>
                  <small className="ar-item-count">
                    {itemCount(item) != null ? `${itemCount(item)} 条评论` : ''}
                  </small>
                  {item.fallback_reason && <p>已从 Woot 自动切换到 Sorftime MCP：{item.fallback_reason}</p>}
                  {(item.error || item.error_message) && <p>{item.error || item.error_message}</p>}
                </article>
              ))}
            </div>
          ) : (
            canCancel && (
              <div className="ar-empty-items">
                <small>正在等待商品明细。</small>
              </div>
            )
          )}
        </>
      ) : (
        <div className="ar-empty">
          <span>
            <BookOpenCheck size={22} />
          </span>
          <b>{loading ? '正在读取任务' : '暂无评论任务'}</b>
          <p>配置站点、输入方式、模型和 Key 后即可创建任务。已创建任务会显示在此处。</p>
        </div>
      )}
    </section>
  );
}
