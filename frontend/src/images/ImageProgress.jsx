import { STATUS, SITES } from '../images/presentation';
import { CircleAlert, Pause, RefreshCw, ArrowDownToLine } from 'lucide-react';
import React from 'react';
export function ImageProgress({ current, error, action, busy, downloading, download }) {
  return (
    <section className="amazon-scraper-card amazon-jobs-card">
      <div className="card-title">
        <div>
          <h2>采集详情</h2>
        </div>
        <small>最多两组同时运行，共享4个页面名额；其他按序排队</small>
      </div>
      {current ? (
        <>
          <div className="amazon-current-job">
            <div>
              <span className={'amazon-state ' + current.status}>
                {STATUS[current.status] || current.status}
              </span>
              <b>
                {current.completed}/{current.total} 个商品已采集
              </b>
            </div>
            <div className="amazon-progress">
              <i
                style={{
                  width: `${current.total ? Math.round((current.completed / current.total) * 100) : 0}%`,
                }}
              />
            </div>
            <small>
              {current.profile} · 访问受限 {current.restricted_results || 0} 次 · 创建于{' '}
              {new Date(current.created_at * 1000).toLocaleString()}
            </small>
            {current.status === 'queued' && (
              <small className="amazon-queue-position">
                {current.queue_position
                  ? `队列第 ${current.queue_position} 组 · 当前运行 ${current.active_job_count}/${current.max_concurrent_jobs} 组`
                  : `正在启动 · 当前运行 ${current.active_job_count}/${current.max_concurrent_jobs} 组`}
              </small>
            )}
            {current.status === 'paused' && (
              <small className="amazon-queue-position">
                连续访问受限，后端已暂停派发并保留进度；检查连接后可继续重试。
              </small>
            )}
            {current.status === 'cancelling' && (
              <small className="amazon-queue-position">已请求取消，等待当前页面请求收尾。</small>
            )}
            {current.status === 'cancelled' && (
              <small className="amazon-queue-position">
                任务已取消，已完成结果保留；可继续重试剩余商品。
              </small>
            )}
          </div>
          {error && (
            <div className="amazon-message error" role="alert">
              {error}
            </div>
          )}
          {current.error && (
            <div className="amazon-message error">
              <CircleAlert size={15} />
              {current.error}
            </div>
          )}
          <div className="amazon-job-actions">
            {['queued', 'running'].includes(current.status) && (
              <button onClick={() => action('cancel')} disabled={busy}>
                <Pause size={14} />
                取消
              </button>
            )}
            {['paused', 'interrupted', 'completed_with_errors', 'failed', 'cancelled'].includes(
              current.status
            ) &&
              current.retryable > 0 && (
                <button onClick={() => action('retry')} disabled={busy}>
                  <RefreshCw size={14} />
                  继续 / 重试
                </button>
              )}
            {current.can_download && (
              <button className="amazon-download" disabled={downloading} onClick={() => void download()}>
                <ArrowDownToLine size={14} />
                {downloading ? '下载中…' : '下载导入工作簿'}
              </button>
            )}
          </div>
          <div className="amazon-items">
            {current.items.map((item) => (
              <div className="amazon-item" key={`${item.marketplace}-${item.asin}`}>
                <div>
                  <b>{item.asin}</b>
                  <small>{item.title || SITES.find(([code]) => code === item.marketplace)?.[1]}</small>
                </div>
                <span className={'amazon-item-state ' + item.status}>
                  {STATUS[item.status] || item.status}
                  {item.image_count ? ` · ${item.image_count} 张` : ''}
                </span>
                {item.error && <p>{item.error}</p>}
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className="amazon-empty">
          <div className="empty-icon">
            <ArrowDownToLine size={21} />
          </div>
          <b>正在读取任务详情，或任务不存在。</b>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </section>
  );
}
