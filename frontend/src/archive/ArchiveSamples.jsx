import React from 'react';
import { ArrowLeft, Check, Search, Upload } from 'lucide-react';
import { ROLES, fmt } from './ArchiveMetrics.jsx';
export function SamplesPage(props) {
  const {
    archiveId,
    datasets,
    sample,
    mapping,
    setMapping,
    query,
    setQuery,
    datasetId,
    setDatasetId,
    replaceFile,
    setReplaceFile,
    bindDataset,
    replaceSample,
    confirmMapping,
    busy,
    error,
    notice,
    dispatchNotice,
    onNavigate,
  } = props;
  const headers = sample?.dataset?.headers || sample?.headers || [],
    rows = sample?.rows || [];
  return (
    <main className="pa-page pa-samples-page">
      <button className="pa-back" onClick={() => onNavigate(`product-archive/${archiveId}`)}>
        <ArrowLeft size={14} />
        返回市场档案
      </button>
      <header className="pa-heading">
        <div>
          <div className="eyebrow">PRODUCT ARCHIVE · SAMPLE DATA</div>
          <h1>样本信息</h1>
          <p>原始 Dataset 只读；字段映射确认后冻结样本快照并计算档案指标。</p>
        </div>
        <span className="pa-phase">{sample?.mapping_confirmed ? '映射已确认' : '待确认映射'}</span>
      </header>
      {error && (
        <div role="alert" className="alert">
          {error}
        </div>
      )}
      {dispatchNotice && (
        <div className="pa-dispatch-handoff">
          <span>{dispatchNotice}</span>
          <button type="button" onClick={() => onNavigate('tagging')}>
            返回商品打标
          </button>
        </div>
      )}
      <div className="pa-sample-source">
        <div>
          <small>当前数据集</small>
          <b>{sample?.dataset?.name || '正在读取…'}</b>
          <span>
            {fmt(sample?.total ?? sample?.dataset?.count)} 行 · v{sample?.dataset?.version ?? '—'}
          </span>
        </div>
        <div>
          <small>源文件</small>
          <b>{sample?.dataset?.source_filename || '—'}</b>
          <span>{sample?.dataset?.sheet || '—'}</span>
        </div>
        <label>
          切换 Dataset
          <select value={datasetId} onChange={(event) => setDatasetId(event.target.value)}>
            {datasets.map((item) => (
              <option value={item.id} key={item.id}>
                {item.name} · {item.count} 行
              </option>
            ))}
          </select>
        </label>
        <button
          className="pa-refresh"
          disabled={busy || !datasetId || datasetId === sample?.dataset?.id}
          onClick={bindDataset}
        >
          绑定所选 Dataset
        </button>
      </div>
      <div className="pa-sample-source">
        <label>
          导入另一个样本文件
          <input
            type="file"
            accept=".xlsx"
            onChange={(event) => setReplaceFile(event.target.files?.[0] || null)}
          />
        </label>
        <button className="pa-refresh" disabled={busy || !replaceFile} onClick={replaceSample}>
          <Upload size={14} />
          导入并绑定
        </button>
        <label className="pa-search">
          <Search size={15} />
          <input
            aria-label="搜索样本"
            placeholder="按 ASIN、产品名搜索"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <span>{sample?.mapping_confirmed ? '映射已冻结' : '确认映射以启用档案分析'}</span>
      </div>
      <div className="pa-layout">
        <section className="home-card pa-mapping">
          <div className="home-card-head">
            <div>
              <small>FIELD MAPPING</small>
              <h3>字段映射</h3>
            </div>
            <span>{sample?.mapping_confirmed ? '已确认' : '待确认'}</span>
          </div>
          <p>字段映射用于档案统计与下游任务；不会改写 Dataset 原始列。</p>
          <div className="pa-map-grid">
            {ROLES.map(([role, label]) => (
              <label key={role}>
                <span>{label}</span>
                <select
                  aria-label={`${label}映射`}
                  value={mapping[role] || ''}
                  onChange={(event) => setMapping({ ...mapping, [role]: event.target.value || null })}
                >
                  <option value="">不映射</option>
                  {headers.map((header) => (
                    <option value={header} key={header}>
                      {header}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <button className="primary" disabled={busy || !headers.length} onClick={confirmMapping}>
            <Check size={14} />
            确认映射并生成快照
          </button>
          {sample?.duplicate_asins != null && (
            <p className="pa-page-note">
              重复 ASIN：{fmt(sample.duplicate_asins)}；缺失值只在指标中标注，不补齐。
            </p>
          )}
        </section>
        <section className="home-card pa-preview">
          <div className="home-card-head">
            <div>
              <small>READ ONLY PREVIEW</small>
              <h3>只读预览</h3>
            </div>
            <span>
              {rows.length} / {fmt(sample?.total ?? sample?.dataset?.count)} 行
            </span>
          </div>
          <p className="pa-warning">此处只读显示导入样本；原始数据不会在档案页编辑或删除。</p>
          <div className="pa-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>行</th>
                  {headers.slice(0, 10).map((header) => (
                    <th key={header}>{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.row}</td>
                    {headers.slice(0, 10).map((header) => (
                      <td key={header} title={String(row.raw?.[header] ?? '')}>
                        {String(row.raw?.[header] ?? '—')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pa-page-note">
            显示当前筛选结果前 50 行。下游任务从商品打标页勾选并推送；默认使用详情链接中的子 ASIN。
          </p>
        </section>
      </div>
      {notice && <div className="pa-toast">{notice}</div>}
    </main>
  );
}
