import { toggle } from '../tagging/worksheetValues';
import { Download } from 'lucide-react';
import React from 'react';
export function ExportSheet({ data, shownColumns, exports, setExports, table, handle, download, version }) {
  return (
    <>
      <p>保留全部 {data.dataset.headers.length} 个原始字段和图片，仅附加勾选标签。</p>
      {shownColumns.map((c) => (
        <label className="checkline" key={c.id}>
          <input
            type="checkbox"
            checked={exports.includes(c.id)}
            onChange={() => setExports(toggle(exports, c.id))}
          />
          {c.definition.name}
        </label>
      ))}
      <h4>附加列顺序</h4>
      {exports.map((cid, i) => (
        <div className="export-order" key={cid}>
          <span>
            {i + 1}. {table.columns.find((c) => c.id === cid)?.definition.name}
          </span>
          <button
            disabled={!i}
            onClick={() =>
              setExports((xs) => {
                let a = [...xs];
                [a[i - 1], a[i]] = [a[i], a[i - 1]];
                return a;
              })
            }
          >
            上移
          </button>
        </div>
      ))}
      <button className="primary" onClick={() => handle(download)}>
        <Download size={15} />
        导出{version ? '正式版本' : '当前草稿'}
      </button>
    </>
  );
}
