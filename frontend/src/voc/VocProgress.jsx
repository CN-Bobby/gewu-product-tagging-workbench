import { RefreshCw, CircleAlert, ArrowDownToLine, Pause, BookOpenCheck, Save, Play } from 'lucide-react';
import { dateText } from '../voc/presentation';
import { amazonVocEndpoints as ENDPOINTS, isAmazonVocActive } from '../amazonVocState';
import React from 'react';
const MODULES = ['评论事件', '需求标签', '评论对比', '需求分群', '用户旅程', '探索性信号'];
export function VocProgress({
  refreshRuns,
  setError,
  selected,
  stage,
  reportReady,
  act,
  busy,
  canRetry,
  loadEvents,
  canEdit,
  eventIndex,
  changeEventIndex,
  events,
  eventJson,
  setEventJson,
  note,
  setNote,
  saveEvent,
}) {
  return (
    <section className="av-card av-progress">
      <div className="av-card-title">
        <div>
          <h2>运行与交付</h2>
        </div>
        <button
          className="av-icon-button"
          aria-label="刷新任务"
          onClick={() => refreshRuns().catch((e) => setError(e.message))}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {selected ? (
        <>
          <div className="av-run-summary">
            <div className="av-run-line">
              <span className={'av-status ' + selected.status}>{stage}</span>
              <b>
                {selected.project_name || '评论分析'} · 第 {selected.current_revision || 1} 版
              </b>
              {selected.created_at && <small>{dateText(selected.created_at)}</small>}
            </div>
            <div className="av-run-meta">
              {(selected.marketplace || selected.category) && (
                <span>{[selected.marketplace, selected.category].filter(Boolean).join(' · ')}</span>
              )}
              {selected.sources?.reviews && <span>{selected.sources.reviews}</span>}
              {selected.model_ref && <span>{selected.model_ref}</span>}
            </div>
            {selected.error && (
              <div className="av-run-error">
                <CircleAlert size={15} />
                {selected.error}
              </div>
            )}
            {selected.usage_ledger && (
              <details className="av-usage-ledger">
                <summary>
                  费用与请求记录 · 实际费用{' '}
                  {selected.usage_ledger.cost_status === 'unknown' ? '未知' : '已计费'}
                </summary>
                <pre>{JSON.stringify(selected.usage_ledger, null, 2)}</pre>
              </details>
            )}
          </div>
          {reportReady && (
            <div className="av-delivery">
              <b>分析结果已生成</b>
              <small>包含六个评论洞察模块；Excel 证据库含 12 个工作表。</small>
              <div className="av-downloads">
                <a href={ENDPOINTS.artifact(selected.id, 'html')} target="_blank" rel="noreferrer">
                  <ArrowDownToLine size={15} />
                  打开 HTML 报告
                </a>
                <a href={ENDPOINTS.artifact(selected.id, 'excel')}>
                  <ArrowDownToLine size={15} />
                  下载 Excel 证据库
                </a>
                <a href={ENDPOINTS.artifact(selected.id, 'quality')} target="_blank" rel="noreferrer">
                  质量报告
                </a>
              </div>
              <div className="av-modules">
                {MODULES.map((item, index) => (
                  <span key={item}>
                    <i>{index + 1}</i>
                    {item}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="av-run-actions">
            {isAmazonVocActive(selected.status) && (
              <button onClick={() => act('cancel')} disabled={busy}>
                <Pause size={14} />
                取消
              </button>
            )}
            {canRetry && (
              <button onClick={() => act('retry')} disabled={busy}>
                <RefreshCw size={14} />
                重试
              </button>
            )}
            {selected.status === 'completed' && (
              <button onClick={loadEvents} disabled={busy}>
                <BookOpenCheck size={14} />
                检查/修订评论事件
              </button>
            )}
          </div>
          {canEdit && (
            <div className="av-event-editor">
              <div className="av-editor-heading">
                <b>人工检查与修订</b>
                <small>保存修订会生成新 revision 并自动重跑。</small>
              </div>
              <label>
                评论事件
                <select value={eventIndex} onChange={(e) => changeEventIndex(Number(e.target.value))}>
                  {events.map((event, index) => (
                    <option key={event.event_id || index} value={index}>
                      {event.event_id || `事件 ${index + 1}`} · {event.evidence_quote || ''}
                    </option>
                  ))}
                </select>
              </label>
              <textarea
                value={eventJson}
                onChange={(e) => setEventJson(e.target.value)}
                placeholder="先点击“检查/修订评论事件”加载事件。"
              />
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="修订说明（可选）" />
              <button onClick={saveEvent} disabled={busy || !events.length}>
                <Save size={14} />
                保存修订并重跑
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="av-empty">
          <Play size={20} />
          <b>选择或创建项目并上传评论表</b>
          <span>任务提交后会自动分析，完成时可查看 HTML 和 Excel 结果。</span>
        </div>
      )}
    </section>
  );
}
