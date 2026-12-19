import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  ArrowUpRight,
  Archive,
  Check,
  ChevronDown,
  Copy,
  RotateCcw,
  Search,
  Settings2,
  Trash2,
  CircleAlert,
  Map,
  Pause,
  Play,
  RefreshCw,
} from 'lucide-react';
import './xunlongjueRecovery.css';
import './xunlongjueLayout.css';
import { useTaskDraft } from './workbenchDraft';
import { downloadTaskFile } from './xunlongjueDownload';
import {
  activeStatuses,
  mergeRunByRevision,
  mergeRunsByRevision,
  normalizeRunStatus,
  runPresentation,
  xjRouteSelection,
  xjListQuery,
  xjSaveIsCurrent,
} from './xunlongjueState';

const RUNS = '/api/xunlongjue/runs',
  PRESETS = '/api/xunlongjue/presets';
const statusNames = {
  queued: '排队中',
  pending: '等待中',
  running: '运行中',
  paused: '已暂停',
  pausing: '正在暂停',
  resuming: '正在继续',
  completed: '已完成',
  done: '已完成',
  succeeded: '已完成',
  all_done: '全部完成',
  partial_done: '阶段完成，可继续',
  not_started: '尚未开始',
  waiting_retry: '等待重试',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
};
const runIdOf = (run) => String(run?.id ?? run?.run_id ?? '');
const runStatus = normalizeRunStatus;
const detailOf = (run) => String(run?.stage || run?.current_stage || run?.message || '');
const formatDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
};
const policyDefaults = {
  min_avg_sales: 10000,
  max_level: 12,
  sales_decline_tolerance: 0.05,
  price_decline_tolerance: 0.1,
  min_r_squared: 0.15,
  batch_size: 20,
  max_attempts: 3,
  max_data_lag_months: 2,
};
const policyFields = [
  ['min_avg_sales', '近6月均销门槛', 1, 1],
  ['max_level', '最大层级', 1, 1],
  ['sales_decline_tolerance', '销量下降容忍', 0, 0.01],
  ['price_decline_tolerance', '价格下降容忍', 0, 0.01],
  ['min_r_squared', '最低 R²', 0, 0.01],
  ['batch_size', '批量', 1, 1],
  ['max_attempts', '最大尝试次数', 1, 1],
  ['max_data_lag_months', '最大数据滞后月', 0, 1],
];
function errorText(error) {
  return error?.message || '请求失败，请稍后重试。';
}
function retryErrorText(value) {
  return typeof value === 'string' ? value : value?.message || value?.detail || '';
}
function queryString(values) {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== '' && value != null) params.set(key, String(value));
  });
  return params.toString();
}
function rowsOf(value, key) {
  return Array.isArray(value) ? value : Array.isArray(value?.[key]) ? value[key] : [];
}
export function Xunlongjue({
  api,
  workspaceId = '',
  route = { view: 'new' },
  onNavigate,
  onOpenSettings,
  onWorkspaceChange,
}) {
  const view = route.view || 'new',
    routeId = xjRouteSelection(route);
  const [form, setForm] = useTaskDraft(workspaceId, 'xj.form', {
    site: 'US',
    nodeId: '',
    category: '',
    operator: '',
    maxNodes: '',
    policy: policyDefaults,
  });
  const { site, nodeId, category, operator, maxNodes, policy } = form;
  const setField = (key, value) =>
    setForm((current) => ({ ...current, [key]: typeof value === 'function' ? value(current[key]) : value }));
  const setSite = (value) => setField('site', value),
    setNodeId = (value) => setField('nodeId', value),
    setCategory = (value) => setField('category', value),
    setOperator = (value) => setField('operator', value),
    setMaxNodes = (value) => setField('maxNodes', value),
    setPolicy = (value) => setField('policy', value);
  const [settings, setSettings] = useState({ endpoint: '', key_configured: false });
  const [settingsLoading, setSettingsLoading] = useState(true),
    [settingsError, setSettingsError] = useState('');
  const [starting, setStarting] = useState(false),
    [startError, setStartError] = useState('');
  const [runs, setRuns] = useState([]),
    [runsLoading, setRunsLoading] = useState(true),
    [runsError, setRunsError] = useState(''),
    [recoveryWarnings, setRecoveryWarnings] = useState(0);
  const [search, setSearch] = useTaskDraft(workspaceId, 'xj.search', ''),
    [statusFilter, setStatusFilter] = useTaskDraft(workspaceId, 'xj.statusFilter', ''),
    [sort, setSort] = useTaskDraft(workspaceId, 'xj.sort', 'created_at'),
    [direction, setDirection] = useTaskDraft(workspaceId, 'xj.direction', 'desc'),
    [scope, setScope] = useTaskDraft(workspaceId, 'xj.scope', 'active');
  const [selectedIds, setSelectedIds] = useState([]),
    [detail, setDetail] = useState(null),
    [detailLoading, setDetailLoading] = useState(false),
    [detailError, setDetailError] = useState('');
  const [nameDraft, setNameDraft] = useState(''),
    [noteDraft, setNoteDraft] = useState(''),
    [metadataSaving, setMetadataSaving] = useState(false),
    [metadataSaved, setMetadataSaved] = useState(false);
  const [actionBusy, setActionBusy] = useState(''),
    [bulkError, setBulkError] = useState('');
  const [presets, setPresets] = useState([]),
    [presetId, setPresetId] = useState(''),
    [presetName, setPresetName] = useState(''),
    [presetError, setPresetError] = useState(''),
    [presetBusy, setPresetBusy] = useState(false);
  const [detailRefresh, setDetailRefresh] = useState(0),
    [downloading, setDownloading] = useState(false);
  const listRequest = useRef(0),
    detailRequest = useRef(0),
    selectedRef = useRef('');
  selectedRef.current = routeId;
  const runQuery = useMemo(
    () => xjListQuery({ workspaceId, search, status: statusFilter, sort, direction, scope }),
    [workspaceId, search, statusFilter, sort, direction, scope]
  );
  const refreshRuns = async ({ initial = false } = {}) => {
    const request = ++listRequest.current;
    if (initial) setRunsLoading(true);
    try {
      const result = await api(`${RUNS}${runQuery ? `?${runQuery}` : ''}`, undefined, 'GET');
      if (request !== listRequest.current) return;
      const rows = rowsOf(result, 'runs');
      setRuns((current) => mergeRunsByRevision(current, rows));
      setRunsError('');
      setRecoveryWarnings(Math.max(0, Number(result?.recovery_warnings?.count) || 0));
      setSelectedIds((current) => current.filter((id) => rows.some((run) => runIdOf(run) === id)));
    } catch (error) {
      if (request === listRequest.current) setRunsError(errorText(error));
    } finally {
      if (request === listRequest.current) setRunsLoading(false);
    }
  };
  const refreshPresets = async () => {
    try {
      const value = await api(PRESETS, undefined, 'GET');
      setPresets(rowsOf(value, 'presets'));
    } catch (error) {
      setPresetError(errorText(error));
    }
  };
  useEffect(() => {
    let live = true;
    api('/api/xunlongjue/settings', undefined, 'GET')
      .then((value) => {
        if (!live) return;
        setSettings({
          endpoint: String(value?.endpoint || ''),
          key_configured: Boolean(value?.key_configured),
        });
      })
      .catch((error) => {
        if (live) setSettingsError(errorText(error));
      })
      .finally(() => {
        if (live) setSettingsLoading(false);
      });
    void refreshPresets();
    return () => {
      live = false;
      listRequest.current++;
    };
  }, []);
  useEffect(() => {
    if (view !== 'history') return undefined;
    setRuns([]);
    setSelectedIds([]);
    setRunsLoading(true);
    const timer = window.setTimeout(() => void refreshRuns({ initial: true }), 250);
    return () => {
      window.clearTimeout(timer);
      listRequest.current++;
    };
  }, [runQuery, view]);
  useEffect(() => {
    setMetadataSaved(false);
    setMetadataSaving(false);
    setActionBusy('');
  }, [routeId]);
  useEffect(() => {
    if (view !== 'history' || !runs.some((run) => activeStatuses.has(runStatus(run)))) return undefined;
    const timer = window.setInterval(() => void refreshRuns(), 5000);
    return () => window.clearInterval(timer);
  }, [runs, runQuery, view]);
  useEffect(() => {
    if (!routeId) {
      setDetail(null);
      setDetailError('');
      setDetailLoading(false);
      return undefined;
    }
    let live = true;
    const request = ++detailRequest.current;
    setDetailLoading(true);
    setDetailError('');
    setDetail(null);
    const load = async () => {
      try {
        const value = await api(`${RUNS}/${encodeURIComponent(routeId)}`, undefined, 'GET');
        if (live && request === detailRequest.current) {
          setDetail((current) => mergeRunByRevision(current, value));
          setNameDraft(String(value?.metadata?.name ?? value?.name ?? ''));
          setNoteDraft(String(value?.metadata?.note ?? ''));
        }
      } catch (error) {
        if (live && request === detailRequest.current) setDetailError(errorText(error));
      } finally {
        if (live && request === detailRequest.current) setDetailLoading(false);
      }
    };
    void load();
    return () => {
      live = false;
      detailRequest.current++;
    };
  }, [routeId, detailRefresh]);
  useEffect(() => {
    if (!routeId || !activeStatuses.has(runStatus(detail || runs.find((run) => runIdOf(run) === routeId))))
      return undefined;
    let live = true,
      timer;
    const poll = async () => {
      try {
        const value = await api(`${RUNS}/${encodeURIComponent(routeId)}`, undefined, 'GET');
        if (!live) return;
        setDetail((current) => mergeRunByRevision(current, value));
        setDetailError('');
      } catch (error) {
        if (live) setDetailError(errorText(error));
      } finally {
        if (live) timer = window.setTimeout(poll, 3500);
      }
    };
    timer = window.setTimeout(poll, 3500);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [routeId, runStatus(detail || runs.find((run) => runIdOf(run) === routeId))]);
  const startRun = async (event) => {
    event.preventDefault();
    setStartError('');
    if (!workspaceId) {
      setStartError('请先选择项目。');
      return;
    }
    if (!site.trim() || !nodeId.trim() || !category.trim()) {
      setStartError('请填写站点、类目 Node ID 和类目名称。');
      return;
    }
    setStarting(true);
    try {
      const body = {
        workspace_id: workspaceId,
        site: site.trim(),
        node_id: nodeId.trim(),
        category: category.trim(),
        operator: operator.trim(),
        policy: { ...policy },
        max_nodes: maxNodes.trim() ? Number(maxNodes) : undefined,
      };
      const run = await api(RUNS, body);
      const id = runIdOf(run);
      setNodeId('');
      if (id) onNavigate?.('xunlongjue/run/' + encodeURIComponent(id));
    } catch (error) {
      setStartError(errorText(error));
    } finally {
      setStarting(false);
    }
  };
  const savePreset = async () => {
    const name = presetName.trim();
    if (!name) {
      setPresetError('请填写预设名称。');
      return;
    }
    setPresetBusy(true);
    setPresetError('');
    try {
      const body = { name, policy: { ...policy } };
      const saved = presetId
        ? await api(`${PRESETS}/${encodeURIComponent(presetId)}`, body, 'PUT')
        : await api(PRESETS, body);
      await refreshPresets();
      const item = saved?.preset || saved;
      setPresetId(String(item?.preset_id || item?.id || ''));
      setPresetName(String(item?.name || name));
    } catch (error) {
      setPresetError(errorText(error));
    } finally {
      setPresetBusy(false);
    }
  };
  const loadPreset = () => {
    const item = presets.find((p) => String(p.preset_id ?? p.id) === presetId);
    if (!item) return;
    setPolicy({ ...policyDefaults, ...item.policy });
    setPresetName(String(item.name || ''));
    setPresetError('');
  };
  const deletePreset = async () => {
    if (!presetId) return;
    setPresetBusy(true);
    setPresetError('');
    try {
      await api(`${PRESETS}/${encodeURIComponent(presetId)}`, undefined, 'DELETE');
      setPresetId('');
      setPresetName('');
      await refreshPresets();
    } catch (error) {
      setPresetError(errorText(error));
    } finally {
      setPresetBusy(false);
    }
  };
  const runAction = async (action) => {
    if (!routeId) return;
    const actionId = routeId;
    const run = selectedRun;
    if (['archive', 'trash', 'restore'].includes(action) && activeStatuses.has(runStatus(run))) {
      setDetailError('请先暂停正在运行的任务，再更改归档或回收站状态。');
      return;
    }
    setActionBusy(action);
    setDetailError('');
    try {
      if (action === 'pause' || action === 'resume') {
        const value = await api(`${RUNS}/${encodeURIComponent(routeId)}/${action}`, {});
        if (xjSaveIsCurrent(actionId, selectedRef.current) && value && typeof value === 'object')
          setDetail(value);
      } else await api(`${RUNS}/bulk`, { action, run_ids: [routeId] });
      if (['archive', 'trash', 'restore'].includes(action)) {
        if (xjSaveIsCurrent(actionId, selectedRef.current)) {
          setDetail(null);
          onNavigate?.('xunlongjue/history');
        }
      } else {
        const latest = await api(`${RUNS}/${encodeURIComponent(routeId)}`, undefined, 'GET');
        if (xjSaveIsCurrent(actionId, selectedRef.current)) setDetail(latest);
      }
    } catch (error) {
      if (xjSaveIsCurrent(actionId, selectedRef.current)) setDetailError(errorText(error));
    } finally {
      if (xjSaveIsCurrent(actionId, selectedRef.current)) setActionBusy('');
    }
  };
  const bulkAction = async (action) => {
    if (!selectedIds.length) return;
    const chosen = runs.filter((run) => selectedIds.includes(runIdOf(run)));
    if (chosen.some((run) => activeStatuses.has(runStatus(run)))) {
      setBulkError('所选任务中有正在运行的记录，请先逐项暂停后再更改归档或回收站状态。');
      return;
    }
    setActionBusy(`bulk-${action}`);
    setBulkError('');
    try {
      await api(`${RUNS}/bulk`, { action, run_ids: selectedIds });
      setSelectedIds([]);
      await refreshRuns();
    } catch (error) {
      setBulkError(errorText(error));
    } finally {
      setActionBusy('');
    }
  };
  const saveMetadata = async () => {
    if (!routeId || !selectedRun) return;
    const savingId = routeId;
    setMetadataSaving(true);
    setMetadataSaved(false);
    setDetailError('');
    try {
      const value = await api(`${RUNS}/${encodeURIComponent(routeId)}/metadata`, {
        revision: Number(selectedRun.revision) || 1,
        name: nameDraft,
        note: noteDraft,
      });
      if (xjSaveIsCurrent(savingId, selectedRef.current)) {
        setDetail(value);
        setMetadataSaved(true);
      }
    } catch (error) {
      if (xjSaveIsCurrent(savingId, selectedRef.current)) setDetailError(errorText(error));
    } finally {
      if (xjSaveIsCurrent(savingId, selectedRef.current)) setMetadataSaving(false);
    }
  };
  const downloadReport = async () => {
    setDownloading(true);
    setDetailError('');
    try {
      await downloadTaskFile(reportUrl + '?download=true', '寻龙诀报告.html');
    } catch (error) {
      setDetailError(errorText(error));
    } finally {
      setDownloading(false);
    }
  };
  const copyParameters = (run) => {
    const source = run?.policy || run?.metadata?.policy;
    if (source) setPolicy({ ...policyDefaults, ...source });
    setSite(String(run?.site || 'US'));
    setNodeId(String(run?.node_id || run?.root_node_id || ''));
    setCategory(String(run?.category || ''));
    setOperator(String(run?.operator || run?.operator_name || ''));
    setMaxNodes(String(run?.max_nodes || ''));
    onNavigate?.('xunlongjue');
  };
  const selectedRun =
      (detail && runIdOf(detail) === routeId ? detail : null) ||
      runs.find((run) => runIdOf(run) === routeId) ||
      null,
    selectedStatus = runStatus(selectedRun),
    reportUrl = selectedRun?.report_url || '',
    selectedPresentation = runPresentation(selectedRun),
    selectedProgress = selectedPresentation.progress;
  const visibleRun =
    selectedRun && (!selectedRun.workspace_id || !workspaceId || selectedRun.workspace_id === workspaceId);
  useEffect(() => {
    if (detail && runIdOf(detail) === routeId) onWorkspaceChange?.(detail.workspace_id);
  }, [detail, routeId, workspaceId, onWorkspaceChange]);
  const canPause = ['queued', 'pending', 'running', 'resuming'].includes(selectedStatus),
    canResume = ['paused', 'interrupted', 'partial_done'].includes(selectedStatus),
    visibleIds = runs.map(runIdOf).filter(Boolean),
    allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
  const toggleSelected = (id) =>
    setSelectedIds((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
  return (
    <main className="xj-page">
      <header className="xj-heading">
        <div>
          <h1>寻龙诀</h1>
        </div>
        {view !== 'new' && (
          <button
            className="xj-refresh"
            onClick={() => (view === 'history' ? void refreshRuns() : setDetailRefresh((n) => n + 1))}
            disabled={runsLoading && view === 'history'}
            aria-label="刷新任务"
          >
            <RefreshCw size={15} />
            刷新
          </button>
        )}
        <nav className="xj-tabs" aria-label="寻龙诀导航">
          <button
            type="button"
            className={view === 'new' ? 'primary' : ''}
            onClick={() => onNavigate?.('xunlongjue')}
          >
            新建扫描
          </button>
          <button
            type="button"
            className={view !== 'new' ? 'primary' : ''}
            onClick={() => onNavigate?.('xunlongjue/history')}
          >
            任务记录
          </button>
        </nav>
      </header>

      {view === 'new' && (
        <section className="xj-grid">
          <div className="xj-column">
            <div className="xj-connection">
              <span className={settings.key_configured ? 'configured-pill' : 'missing-pill'}>
                {settingsLoading ? '读取中' : settings.key_configured ? 'Sorftime 已配置' : 'Sorftime 未配置'}
              </span>
              <button type="button" onClick={() => onOpenSettings?.('sorftime')}>
                连接设置
              </button>
              {settingsError && <span role="alert">{settingsError}</span>}
            </div>
            <section className="home-card xj-card">
              <div className="home-card-head">
                <div>
                  <h3>
                    <Map size={16} />
                    启动类目扫描
                  </h3>
                </div>
              </div>
              <form className="xj-scan-form" onSubmit={startRun}>
                <div className="xj-form-row">
                  <label className="settings-field">
                    <span className="field-label">站点</span>
                    <select aria-label="站点" value={site} onChange={(event) => setSite(event.target.value)}>
                      <option value="US">美国 · US</option>
                      <option value="CA">加拿大 · CA</option>
                      <option value="UK">英国 · UK</option>
                      <option value="DE">德国 · DE</option>
                      <option value="FR">法国 · FR</option>
                      <option value="IT">意大利 · IT</option>
                      <option value="ES">西班牙 · ES</option>
                      <option value="JP">日本 · JP</option>
                    </select>
                  </label>
                  <label className="settings-field">
                    <span className="field-label">类目 Node ID</span>
                    <input
                      aria-label="类目 Node ID"
                      inputMode="numeric"
                      value={nodeId}
                      onChange={(event) => setNodeId(event.target.value)}
                      placeholder="例如 3760901"
                      required
                    />
                  </label>
                </div>
                <div className="xj-form-row">
                  <label className="settings-field">
                    <span className="field-label">类目名称</span>
                    <input
                      aria-label="类目名称"
                      value={category}
                      onChange={(event) => setCategory(event.target.value)}
                      placeholder="例如 Patio, Lawn & Garden"
                      required
                    />
                  </label>
                  <label className="settings-field">
                    <span className="field-label">操作人</span>
                    <input
                      aria-label="操作人"
                      value={operator}
                      onChange={(event) => setOperator(event.target.value)}
                      placeholder="可选"
                    />
                  </label>
                </div>
                <details className="xj-advanced">
                  <summary>八项筛选策略与扫描上限</summary>
                  <div className="xj-form-row xj-policy-grid">
                    {policyFields.map(([key, label, min, step]) => (
                      <label className="settings-field" key={key}>
                        <span className="field-label">{label}</span>
                        <input
                          aria-label={label}
                          type="number"
                          min={min}
                          max={
                            ['sales_decline_tolerance', 'price_decline_tolerance', 'min_r_squared'].includes(
                              key
                            )
                              ? 1
                              : undefined
                          }
                          step={step}
                          value={policy[key]}
                          onChange={(event) =>
                            setPolicy((current) => ({
                              ...current,
                              [key]: event.target.value === '' ? '' : Number(event.target.value),
                            }))
                          }
                          required
                        />
                      </label>
                    ))}
                  </div>
                  <label className="settings-field">
                    <span className="field-label">最大节点数</span>
                    <input
                      aria-label="最大节点数"
                      type="number"
                      min="1"
                      step="1"
                      value={maxNodes}
                      onChange={(event) => setMaxNodes(event.target.value)}
                      placeholder="不设上限"
                    />
                    <small className="field-help">
                      达到上限后任务会标为未完整；可查看提醒并新建任务续跑。
                    </small>
                  </label>
                </details>
                <details className="xj-advanced">
                  <summary>策略预设</summary>
                  <div
                    className="xj-preset-tools"
                    style={{ display: 'flex', alignItems: 'end', flexWrap: 'wrap', gap: 8 }}
                  >
                    <label className="settings-field">
                      <span className="field-label">已保存的策略</span>
                      <select
                        aria-label="具名策略预设"
                        value={presetId}
                        onChange={(event) => {
                          const id = event.target.value;
                          setPresetId(id);
                          setPresetName(
                            String(
                              presets.find((item) => String(item.preset_id ?? item.id) === id)?.name || ''
                            )
                          );
                        }}
                      >
                        <option value="">选择预设…</option>
                        {presets.map((item) => (
                          <option key={item.preset_id || item.id} value={item.preset_id || item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="button" onClick={loadPreset} disabled={!presetId}>
                      应用预设
                    </button>
                  </div>
                  <div
                    className="xj-preset-tools"
                    style={{ display: 'flex', alignItems: 'end', flexWrap: 'wrap', gap: 8 }}
                  >
                    <label className="settings-field">
                      <span className="field-label">预设名称</span>
                      <input
                        aria-label="预设名称"
                        value={presetName}
                        onChange={(event) => setPresetName(event.target.value)}
                        placeholder="例如：美国站标准扫描"
                      />
                    </label>
                    <button type="button" onClick={() => void savePreset()} disabled={presetBusy}>
                      {presetBusy ? '保存中…' : presetId ? '更新预设' : '保存预设'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void deletePreset()}
                      disabled={presetBusy || !presetId}
                    >
                      删除预设
                    </button>
                  </div>
                  {presetError && (
                    <p className="xj-error" role="alert">
                      <CircleAlert size={15} />
                      {presetError}
                    </p>
                  )}
                </details>
                {startError && (
                  <p className="xj-error" role="alert">
                    <CircleAlert size={15} />
                    {startError}
                  </p>
                )}
                <div className="xj-form-actions">
                  <button
                    className="primary"
                    type="submit"
                    disabled={starting || settingsLoading || !settings.key_configured || !workspaceId}
                  >
                    {starting ? (
                      <>
                        <Activity size={15} />
                        正在启动…
                      </>
                    ) : (
                      <>
                        <Play size={15} />
                        开始扫描
                      </>
                    )}
                  </button>
                  {!workspaceId && <span className="xj-muted">请先选择项目</span>}
                  {!settingsLoading && !settings.key_configured && (
                    <span className="xj-muted">先配置 Sorftime</span>
                  )}
                </div>
              </form>
            </section>
          </div>
        </section>
      )}
      {view !== 'new' && (
        <section className="home-card xj-runs-card">
          <div className="home-card-head">
            <div>
              <h3>
                <Activity size={16} />
                {view === 'run' ? '任务详情' : '任务记录'}
              </h3>
            </div>
            {view === 'history' && <span className="xj-run-count">{runs.length} 项</span>}
          </div>
          {view === 'history' && (
            <>
              <div
                className="xj-list-tools"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(180px,2fr) repeat(3,minmax(105px,1fr)) auto',
                  alignItems: 'end',
                  gap: 9,
                  marginBottom: 12,
                }}
              >
                <label className="settings-field">
                  <span className="field-label">搜索任务</span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Search size={14} />
                    <input
                      aria-label="搜索任务"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="名称、备注、站点、Node ID、类目或操作人"
                    />
                  </span>
                </label>
                <label className="settings-field">
                  <span className="field-label">状态</span>
                  <select
                    aria-label="状态筛选"
                    value={statusFilter}
                    onChange={(event) => setStatusFilter(event.target.value)}
                  >
                    <option value="">全部状态</option>
                    {Object.entries(statusNames).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="settings-field">
                  <span className="field-label">范围</span>
                  <select
                    aria-label="任务范围"
                    value={scope}
                    onChange={(event) => {
                      setScope(event.target.value);
                      setSelectedIds([]);
                    }}
                  >
                    <option value="active">未归档</option>
                    <option value="archived">已归档</option>
                    <option value="trashed">回收站</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span className="field-label">排序</span>
                  <select
                    aria-label="排序字段"
                    value={sort}
                    onChange={(event) => setSort(event.target.value)}
                  >
                    <option value="created_at">创建时间</option>
                    <option value="updated_at">更新时间</option>
                    <option value="name">名称</option>
                    <option value="status">状态</option>
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => setDirection((value) => (value === 'asc' ? 'desc' : 'asc'))}
                  aria-label="切换排序方向"
                >
                  {direction === 'desc' ? '最新优先' : '最早优先'} <ChevronDown size={14} />
                </button>
              </div>
              {runsError && (
                <div className="xj-error xj-list-error" role="alert">
                  <CircleAlert size={15} />
                  {runsError}
                  <button onClick={() => void refreshRuns()}>重试</button>
                </div>
              )}
              {bulkError && (
                <div className="xj-error" role="alert">
                  <CircleAlert size={15} />
                  {bulkError}
                </div>
              )}
              {recoveryWarnings > 0 && (
                <div className="xj-recovery-warning" role="status">
                  <CircleAlert size={15} />
                  <span>
                    有 {recoveryWarnings} 条历史任务未能恢复，已跳过并保留原记录；其他任务仍可正常使用。
                  </span>
                </div>
              )}
              {!!runs.length && (
                <div
                  className="xj-bulk-tools"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                    marginBottom: 10,
                  }}
                >
                  <label>
                    <input
                      type="checkbox"
                      aria-label="选择当前列表全部任务"
                      checked={allSelected}
                      onChange={() => setSelectedIds(allSelected ? [] : visibleIds)}
                    />
                    全选
                  </label>
                  <span>已选 {selectedIds.length} 项</span>
                  <button
                    type="button"
                    disabled={
                      !selectedIds.length || !!actionBusy || scope === 'archived' || scope === 'trashed'
                    }
                    onClick={() => void bulkAction('archive')}
                  >
                    <Archive size={14} />
                    批量归档
                  </button>
                  <button
                    type="button"
                    disabled={!selectedIds.length || !!actionBusy || scope === 'trashed'}
                    onClick={() => void bulkAction('trash')}
                  >
                    <Trash2 size={14} />
                    批量移入回收站
                  </button>
                  {scope !== 'active' && (
                    <button
                      type="button"
                      disabled={!selectedIds.length || !!actionBusy}
                      onClick={() => void bulkAction('restore')}
                    >
                      <RotateCcw size={14} />
                      批量恢复
                    </button>
                  )}
                </div>
              )}
              {runsLoading && !runs.length ? (
                <div className="xj-empty">正在读取运行记录…</div>
              ) : !runs.length ? (
                <div className="xj-empty">当前范围没有扫描任务。</div>
              ) : (
                <div className="xj-run-layout">
                  <div className="xj-run-list" aria-label="扫描任务列表">
                    {runs.map((run) => {
                      const id = runIdOf(run),
                        presentation = runPresentation(run),
                        status = presentation.displayStatus,
                        node = run.node_id || run.root_node_id;
                      return (
                        <div
                          className={'xj-run-item-wrap ' + (id === routeId ? 'selected' : '')}
                          key={id || run.created_at}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'auto minmax(0,1fr)',
                            alignItems: 'start',
                            gap: 4,
                          }}
                        >
                          <input
                            type="checkbox"
                            aria-label={`选择 ${run.name || run.title || `Node ${node || '未知'}`}`}
                            checked={selectedIds.includes(id)}
                            onChange={() => toggleSelected(id)}
                          />
                          <button
                            type="button"
                            className={'xj-run-item ' + (id === routeId ? 'selected' : '')}
                            onClick={() => id && onNavigate?.('xunlongjue/run/' + encodeURIComponent(id))}
                          >
                            <span className={'xj-status ' + status}>
                              {statusNames[status] || status || '未知'}
                            </span>
                            <b>
                              {run.metadata?.name ||
                                run.name ||
                                run.title ||
                                run.category ||
                                run.node_name ||
                                `Node ${node || '—'}`}
                            </b>
                            <small>
                              {run.site || run.marketplace || '—'} · Node ID {node || '—'}
                              {run.archived ? ' · 已归档' : ''}
                              {run.trashed ? ' · 回收站' : ''}
                              {!run.workspace_id ? ' · 未关联项目' : ''}
                            </small>
                            <div className="xj-run-item-foot">
                              <small>{detailOf(run) || formatDate(run.created_at || run.started_at)}</small>
                              {presentation.progress != null && (
                                <small>{Math.round(presentation.progress)}%</small>
                              )}
                            </div>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
          {view === 'run' && (
            <div className="xj-run-layout">
              <section className="xj-run-detail" aria-live="polite">
                {detailLoading && !detail ? (
                  <div className="xj-empty">正在读取任务详情…</div>
                ) : detailError && !detail ? (
                  <div className="xj-error" role="alert">
                    <CircleAlert size={15} />
                    {detailError}
                  </div>
                ) : selectedRun && !visibleRun ? (
                  <div className="xj-empty">该任务属于其他项目，请切换项目后查看。</div>
                ) : selectedRun ? (
                  <>
                    <div className="xj-detail-title">
                      <div>
                        <span className={'xj-status ' + selectedPresentation.displayStatus}>
                          {statusNames[selectedPresentation.displayStatus] ||
                            selectedPresentation.displayStatus ||
                            '未知'}
                        </span>
                        <h4>
                          {selectedRun.metadata?.name ||
                            selectedRun.name ||
                            selectedRun.title ||
                            selectedRun.category ||
                            selectedRun.node_name ||
                            `Node ${selectedRun.node_id || selectedRun.root_node_id || '—'}`}
                        </h4>
                      </div>
                      <small>{formatDate(selectedRun.created_at || selectedRun.started_at)}</small>
                    </div>
                    <p className="xj-run-meta">
                      站点 {selectedRun.site || selectedRun.marketplace || '—'} <span>·</span>{' '}
                      {selectedRun.category || selectedRun.node_name || '未命名类目'} <span>·</span> Node ID{' '}
                      {selectedRun.node_id || selectedRun.root_node_id || '—'}
                      {selectedRun.operator || selectedRun.operator_name ? (
                        <>
                          {' '}
                          <span>·</span> 操作人 {selectedRun.operator || selectedRun.operator_name}
                        </>
                      ) : null}
                    </p>
                    <div className="xj-progress-head">
                      <b>{detailOf(selectedRun) || '扫描进度'}</b>
                      <span>{selectedPresentation.label}</span>
                    </div>
                    <div
                      className="xj-progress"
                      role="progressbar"
                      aria-label="扫描进度"
                      aria-valuemin="0"
                      aria-valuemax="100"
                      aria-valuenow={selectedProgress == null ? undefined : Math.round(selectedProgress)}
                    >
                      <span
                        style={{
                          width:
                            selectedProgress == null
                              ? activeStatuses.has(selectedStatus)
                                ? '35%'
                                : '0%'
                              : `${selectedProgress}%`,
                        }}
                        className={
                          selectedProgress == null && activeStatuses.has(selectedStatus)
                            ? 'indeterminate'
                            : ''
                        }
                      />
                    </div>
                    <small className="xj-progress-basis">
                      {selectedRun.progress_basis ||
                        selectedRun.progress?.basis ||
                        selectedRun.progress?.unit ||
                        '进度按已处理节点数计算；节点总数可能随类目展开而变化。'}
                    </small>
                    {selectedPresentation.displayStatus === 'waiting_retry' && (
                      <div className="xj-recovery-warning" role="status">
                        <CircleAlert size={15} />
                        <span>
                          <b>等待自动重试</b>
                          {(selectedPresentation.retryInfo?.waiting_count ??
                            selectedPresentation.retryInfo?.pending_retry_count) != null && (
                            <>
                              {' '}
                              ·{' '}
                              {selectedPresentation.retryInfo.waiting_count ??
                                selectedPresentation.retryInfo.pending_retry_count}{' '}
                              个分支等待中
                            </>
                          )}
                          {selectedPresentation.retryInfo?.last_attempt != null && (
                            <>
                              {' '}
                              · 第 {selectedPresentation.retryInfo.last_attempt}
                              {selectedPresentation.retryInfo.max_attempts != null
                                ? ` / ${selectedPresentation.retryInfo.max_attempts}`
                                : ''}{' '}
                              次尝试
                            </>
                          )}
                          {(selectedPresentation.retryInfo?.next_retry_at ||
                            selectedPresentation.retryInfo?.earliest_retry_at) && (
                            <>
                              {' '}
                              · 预计{' '}
                              {formatDate(
                                selectedPresentation.retryInfo.next_retry_at ||
                                  selectedPresentation.retryInfo.earliest_retry_at
                              )}{' '}
                              重试
                            </>
                          )}
                          {selectedPresentation.retryInfo?.last_node_id && (
                            <> · Node ID {selectedPresentation.retryInfo.last_node_id}</>
                          )}
                          {retryErrorText(selectedPresentation.retryInfo?.last_error) && (
                            <div>最近错误：{retryErrorText(selectedPresentation.retryInfo.last_error)}</div>
                          )}
                        </span>
                      </div>
                    )}
                    {selectedPresentation.hasSuspendedBranches && (
                      <div className="xj-recovery-warning" role="status">
                        <CircleAlert size={15} />
                        <span>
                          <b>部分完成：仍有 {selectedPresentation.suspendedCount} 个分支已暂停</b>
                          <div>已完成部分结果；可继续扫描以恢复这些分支。任务未全部完成。</div>
                          {retryErrorText(selectedPresentation.retryInfo?.last_error) && (
                            <div>最近错误：{retryErrorText(selectedPresentation.retryInfo.last_error)}</div>
                          )}
                        </span>
                      </div>
                    )}
                    {(selectedRun.needs_rerun ||
                      selectedRun.incomplete ||
                      selectedRun.node_cap_reached ||
                      selectedRun.completion_ok === false) && (
                      <div className="xj-recovery-warning" role="status">
                        <CircleAlert size={15} />
                        <span>
                          <b>扫描结果不完整，需重新运行或续跑</b>
                          <div>
                            {selectedRun.needs_rerun_reason ||
                              selectedRun.incomplete_reason ||
                              selectedRun.completion_reason ||
                              '任务达到节点上限或仍有未完成节点。复制当前参数后新建任务可继续处理。'}
                          </div>
                          <button type="button" onClick={() => copyParameters(selectedRun)}>
                            复制参数到新扫描
                          </button>
                        </span>
                      </div>
                    )}
                    {selectedRun.message && <p className="xj-run-message">{selectedRun.message}</p>}
                    {detailError && (
                      <p className="xj-inline-error" role="status">
                        详情刷新失败：{detailError}
                      </p>
                    )}
                    <div className="xj-detail-foot">
                      <span>
                        最近更新{' '}
                        {formatDate(
                          selectedRun.updated_at || selectedRun.last_activity || selectedRun.created_at
                        )}
                      </span>
                      <div>
                        {canPause && (
                          <button disabled={!!actionBusy} onClick={() => void runAction('pause')}>
                            <Pause size={14} />
                            {actionBusy === 'pause' ? '暂停中…' : '暂停'}
                          </button>
                        )}
                        {canResume && (
                          <button disabled={!!actionBusy} onClick={() => void runAction('resume')}>
                            <Play size={14} />
                            {actionBusy === 'resume' ? '继续中…' : '继续'}
                          </button>
                        )}
                        {reportUrl && (
                          <>
                            <button onClick={() => window.open(reportUrl, '_blank', 'noopener,noreferrer')}>
                              <ArrowUpRight size={14} />
                              打开报告
                            </button>
                            <button
                              type="button"
                              className="xj-download"
                              disabled={downloading}
                              onClick={() => void downloadReport()}
                            >
                              <ArrowDownToLine size={14} />
                              {downloading ? '下载中…' : '下载报告'}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    <details className="xj-manage" key={selectedRun.run_id || selectedRun.id}>
                      <summary>管理扫描任务</summary>
                      <div
                        className="xj-metadata-editor"
                        style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 8, marginBottom: 14 }}
                      >
                        <label className="settings-field">
                          <span className="field-label">任务名称</span>
                          <input
                            aria-label="任务名称"
                            value={nameDraft}
                            onChange={(event) => {
                              setNameDraft(event.target.value);
                              setMetadataSaved(false);
                            }}
                            placeholder="可选自定义名称"
                          />
                        </label>
                        <label className="settings-field">
                          <span className="field-label">备注</span>
                          <textarea
                            aria-label="任务备注"
                            value={noteDraft}
                            onChange={(event) => {
                              setNoteDraft(event.target.value);
                              setMetadataSaved(false);
                            }}
                            rows="2"
                          />
                        </label>
                        <div>
                          <button type="button" disabled={metadataSaving} onClick={() => void saveMetadata()}>
                            {metadataSaving ? '保存中…' : '保存名称和备注'}
                          </button>
                          {metadataSaved && (
                            <span className="xj-success">
                              <Check size={13} />
                              已保存
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="button-row">
                        <button type="button" onClick={() => copyParameters(selectedRun)}>
                          <Copy size={14} />
                          复制参数到新扫描
                        </button>
                        {selectedRun.trashed || selectedRun.archived ? (
                          <button
                            disabled={!!actionBusy || activeStatuses.has(selectedStatus)}
                            title={activeStatuses.has(selectedStatus) ? '请先暂停任务' : ''}
                            onClick={() => void runAction('restore')}
                          >
                            <RotateCcw size={14} />
                            恢复任务
                          </button>
                        ) : (
                          <>
                            <button
                              disabled={!!actionBusy || activeStatuses.has(selectedStatus)}
                              title={activeStatuses.has(selectedStatus) ? '请先暂停任务' : ''}
                              onClick={() => void runAction('archive')}
                            >
                              <Archive size={14} />
                              归档
                            </button>
                            <button
                              disabled={!!actionBusy || activeStatuses.has(selectedStatus)}
                              title={activeStatuses.has(selectedStatus) ? '请先暂停任务' : ''}
                              onClick={() => void runAction('trash')}
                            >
                              <Trash2 size={14} />
                              移入回收站
                            </button>
                          </>
                        )}
                      </div>
                    </details>
                  </>
                ) : (
                  <div className="xj-empty">任务不存在或无法读取。</div>
                )}
              </section>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
