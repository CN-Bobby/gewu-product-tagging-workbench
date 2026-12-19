import { Search, Columns3, Plus, Play } from 'lucide-react';
import React from 'react';
export function WorksheetToolbar({
  query,
  setQuery,
  setModal,
  version,
  setTemplateOpen,
  setFilterColumn,
  columns,
  filters,
  rowHeight,
  setRowHeight,
  currentProposal,
  setFocus,
  focus,
  handle,
  copy,
  range,
  setExecuteColumns,
  setForceRecompute,
}) {
  return (
    <div className="sheet-toolbar">
      <div className="search">
        <Search size={15} />
        <input
          aria-label="搜索商品"
          placeholder="搜索 ASIN、商品或标签"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <button onClick={() => setModal('columns')}>
        <Columns3 size={15} />
        列管理
      </button>
      <button onClick={() => setModal('facts')}>文字底稿</button>
      <button disabled={!!version} onClick={() => setTemplateOpen(true)}>
        标签标准
      </button>
      <button disabled={!!version} onClick={() => setModal('adopt')}>
        已有标签反推/接入
      </button>
      <button onClick={() => setFilterColumn(columns.find((c) => !c.fixed)?.id || 'asin')}>
        筛选{filters.length ? ' · ' + filters.length + '列' : ''}
      </button>
      <select
        aria-label="行高预设"
        value={[48, 80, 120].includes(rowHeight) ? rowHeight : ''}
        onChange={(e) => setRowHeight(Number(e.target.value))}
      >
        <option value="">自定义行高</option>
        <option value="48">紧凑</option>
        <option value="80">标准</option>
        <option value="120">大图</option>
      </select>
      <input
        className="row-height-input"
        aria-label="统一行高"
        type="number"
        min="40"
        max="200"
        value={rowHeight}
        onChange={(e) => setRowHeight(Math.min(200, Math.max(40, Number(e.target.value) || 40)))}
      />
      <button
        disabled={!!currentProposal}
        title={currentProposal ? '请先处理待确认提案' : undefined}
        onClick={() => setFocus(!focus)}
      >
        {focus ? '返回对话' : '表格专注'}
      </button>
      <button onClick={() => handle(copy)} disabled={!range}>
        复制区域
      </button>
      <div className="grow" />
      <button disabled={!!version} onClick={() => setModal('add')}>
        <Plus size={15} />
        新增标签
      </button>
      <button
        disabled={!!version}
        onClick={() => {
          setExecuteColumns([]);
          setForceRecompute(false);
          setModal('run');
        }}
      >
        <Play size={15} />
        安排打标
      </button>
    </div>
  );
}
