import { History, Save, Download } from 'lucide-react';
import { api } from '../api';
import React from 'react';
export function SheetHeading({
  version,
  data,
  shownColumns,
  handle,
  pickVersion,
  setLeft,
  setDiff,
  setModal,
  running,
  did,
  setNotice,
  setExports,
}) {
  return (
    <div className="sheet-heading">
      <div>
        <div className="eyebrow">PRODUCT WORKSHEET</div>
        <h1>
          {version ? '正式版本 V' + data.versions.find((v) => v.id === version)?.version : '持续草稿'}
          <span>
            {data.rows.length} 件商品 · {shownColumns.length} 个标签
          </span>
        </h1>
        <small className="source-meta" title={data.dataset.sha256}>
          {data.dataset.source_filename || data.dataset.name} · {data.dataset.sheet} · SHA256{' '}
          {data.dataset.sha256?.slice(0, 12)}…
        </small>
      </div>
      <div className="button-row">
        <select
          aria-label="查看版本"
          value={version}
          onChange={(e) => handle(() => pickVersion(e.target.value))}
        >
          <option value="">当前草稿</option>
          {data.versions.map((v) => (
            <option key={v.id} value={v.id}>
              V{v.version}
            </option>
          ))}
        </select>
        <button
          onClick={() => {
            setLeft(data.versions[0]?.id || '');
            setDiff(null);
            setModal('compare');
          }}
        >
          <History size={15} />
          比较
        </button>
        <button
          disabled={!!version || running}
          title={running ? '请先暂停任务' : '冻结当前草稿'}
          onClick={() =>
            handle(async () => {
              let v = await api(`/api/drafts/${did}/versions`, {});
              setNotice(`V${v.version} 已保存，继续编辑草稿不会改变这个版本。`);
            })
          }
        >
          <Save size={15} />
          保存版本
        </button>
        <button
          className="primary"
          onClick={() => {
            setExports(shownColumns.map((c) => c.id));
            setModal('export');
          }}
        >
          <Download size={15} />
          导出
        </button>
      </div>
    </div>
  );
}
