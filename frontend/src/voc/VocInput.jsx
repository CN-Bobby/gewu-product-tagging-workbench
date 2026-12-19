import { defaultCredential } from '../voc/presentation';
import { LoaderCircle, Upload } from 'lucide-react';
import React from 'react';
export function VocInput({
  projectId,
  setProjectId,
  scopedProjects,
  projectName,
  setProjectName,
  category,
  setCategory,
  marketplace,
  setMarketplace,
  country,
  setCountry,
  language,
  setLanguage,
  busy,
  workspaceId,
  createProject,
  setError,
  setFile,
  setNeedsFile,
  file,
  needsFile,
  model,
  setModel,
  setCredentialId,
  settings,
  modelOptions,
  loading,
  onOpenSettings,
  credentialId,
  start,
}) {
  return (
    <section className="av-card av-setup">
      <div className="av-card-title">
        <div>
          <h2>上传评论分析</h2>
        </div>
      </div>
      <label className="av-field">
        VOC 分析项目
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">选择 VOC 项目</option>
          {scopedProjects.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · {item.marketplace} · {item.category}
            </option>
          ))}
        </select>
      </label>
      <details className="av-create-project">
        <summary>新建 VOC 项目</summary>
        <div className="av-fields">
          <label>
            项目名
            <input
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="例如：Tankini 评论分析"
            />
          </label>
          <label>
            品类
            <input
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="例如：Swimwear"
            />
          </label>
          <label>
            Amazon 站点
            <input
              value={marketplace}
              onChange={(e) => setMarketplace(e.target.value.toUpperCase())}
              maxLength={16}
            />
          </label>
          <label>
            国家/地区
            <input value={country} onChange={(e) => setCountry(e.target.value)} />
          </label>
          <label>
            评论语言
            <input value={language} onChange={(e) => setLanguage(e.target.value)} />
          </label>
          <button
            disabled={busy || !workspaceId || !projectName.trim() || !category.trim()}
            onClick={createProject}
          >
            创建项目
          </button>
        </div>
      </details>
      <label className="av-field">
        评论 Excel（唯一分析输入）
        <input
          type="file"
          accept=".xlsx,.xlsm"
          onChange={(e) => {
            const candidate = e.target.files?.[0] || null;
            setError('');
            if (candidate && !/\.(xlsx|xlsm)$/i.test(candidate.name)) {
              setFile(null);
              setError('仅支持 .xlsx 或 .xlsm 评论 Excel。');
            } else {
              setFile(candidate);
              setNeedsFile(!!candidate);
            }
          }}
        />
        <small>
          {file
            ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MiB`
            : needsFile
              ? '浏览器无法恢复本地文件，请重新选择评论 Excel。'
              : '支持工作台导出表及常见评论表头'}
        </small>
      </label>
      <div className="av-model-fields">
        <label>
          共享文本模型
          <select
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              setCredentialId(defaultCredential(settings, e.target.value));
            }}
          >
            <option value="">选择模型</option>
            {modelOptions.map((item) => (
              <option key={item.ref} value={item.ref}>
                {item.ref}
              </option>
            ))}
          </select>
          <small>自动使用该服务在总设置中设为当前的 Key。</small>
        </label>
      </div>
      {!workspaceId && <p>请先在顶部选择项目。</p>}
      {!loading && !modelOptions.length && (
        <button onClick={() => onOpenSettings?.('models')}>配置文本模型</button>
      )}
      <button
        className="av-primary"
        disabled={
          busy || !scopedProjects.some((item) => item.id === projectId) || !file || !model || !credentialId
        }
        onClick={start}
      >
        {busy ? <LoaderCircle className="av-spin" size={16} /> : <Upload size={16} />}上传并开始分析
      </button>
    </section>
  );
}
