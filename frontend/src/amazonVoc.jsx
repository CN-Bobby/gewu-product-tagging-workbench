import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import { useTaskDraft } from './workbenchDraft';
import {
  scopedAmazonItems,
  amazonHistoryItems,
  attachAmazonRunWorkspace,
  reviewsVocPath,
} from './amazonReviewsVocState';
import {
  hasAmazonVocArtifacts,
  amazonVocEndpoints as ENDPOINTS,
  buildAmazonVocRunForm,
} from './amazonVocState';
import { defaultCredential, STATUS } from './voc/presentation';
import { pollOwnedTask } from './pollOwnedTask';
import { formPost } from './api';
import { CircleAlert, CheckCircle2 } from 'lucide-react';
import { VocInput } from './voc/VocInput';
import { VocHistory } from './voc/VocHistory';
import { VocProgress } from './voc/VocProgress';
const providersOf = (settings) => settings?.providers || [];
const modelsOf = (settings) =>
  providersOf(settings).flatMap((provider) =>
    (provider.model_refs || []).map((ref) => ({ ref, provider: provider.name }))
  );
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
  const activeRun = useRef(runId);
  activeRun.current = runId;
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
  const refreshRuns = useCallback(
    async (knownProjects) => {
      const generation = ++requestRef.current;
      const [value, projectList] = await Promise.all([
        api(ENDPOINTS.runs(), undefined, 'GET'),
        knownProjects ?? api(ENDPOINTS.projects(), undefined, 'GET'),
      ]);
      const list = amazonHistoryItems(attachAmazonRunWorkspace(value, projectList), workspaceId);
      if (generation === requestRef.current)
        setRuns((current) => {
          const detail = current.find((item) => item.id === activeRun.current);
          return detail ? [detail, ...list.filter((item) => item.id !== detail.id)] : list;
        });
      return list;
    },
    [api, workspaceId]
  );
  useEffect(() => {
    let alive = true;
    const projectsRequest = api(ENDPOINTS.projects(), undefined, 'GET');
    refreshRuns(projectsRequest).catch((e) => {
      if (alive) setError(e.message);
    });
    (async () => {
      setLoading(true);
      try {
        const [config, projectList] = await Promise.all([
          api(ENDPOINTS.settings(), undefined, 'GET'),
          projectsRequest,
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
      requestRef.current++;
    };
  }, [api, refreshRuns]);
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
    if (busy) return;
    return pollOwnedTask({
      load: () => api(ENDPOINTS.run(runId)),
      id: runId,
      workspaceId,
      onWorkspaceChange,
      update: setRuns,
      setError,
      delay: 2200,
    });
  }, [api, runId, workspaceId, onWorkspaceChange, busy]);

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
      const value = await formPost(ENDPOINTS.projectRuns(projectId), body);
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
          <VocInput
            projectId={projectId}
            setProjectId={setProjectId}
            scopedProjects={scopedProjects}
            projectName={projectName}
            setProjectName={setProjectName}
            category={category}
            setCategory={setCategory}
            marketplace={marketplace}
            setMarketplace={setMarketplace}
            country={country}
            setCountry={setCountry}
            language={language}
            setLanguage={setLanguage}
            busy={busy}
            workspaceId={workspaceId}
            createProject={createProject}
            setError={setError}
            setFile={setFile}
            setNeedsFile={setNeedsFile}
            file={file}
            needsFile={needsFile}
            model={model}
            setModel={setModel}
            setCredentialId={setCredentialId}
            settings={settings}
            modelOptions={modelOptions}
            loading={loading}
            onOpenSettings={onOpenSettings}
            credentialId={credentialId}
            start={start}
          />
        )}
        {route?.view === 'history' && <VocHistory runs={runs} onNavigate={onNavigate} loading={loading} />}
        {route?.view === 'run' && (
          <VocProgress
            refreshRuns={refreshRuns}
            setError={setError}
            selected={selected}
            stage={stage}
            reportReady={reportReady}
            act={act}
            busy={busy}
            canRetry={canRetry}
            loadEvents={loadEvents}
            canEdit={canEdit}
            eventIndex={eventIndex}
            changeEventIndex={changeEventIndex}
            events={events}
            eventJson={eventJson}
            setEventJson={setEventJson}
            note={note}
            setNote={setNote}
            saveEvent={saveEvent}
          />
        )}
      </div>
    </main>
  );
}
