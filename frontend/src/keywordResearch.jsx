import React, { useRef, useEffect, useState, useReducer } from 'react';
import { useTaskDraft } from './workbenchDraft';
import {
  initialKeywordForm,
  keywordReducer,
  initialKeywordState,
  ENDPOINTS,
  SSE_EVENT_NAME,
  isTerminalEvent,
  isTerminalStatus,
  buildRunRequest,
  validQueueSelection,
  isCurrentRunSnapshot,
  isActiveStatus,
  parseNodeIds,
  pendingQueueCount,
} from './keywordState';
import { primaryCredentialForModel } from './modelCredential';
import { mergeTaskPage } from './workbenchFlow';
import { canQueueStatus } from './keyword/presentation';
import { downloadTaskFile } from './downloadTaskFile';
import { RefreshCw, X } from 'lucide-react';
import { KeywordForm } from './keyword/KeywordForm';
import { BudgetConfirmation } from './keyword/BudgetConfirmation';
import { KeywordQueue } from './keyword/KeywordQueue';
import { KeywordResults } from './keyword/KeywordResults';
import './keywordResearch.css';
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
  const latest = useRef(state);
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
      const counted = await api(ENDPOINTS.plan(), {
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
      const created = await api(ENDPOINTS.runs(), {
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
      await api(ENDPOINTS.queue(), { run_ids: latest.valid });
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
      await api(ENDPOINTS.run(id), {}, 'DELETE');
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
      await downloadTaskFile(ENDPOINTS.runArtifact(state.runId, name), name);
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
          <KeywordForm
            form={form}
            meta={meta}
            editGroup={editGroup}
            edit={edit}
            displayName={displayName}
            setDisplayName={setDisplayName}
            modelRef={modelRef}
            selectModel={selectModel}
            modelOptions={modelOptions}
            onOpenSettings={onOpenSettings}
            busy={busy}
            workspaceId={workspaceId}
            invalidNodeGroups={invalidNodeGroups}
            countBudget={countBudget}
            credential={credential}
            onSettings={onSettings}
          />
        )}

        <div className="keyword-column">
          {view === 'new' && plan?.plan_hash && plan.plan_hash === form.planHash && (
            <BudgetConfirmation
              displayName={displayName}
              plan={plan}
              workspaceId={workspaceId}
              busy={busy}
              invalidNodeGroups={invalidNodeGroups}
              start={start}
            />
          )}
          {view === 'new' && <BudgetCard plan={plan} />}

          {view === 'queue' && (
            <div className="keyword-workbench-split">
              <KeywordQueue
                queue={queue}
                resumableQueue={resumableQueue}
                continueQueue={continueQueue}
                stopQueue={stopQueue}
                selectedTaskId={selectedTaskId}
                selectTask={selectTask}
                reorder={reorder}
                showHidden={showHidden}
                setShowHidden={setShowHidden}
                selected={selected}
                busy={busy}
                enqueue={enqueue}
                queueConfirmation={queueConfirmation}
                confirmEnqueue={confirmEnqueue}
                setQueueConfirmation={setQueueConfirmation}
                recent={recent}
                setSelected={setSelected}
                projects={projects}
                rename={rename}
                hide={hide}
                openDirectory={openDirectory}
                trash={trash}
                nextCursor={nextCursor}
                refreshRecent={refreshRecent}
              />
              <KeywordResults
                state={state}
                recent={recent}
                queue={queue}
                showProgress={showProgress}
                download={download}
                readSnapshot={readSnapshot}
                cancel={cancel}
                enqueue={enqueue}
                openDirectory={openDirectory}
                projects={projects}
                linkProject={linkProject}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
