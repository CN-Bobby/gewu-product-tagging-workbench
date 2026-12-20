import React from 'react';
import { ChevronRight, FileSpreadsheet, Plus, RefreshCw, Upload } from 'lucide-react';
export function ArchiveList(props) {
  const {
    onNavigate,
    needsFile,
    setNeedsFile,
    archives,
    datasets,
    projects,
    workspaceId,
    setWorkspaceId,
    marketplace,
    setMarketplace,
    category,
    setCategory,
    dataMonth,
    setDataMonth,
    newProjectName,
    setNewProjectName,
    selectedFile,
    setSelectedFile,
    datasetId,
    setDatasetId,
    busy,
    error,
    setError,
    createArchive,
    importNew,
    loadLists,
  } = props;
  return (
    <main className="pa-page">
      <header className="pa-heading">
        <div>
          <div className="eyebrow">PRODUCT ARCHIVE</div>
          <h1>选品档案</h1>
          <p>市场判断、样本来源与下游验证，在同一份可追溯档案中连接。</p>
        </div>
      </header>
      {error && (
        <div role="alert" className="alert">
          {error}
        </div>
      )}
      <section className="home-card pa-archive-list">
        <div className="home-card-head">
          <div>
            <small>MARKET DOSSIERS</small>
            <h3>已有市场档案</h3>
          </div>
          <button onClick={() => loadLists().catch((err) => setError(err.message))}>
            <RefreshCw size={14} />
            刷新
          </button>
        </div>
        {archives.length ? (
          archives.map((item) => (
            <button
              className="pa-archive-row"
              key={item.id}
              onClick={() => onNavigate(`product-archive/${item.id}`)}
            >
              <span>{item.marketplace}</span>
              <b>
                {item.category || item.title}
                {item.dataset?.workspace_name && <small>项目：{item.dataset.workspace_name}</small>}
              </b>
              <small>
                {item.data_month || '未设置月份'} · {item.dataset?.count || 0} 条样本
              </small>
              <i>{item.mapping_confirmed ? '映射已确认' : '待确认映射'}</i>
              <ChevronRight size={16} />
            </button>
          ))
        ) : (
          <p className="pa-muted">暂无档案；关联已有数据集或导入 SellerSprite Excel 开始。</p>
        )}
      </section>
      <details className="archive-add">
        <summary>新建档案 · 关联数据集或导入 Excel</summary>
        <div className="pa-start-grid">
          <section className="home-card pa-start-card">
            <div className="home-card-head">
              <div>
                <small>LINK EXISTING DATASET</small>
                <h3>关联已有数据集</h3>
              </div>
              <FileSpreadsheet size={20} />
            </div>
            <p>只读取原始样本，不修改标签数据，也不启动模型任务。</p>
            <label>
              商品数据集
              <select value={datasetId} onChange={(event) => setDatasetId(event.target.value)}>
                <option value="">选择数据集</option>
                {datasets.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name} · {item.count} 行 · v{item.version}
                  </option>
                ))}
              </select>
            </label>
            <label>
              站点
              <select value={marketplace} onChange={(event) => setMarketplace(event.target.value)}>
                {['US', 'UK', 'DE', 'CA', 'FR', 'JP', 'IT', 'ES'].map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <div className="pa-form-row">
              <label>
                品类
                <input
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  placeholder="例如：女童泳装"
                />
              </label>
              <label>
                数据月份
                <input
                  type="month"
                  value={dataMonth}
                  onChange={(event) => setDataMonth(event.target.value)}
                />
              </label>
            </div>
            <button className="primary" disabled={busy || !datasetId} onClick={createArchive}>
              <Plus size={15} />
              创建档案
            </button>
          </section>
          <section className="home-card pa-start-card">
            <div className="home-card-head">
              <div>
                <small>IMPORT SAMPLE</small>
                <h3>导入 SellerSprite Excel</h3>
              </div>
              <Upload size={20} />
            </div>
            <p>导入商品样本并新建档案；不触发模型调用。</p>
            <label>
              保存到项目
              <select value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)}>
                <option value="">新建项目目录</option>
                {projects.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {!workspaceId && (
              <label>
                新项目名称
                <input
                  value={newProjectName}
                  onChange={(event) => setNewProjectName(event.target.value)}
                  placeholder="例如：泳衣选品"
                />
              </label>
            )}
            <label>
              选择文件
              <input
                type="file"
                accept=".xlsx"
                onChange={(event) => {
                  setSelectedFile(event.target.files?.[0] || null);
                  setNeedsFile(!!event.target.files?.length);
                }}
              />
              {needsFile && !selectedFile && <small>浏览器无法恢复本地文件，请重新选择 Excel。</small>}
            </label>
            <label>
              站点
              <select value={marketplace} onChange={(event) => setMarketplace(event.target.value)}>
                {['US', 'UK', 'DE', 'CA', 'FR', 'JP', 'IT', 'ES'].map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <div className="pa-form-row">
              <label>
                品类
                <input
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  placeholder="例如：女童泳装"
                />
              </label>
              <label>
                数据月份
                <input
                  type="month"
                  value={dataMonth}
                  onChange={(event) => setDataMonth(event.target.value)}
                />
              </label>
            </div>
            <button className="primary" disabled={busy || !selectedFile} onClick={importNew}>
              <Upload size={15} />
              导入并确认映射
            </button>
          </section>
        </div>
      </details>
    </main>
  );
}
