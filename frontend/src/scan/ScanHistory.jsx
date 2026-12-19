import { Search, ChevronDown, CircleAlert, Archive, Trash2, RotateCcw } from 'lucide-react';
import { statusNames, runIdOf, detailOf, formatDate } from '../scan/presentation';
import { runPresentation } from '../xunlongjueState';
import React from 'react';
export function ScanHistory({
  search,
  setSearch,
  statusFilter,
  setStatusFilter,
  scope,
  setScope,
  setSelectedIds,
  sort,
  setSort,
  setDirection,
  direction,
  runsError,
  refreshRuns,
  bulkError,
  recoveryWarnings,
  runs,
  allSelected,
  visibleIds,
  selectedIds,
  actionBusy,
  bulkAction,
  runsLoading,
  routeId,
  toggleSelected,
  onNavigate,
}) {
  return (
    <>
      <div
        className="xj-list-tools"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(180px,2fr) repeat(3,minmax(105px,1fr)) auto',
          alignItems: 'end',
          gap: 9,
          marginBottom: 12,
        }}
      >
        <label className="settings-field">
          <span className="field-label">搜索任务</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Search size={14} />
            <input
              aria-label="搜索任务"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="名称、备注、站点、Node ID、类目或操作人"
            />
          </span>
        </label>
        <label className="settings-field">
          <span className="field-label">状态</span>
          <select
            aria-label="状态筛选"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
          >
            <option value="">全部状态</option>
            {Object.entries(statusNames).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="settings-field">
          <span className="field-label">范围</span>
          <select
            aria-label="任务范围"
            value={scope}
            onChange={(event) => {
              setScope(event.target.value);
              setSelectedIds([]);
            }}
          >
            <option value="active">未归档</option>
            <option value="archived">已归档</option>
            <option value="trashed">回收站</option>
          </select>
        </label>
        <label className="settings-field">
          <span className="field-label">排序</span>
          <select aria-label="排序字段" value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="created_at">创建时间</option>
            <option value="updated_at">更新时间</option>
            <option value="name">名称</option>
            <option value="status">状态</option>
          </select>
        </label>
        <button
          type="button"
          onClick={() => setDirection((value) => (value === 'asc' ? 'desc' : 'asc'))}
          aria-label="切换排序方向"
        >
          {direction === 'desc' ? '最新优先' : '最早优先'} <ChevronDown size={14} />
        </button>
      </div>
      {runsError && (
        <div className="xj-error xj-list-error" role="alert">
          <CircleAlert size={15} />
          {runsError}
          <button onClick={() => void refreshRuns()}>重试</button>
        </div>
      )}
      {bulkError && (
        <div className="xj-error" role="alert">
          <CircleAlert size={15} />
          {bulkError}
        </div>
      )}
      {recoveryWarnings > 0 && (
        <div className="xj-recovery-warning" role="status">
          <CircleAlert size={15} />
          <span>有 {recoveryWarnings} 条历史任务未能恢复，已跳过并保留原记录；其他任务仍可正常使用。</span>
        </div>
      )}
      {!!runs.length && (
        <div
          className="xj-bulk-tools"
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 10,
          }}
        >
          <label>
            <input
              type="checkbox"
              aria-label="选择当前列表全部任务"
              checked={allSelected}
              onChange={() => setSelectedIds(allSelected ? [] : visibleIds)}
            />
            全选
          </label>
          <span>已选 {selectedIds.length} 项</span>
          <button
            type="button"
            disabled={!selectedIds.length || !!actionBusy || scope === 'archived' || scope === 'trashed'}
            onClick={() => void bulkAction('archive')}
          >
            <Archive size={14} />
            批量归档
          </button>
          <button
            type="button"
            disabled={!selectedIds.length || !!actionBusy || scope === 'trashed'}
            onClick={() => void bulkAction('trash')}
          >
            <Trash2 size={14} />
            批量移入回收站
          </button>
          {scope !== 'active' && (
            <button
              type="button"
              disabled={!selectedIds.length || !!actionBusy}
              onClick={() => void bulkAction('restore')}
            >
              <RotateCcw size={14} />
              批量恢复
            </button>
          )}
        </div>
      )}
      {runsLoading && !runs.length ? (
        <div className="xj-empty">正在读取运行记录…</div>
      ) : !runs.length ? (
        <div className="xj-empty">当前范围没有扫描任务。</div>
      ) : (
        <div className="xj-run-layout">
          <div className="xj-run-list" aria-label="扫描任务列表">
            {runs.map((run) => {
              const id = runIdOf(run),
                presentation = runPresentation(run),
                status = presentation.displayStatus,
                node = run.node_id || run.root_node_id;
              return (
                <div
                  className={'xj-run-item-wrap ' + (id === routeId ? 'selected' : '')}
                  key={id || run.created_at}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'auto minmax(0,1fr)',
                    alignItems: 'start',
                    gap: 4,
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={`选择 ${run.name || run.title || `Node ${node || '未知'}`}`}
                    checked={selectedIds.includes(id)}
                    onChange={() => toggleSelected(id)}
                  />
                  <button
                    type="button"
                    className={'xj-run-item ' + (id === routeId ? 'selected' : '')}
                    onClick={() => id && onNavigate?.('xunlongjue/run/' + encodeURIComponent(id))}
                  >
                    <span className={'xj-status ' + status}>{statusNames[status] || status || '未知'}</span>
                    <b>
                      {run.metadata?.name ||
                        run.name ||
                        run.title ||
                        run.category ||
                        run.node_name ||
                        `Node ${node || '—'}`}
                    </b>
                    <small>
                      {run.site || run.marketplace || '—'} · Node ID {node || '—'}
                      {run.archived ? ' · 已归档' : ''}
                      {run.trashed ? ' · 回收站' : ''}
                      {!run.workspace_id ? ' · 未关联项目' : ''}
                    </small>
                    <div className="xj-run-item-foot">
                      <small>{detailOf(run) || formatDate(run.created_at || run.started_at)}</small>
                      {presentation.progress != null && <small>{Math.round(presentation.progress)}%</small>}
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
