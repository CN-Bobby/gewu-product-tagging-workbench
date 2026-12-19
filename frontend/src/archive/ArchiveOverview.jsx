import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import { fmt } from './ArchiveMetrics.jsx';
import { ArchivePageTabs } from '../productArchiveLinkedPages';
import { ArchiveAnalysisSection } from './ArchiveAnalysisSection.jsx';
import { ArchiveResults } from './ArchiveResults.jsx';
export function ArchiveOverview(props) {
  const { archiveId, onNavigate, sourceError, archive, setError, loadArchive } = props;
  const metrics = archive.metrics;
  return (
    <main className="pa-page pa-dossier">
      {sourceError && (
        <div role="alert">
          {sourceError}
          <button onClick={() => loadArchive().catch((err) => setError(err.message))}>重试</button>
        </div>
      )}
      <ArchivePageTabs archiveId={archiveId} active="overview" onNavigate={onNavigate} />
      <button className="pa-back" onClick={() => onNavigate('product-archive')}>
        <ArrowLeft size={14} />
        返回市场档案
      </button>
      <header className="pa-heading">
        <div>
          <div className="eyebrow">PRODUCT ARCHIVE · {archive.marketplace}</div>
          <h1>{String(archive.category || '').trim() || '选品档案'}</h1>
          <p>
            {archive.dataset?.name || '未命名数据集'} · {metrics?.sample_rows ?? archive.dataset?.count ?? 0}{' '}
            条样本
          </p>
        </div>
        <div>
          <span className={`pa-phase ${archive.mapping_confirmed ? 'pa-ready' : 'pa-pending'}`}>
            {archive.mapping_confirmed ? '映射已确认' : '待确认映射'}
          </span>
          <button
            className="pa-sample-link"
            onClick={() => onNavigate(`product-archive/${archiveId}/samples`)}
          >
            查看样本 <ArrowUpRight size={14} />
          </button>
        </div>
      </header>
      <div className="pa-summary-strip">
        {[
          ['站点', archive.marketplace],
          ['品类', archive.category || '—'],
          ['数据月份', archive.data_month || '—'],
          ['样本量', fmt(archive.dataset?.count)],
          ['映射状态', archive.mapping_confirmed ? '已确认' : '待确认'],
        ].map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <ArchiveAnalysisSection {...props} />
      <ArchiveResults {...props} />
    </main>
  );
}
import React from 'react';
