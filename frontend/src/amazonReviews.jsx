import { primaryCredentialForModel } from './modelCredential';
import React, { useState, useRef, useMemo, useCallback, useEffect } from 'react';
import { useTaskDraft } from './workbenchDraft';
import { API } from './reviews/presentation';
import { amazonHistoryItems, reviewsVocPath } from './amazonReviewsVocState';
import {
  amazonVocRunHash,
  parseAmazonReviewInput,
  amazonReviewsWorkflowCopy,
  canStartAmazonReviewsVoc,
  buildAmazonReviewsVocHandoffRequest,
} from './amazonReviewsState';
import { pollOwnedTask } from './pollOwnedTask';
import { CircleAlert, CheckCircle2 } from 'lucide-react';
import { ReviewForm } from './reviews/ReviewForm';
import { ReviewHistory } from './reviews/ReviewHistory';
import { ReviewResults } from './reviews/ReviewResults';

function providersFrom(settings) {
  if (Array.isArray(settings?.providers)) return settings.providers;
  if (Array.isArray(settings?.model_settings?.providers)) return settings.model_settings.providers;
  if (Array.isArray(settings?.models?.providers)) return settings.models.providers;
  return [];
}
function settingsOptions(settings) {
  const providers = providersFrom(settings),
    options = providers
      .flatMap((provider) => (provider.model_refs || []).map((ref) => ({ ref, provider: provider.name })))
      .filter((x) => x.ref);
  if (options.length) return options;
  const raw = settings?.models || settings?.available_models || [];
  return Array.isArray(raw)
    ? raw
        .map((item) =>
          typeof item === 'string'
            ? { ref: item, provider: item.split('/')[0] }
            : {
                ref: item.ref || item.model || item.model_ref,
                provider:
                  item.provider || item.provider_name || String(item.ref || item.model || '').split('/')[0],
              }
        )
        .filter((x) => x.ref)
    : [];
}
function defaultCredential(settings, model) {
  return primaryCredentialForModel(settings, model);
}
function jobProgress(job) {
  const progress = job?.progress || {};
  const total =
    Number(progress.total ?? job?.total ?? job?.asin_count ?? job?.items?.length ?? job?.asins?.length) || 0;
  const done =
    Number(progress.done ?? progress.completed ?? job?.completed ?? job?.processed ?? job?.completed_count) ||
    0;
  return {
    done,
    total,
    pct: total ? Math.min(100, Math.round((done / total) * 100)) : 0,
    label: progress.message || job?.stage_label || job?.stage || '',
  };
}
function jobItems(job) {
  return Array.isArray(job?.items)
    ? job.items
    : Array.isArray(job?.asins)
      ? job.asins
      : Array.isArray(job?.products)
        ? job.products
        : [];
}
export function AmazonReviews({
  api,
  onNavigate,
  onOpenSettings,
  onWorkspaceChange,
  onSubmitted,
  route,
  workflowMode = 'reviews_only',
  translateEnabled = true,
  workspaceId = '',
  forceRefresh = false,
}) {
  const [settings, setSettings] = useState(null),
    [model, setModel] = useTaskDraft(workspaceId, 'reviews.model', ''),
    [credentialId, setCredentialId] = useState('');
  const [mode, setMode] = useTaskDraft(workspaceId, 'reviews.mode', 'asins'),
    [site, setSite] = useTaskDraft(workspaceId, 'reviews.site', 'US'),
    [collectionSource, setCollectionSource] = useTaskDraft(workspaceId, 'reviews.source', 'auto'),
    [nodeId, setNodeId] = useTaskDraft(workspaceId, 'reviews.node', ''),
    [rankLimit, setRankLimit] = useTaskDraft(workspaceId, 'reviews.limit', 50),
    [asinText, setAsinText] = useTaskDraft(workspaceId, 'reviews.asin', '');
  const [jobs, setJobs] = useState([]),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [handoffPendingId, setHandoffPendingId] = useState('');
  const handoffPendingRef = useRef(''),
    autoJobRef = useRef(''),
    jobsRequest = useRef(0);
  const activeJob = useRef('');
  activeJob.current = route?.runId || '';
  const modelOptions = useMemo(() => settingsOptions(settings), [settings]);
  const sorftimeReady = Boolean(settings?.sorftime?.key_configured);
  const brightdataReady = Boolean(settings?.brightdata?.key_configured);
  const effectiveSource = site === 'US' ? collectionSource : 'sorftime';
  const sorftimeNeeded =
    effectiveSource === 'sorftime' ||
    effectiveSource === 'auto' ||
    (mode !== 'asins' && effectiveSource !== 'brightdata');
  const brightdataNeeded = effectiveSource === 'brightdata';
  const brightdataModeUnsupported = brightdataNeeded && mode !== 'asins';

  const refreshJobs = useCallback(async () => {
    const request = ++jobsRequest.current;
    const value = await api(`${API}/jobs`, undefined, 'GET');
    if (request !== jobsRequest.current) return [];
    const list = Array.isArray(value)
      ? value
      : Array.isArray(value?.jobs)
        ? value.jobs
        : Array.isArray(value?.items)
          ? value.items
          : [];
    setJobs((current) => {
      const visible = amazonHistoryItems(list, workspaceId);
      const detail = current.find((item) => item.id === activeJob.current);
      return detail ? [detail, ...visible.filter((item) => item.id !== detail.id)] : visible;
    });
    return list;
  }, [api, workspaceId]);
  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const [value] = await Promise.all([api(`${API}/settings`, undefined, 'GET'), refreshJobs()]);
        if (!alive) return;
        setSettings(value);
        const options = settingsOptions(value);
        const initial = options.some((item) => item.ref === model)
          ? model
          : String(value?.default_model || value?.defaults?.[0] || options[0]?.ref || '');
        setModel(initial);
        setCredentialId(
          defaultCredential(value, initial) ||
            (initial === value?.default_model ? value?.default_credential_id : '') ||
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
  }, [api, refreshJobs]);
  const chooseModel = (value) => {
    setModel(value);
    setCredentialId(defaultCredential(settings, value));
  };
  const selectedId = route?.view === 'run' ? route.runId : '';
  const selected = jobs.find((job) => job.id === selectedId) || null;
  const historyJobs = jobs.filter((job) => (job.workflow_mode || 'reviews_only') === workflowMode);
  useEffect(() => {
    const runId = selected?.voc_handoff?.run_id;
    if (workflowMode !== 'combined' || !runId || autoJobRef.current !== selected?.id) return;
    autoJobRef.current = '';
    onNavigate?.(
      amazonVocRunHash(runId),
      '评论采集已完成，VOC 已自动启动；如分析失败，可在该 VOC 任务中直接重试。'
    );
  }, [workflowMode, selected?.id, selected?.voc_handoff?.run_id, onNavigate]);

  useEffect(() => {
    if (!selectedId) {
      autoJobRef.current = '';
      return undefined;
    }
    if (autoJobRef.current !== selectedId) autoJobRef.current = '';
    if (busy) return;
    return pollOwnedTask({
      load: () => api(`${API}/jobs/${encodeURIComponent(selectedId)}`),
      id: selectedId,
      workspaceId,
      onWorkspaceChange,
      update: setJobs,
      setError,
      delay: 2500,
    });
  }, [api, selectedId, workspaceId, onWorkspaceChange, busy]);

  const parsedInput = useMemo(
    () =>
      parseAmazonReviewInput(asinText, {
        allowWootReviewLinks: site === 'US' && (collectionSource === 'woot' || collectionSource === 'auto'),
      }),
    [asinText, site, collectionSource]
  );
  const parsedAsins = parsedInput.asins,
    invalidAsins = parsedInput.invalid;
  const wootRankedUnsupported = mode === 'ranked' && effectiveSource === 'woot';
  const canSubmit =
    !!workspaceId &&
    !wootRankedUnsupported &&
    !brightdataModeUnsupported &&
    (!sorftimeNeeded || sorftimeReady) &&
    (!brightdataNeeded || brightdataReady) &&
    (!translateEnabled || (!!model && !!credentialId)) &&
    !busy &&
    ((mode === 'ranked' && !!nodeId.trim()) ||
      (mode === 'asins' && parsedAsins.length > 0 && !invalidAsins.length) ||
      (mode === 'node_asins' && !!nodeId.trim() && parsedAsins.length > 0 && !invalidAsins.length));
  const workflowCopy = amazonReviewsWorkflowCopy({ translateEnabled, workflowMode });
  const start = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError('');
    setNotice('');
    if (effectiveSource === 'brightdata') {
      const maxRecords = parsedAsins.length * 20;
      const accepted = window.confirm(
        `本次将调用 Bright Data 采集 ${parsedAsins.length} 个美国站 ASIN，每个最多返回 20 条，最多 ${maxRecords} 条评论。服务商可能按成功返回的评论计费；额度和实际费用以 Bright Data 账户为准。是否继续？`
      );
      if (!accepted) {
        setBusy(false);
        return;
      }
    }
    const body = {
      mode,
      site,
      model,
      credential_id: credentialId,
      workflow_mode: workflowMode,
      translate_enabled: translateEnabled,
      workspace_id: workspaceId,
      force_refresh: forceRefresh,
      auto_voc_policy: workflowMode === 'combined' ? 'any_exported' : 'none',
    };
    body.collection_source = effectiveSource;
    if (mode === 'ranked') {
      body.node_id = nodeId.trim();
      body.rank_limit = Number(rankLimit);
    }
    if (mode === 'asins') {
      body.asins = parsedAsins;
      if (Object.keys(parsedInput.wootReviewUrls).length) body.woot_review_urls = parsedInput.wootReviewUrls;
    }
    if (mode === 'node_asins') {
      body.node_id = nodeId.trim();
      body.asins = parsedAsins;
      if (Object.keys(parsedInput.wootReviewUrls).length) body.woot_review_urls = parsedInput.wootReviewUrls;
    }
    try {
      const created = await api(`${API}/jobs`, body);
      setJobs((items) => [created, ...items.filter((job) => job.id !== created.id)]);
      autoJobRef.current = workflowMode === 'combined' ? created.id : '';
      onSubmitted?.();
      onNavigate?.(reviewsVocPath(workflowMode, 'run', created.id), '评论任务已提交，正在更新进度。');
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
    setNotice('');
    try {
      const updated = await api(`${API}/jobs/${encodeURIComponent(selected.id)}/${action}`, {});
      setJobs((items) => items.map((job) => (job.id === updated.id ? updated : job)));
      setNotice(action === 'cancel' ? '已请求取消任务。' : '已提交重试。');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const sendToVoc = async () => {
    if (!canStartAmazonReviewsVoc(selected, handoffPendingRef.current)) return;
    handoffPendingRef.current = selected.id;
    setHandoffPendingId(selected.id);
    setError('');
    setNotice('');
    try {
      const request = buildAmazonReviewsVocHandoffRequest(selected.id);
      const value = await api(request.path, request.body);
      if (activeJob.current !== selected.id) return;
      if (!value?.run?.id || !value?.source_job)
        throw new Error('VOC 服务未返回已创建的任务信息，请刷新后检查任务状态。');
      setJobs((items) =>
        items.map((job) => (job.id === selected.id ? { ...job, ...value.source_job } : job))
      );
      const message = value.duplicate
        ? '已存在对应的 Amazon VOC 任务，正在打开该任务。'
        : '评论 Excel 已核对并提交，正在打开 Amazon VOC 任务。';
      setNotice(message);
      onNavigate?.(amazonVocRunHash(value.run.id), message);
    } catch (e) {
      setError(e.message);
    } finally {
      handoffPendingRef.current = '';
      setHandoffPendingId('');
    }
  };
  const progress = selected ? jobProgress(selected) : { done: 0, total: 0, pct: 0, label: '' },
    items = selected ? jobItems(selected) : [];
  const status = selected?.status || '';
  const canCancel =
    !!selected && ['queued', 'running', 'collecting', 'translating', 'created', 'pending'].includes(status);
  const canRetry =
    !!selected &&
    (['paused', 'interrupted', 'completed_with_errors', 'partial', 'failed', 'cancelled'].includes(status) ||
      Number(selected.retryable) > 0);
  const canDownload =
    !!selected &&
    (selected.can_download ||
      selected.download_ready ||
      ['completed', 'completed_with_errors', 'partial'].includes(status));
  const errors = selected ? (Array.isArray(selected.errors) ? selected.errors : []) : [];
  return (
    <main className="amazon-reviews-page">
      {error && (
        <div className="ar-banner error" role="alert">
          <CircleAlert size={16} />
          <span>{error}</span>
          <button onClick={() => setError('')} aria-label="关闭错误">
            ×
          </button>
        </div>
      )}
      {notice && (
        <div className="ar-banner notice">
          <CheckCircle2 size={16} />
          {notice}
        </div>
      )}
      <div className="ar-layout">
        {route?.view === 'new' && (
          <ReviewForm
            workflowCopy={workflowCopy}
            mode={mode}
            setMode={setMode}
            site={site}
            setSite={setSite}
            rankLimit={rankLimit}
            setRankLimit={setRankLimit}
            nodeId={nodeId}
            setNodeId={setNodeId}
            effectiveSource={effectiveSource}
            asinText={asinText}
            setAsinText={setAsinText}
            parsedAsins={parsedAsins}
            invalidAsins={invalidAsins}
            collectionSource={collectionSource}
            setCollectionSource={setCollectionSource}
            translateEnabled={translateEnabled}
            model={model}
            chooseModel={chooseModel}
            modelOptions={modelOptions}
            loading={loading}
            wootRankedUnsupported={wootRankedUnsupported}
            brightdataModeUnsupported={brightdataModeUnsupported}
            credentialId={credentialId}
            onOpenSettings={onOpenSettings}
            sorftimeNeeded={sorftimeNeeded}
            sorftimeReady={sorftimeReady}
            brightdataNeeded={brightdataNeeded}
            brightdataReady={brightdataReady}
            canSubmit={canSubmit}
            start={start}
            busy={busy}
            workflowMode={workflowMode}
          />
        )}
        {route?.view === 'history' && (
          <ReviewHistory historyJobs={historyJobs} onNavigate={onNavigate} workflowMode={workflowMode} />
        )}
        {route?.view === 'run' && (
          <ReviewResults
            refreshJobs={refreshJobs}
            setError={setError}
            selected={selected}
            status={status}
            progress={progress}
            mode={mode}
            site={site}
            errors={errors}
            onNavigate={onNavigate}
            canCancel={canCancel}
            act={act}
            busy={busy}
            canRetry={canRetry}
            canDownload={canDownload}
            workflowMode={workflowMode}
            sendToVoc={sendToVoc}
            handoffPendingId={handoffPendingId}
            items={items}
            loading={loading}
          />
        )}
      </div>
      <footer className="ar-footer">{workflowCopy.footer}</footer>
    </main>
  );
}
