import { api } from '../api';
import { pretty } from '../tagging/worksheetValues';
import React from 'react';
export function CompareVersions({ left, setLeft, data, right, setRight, handle, setDiff, did, diff }) {
  return (
    <>
      <div className="compare-picks">
        <select aria-label="比较左侧版本" value={left} onChange={(e) => setLeft(e.target.value)}>
          <option value="">选择正式版本</option>
          {data.versions.map((v) => (
            <option key={v.id} value={v.id}>
              V{v.version}
            </option>
          ))}
        </select>
        <span>→</span>
        <select aria-label="比较右侧版本" value={right} onChange={(e) => setRight(e.target.value)}>
          <option value="">当前草稿</option>
          {data.versions.map((v) => (
            <option key={v.id} value={v.id}>
              V{v.version}
            </option>
          ))}
        </select>
        <button
          disabled={!left}
          onClick={() =>
            handle(async () =>
              setDiff(await api(`/api/drafts/${did}/compare?left=${left}${right ? '&right=' + right : ''}`))
            )
          }
        >
          比较
        </button>
      </div>
      {diff && (
        <>
          <p>{diff.length} 处差异</p>
          {diff.map((d, i) => (
            <div className="difference" key={i}>
              <b>
                {d.asin || '定义'} · {d.column}
              </b>
              <p>
                {pretty(d.kind === 'definition' ? d.before?.definition : d.before)} →{' '}
                {pretty(d.kind === 'definition' ? d.after?.definition : d.after)}
              </p>
            </div>
          ))}
        </>
      )}
    </>
  );
}
