import React, { useEffect, useState } from 'react';

function Dialog({ title, onClose, children }) {
  return (
    <div className="modal-backdrop">
      <section className="modal">
        <div className="panel-heading">
          <strong>{title}</strong>
          <button onClick={onClose}>关闭</button>
        </div>
        <div className="modal-body">{children}</div>
      </section>
    </div>
  );
}

export function UploadDialog({ file, api, onClose, onImported }) {
  const [projectName, setProjectName] = useState(file.name.replace(/\.xlsx$/i, ''));
  const [preview, setPreview] = useState(null),
    [projects, setProjects] = useState([]),
    [project, setProject] = useState(''),
    [mapping, setMapping] = useState({}),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const loadPreview = async (selectedSheet) => {
    setPreview(null);
    setError('');
    try {
      const form = new FormData();
      form.append('file', file);
      if (selectedSheet) form.append('sheet', selectedSheet);
      const r = await fetch('/api/import/inspect', { method: 'POST', body: form }),
        p = await r.json();
      if (!r.ok) throw Error(p.detail);
      setPreview(p);
      setMapping(p.mapping || {});
      if (p.sheet) setSheet(p.sheet);
    } catch (e) {
      setError(e.message);
    }
  };
  const [sheet, setSheet] = useState('');
  useEffect(() => {
    let cancel = false;
    const form = new FormData();
    form.append('file', file);
    Promise.all([
      fetch('/api/import/inspect', { method: 'POST', body: form }).then(async (r) => {
        let d = await r.json();
        if (!r.ok) throw Error(d.detail);
        return d;
      }),
      api('/api/projects'),
    ])
      .then(([p, ws]) => {
        if (!cancel) {
          setPreview(p);
          setMapping(p.mapping || {});
          setProjects(ws);
          setSheet(p.sheet || '');
        }
      })
      .catch((e) => !cancel && setError(e.message));
    return () => {
      cancel = true;
    };
  }, [file]);
  useEffect(() => {
    let active = true;
    const refreshProjects = () =>
      api('/api/projects', undefined, 'GET')
        .then((value) => {
          if (active) setProjects(Array.isArray(value) ? value : []);
        })
        .catch(() => {});
    window.addEventListener('gewu-projects-changed', refreshProjects);
    return () => {
      active = false;
      window.removeEventListener('gewu-projects-changed', refreshProjects);
    };
  }, [api]);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      if (!sheet) throw Error('请选择一个商品工作表');
      let projectId = project;
      if (!projectId) {
        const created = await api('/api/projects', { name: projectName });
        projectId = created.id;
        setProjects((xs) => [...xs, created]);
        setProject(projectId);
      }
      const form = new FormData();
      form.append('file', file);
      form.append('sheet', sheet);
      form.append('workspace_id', projectId);
      form.append('mapping', JSON.stringify(mapping));
      const r = await fetch('/api/import', { method: 'POST', body: form }),
        d = await r.json();
      if (!r.ok) throw Error(d.detail);
      await onImported(d);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="核对表头与项目" onClose={onClose}>
      {error && <p role="alert">{error}</p>}
      {!preview ? (
        <p>正在检查工作表与图片…</p>
      ) : (
        <>
          <p>
            {file.name} · {preview.count}行 · {preview.headers.length}个原始字段 · {preview.embedded_images}
            张表内图片
          </p>
          {(preview.sheet_required || preview.sheets?.length > 1) && (
            <label>
              导入工作表
              <select
                aria-label="导入工作表"
                value={sheet}
                onChange={(e) => {
                  const value = e.target.value;
                  setSheet(value);
                  if (value) loadPreview(value);
                }}
              >
                <option value="">请选择商品工作表</option>
                {(preview.candidate_sheets?.length ? preview.candidate_sheets : preview.sheets || []).map(
                  (name) => (
                    <option key={name}>{name}</option>
                  )
                )}
              </select>
            </label>
          )}
          <p>已选工作表：{preview.sheet || sheet || '尚未选择'}</p>
          {!preview.sheet_required && (
            <>
              <label>
                所属项目
                <select
                  aria-label="上传所属项目"
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                >
                  <option value="">新建项目</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {!project && (
                <label>
                  新项目名称
                  <input
                    aria-label="新项目名称"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    maxLength={100}
                  />
                </label>
              )}
              <p>每次上传生成独立工作表、对话和结果。同项目可在导入后选择标签标准，不自动继承旧结果。</p>
              {[
                ['asin', 'ASIN'],
                ['sku', 'SKU'],
                ['title', '商品标题'],
                ['parameters', '详细参数'],
              ].map(([key, label]) => (
                <label key={key}>
                  {label}对应原始列
                  <select
                    aria-label={'映射' + label}
                    value={mapping[key] || ''}
                    onChange={(e) => setMapping({ ...mapping, [key]: e.target.value || null })}
                  >
                    <option value="">未指定</option>
                    {preview.headers.map((h) => (
                      <option key={h}>{h}</option>
                    ))}
                  </select>
                </label>
              ))}
              <p>原始列会保留；导入后工作台会用默认文本模型整理 SKU 与详细参数属性，并尝试下载图片 URL。</p>
              <details>
                <summary>查看前3行原文</summary>
                <pre>{JSON.stringify(preview.sample, null, 2)}</pre>
              </details>
            </>
          )}
          {preview.warnings?.map((w, i) => (
            <p key={i}>{typeof w === 'string' ? w : JSON.stringify(w)}</p>
          ))}
          <button
            className="primary"
            disabled={busy || preview.sheet_required || !sheet || (!project && !projectName.trim())}
            onClick={submit}
          >
            {busy ? '正在导入…' : '导入独立工作表'}
          </button>
        </>
      )}
    </Dialog>
  );
}

export function TemplateDialog({ did, data, api, onClose, onProposal }) {
  const [templates, setTemplates] = useState([]),
    [revision, setRevision] = useState(''),
    [execute, setExecute] = useState(true),
    [name, setName] = useState(''),
    [selected, setSelected] = useState(
      data.columns.filter((c) => !c.definition.archived && !c.definition.expanded).map((c) => c.id)
    ),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const load = () => api('/api/projects/' + data.dataset.workspace_id + '/templates').then(setTemplates);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [did]);
  const act = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="项目标签标准" onClose={onClose}>
      {error && <p role="alert">{error}</p>}
      {notice && <p>{notice}</p>}
      <h4>选择已保存的标准</h4>
      <select aria-label="标签模板修订" value={revision} onChange={(e) => setRevision(e.target.value)}>
        <option value="">请选择同项目标准</option>
        {templates.flatMap((t) =>
          t.revisions.map((r) => (
            <option key={r.id} value={r.id}>
              {t.name} · 修订{r.revision} · {r.data.columns.length}列
            </option>
          ))
        )}
      </select>
      <label className="checkline">
        <input type="checkbox" checked={execute} onChange={(e) => setExecute(e.target.checked)} />
        复制标准并安排全部商品打标，一次确认
      </label>
      <p>
        执行时只复用完全相同的必要输入、规则、Skill和模型配置。人工最终值标记来源；输入变化重新分析，来源结论冲突等待处理。
      </p>
      <button
        className="primary"
        disabled={!revision || busy}
        onClick={() =>
          act(async () => {
            const p = await api(`/api/drafts/${did}/templates/copy`, { revision_id: revision, execute });
            onProposal(p);
            onClose();
          })
        }
      >
        生成复制提案
      </button>
      <h4>把当前列保存为标准</h4>
      <label>
        标准名称
        <input aria-label="模板名称" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      {data.columns
        .filter((c) => !c.definition.archived && !c.definition.expanded)
        .map((c) => (
          <label className="checkline" key={c.id}>
            <input
              type="checkbox"
              checked={selected.includes(c.id)}
              onChange={() =>
                setSelected((xs) => (xs.includes(c.id) ? xs.filter((x) => x !== c.id) : [...xs, c.id]))
              }
            />
            {c.definition.name}
          </label>
        ))}
      <p>会连同必要的上游定义保存，不包含商品结果。每次保存形成不可变的标准修订。</p>
      <button
        disabled={busy || !name || !selected.length}
        onClick={() =>
          act(async () => {
            const existing = templates.find((t) => t.name === name);
            const r = await api(`/api/drafts/${did}/templates`, {
              name,
              columns: selected,
              template_id: existing?.id,
            });
            await load();
            setNotice('已保存修订' + r.revision);
          })
        }
      >
        保存标准修订
      </button>
    </Dialog>
  );
}
