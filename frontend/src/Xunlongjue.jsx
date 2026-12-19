import {
  normalizeRunStatus,
  xjRouteSelection,
  xjListQuery,
  mergeRunsByRevision,
  activeStatuses,
  mergeRunByRevision,
  xjSaveIsCurrent,
  runPresentation,
} from './xunlongjueState';
import { useTaskDraft } from './workbenchDraft';
import React, { useState, useRef, useMemo, useEffect } from 'react';
import { runIdOf } from './scan/presentation';
import { downloadTaskFile } from './downloadTaskFile';
import { RefreshCw, Activity } from 'lucide-react';
import { ScanForm } from './scan/ScanForm';
import { ScanHistory } from './scan/ScanHistory';
import { ScanReport } from './scan/ScanReport';
import './xunlongjueRecovery.css';
import './xunlongjueLayout.css';
const RUNS = '/api/xunlongjue/runs',
  PRESETS = '/api/xunlongjue/presets';
const runStatus = normalizeRunStatus;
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
function errorText(error) {
  return error?.message || '请求失败，请稍后重试。';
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
        <ScanForm
          settings={settings}
          settingsLoading={settingsLoading}
          onOpenSettings={onOpenSettings}
          settingsError={settingsError}
          startRun={startRun}
          site={site}
          setSite={setSite}
          nodeId={nodeId}
          setNodeId={setNodeId}
          category={category}
          setCategory={setCategory}
          operator={operator}
          setOperator={setOperator}
          policy={policy}
          setPolicy={setPolicy}
          maxNodes={maxNodes}
          setMaxNodes={setMaxNodes}
          presetId={presetId}
          setPresetId={setPresetId}
          setPresetName={setPresetName}
          presets={presets}
          loadPreset={loadPreset}
          presetName={presetName}
          savePreset={savePreset}
          presetBusy={presetBusy}
          deletePreset={deletePreset}
          presetError={presetError}
          startError={startError}
          starting={starting}
          workspaceId={workspaceId}
        />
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
            <ScanHistory
              search={search}
              setSearch={setSearch}
              statusFilter={statusFilter}
              setStatusFilter={setStatusFilter}
              scope={scope}
              setScope={setScope}
              setSelectedIds={setSelectedIds}
              sort={sort}
              setSort={setSort}
              setDirection={setDirection}
              direction={direction}
              runsError={runsError}
              refreshRuns={refreshRuns}
              bulkError={bulkError}
              recoveryWarnings={recoveryWarnings}
              runs={runs}
              allSelected={allSelected}
              visibleIds={visibleIds}
              selectedIds={selectedIds}
              actionBusy={actionBusy}
              bulkAction={bulkAction}
              runsLoading={runsLoading}
              routeId={routeId}
              toggleSelected={toggleSelected}
              onNavigate={onNavigate}
            />
          )}
          {view === 'run' && (
            <div className="xj-run-layout">
              <ScanReport
                detailLoading={detailLoading}
                detail={detail}
                detailError={detailError}
                selectedRun={selectedRun}
                visibleRun={visibleRun}
                selectedPresentation={selectedPresentation}
                selectedProgress={selectedProgress}
                selectedStatus={selectedStatus}
                copyParameters={copyParameters}
                canPause={canPause}
                actionBusy={actionBusy}
                runAction={runAction}
                canResume={canResume}
                reportUrl={reportUrl}
                downloading={downloading}
                downloadReport={downloadReport}
                nameDraft={nameDraft}
                setNameDraft={setNameDraft}
                setMetadataSaved={setMetadataSaved}
                noteDraft={noteDraft}
                setNoteDraft={setNoteDraft}
                metadataSaving={metadataSaving}
                saveMetadata={saveMetadata}
                metadataSaved={metadataSaved}
              />
            </div>
          )}
        </section>
      )}
    </main>
  );
}
