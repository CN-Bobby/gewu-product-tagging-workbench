import React from 'react';
export function ColumnActions({ data, handle, propose, setModal }) {
  return (
    <>
      <h4>标签结构与回收区</h4>
      <p>归档保留值和证据；恢复单列会把多命中保留为待确认，不自动取舍。</p>
      {data.columns
        .filter((c) => !c.definition.parent_id || c.definition.archived)
        .map((c) => (
          <div className="export-order" key={c.id}>
            <span>
              {c.definition.name}
              {c.definition.archived ? '（已归档）' : ''}
            </span>
            <button
              onClick={() =>
                handle(async () => {
                  await propose([
                    {
                      kind: c.definition.archived ? 'restore_column' : 'archive_column',
                      column_id: c.id,
                    },
                  ]);
                  setModal(null);
                })
              }
            >
              {c.definition.archived ? '恢复' : '归档'}
            </button>
            {c.definition.expanded && (
              <button
                onClick={() =>
                  handle(async () => {
                    await propose([{ kind: 'collapse', column_id: c.id }]);
                    setModal(null);
                  })
                }
              >
                恢复为单列
              </button>
            )}
          </div>
        ))}
    </>
  );
}
