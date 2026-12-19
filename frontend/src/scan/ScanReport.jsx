import {
  CircleAlert,
  Pause,
  Play,
  ArrowUpRight,
  ArrowDownToLine,
  Check,
  Copy,
  RotateCcw,
  Archive,
  Trash2,
} from 'lucide-react';
import { statusNames, formatDate, detailOf } from '../scan/presentation';
import { activeStatuses } from '../xunlongjueState';
import React from 'react';
function retryErrorText(value) {
  return typeof value === 'string' ? value : value?.message || value?.detail || '';
}
export function ScanReport({
  detailLoading,
  detail,
  detailError,
  selectedRun,
  visibleRun,
  selectedPresentation,
  selectedProgress,
  selectedStatus,
  copyParameters,
  canPause,
  actionBusy,
  runAction,
  canResume,
  reportUrl,
  downloading,
  downloadReport,
  nameDraft,
  setNameDraft,
  setMetadataSaved,
  noteDraft,
  setNoteDraft,
  metadataSaving,
  saveMetadata,
  metadataSaved,
}) {
  return (
    <section className="xj-run-detail" aria-live="polite">
      {detailLoading && !detail ? (
        <div className="xj-empty">正在读取任务详情…</div>
      ) : detailError && !detail ? (
        <div className="xj-error" role="alert">
          <CircleAlert size={15} />
          {detailError}
        </div>
      ) : selectedRun && !visibleRun ? (
        <div className="xj-empty">该任务属于其他项目，请切换项目后查看。</div>
      ) : selectedRun ? (
        <>
          <div className="xj-detail-title">
            <div>
              <span className={'xj-status ' + selectedPresentation.displayStatus}>
                {statusNames[selectedPresentation.displayStatus] ||
                  selectedPresentation.displayStatus ||
                  '未知'}
              </span>
              <h4>
                {selectedRun.metadata?.name ||
                  selectedRun.name ||
                  selectedRun.title ||
                  selectedRun.category ||
                  selectedRun.node_name ||
                  `Node ${selectedRun.node_id || selectedRun.root_node_id || '—'}`}
              </h4>
            </div>
            <small>{formatDate(selectedRun.created_at || selectedRun.started_at)}</small>
          </div>
          <p className="xj-run-meta">
            站点 {selectedRun.site || selectedRun.marketplace || '—'} <span>·</span>{' '}
            {selectedRun.category || selectedRun.node_name || '未命名类目'} <span>·</span> Node ID{' '}
            {selectedRun.node_id || selectedRun.root_node_id || '—'}
            {selectedRun.operator || selectedRun.operator_name ? (
              <>
                {' '}
                <span>·</span> 操作人 {selectedRun.operator || selectedRun.operator_name}
              </>
            ) : null}
          </p>
          <div className="xj-progress-head">
            <b>{detailOf(selectedRun) || '扫描进度'}</b>
            <span>{selectedPresentation.label}</span>
          </div>
          <div
            className="xj-progress"
            role="progressbar"
            aria-label="扫描进度"
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={selectedProgress == null ? undefined : Math.round(selectedProgress)}
          >
            <span
              style={{
                width:
                  selectedProgress == null
                    ? activeStatuses.has(selectedStatus)
                      ? '35%'
                      : '0%'
                    : `${selectedProgress}%`,
              }}
              className={
                selectedProgress == null && activeStatuses.has(selectedStatus) ? 'indeterminate' : ''
              }
            />
          </div>
          <small className="xj-progress-basis">
            {selectedRun.progress_basis ||
              selectedRun.progress?.basis ||
              selectedRun.progress?.unit ||
              '进度按已处理节点数计算；节点总数可能随类目展开而变化。'}
          </small>
          {selectedPresentation.displayStatus === 'waiting_retry' && (
            <div className="xj-recovery-warning" role="status">
              <CircleAlert size={15} />
              <span>
                <b>等待自动重试</b>
                {(selectedPresentation.retryInfo?.waiting_count ??
                  selectedPresentation.retryInfo?.pending_retry_count) != null && (
                  <>
                    {' '}
                    ·{' '}
                    {selectedPresentation.retryInfo.waiting_count ??
                      selectedPresentation.retryInfo.pending_retry_count}{' '}
                    个分支等待中
                  </>
                )}
                {selectedPresentation.retryInfo?.last_attempt != null && (
                  <>
                    {' '}
                    · 第 {selectedPresentation.retryInfo.last_attempt}
                    {selectedPresentation.retryInfo.max_attempts != null
                      ? ` / ${selectedPresentation.retryInfo.max_attempts}`
                      : ''}{' '}
                    次尝试
                  </>
                )}
                {(selectedPresentation.retryInfo?.next_retry_at ||
                  selectedPresentation.retryInfo?.earliest_retry_at) && (
                  <>
                    {' '}
                    · 预计{' '}
                    {formatDate(
                      selectedPresentation.retryInfo.next_retry_at ||
                        selectedPresentation.retryInfo.earliest_retry_at
                    )}{' '}
                    重试
                  </>
                )}
                {selectedPresentation.retryInfo?.last_node_id && (
                  <> · Node ID {selectedPresentation.retryInfo.last_node_id}</>
                )}
                {retryErrorText(selectedPresentation.retryInfo?.last_error) && (
                  <div>最近错误：{retryErrorText(selectedPresentation.retryInfo.last_error)}</div>
                )}
              </span>
            </div>
          )}
          {selectedPresentation.hasSuspendedBranches && (
            <div className="xj-recovery-warning" role="status">
              <CircleAlert size={15} />
              <span>
                <b>部分完成：仍有 {selectedPresentation.suspendedCount} 个分支已暂停</b>
                <div>已完成部分结果；可继续扫描以恢复这些分支。任务未全部完成。</div>
                {retryErrorText(selectedPresentation.retryInfo?.last_error) && (
                  <div>最近错误：{retryErrorText(selectedPresentation.retryInfo.last_error)}</div>
                )}
              </span>
            </div>
          )}
          {(selectedRun.needs_rerun ||
            selectedRun.incomplete ||
            selectedRun.node_cap_reached ||
            selectedRun.completion_ok === false) && (
            <div className="xj-recovery-warning" role="status">
              <CircleAlert size={15} />
              <span>
                <b>扫描结果不完整，需重新运行或续跑</b>
                <div>
                  {selectedRun.needs_rerun_reason ||
                    selectedRun.incomplete_reason ||
                    selectedRun.completion_reason ||
                    '任务达到节点上限或仍有未完成节点。复制当前参数后新建任务可继续处理。'}
                </div>
                <button type="button" onClick={() => copyParameters(selectedRun)}>
                  复制参数到新扫描
                </button>
              </span>
            </div>
          )}
          {selectedRun.message && <p className="xj-run-message">{selectedRun.message}</p>}
          {detailError && (
            <p className="xj-inline-error" role="status">
              详情刷新失败：{detailError}
            </p>
          )}
          <div className="xj-detail-foot">
            <span>
              最近更新{' '}
              {formatDate(selectedRun.updated_at || selectedRun.last_activity || selectedRun.created_at)}
            </span>
            <div>
              {canPause && (
                <button disabled={!!actionBusy} onClick={() => void runAction('pause')}>
                  <Pause size={14} />
                  {actionBusy === 'pause' ? '暂停中…' : '暂停'}
                </button>
              )}
              {canResume && (
                <button disabled={!!actionBusy} onClick={() => void runAction('resume')}>
                  <Play size={14} />
                  {actionBusy === 'resume' ? '继续中…' : '继续'}
                </button>
              )}
              {reportUrl && (
                <>
                  <button onClick={() => window.open(reportUrl, '_blank', 'noopener,noreferrer')}>
                    <ArrowUpRight size={14} />
                    打开报告
                  </button>
                  <button
                    type="button"
                    className="xj-download"
                    disabled={downloading}
                    onClick={() => void downloadReport()}
                  >
                    <ArrowDownToLine size={14} />
                    {downloading ? '下载中…' : '下载报告'}
                  </button>
                </>
              )}
            </div>
          </div>
          <details className="xj-manage" key={selectedRun.run_id || selectedRun.id}>
            <summary>管理扫描任务</summary>
            <div
              className="xj-metadata-editor"
              style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 8, marginBottom: 14 }}
            >
              <label className="settings-field">
                <span className="field-label">任务名称</span>
                <input
                  aria-label="任务名称"
                  value={nameDraft}
                  onChange={(event) => {
                    setNameDraft(event.target.value);
                    setMetadataSaved(false);
                  }}
                  placeholder="可选自定义名称"
                />
              </label>
              <label className="settings-field">
                <span className="field-label">备注</span>
                <textarea
                  aria-label="任务备注"
                  value={noteDraft}
                  onChange={(event) => {
                    setNoteDraft(event.target.value);
                    setMetadataSaved(false);
                  }}
                  rows="2"
                />
              </label>
              <div>
                <button type="button" disabled={metadataSaving} onClick={() => void saveMetadata()}>
                  {metadataSaving ? '保存中…' : '保存名称和备注'}
                </button>
                {metadataSaved && (
                  <span className="xj-success">
                    <Check size={13} />
                    已保存
                  </span>
                )}
              </div>
            </div>
            <div className="button-row">
              <button type="button" onClick={() => copyParameters(selectedRun)}>
                <Copy size={14} />
                复制参数到新扫描
              </button>
              {selectedRun.trashed || selectedRun.archived ? (
                <button
                  disabled={!!actionBusy || activeStatuses.has(selectedStatus)}
                  title={activeStatuses.has(selectedStatus) ? '请先暂停任务' : ''}
                  onClick={() => void runAction('restore')}
                >
                  <RotateCcw size={14} />
                  恢复任务
                </button>
              ) : (
                <>
                  <button
                    disabled={!!actionBusy || activeStatuses.has(selectedStatus)}
                    title={activeStatuses.has(selectedStatus) ? '请先暂停任务' : ''}
                    onClick={() => void runAction('archive')}
                  >
                    <Archive size={14} />
                    归档
                  </button>
                  <button
                    disabled={!!actionBusy || activeStatuses.has(selectedStatus)}
                    title={activeStatuses.has(selectedStatus) ? '请先暂停任务' : ''}
                    onClick={() => void runAction('trash')}
                  >
                    <Trash2 size={14} />
                    移入回收站
                  </button>
                </>
              )}
            </div>
          </details>
        </>
      ) : (
        <div className="xj-empty">任务不存在或无法读取。</div>
      )}
    </section>
  );
}
