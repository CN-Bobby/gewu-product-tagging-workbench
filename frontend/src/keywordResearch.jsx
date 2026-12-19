// The keyword research page: fill a form, count the budget, confirm, watch the stages, download.
//
// It is a second top-level page, not a dataset view: it owns its own form, its own run projection and
// its own stream, and it never touches the worksheet draft stream or the agent session.
//
// Two channels, one truth each: the snapshot from GET /runs/{id} is authoritative (first paint and
// every reconnect ask for it), and the SSE channel only pushes events. There is no polling loop.
import { useTaskDraft } from './workbenchDraft';
import { mergeTaskPage } from './workbenchFlow';
import React, { useEffect, useReducer, useRef, useState } from 'react';
import { Download, Play, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import './keywordResearch.css';
import { primaryCredentialForModel } from './modelCredential';
import {
  ENDPOINTS,
  SSE_EVENT_NAME,
  buildRunRequest,
  initialKeywordForm,
  initialKeywordState,
  isActiveStatus,
  isCurrentRunSnapshot,
  isTerminalEvent,
  isTerminalStatus,
  keywordReducer,
  parseAsins,
  parseNodeIds,
  pendingQueueCount,
  summarizeActivity,
  validQueueSelection,
} from './keywordState';

// The shared workbench helper turns a failed response into a plain Error, which flattens a
// structured 400 body ({detail:{errors:[...]}}) into "[object Object]". This page has to show every
// problem at once, so the two validating endpoints read the response themselves.
async function callJson(path, body, method = 'POST') {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const failure = new Error('请求失败');
    failure.errors = errorList(payload);
    throw failure;
  }
  return payload;
}

function errorList(payload) {
  const detail = payload && payload.detail;
  if (detail && Array.isArray(detail.errors) && detail.errors.length) return detail.errors.map(String);
  if (typeof detail === 'string' && detail) return [detail];
  if (detail && typeof detail.message === 'string') return [detail.message];
  return ['请求失败'];
}

const LABEL = {
  created: '已创建',
  queued: '排队中',
  running: '执行中',
  cancelling: '正在取消',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
  skipped: '已跳过',
  idle: '尚未发起',
};

const canQueueStatus = (status) =>
  ['created', 'failed', 'cancelled', 'interrupted', 'skipped'].includes(status);

const bytesText = (value) => {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const size = Number(value);
  return size < 1024 ? size + ' B' : (size / 1024).toFixed(1) + ' KB';
};

function GroupFields({ group, index, meta, onChange, onRemove, canRemove }) {
  const parsed = parseAsins(group.asinsText);
  const nodes = parseNodeIds(group.nodeIdsText);
  const mode = group.mode === 'node' ? 'node' : 'asin';
  return (
    <fieldset className="keyword-group">
      <legend hidden={!canRemove}>站点组 {index + 1}</legend>
      <div className="keyword-source">
        <label className="settings-field">
          <span className="field-label">站点</span>
          <select
            aria-label={'站点组 ' + (index + 1) + ' 站点'}
            value={group.marketplace}
            onChange={(event) => onChange({ marketplace: event.target.value })}
          >
            <option value="">请选择站点</option>
            {(meta ? meta.marketplaces : []).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="keyword-input-mode">
          <legend>取数方式</legend>
          <label>
            <input
              type="radio"
              name={'input-mode-' + group.key}
              checked={mode === 'asin'}
              onChange={() => onChange({ mode: 'asin' })}
            />
            指定 ASIN
          </label>
          <label>
            <input
              type="radio"
              name={'input-mode-' + group.key}
              checked={mode === 'node'}
              onChange={() => onChange({ mode: 'node' })}
            />
            Node 榜单
          </label>
        </fieldset>
      </div>
      {mode === 'asin' ? (
        <label className="settings-field">
          <span className="field-label">ASIN</span>
          <textarea
            aria-label={'站点组 ' + (index + 1) + ' ASIN'}
            value={group.asinsText}
            placeholder="每行一个，或用逗号、分号、顿号分隔"
            onChange={(event) => onChange({ asinsText: event.target.value })}
          />
          <small className="field-help">
            已识别 {parsed.valid.length} 个（去重后）；单站点组最多 20 个。
            {parsed.invalid.length > 0 ? ' 未识别：' + parsed.invalid.join('、') : ''}
          </small>
        </label>
      ) : (
        <div className="keyword-group-grid keyword-node-fields">
          <label className="settings-field">
            <span className="field-label">Node ID</span>
            <input
              aria-label={'站点组 ' + (index + 1) + ' Node ID'}
              value={group.nodeIdsText}
              placeholder="输入一个类目节点 ID"
              onChange={(event) => onChange({ nodeIdsText: event.target.value })}
            />
            <small className="field-help">
              每个站点组填写一个 Node；需要多个 Node 时新增站点组。已识别 {nodes.length} 个。
            </small>
          </label>
          <label className="settings-field">
            <span className="field-label">榜单取数条数</span>
            <select
              aria-label={'站点组 ' + (index + 1) + ' 榜单取数条数'}
              value={group.nodeTopN}
              onChange={(event) => onChange({ nodeTopN: Number(event.target.value) })}
            >
              {(meta ? meta.node_top_n_options : []).map((value) => (
                <option key={value} value={value}>
                  Top {value}
                </option>
              ))}
            </select>
            <small className="field-help">只对这个 Node 取对应数量。</small>
          </label>
        </div>
      )}
      {mode === 'node' && nodes.length > 1 && (
        <p className="keyword-input-warning" role="alert">
          一个站点组只能有一个 Node ID，请拆分为多个站点组。
        </p>
      )}
      {canRemove && (
        <div className="button-row">
          <button type="button" onClick={onRemove}>
            <Trash2 size={13} />
            移除这个站点组
          </button>
        </div>
      )}
    </fieldset>
  );
}

function BudgetCard({ plan }) {
  if (!plan) return null;
  const budget = plan.budget || {};
  return (
    <section className="keyword-card">
      <h3>预算核算</h3>
      <p className="keyword-hash">核算明细</p>
      <table className="keyword-table">
        <thead>
          <tr>
            <th>站点</th>
            <th>直接 ASIN</th>
            <th>Node</th>
            <th>榜单页</th>
            <th>反查调用</th>
            <th>矩阵</th>
            <th>趋势</th>
            <th>合计</th>
          </tr>
        </thead>
        <tbody>
          {(budget.groups || []).map((item) => (
            <tr key={item.marketplace}>
              <td>{item.marketplace}</td>
              <td>{item.direct_asins}</td>
              <td>{item.node_count}</td>
              <td>{item.node_pages}</td>
              <td>{item.pool_batch_calls}</td>
              <td>{item.matrix_calls}</td>
              <td>{item.trend_calls}</td>
              <td>
                <b>{item.total}</b>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        预计总调用 {budget.planned_total} 次 · 硬上限 {budget.hard_cap} 次 · 基准外重试 {budget.retry_budget}{' '}
        次
      </p>
      {(plan.notes || []).map((note) => (
        <small key={note} className="field-help">
          {note}
        </small>
      ))}
      <p className="field-help">输入有变化时请重新核算。</p>
    </section>
  );
}

export function KeywordResearch({
  api,
  selectedRunId = '',
  route,
  projects,
  workspaceId,
  onWorkspaceChange,
  onSelectRun,
  onSettings,
  onOpenSettings,
  onNavigate,
}) {
  const view = route.view === 'new' ? 'new' : 'queue';
  const selectedTaskId = selectedRunId;
  const pages = useRef({ first: 0, more: 0, extended: false, queue: 0 });
  const budgetRequest = useRef(0),
    snapshotRequest = useRef(0),
    alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
      selectedRunRef.current = '';
      budgetRequest.current++;
    },
    []
  );

  const [meta, setMeta] = useState(null);
  const [credential, setCredential] = useState(null);
  const [form, setForm] = useTaskDraft(workspaceId, 'keyword.form', initialKeywordForm);
  const [state, dispatch] = useReducer(keywordReducer, initialKeywordState);
  const selectedRunRef = useRef(selectedRunId || '');
  const [plan, setPlan] = useState(null);
  const [errors, setErrors] = useState([]);
  const [recent, setRecent] = useState([]),
    [queue, setQueue] = useState({ items: [], state: 'idle', dispatch_enabled: false }),
    [nextCursor, setNextCursor] = useState(null),
    [showHidden, setShowHidden] = useState(false),
    [selected, setSelected] = useState([]),
    [queueConfirmation, setQueueConfirmation] = useState(null),
    [notice, setNotice] = useState(''),
    [displayName, setDisplayName] = useTaskDraft(workspaceId, 'keyword.name', ''),
    [models, setModels] = useState(null),
    [modelRef, setModelRef] = useTaskDraft(workspaceId, 'keyword.model', ''),
    [credentialId, setCredentialId] = useState('');
  const [busy, setBusy] = useState('');
  const stream = useRef(null),
    latest = useRef(state);
  latest.current = state;

  useEffect(() => {
    let cancelled = false;

    api(ENDPOINTS.meta(), undefined, 'GET')
      .then((data) => {
        if (cancelled) return;
        setMeta(data);
        setCredential(data.credential || null);
        setForm((current) => ({
          ...current,
          matrixEnabled: current.initialized ? current.matrixEnabled : data.matrix_default !== false,
          initialized: true,
          groups: current.groups.map((group) => ({
            ...group,
            marketplace: group.marketplace || (data.marketplaces || [])[0] || '',
            nodeTopN: (data.node_top_n_options || []).includes(group.nodeTopN)
              ? group.nodeTopN
              : (data.node_top_n_options || [])[0] || 50,
          })),
        }));
      })
      .catch((error) => {
        if (!cancelled) setErrors([error.message]);
      });
    api('/api/settings/models', undefined, 'GET')
      .then((value) => {
        if (cancelled) return;
        setModels(value);
        const initial = value.providers?.some((p) => p.model_refs?.includes(modelRef))
          ? modelRef
          : value.defaults?.[0] || value.providers?.flatMap((p) => p.model_refs || [])[0] || '';
        setModelRef(initial);
        setCredentialId(primaryCredentialForModel(value, initial));
      })
      .catch((error) => {
        if (!cancelled) setErrors([error.message]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshRecent = async (next = '', append = false) => {
    const part = append ? 'more' : 'first';
    const ticket = ++pages.current[part];
    try {
      const data = await api(
        `${ENDPOINTS.runs()}?limit=50${next ? '&cursor=' + encodeURIComponent(next) : ''}${showHidden ? '&hidden=true' : ''}`,
        undefined,
        'GET'
      );
      if (ticket !== pages.current[part]) return null;
      const runs = data.runs || [],
        extended = pages.current.extended;
      setRecent((current) => mergeTaskPage(current, runs, append, extended));
      if (append || !extended) setNextCursor(data.next_cursor || null);
      if (append) pages.current.extended = true;
      return runs;
    } catch (error) {
      if (ticket === pages.current[part]) setErrors([error.message]);
      return null;
    }
  };
  const refreshQueue = async () => {
    const ticket = ++pages.current.queue;
    try {
      const value = await api(ENDPOINTS.queue(), undefined, 'GET');
      const normalized = { ...value, items: value.items || value.queue || [] };
      if (ticket === pages.current.queue) setQueue(normalized);
      return normalized;
    } catch (error) {
      if (ticket === pages.current.queue) setErrors([error.message]);
      return null;
    }
  };
  useEffect(() => {
    pages.current.extended = false;
    pages.current.more++;
    setRecent([]);
    setNextCursor(null);
    setQueueConfirmation(null);
    refreshRecent('');
    refreshQueue();
  }, [showHidden]);

  useEffect(() => {
    if (view !== 'queue') return undefined;
    const refreshVisible = () => {
      if (document.visibilityState !== 'hidden') {
        refreshRecent('');
        refreshQueue();
      }
    };
    const timer = setInterval(refreshVisible, 5000);
    window.addEventListener('focus', refreshVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refreshVisible);
    };
  }, [view, showHidden]);
  useEffect(() => {
    const eligible = new Set(
      [...recent, ...queue.items]
        .filter((item) => canQueueStatus(item.status))
        .map((item) => item.run_id || item.id)
    );
    for (const item of queue.items)
      if (['queued', 'running', 'cancelling'].includes(item.status)) eligible.delete(item.run_id || item.id);
    setSelected((current) => current.filter((id) => eligible.has(id)));
  }, [recent, queue.items]);
  useEffect(() => {
    selectedRunRef.current = selectedRunId;
    setErrors([]);
    setNotice('');
    setQueueConfirmation(null);
    dispatch({ type: 'run_selected', runId: selectedRunId || null });
    if (selectedRunId) readSnapshot(selectedRunId);
  }, [selectedRunId, view]);

  // One stream per run. It is opened from the sequence this page has already folded in, and after a
  // drop the snapshot is read again before resuming: the snapshot can say interrupted after a
  // restart, which no event will ever report.
  useEffect(() => {
    if (!state.runId || state.finished) return undefined;
    let closed = false,
      source = null;
    const connect = () => {
      if (closed) return;
      source = new EventSource(ENDPOINTS.runEvents(state.runId, latest.current.lastSequence));
      // The frames are named, and a named SSE event is never delivered to onmessage.
      source.addEventListener(SSE_EVENT_NAME, (message) => {
        let event = null;
        try {
          event = JSON.parse(message.data);
        } catch {
          return;
        }
        dispatch({ type: 'run_event', event });
        if (isTerminalEvent(event && event.event_type)) {
          source.close();
          readSnapshot(state.runId);
        }
      });
      source.onerror = () => {
        if (closed || source === null) return;
        const dropped = source;
        source = null;
        dropped.close();
        readSnapshot(state.runId).then((snapshot) => {
          if (!closed && snapshot && !isTerminalStatus(snapshot.status)) connect();
        });
      };
    };
    connect();
    return () => {
      closed = true;
      if (source) source.close();
    };
  }, [state.runId, state.finished]);

  // Any edit invalidates the counted budget, so the confirmation has to be asked for again.
  const edit = (mutator) => {
    budgetRequest.current++;
    setBusy((current) => (current === 'plan' ? '' : current));
    setErrors([]);
    setPlan(null);
    setForm((current) => ({ ...current, ...mutator(current), planHash: '' }));
  };
  const editGroup = (key, mutator) =>
    edit((current) => ({
      groups: current.groups.map((group) =>
        group.key === key
          ? { ...group, ...(typeof mutator === 'function' ? mutator(group) : mutator) }
          : group
      ),
    }));

  const countBudget = async () => {
    const ticket = ++budgetRequest.current;
    setBusy('plan');
    try {
      const counted = await callJson(ENDPOINTS.plan(), {
        ...buildRunRequest(form),
        workspace_id: workspaceId || null,
        model_ref: modelRef,
        credential_id: credentialId,
      });
      if (ticket !== budgetRequest.current) return;
      setPlan(counted);
      setErrors([]);
      setForm((current) => ({ ...current, planHash: counted.plan_hash || '' }));
    } catch (error) {
      if (ticket !== budgetRequest.current) return;
      setPlan(null);
      setForm((current) => ({ ...current, planHash: '' }));
      setErrors(error.errors || [error.message]);
    } finally {
      if (ticket === budgetRequest.current) setBusy('');
    }
  };

  const start = async (dispatchMode = 'enqueue') => {
    if (!workspaceId) return setErrors(['请先选择当前项目']);
    setBusy('start');
    try {
      if (!plan?.plan_hash || !form.planHash) throw Error('请先核算预算');
      const name = displayName.trim() || `关键词调研 ${new Date().toLocaleString()}`;
      const chosen = plan.selected || plan;
      const created = await callJson(ENDPOINTS.runs(), {
        ...buildRunRequest(form),
        dispatch: dispatchMode,
        display_name: name,
        workspace_id: workspaceId || null,
        model_ref: chosen.model_ref || modelRef,
        credential_id: chosen.credential_id || credentialId,
      });
      if (!alive.current) return;
      setPlan(null);
      setForm({
        ...initialKeywordForm,
        groups: [{ ...initialKeywordForm.groups[0], marketplace: meta?.marketplaces?.[0] || 'US' }],
        matrixEnabled: meta?.matrix_default !== false,
      });
      setDisplayName('');
      refreshRecent('');
      refreshQueue();
      onSelectRun(created.run_id);
    } catch (error) {
      setErrors(error.errors || [error.message]);
    } finally {
      setBusy('');
    }
  };

  const linkProject = async (value) => {
    if (!state.runId) return;
    try {
      await api(`${ENDPOINTS.run(state.runId)}/project`, { workspace_id: value || null }, 'PATCH');
      await readSnapshot(state.runId);
      await Promise.all([refreshRecent(''), refreshQueue()]);
      setNotice(value ? '已关联项目，完成后的关键词文件会进入项目资料。' : '已取消项目关联。');
    } catch (error) {
      setErrors([error.message]);
    }
  };

  const freshQueueSelection = async (ids) => {
    const selectedIds = [...new Set(ids || [])];
    const query = (cursor) =>
      `${ENDPOINTS.runs()}?limit=50${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}${showHidden ? '&hidden=true' : ''}`;
    const [first, freshQueue] = await Promise.all([
      api(query(''), undefined, 'GET'),
      api(ENDPOINTS.queue(), undefined, 'GET'),
    ]);
    const normalized = { ...freshQueue, items: freshQueue.items || freshQueue.queue || [] };
    const allRuns = [...(first.runs || [])];
    let cursor = first.next_cursor || null,
      firstCursor = cursor,
      passes = 0;
    while (cursor && selectedIds.some((id) => !allRuns.some((item) => (item.run_id || item.id) === id))) {
      if (++passes > 100) throw Error('任务列表分页过多，已中止排队；请缩小选择范围后重试。');
      const page = await api(query(cursor), undefined, 'GET');
      allRuns.push(...(page.runs || []));
      if (page.next_cursor === cursor) throw Error('任务列表游标未前进，已中止排队。');
      cursor = page.next_cursor || null;
    }
    const firstRuns = first.runs || [],
      firstIds = new Set(firstRuns.map((item) => item.run_id || item.id));
    const refreshedById = new Map(
      [...allRuns, ...normalized.items].map((item) => [item.run_id || item.id, item])
    );
    setRecent((current) => [
      ...firstRuns,
      ...current
        .filter((item) => !firstIds.has(item.run_id || item.id))
        .map((item) => refreshedById.get(item.run_id || item.id) || item),
    ]);
    setNextCursor(firstCursor);
    setQueue(normalized);
    return validQueueSelection(selectedIds, allRuns, normalized.items);
  };

  const enqueue = async (ids) => {
    setBusy('queue');
    setErrors([]);
    setQueueConfirmation(null);
    try {
      const selection = await freshQueueSelection(ids);
      if (selection.stale.length) {
        setSelected(selection.valid);
        throw Error('任务状态已变化，失效或已排队的勾选项已移除。请检查列表后重试。');
      }
      if (!selection.valid.length) return;
      const names = selection.items.map((item) => item.display_name || item.name || item.run_id || item.id);
      const total = selection.items.reduce(
        (sum, item) =>
          sum + Number(item.budget?.planned_total ?? item.planned_total ?? item.planned_calls ?? 0),
        0
      );
      setQueueConfirmation({ ids: selection.valid, names, total });
    } catch (error) {
      setErrors(error.errors || [error.message]);
    } finally {
      setBusy('');
    }
  };

  const confirmEnqueue = async () => {
    if (!queueConfirmation) return;
    setBusy('queue');
    setErrors([]);
    try {
      const latest = await freshQueueSelection(queueConfirmation.ids);
      if (latest.stale.length) {
        setSelected(latest.valid);
        setQueueConfirmation(null);
        throw Error('确认期间任务状态已变化，已移除失效勾选项；请检查后重新确认。');
      }
      if (!latest.valid.length) {
        setQueueConfirmation(null);
        return;
      }
      await callJson(ENDPOINTS.queue(), { run_ids: latest.valid });
      setQueueConfirmation(null);
      setErrors([]);
      setSelected([]);
      await Promise.all([refreshQueue(), refreshRecent('')]);
      if (state.runId && latest.valid.includes(state.runId)) await readSnapshot(state.runId);
    } catch (error) {
      setErrors(error.errors || [error.message]);
    } finally {
      setBusy('');
    }
  };

  const cancel = async () => {
    setBusy('cancel');
    try {
      await api(ENDPOINTS.runCancel(state.runId), {});
    } catch (error) {
      setErrors([error.message]);
    } finally {
      setBusy('');
    }
  };

  const readSnapshot = async (runId) => {
    const ticket = ++snapshotRequest.current;
    try {
      const snapshot = await api(ENDPOINTS.run(runId), undefined, 'GET');
      if (ticket !== snapshotRequest.current || !isCurrentRunSnapshot(runId, selectedRunRef.current))
        return null;
      onWorkspaceChange(snapshot.workspace_id);
      dispatch({ type: 'snapshot', snapshot });
      if (isTerminalStatus(snapshot?.status)) {
        const [, latestQueue] = await Promise.all([refreshRecent(''), refreshQueue()]);
        // The run can emit its terminal snapshot just before the scheduler releases `current`.
        // One bounded follow-up reconciles that narrow window without reconnecting SSE or polling.
        if (latestQueue?.current === runId)
          setTimeout(() => {
            refreshRecent('');
            refreshQueue();
          }, 500);
      }
      return snapshot;
    } catch (error) {
      if (ticket === snapshotRequest.current && runId === selectedRunRef.current) setErrors([error.message]);
      return null;
    }
  };

  const selectTask = (id) => {
    if (!id) return;
    selectedRunRef.current = id;
    setNotice('');
    onSelectRun(id);
  };

  const modelOptions = (models?.providers || []).flatMap((provider) =>
    (provider.model_refs || []).map((ref) => ({ ref, provider }))
  );
  const selectModel = (value) => {
    budgetRequest.current++;
    setBusy('');
    setModelRef(value);
    setCredentialId(primaryCredentialForModel(models, value));
    setPlan(null);
    setForm((current) => ({ ...current, planHash: '' }));
  };
  const reorder = async (id, offset) => {
    const items = (queue.items || []).filter(
        (item) =>
          ['created', 'queued'].includes(item.status) &&
          item.run_id !== queue.current &&
          item.id !== queue.current
      ),
      index = items.findIndex((item) => (item.run_id || item.id) === id),
      next = index + offset;
    if (index < 0 || next < 0 || next >= items.length) return;
    const ids = items.map((item) => item.run_id || item.id);
    [ids[index], ids[next]] = [ids[next], ids[index]];
    try {
      await api(ENDPOINTS.queueOrder(), { run_ids: ids }, 'PUT');
      await refreshQueue();
    } catch (error) {
      setErrors([error.message]);
    }
  };
  const stopQueue = async () => {
    if (!window.confirm('停止当前关键词队列？当前任务将取消，尚未开始的任务标记为跳过并保留输入与缓存。'))
      return;
    try {
      await api(ENDPOINTS.queueStop(), {});
      await refreshQueue();
      await refreshRecent('');
    } catch (error) {
      setErrors([error.message]);
    }
  };
  const continueQueue = async () => {
    try {
      await api(ENDPOINTS.queueContinue(), {});
      await Promise.all([refreshQueue(), refreshRecent('')]);
      if (state.runId) await readSnapshot(state.runId);
    } catch (error) {
      setErrors([error.message]);
    }
  };
  const rename = async (item) => {
    const id = item.run_id || item.id,
      name = window.prompt('任务名称', item.display_name || item.name || '关键词调研');
    if (!name?.trim()) return;
    try {
      await api(ENDPOINTS.run(id), { display_name: name.trim() }, 'PATCH');
      await refreshRecent('');
    } catch (error) {
      setErrors([error.message]);
    }
  };
  const hide = async (item, hidden) => {
    const id = item.run_id || item.id;
    try {
      await api(hidden ? ENDPOINTS.runUnhide(id) : ENDPOINTS.runHide(id), {});
      if (!hidden) {
        setRecent((current) => current.filter((value) => (value.run_id || value.id) !== id));
        setSelected((current) => current.filter((value) => value !== id));
        setQueueConfirmation(null);
      }
      await Promise.all([refreshRecent(''), refreshQueue()]);
    } catch (error) {
      setErrors([error.message]);
    }
  };
  const trash = async (item) => {
    const id = item.run_id || item.id;
    if (
      isActiveStatus(item.status) ||
      (['created', 'queued'].includes(item.status) &&
        queue.items.some((q) => (q.run_id || q.id) === id && q.current))
    )
      return setErrors(['运行中的任务不能移入回收站']);
    const contents = item.artifacts?.length
      ? item.artifacts.map((file) => file.name).join('、')
      : '任务输入、缓存、日志与已生成产物';
    if (
      !window.confirm(
        `确认将“${item.display_name || item.name || id}”及其运行目录移入 Windows 回收站？范围：${contents}。失败时会保留任务。`
      )
    )
      return;
    try {
      await callJson(ENDPOINTS.run(id), {}, 'DELETE');
      setRecent((current) => current.filter((value) => (value.run_id || value.id) !== id));
      setSelected((current) => current.filter((value) => value !== id));
      setQueueConfirmation(null);
      if (selectedTaskId === id) onNavigate('keyword/queue');
      await Promise.all([refreshRecent(''), refreshQueue()]);
    } catch (error) {
      setErrors(error.errors || [error.message]);
    }
  };
  const openDirectory = async (item) => {
    try {
      await api(ENDPOINTS.runDirectory(item.run_id || item.id), {});
    } catch (error) {
      setErrors([error.message]);
    }
  };

  const download = async (name) => {
    try {
      const response = await fetch(ENDPOINTS.runArtifact(state.runId, name));
      if (!response.ok) throw Error('文件下载失败');
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setErrors([error.message]);
    }
  };

  const invalidNodeGroups = form.groups.filter(
    (group) => group.mode === 'node' && parseNodeIds(group.nodeIdsText).length !== 1
  );
  const resumableQueue = queue.items.some((item) => ['queued', 'interrupted'].includes(item.status));

  const pendingQueueItems = pendingQueueCount(queue.items);
  const showProgress = state.progress && ['running', 'cancelling'].includes(state.status);
  const activityText = (item) => {
    const payload = item?.payload || {};
    return [item?.event_type?.replaceAll('_', ' '), payload.stage, payload.message || payload.line]
      .filter(Boolean)
      .join(' · ');
  };

  return (
    <div className="keyword-page">
      <header className="keyword-heading">
        <h1>关键词调研</h1>
        <nav className="keyword-tabs" aria-label="关键词任务">
          <button className={view === 'new' ? 'active' : ''} onClick={() => onNavigate('keyword')}>
            新建任务
          </button>
          <button className={view === 'queue' ? 'active' : ''} onClick={() => onNavigate('keyword/queue')}>
            任务记录{pendingQueueItems ? ' · ' + pendingQueueItems + ' 待执行' : ''}
          </button>
          {view === 'queue' && (
            <button
              aria-label="刷新任务列表"
              onClick={() => {
                refreshRecent('');
                refreshQueue();
              }}
            >
              <RefreshCw size={14} />
            </button>
          )}
        </nav>
      </header>

      {errors.length > 0 && (
        <div role="alert" className="keyword-errors">
          <div className="keyword-errors-head">
            <strong>有 {errors.length} 处需要处理</strong>
            <button onClick={() => setErrors([])}>
              <X size={15} />
            </button>
          </div>
          <ul>
            {errors.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        </div>
      )}
      {notice && (
        <p className="keyword-success" role="status">
          {notice}
        </p>
      )}

      <div className={'keyword-grid keyword-view-' + view}>
        {view === 'new' && (
          <section className="keyword-card">
            {form.groups.map((group, index) => (
              <GroupFields
                key={group.key}
                group={group}
                index={index}
                meta={meta}
                canRemove={form.groups.length > 1}
                onChange={(patch) => editGroup(group.key, patch)}
                onRemove={() =>
                  edit((current) => ({ groups: current.groups.filter((item) => item.key !== group.key) }))
                }
              />
            ))}
            <div className="button-row">
              <button
                onClick={() =>
                  edit((current) => ({
                    groups: [
                      ...current.groups,
                      {
                        key: 'g' + Date.now(),
                        marketplace: (meta && meta.marketplaces && meta.marketplaces[0]) || '',
                        mode: 'asin',
                        asinsText: '',
                        nodeIdsText: '',
                        nodeTopN: (meta && meta.node_top_n_options && meta.node_top_n_options[0]) || 50,
                      },
                    ],
                  }))
                }
              >
                <Plus size={14} />
                再加一个站点组
              </button>
            </div>
            <details className="keyword-advanced">
              <summary>高级选项 · 任务名称、月份、矩阵与模型</summary>
              <label className="settings-field">
                <span className="field-label">任务名称</span>
                <input
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="例如：核心词调研"
                />
              </label>
              <div className="keyword-group-grid">
                <label className="settings-field">
                  <span className="field-label">数据月份</span>
                  <input
                    aria-label="数据月份"
                    placeholder="202607（留空为执行当月）"
                    value={form.dataMonth}
                    onChange={(event) => edit(() => ({ dataMonth: event.target.value }))}
                  />
                  <small className="field-help">格式 yyyyMM，例如 202607。</small>
                </label>
                <label className="settings-field">
                  <span className="field-label">矩阵月份</span>
                  <input
                    aria-label="矩阵月份"
                    placeholder="留空跟随数据月份"
                    value={form.matrixMonth}
                    disabled={!form.matrixEnabled}
                    onChange={(event) => edit(() => ({ matrixMonth: event.target.value }))}
                  />
                  <small className="field-help">仅矩阵启用时提交，格式同为 yyyyMM。</small>
                </label>
              </div>
              <label className="checkline">
                <input
                  type="checkbox"
                  checked={form.matrixEnabled}
                  onChange={(event) => edit(() => ({ matrixEnabled: event.target.checked }))}
                />
                生成 ASIN × 关键词矩阵
              </label>
              <div className="keyword-group-grid">
                <label className="settings-field">
                  <span className="field-label">任务文本模型</span>
                  <select value={modelRef} onChange={(event) => selectModel(event.target.value)}>
                    {modelOptions.map((item) => (
                      <option key={item.ref} value={item.ref}>
                        {item.ref}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <small className="field-help">
                任务自动使用该服务在总设置中设为当前的 Key，并冻结模型和凭据编号。选择模型后须重新核算。
                <button className="text-link" onClick={() => onOpenSettings('models')}>
                  设置模型
                </button>
              </small>
            </details>
            <div className="button-row">
              <button
                className="primary"
                disabled={!!busy || !workspaceId || invalidNodeGroups.length > 0}
                onClick={countBudget}
              >
                {busy === 'plan' ? '正在核算…' : '核算调用量'}
              </button>
              <span className="field-help">仅估算，不取数</span>
              {!credential?.configured && (
                <button className="text-link" onClick={onSettings}>
                  配置 SellerSprite
                </button>
              )}
              {invalidNodeGroups.length > 0 && (
                <small className="keyword-input-warning">
                  Node 榜单模式下每个站点组必须填写且只填写一个 Node ID。
                </small>
              )}
            </div>
          </section>
        )}

        <div className="keyword-column">
          {view === 'new' && plan?.plan_hash && plan.plan_hash === form.planHash && (
            <section className="keyword-card keyword-confirm-card">
              <h3>预算与执行</h3>
              <p>
                任务：<b>{displayName.trim() || '关键词调研（自动命名）'}</b> · 预计{' '}
                {plan.budget?.planned_total ?? 0} 次 SellerSprite 调用。
              </p>
              <p className="field-help">
                选择下方动作后立即创建。开始执行会提交队列；仅保存会保持“已创建”状态。
              </p>
              <div className="button-row">
                <button
                  className="primary"
                  disabled={!workspaceId || busy || invalidNodeGroups.length > 0}
                  onClick={() => start('enqueue')}
                >
                  <Play size={14} />
                  确认并开始调研
                </button>
                <button
                  disabled={!workspaceId || busy || invalidNodeGroups.length > 0}
                  onClick={() => start('create')}
                >
                  仅保存任务
                </button>
              </div>
            </section>
          )}
          {view === 'new' && <BudgetCard plan={plan} />}

          {view === 'queue' && (
            <div className="keyword-workbench-split">
              <section className="keyword-task-list-pane keyword-card keyword-list">
                <div className="list-heading">
                  <div>
                    <h3>全局执行队列</h3>
                    <p>
                      {queue.current
                        ? '当前任务正在执行；其他任务会依次开始。'
                        : queue.dispatch_enabled
                          ? '队列已启动，任务会依次自动执行。'
                          : '入队后会自动开始；工作台重启后需手动继续。'}
                    </p>
                  </div>
                  {!queue.dispatch_enabled && !queue.current && resumableQueue && (
                    <button onClick={continueQueue}>继续待执行任务</button>
                  )}
                  {queue.dispatch_enabled && <button onClick={stopQueue}>停止队列</button>}
                </div>
                {queue.items.length ? (
                  queue.items.map((item, index) => {
                    const id = item.run_id || item.id;
                    return (
                      <div
                        className={'queue-item ' + (selectedTaskId === id ? 'selected' : '')}
                        key={id}
                        onClick={() => selectTask(id)}
                      >
                        <b>{index + 1}</b>
                        <button
                          onClick={(event) => {
                            event.stopPropagation();
                            selectTask(id);
                          }}
                        >
                          {item.display_name || id}
                        </button>
                        <small>
                          {LABEL[item.status] || item.status} · {item.stage || '等待执行'}
                        </small>
                        <button
                          disabled={!['created', 'queued'].includes(item.status) || id === queue.current}
                          onClick={(event) => {
                            event.stopPropagation();
                            reorder(id, -1);
                          }}
                        >
                          ↑
                        </button>
                        <button
                          disabled={!['created', 'queued'].includes(item.status) || id === queue.current}
                          onClick={(event) => {
                            event.stopPropagation();
                            reorder(id, 1);
                          }}
                        >
                          ↓
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <p className="field-help">队列为空。</p>
                )}
                <h3>
                  任务记录{' '}
                  <label className="checkline">
                    <input
                      type="checkbox"
                      checked={showHidden}
                      onChange={(event) => setShowHidden(event.target.checked)}
                    />
                    显示隐藏任务
                  </label>
                </h3>
                <button disabled={!selected.length || busy === 'queue'} onClick={() => enqueue(selected)}>
                  核对所选任务
                </button>
                {queueConfirmation && (
                  <section className="keyword-confirm-card" role="group" aria-label="排队确认">
                    <h4>确认开始 {queueConfirmation.ids.length} 项任务</h4>
                    <ol>
                      {queueConfirmation.names.map((name, index) => (
                        <li key={queueConfirmation.ids[index]}>{name}</li>
                      ))}
                    </ol>
                    <p>合计预算：{queueConfirmation.total} 次取数调用。确认后按当前队列顺序执行。</p>
                    <div className="button-row">
                      <button className="primary" disabled={busy === 'queue'} onClick={confirmEnqueue}>
                        确认并开始执行
                      </button>
                      <button disabled={busy === 'queue'} onClick={() => setQueueConfirmation(null)}>
                        取消
                      </button>
                    </div>
                  </section>
                )}
                {!recent.length && <p className="field-help">暂无任务记录</p>}
                {recent.map((item) => {
                  const id = item.run_id || item.id;
                  return (
                    <article
                      className={'keyword-task-row ' + (selectedTaskId === id ? 'selected' : '')}
                      key={id}
                      onClick={() => selectTask(id)}
                    >
                      <input
                        type="checkbox"
                        aria-label={'选择任务 ' + (item.display_name || id)}
                        checked={selected.includes(id)}
                        disabled={!canQueueStatus(item.status)}
                        onClick={(event) => event.stopPropagation()}
                        onChange={() => {
                          setQueueConfirmation(null);
                          setSelected((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]));
                        }}
                      />
                      <span className={'keyword-state ' + item.status}>
                        {LABEL[item.status] || item.status}
                      </span>
                      <button
                        onClick={(event) => {
                          event.stopPropagation();
                          selectTask(id);
                        }}
                      >
                        {item.display_name || id}
                      </button>
                      <small>
                        {item.marketplaces?.join('、') || item.marketplace || '—'} · {item.asin_count ?? 0}{' '}
                        ASIN / {item.node_count ?? 0} Node · {item.created_at || '—'} ·{' '}
                        {projects.find((p) => p.id === item.workspace_id)?.name || '未关联项目'}
                      </small>
                      <details className="task-actions" onClick={(event) => event.stopPropagation()}>
                        <summary>更多操作</summary>
                        <button
                          onClick={(event) => {
                            event.stopPropagation();
                            rename(item);
                          }}
                        >
                          重命名
                        </button>
                        <button
                          onClick={(event) => {
                            event.stopPropagation();
                            hide(item, !!item.hidden);
                          }}
                        >
                          {item.hidden ? '恢复' : '隐藏'}
                        </button>
                        <button
                          onClick={(event) => {
                            event.stopPropagation();
                            openDirectory(item);
                          }}
                        >
                          打开目录
                        </button>
                        <button
                          disabled={isActiveStatus(item.status)}
                          onClick={(event) => {
                            event.stopPropagation();
                            trash(item);
                          }}
                        >
                          移入回收站
                        </button>
                      </details>
                      {['failed', 'cancelled', 'interrupted'].includes(item.status) && (
                        <button
                          onClick={(event) => {
                            event.stopPropagation();
                            enqueue([id]);
                          }}
                        >
                          缓存续跑
                        </button>
                      )}
                    </article>
                  );
                })}
                {nextCursor && <button onClick={() => refreshRecent(nextCursor, true)}>加载更多任务</button>}
              </section>
              <section className="keyword-process-pane keyword-card">
                {state.runId ? (
                  <>
                    <h3>
                      {recent.find((x) => (x.run_id || x.id) === state.runId)?.display_name ||
                        queue.items.find((x) => (x.run_id || x.id) === state.runId)?.display_name ||
                        '任务详情'}{' '}
                      · {LABEL[state.status] || state.status}
                    </h3>
                    {showProgress ? (
                      <div className="keyword-progress">
                        <b>{state.progress.stage || state.stage || '执行中'}</b>
                        <span>
                          {state.progress.done ?? '—'}
                          {state.progress.total !== null && state.progress.total !== undefined
                            ? ' / ' + state.progress.total
                            : ''}{' '}
                          {state.progress.unit || ''}
                        </span>
                        {state.progress.total > 0 ? (
                          <div className="keyword-bar">
                            <i
                              style={{
                                width:
                                  Math.min(
                                    100,
                                    Math.round((state.progress.done / state.progress.total) * 100)
                                  ) + '%',
                              }}
                            />
                          </div>
                        ) : null}
                        {state.progress.message && <small>{state.progress.message}</small>}
                      </div>
                    ) : (
                      !isTerminalStatus(state.status) && (
                        <p>当前阶段：{state.stage || state.message || '等待任务更新'}</p>
                      )
                    )}
                    <h4>调研结果</h4>
                    {state.artifacts.length ? (
                      state.artifacts.map((item) => (
                        <div className="keyword-artifact" key={item.name}>
                          <span>{item.name}</span>
                          <small>{bytesText(item.bytes)}</small>
                          <button onClick={() => download(item.name)}>
                            <Download size={14} />
                            下载
                          </button>
                        </div>
                      ))
                    ) : (
                      <p className="field-help">暂无可下载的结果。</p>
                    )}
                    {state.error && <p className="keyword-error">{state.error}</p>}
                    <div className="button-row">
                      <button onClick={() => readSnapshot(state.runId)}>刷新详情</button>
                      {isActiveStatus(state.status) && <button onClick={cancel}>取消任务</button>}
                      {['failed', 'cancelled', 'interrupted'].includes(state.status) && (
                        <button onClick={() => enqueue([state.runId])}>缓存续跑</button>
                      )}
                      <button
                        onClick={() =>
                          openDirectory(
                            recent.find((x) => (x.run_id || x.id) === state.runId) || { run_id: state.runId }
                          )
                        }
                      >
                        打开目录
                      </button>
                    </div>
                    <details key={state.runId}>
                      <summary>
                        所属项目 · {projects.find((p) => p.id === state.workspaceId)?.name || '未关联'}
                      </summary>
                      <label className="settings-field">
                        <span className="field-label">所属项目</span>
                        <select
                          aria-label="所属项目"
                          value={state.workspaceId || ''}
                          disabled={isActiveStatus(state.status)}
                          onChange={(event) => linkProject(event.target.value)}
                        >
                          <option value="">未关联</option>
                          {projects.map((project) => (
                            <option key={project.id} value={project.id}>
                              {project.name}
                            </option>
                          ))}
                        </select>
                        <small className="field-help">
                          未关联的历史任务可在此手动归档到项目。执行中的任务不可修改。
                        </small>
                      </label>
                    </details>
                    <details>
                      <summary>任务活动与执行阶段</summary>
                      <p>
                        阶段：{state.stage || '—'} · 队列位置：{state.queuePosition ?? '—'} · 尝试：
                        {state.attempt ?? 0}
                      </p>
                      <h4>最近活动</h4>
                      <div className="recent-activity">
                        {summarizeActivity(state.recentActivity).length ? (
                          summarizeActivity(state.recentActivity).map((item, index) => (
                            <p key={item.sequence || index}>
                              <time>{item.at ? new Date(item.at).toLocaleTimeString() : ''}</time>
                              {item.text}
                            </p>
                          ))
                        ) : (
                          <p>{state.progress?.message || state.message || '暂无活动记录'}</p>
                        )}
                      </div>
                      <ol className="keyword-timeline">
                        {state.timeline.map((item, index) => (
                          <li key={index} className={item.status}>
                            <b>{item.stage}</b>
                            <span>{item.message || item.status}</span>
                            <small>{item.at || item.finished_at || ''}</small>
                          </li>
                        ))}
                      </ol>
                    </details>
                    <details className="keyword-log">
                      <summary>完整过程日志 · {state.log.length} 条</summary>
                      {state.log.map((item) => (
                        <p key={item.sequence}>
                          <span>{item.sequence}</span>
                          {item.line}
                        </p>
                      ))}
                    </details>
                  </>
                ) : (
                  <>
                    <h3>选择一个任务</h3>
                    <p className="field-help">点击左侧队列或任务查看状态、进度、活动和产物。</p>
                  </>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
