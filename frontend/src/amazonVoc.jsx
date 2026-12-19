import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  BookOpenCheck,
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  Save,
  Upload,
} from 'lucide-react';
import './amazonVoc.css';
import {
  amazonVocEndpoints as ENDPOINTS,
  buildAmazonVocRunForm,
  hasAmazonVocArtifacts,
  isAmazonVocActive,
} from './amazonVocState';
import { primaryCredentialForModel } from './modelCredential';
import { useTaskDraft } from './workbenchDraft';
import {
  reviewsVocPath,
  scopedAmazonItems,
  linkedAmazonWorkspace,
  amazonHistoryItems,
  attachAmazonRunWorkspace,
} from './amazonReviewsVocState';

const STATUS = {
  uploaded: '已上传待运行',
  cleaned: '评论已清洗',
  extracting: '提取评论事件',
  reviewing: '复核事件证据',
  normalizing: '规范洞察标签',
  segmenting: '整理需求分群',
  journey: '构建用户旅程',
  compiling: '生成 HTML / Excel',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};
const MODULES = ['评论事件', '需求标签', '评论对比', '需求分群', '用户旅程', '探索性信号'];
const providersOf = (settings) => settings?.providers || [];
const modelsOf = (settings) =>
  providersOf(settings).flatMap((provider) =>
    (provider.model_refs || []).map((ref) => ({ ref, provider: provider.name }))
  );
const defaultCredential = (settings, model) => primaryCredentialForModel(settings, model);
const dateText = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
};

export function AmazonVOC({
  api,
  route,
  onNavigate,
  onOpenSettings,
  onWorkspaceChange,
  onSubmitted,
  initialNotice = '',
  onNoticeConsumed,
  workspaceId = '',
  forceRefresh = false,
}) {
  const [settings, setSettings] = useState(null),
    [projects, setProjects] = useState([]);
  const [needsFile, setNeedsFile] = useTaskDraft(workspaceId, 'voc.needsFile', false);
  const [projectId, setProjectId] = useTaskDraft(workspaceId, 'voc.projectId', '');
  const [projectName, setProjectName] = useTaskDraft(workspaceId, 'voc.projectName', ''),
    [marketplace, setMarketplace] = useTaskDraft(workspaceId, 'voc.marketplace', 'US'),
    [country, setCountry] = useTaskDraft(workspaceId, 'voc.country', 'US'),
    [language, setLanguage] = useTaskDraft(workspaceId, 'voc.language', 'en'),
    [category, setCategory] = useTaskDraft(workspaceId, 'voc.category', '');
  const [model, setModel] = useTaskDraft(workspaceId, 'voc.model', ''),
    [credentialId, setCredentialId] = useState(''),
    [file, setFile] = useState(null),
    [runs, setRuns] = useState([]);
  const [events, setEvents] = useState([]),
    [eventIndex, setEventIndex] = useState(0),
    [eventJson, setEventJson] = useState(''),
    [note, setNote] = useState(''),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const requestRef = useRef(0),
    eventRequestRef = useRef(0);
  const runId = route?.view === 'run' ? route.runId : '';
  const modelOptions = useMemo(() => modelsOf(settings), [settings]);
  const scopedProjects = useMemo(() => scopedAmazonItems(projects, workspaceId), [projects, workspaceId]);
  useEffect(() => {
    if (scopedProjects.length === 1 && !projectId) setProjectId(scopedProjects[0].id);
  }, [scopedProjects, projectId]);
  const selected = runs.find((item) => item.id === runId) || null;
  const canEdit = selected?.status === 'completed' && events.length > 0;
  const reportReady = hasAmazonVocArtifacts(selected);

  const refreshProjects = useCallback(async () => {
    const value = await api(ENDPOINTS.projects(), undefined, 'GET');
    const list = Array.isArray(value) ? value : [];
    setProjects(list);
    return list;
  }, [api]);
  const refreshRuns = useCallback(async () => {
    const generation = ++requestRef.current;
    const [value, projectList] = await Promise.all([
      api(ENDPOINTS.runs(), undefined, 'GET'),
      api(ENDPOINTS.projects(), undefined, 'GET'),
    ]);
    const list = amazonHistoryItems(attachAmazonRunWorkspace(value, projectList), workspaceId);
    if (generation === requestRef.current) setRuns(list);
    return list;
  }, [api, workspaceId]);
  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const [config, projectList] = await Promise.all([
          api(ENDPOINTS.settings(), undefined, 'GET'),
          api(ENDPOINTS.projects(), undefined, 'GET'),
        ]);
        if (!alive) return;
        const list = Array.isArray(projectList) ? projectList : [];
        setSettings(config);
        setProjects(list);
        const initial = modelsOf(config).some((item) => item.ref === model)
          ? model
          : config?.default_model || modelsOf(config)[0]?.ref || '';
        setModel(initial);
        setCredentialId(
          defaultCredential(config, initial) ||
            (initial === config?.default_model ? config?.default_credential_id : '') ||
            ''
        );
      } catch (e) {
        if (alive) setError(e.message);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [api]);
  useEffect(() => {
    let alive = true;
    refreshRuns().catch((e) => {
      if (alive) setError(e.message);
    });
    return () => {
      alive = false;
      requestRef.current++;
    };
  }, [refreshRuns]);
  useEffect(() => {
    setEvents([]);
    setEventJson('');
    setNote('');
    eventRequestRef.current++;
  }, [runId]);
  useEffect(() => {
    if (!initialNotice) return;
    setNotice(initialNotice);
    onNoticeConsumed?.('');
  }, [initialNotice, onNoticeConsumed]);
  useEffect(() => {
    if (!runId) return;
    let alive = true,
      sequence = 0;
    const poll = async () => {
      const request = ++sequence;
      try {
        const fresh = await api(ENDPOINTS.run(runId), undefined, 'GET');
        if (!alive || sequence !== request || fresh.id !== runId) return;
        const owner = linkedAmazonWorkspace(fresh);
        onWorkspaceChange?.(owner);
        if (owner && owner !== workspaceId) return;
        setRuns((current) => [fresh, ...current.filter((item) => item.id !== fresh.id)]);
      } catch (e) {
        if (alive && sequence === request) setError(e.message);
      }
    };
    poll();
    const timer = setInterval(poll, 2200);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api, runId, workspaceId, onWorkspaceChange]);

  const createProject = async () => {
    if (!workspaceId || !projectName.trim() || !category.trim()) return;
    setBusy(true);
    setError('');
    try {
      const created = await api(ENDPOINTS.projects(), {
        name: projectName.trim(),
        marketplace,
        country,
        language,
        category: category.trim(),
        workspace_id: workspaceId || null,
      });
      await refreshProjects();
      setProjectId(created.id);
      setProjectName('');
      setNotice('项目已创建，可上传评论 Excel 开始分析。');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const start = async () => {
    if (!scopedProjects.some((item) => item.id === projectId) || !file || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const body = buildAmazonVocRunForm({ file, model, credentialId, forceRefresh });
      const response = await fetch(ENDPOINTS.projectRuns(projectId), { method: 'POST', body });
      const value = await response.json().catch(() => null);
      if (!response.ok)
        throw new Error(value?.detail?.message || value?.detail || `任务提交失败（HTTP ${response.status}）`);
      setRuns((current) => [value, ...current.filter((item) => item.id !== value.id)]);
      setFile(null);
      setNeedsFile(false);
      onSubmitted?.();
      onNavigate?.(
        reviewsVocPath('voc_only', 'run', value.id),
        '评论分析任务已提交；工作台会自动运行并刷新结果。'
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const act = async (action) => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const value = await api(ENDPOINTS[action](selected.id), {}, 'POST');
      setRuns((current) => current.map((item) => (item.id === value.id ? value : item)));
      setNotice(action === 'cancel' ? '已请求取消任务。' : '已重新排队。');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const loadEvents = async () => {
    if (!selected) return;
    const generation = ++eventRequestRef.current;
    setBusy(true);
    setError('');
    try {
      const doc = await api(ENDPOINTS.events(selected.id), undefined, 'GET');
      if (generation !== eventRequestRef.current) return;
      const rows = doc.events || [];
      setEvents(rows);
      setEventIndex(0);
      setEventJson(rows.length ? JSON.stringify(rows[0], null, 2) : '');
    } catch (e) {
      if (generation === eventRequestRef.current) setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const changeEventIndex = (index) => {
    setEventIndex(index);
    setEventJson(JSON.stringify(events[index] || {}, null, 2));
  };
  const saveEvent = async () => {
    if (!selected || !events[eventIndex]) return;
    setBusy(true);
    setError('');
    try {
      const generation = eventRequestRef.current;
      const changed = JSON.parse(eventJson);
      const result = await api(
        ENDPOINTS.correctEvent(selected.id, events[eventIndex].event_id),
        { event: changed, note: note || '工作台人工修订' },
        'PATCH'
      );
      if (generation !== eventRequestRef.current) return;
      setEvents([]);
      setNotice(`修订已保存为 revision ${result.revision}，工作台将自动重跑并更新报告。`);
      await refreshRuns();
    } catch (e) {
      setError(e instanceof SyntaxError ? '事件 JSON 格式无效，请检查后重试。' : e.message);
    } finally {
      setBusy(false);
    }
  };
  const canRetry = selected && ['failed', 'cancelled'].includes(selected.status);
  const stage = selected ? STATUS[selected.status] || selected.status : '选择或创建一个项目';

  return (
    <main className="amazon-voc-page">
      {error && (
        <div className="av-banner error" role="alert">
          <CircleAlert size={16} />
          <span>{error}</span>
          <button onClick={() => setError('')} aria-label="关闭错误">
            ×
          </button>
        </div>
      )}
      {notice && (
        <div className="av-banner notice">
          <CheckCircle2 size={16} />
          {notice}
        </div>
      )}
      <div className="av-layout">
        {route?.view === 'new' && (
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
                busy ||
                !scopedProjects.some((item) => item.id === projectId) ||
                !file ||
                !model ||
                !credentialId
              }
              onClick={start}
            >
              {busy ? <LoaderCircle className="av-spin" size={16} /> : <Upload size={16} />}上传并开始分析
            </button>
          </section>
        )}
        {route?.view === 'history' && (
          <section className="av-card av-history">
            <h2>VOC 任务记录</h2>
            {runs.length ? (
              runs.map((item) => (
                <button
                  key={item.id}
                  onClick={() => onNavigate?.(reviewsVocPath('voc_only', 'run', item.id))}
                >
                  <span>
                    {!linkedAmazonWorkspace(item) && '未关联项目 · '}
                    {STATUS[item.status] || item.status}
                  </span>
                  <small>
                    {item.project_name} · {item.id}
                  </small>
                  <time>{dateText(item.created_at)}</time>
                </button>
              ))
            ) : (
              <p>{loading ? '正在读取任务' : '当前项目暂无 VOC 任务。'}</p>
            )}
          </section>
        )}
        {route?.view === 'run' && (
          <section className="av-card av-progress">
            <div className="av-card-title">
              <div>
                <h2>运行与交付</h2>
              </div>
              <button
                className="av-icon-button"
                aria-label="刷新任务"
                onClick={() => refreshRuns().catch((e) => setError(e.message))}
              >
                <RefreshCw size={15} />
              </button>
            </div>
            {selected ? (
              <>
                <div className="av-run-summary">
                  <div className="av-run-line">
                    <span className={'av-status ' + selected.status}>{stage}</span>
                    <b>
                      {selected.project_name || '评论分析'} · 第 {selected.current_revision || 1} 版
                    </b>
                    {selected.created_at && <small>{dateText(selected.created_at)}</small>}
                  </div>
                  <div className="av-run-meta">
                    {(selected.marketplace || selected.category) && (
                      <span>{[selected.marketplace, selected.category].filter(Boolean).join(' · ')}</span>
                    )}
                    {selected.sources?.reviews && <span>{selected.sources.reviews}</span>}
                    {selected.model_ref && <span>{selected.model_ref}</span>}
                  </div>
                  {selected.error && (
                    <div className="av-run-error">
                      <CircleAlert size={15} />
                      {selected.error}
                    </div>
                  )}
                  {selected.usage_ledger && (
                    <details className="av-usage-ledger">
                      <summary>
                        费用与请求记录 · 实际费用{' '}
                        {selected.usage_ledger.cost_status === 'unknown' ? '未知' : '已计费'}
                      </summary>
                      <pre>{JSON.stringify(selected.usage_ledger, null, 2)}</pre>
                    </details>
                  )}
                </div>
                {reportReady && (
                  <div className="av-delivery">
                    <b>分析结果已生成</b>
                    <small>包含六个评论洞察模块；Excel 证据库含 12 个工作表。</small>
                    <div className="av-downloads">
                      <a href={ENDPOINTS.artifact(selected.id, 'html')} target="_blank" rel="noreferrer">
                        <ArrowDownToLine size={15} />
                        打开 HTML 报告
                      </a>
                      <a href={ENDPOINTS.artifact(selected.id, 'excel')}>
                        <ArrowDownToLine size={15} />
                        下载 Excel 证据库
                      </a>
                      <a href={ENDPOINTS.artifact(selected.id, 'quality')} target="_blank" rel="noreferrer">
                        质量报告
                      </a>
                    </div>
                    <div className="av-modules">
                      {MODULES.map((item, index) => (
                        <span key={item}>
                          <i>{index + 1}</i>
                          {item}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                <div className="av-run-actions">
                  {isAmazonVocActive(selected.status) && (
                    <button onClick={() => act('cancel')} disabled={busy}>
                      <Pause size={14} />
                      取消
                    </button>
                  )}
                  {canRetry && (
                    <button onClick={() => act('retry')} disabled={busy}>
                      <RefreshCw size={14} />
                      重试
                    </button>
                  )}
                  {selected.status === 'completed' && (
                    <button onClick={loadEvents} disabled={busy}>
                      <BookOpenCheck size={14} />
                      检查/修订评论事件
                    </button>
                  )}
                </div>
                {canEdit && (
                  <div className="av-event-editor">
                    <div className="av-editor-heading">
                      <b>人工检查与修订</b>
                      <small>保存修订会生成新 revision 并自动重跑。</small>
                    </div>
                    <label>
                      评论事件
                      <select value={eventIndex} onChange={(e) => changeEventIndex(Number(e.target.value))}>
                        {events.map((event, index) => (
                          <option key={event.event_id || index} value={index}>
                            {event.event_id || `事件 ${index + 1}`} · {event.evidence_quote || ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    <textarea
                      value={eventJson}
                      onChange={(e) => setEventJson(e.target.value)}
                      placeholder="先点击“检查/修订评论事件”加载事件。"
                    />
                    <input
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="修订说明（可选）"
                    />
                    <button onClick={saveEvent} disabled={busy || !events.length}>
                      <Save size={14} />
                      保存修订并重跑
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="av-empty">
                <Play size={20} />
                <b>选择或创建项目并上传评论表</b>
                <span>任务提交后会自动分析，完成时可查看 HTML 和 Excel 结果。</span>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
