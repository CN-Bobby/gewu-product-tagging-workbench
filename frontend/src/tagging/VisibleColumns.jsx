import { toggle } from '../tagging/worksheetValues';
import { api } from '../api';
import React from 'react';
export function VisibleColumns({
  shownColumns,
  visible,
  setVisible,
  version,
  handle,
  did,
  setData,
  setNotice,
  data,
  raw,
  setRaw,
}) {
  return (
    <>
      <h4>标签列</h4>
      {shownColumns.map((c) => (
        <div className="source-label-row" key={c.id}>
          <label className="checkline">
            <input
              type="checkbox"
              checked={visible.includes(c.id)}
              onChange={() => setVisible(toggle(visible, c.id))}
            />
            {c.definition.name}
            {c.definition.adopted_source ? '（原列续打）' : ''}
          </label>
          {c.definition.adopted_source && !version && (
            <button
              onClick={() =>
                handle(async () => {
                  const updated = await api(`/api/drafts/${did}/source-labels/${c.id}`, {
                    active: !c.definition.adoption_active,
                  });
                  setData((old) => ({
                    ...old,
                    columns: old.columns.map((x) => (x.id === updated.id ? updated : x)),
                  }));
                  setNotice(
                    updated.definition.adoption_active
                      ? '已恢复原列续打和原位导出。'
                      : '已停用接管；原字段和历史结果仍保留。'
                  );
                })
              }
            >
              {c.definition.adoption_active ? '停用接管' : '恢复接管'}
            </button>
          )}
        </div>
      ))}
      <h4>原始字段 · ASIN 和图片固定显示</h4>
      <div className="field-list">
        {data.dataset.headers
          .filter((h) => !['ASIN', '图片'].includes(h))
          .map((h) => (
            <label className="checkline" key={h}>
              <input type="checkbox" checked={raw.includes(h)} onChange={() => setRaw(toggle(raw, h))} />
              {h}
            </label>
          ))}
      </div>
    </>
  );
}
