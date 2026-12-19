import { toggle } from '../tagging/worksheetValues';
import React from 'react';
export function RunLabels({
  shownColumns,
  canExecute,
  executeColumns,
  setExecuteColumns,
  scope,
  setScope,
  data,
  rows,
  selected,
  forceRecompute,
  setForceRecompute,
  executionColumns,
  handle,
  propose,
  scopeIds,
  setModal,
}) {
  return (
    <>
      <p>选择本次执行的标签，与列显示无关。已有人工修正默认保留。</p>
      <div className="tag-list">
        {shownColumns.map((c) => {
          const disabled = !canExecute(c),
            reason = c.definition.source === 'manual' ? '仅人工，不自动打标' : '视觉模型未启用';
          return (
            <label key={c.id} title={disabled ? reason : ''}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={executeColumns.includes(c.id)}
                onChange={() => setExecuteColumns(toggle(executeColumns, c.id))}
              />
              {c.definition.name}
              {disabled ? '（' + reason + '）' : ''}
            </label>
          );
        })}
      </div>
      <label>
        商品范围
        <select value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">全部 {data.rows.length} 件</option>
          <option value="filtered">筛选结果 {rows.length} 件</option>
          <option value="selected">勾选商品 {selected.length} 件</option>
        </select>
      </label>
      <label className="checkline">
        <input
          type="checkbox"
          checked={forceRecompute}
          onChange={(e) => setForceRecompute(e.target.checked)}
        />
        强制重算已有结果（执行后发生的人工修改仍受保护）
      </label>
      <button
        className="primary"
        disabled={
          !executeColumns.length || executeColumns.some((id) => !executionColumns.some((c) => c.id === id))
        }
        onClick={() =>
          handle(async () => {
            await propose([
              {
                kind: 'execute',
                targets: executeColumns.map((column_id) => ({
                  column_id,
                  product_ids: scopeIds(),
                })),
                overwrite: forceRecompute,
                force_recompute: forceRecompute,
                reuse_results: !forceRecompute,
                refresh_images: false,
              },
            ]);
            setModal(null);
          })
        }
      >
        生成执行提案
      </button>
      <p>
        确认时选择直接执行或抽样 min(20,
        选定商品数)。视觉任务按一件商品一张主图执行，任务详情分别显示视觉请求和缓存。
      </p>
    </>
  );
}
