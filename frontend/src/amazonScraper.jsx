import {
  amazonRouteSelection,
  amazonPollIsCurrent,
  mergeAmazonJobList,
  amazonJobInWorkspace,
  amazonInputSnapshot,
  amazonPreviewMatches,
  optimisticAmazonCancel,
  rollbackAmazonCancel,
} from './amazonScraperState.js';
import { useTaskDraft } from './workbenchDraft';
import React, { useState, useRef, useCallback, useEffect } from 'react';
import { downloadTaskFile } from './downloadTaskFile';
import { RefreshCw } from 'lucide-react';
import { ImageInput } from './images/ImageInput';
import { ImageHistory } from './images/ImageHistory';
import { ImageProgress } from './images/ImageProgress';
import './amazonScraper.css';
import './amazonScraperLayout.css';
export function AmazonScraper({
  api,
  workspaceId = '',
  route = { view: 'new' },
  onNavigate,
  onWorkspaceChange,
}) {
  const view = route.view || 'new',
    selected = amazonRouteSelection(route);
  const [form, setForm] = useTaskDraft(workspaceId, 'amazon.images', {
    input: '',
    marketplace: 'US',
    profile: 'balanced',
  });
  const { input, marketplace, profile } = form;
  const setInput = (value) => setForm((f) => ({ ...f, input: value })),
    setMarketplace = (value) => setForm((f) => ({ ...f, marketplace: value })),
    setProfile = (value) => setForm((f) => ({ ...f, profile: value }));
  const [runtime, setRuntime] = useState(null);
  const [preview, setPreview] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [downloading, setDownloading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pollCycle, setPollCycle] = useState(0);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const pollEpochRef = useRef(new Map());
  const previewRequestRef = useRef(0);
  const loadRuntime = useCallback(async () => {
    try {
      setRuntime(await api('/api/amazon-scraper/runtime', undefined, 'GET'));
    } catch (e) {
      setRuntime({ available: false, message: '无法检查浏览器，请重试。' });
      throw e;
    }
  }, [api]);
  const loadJobs = useCallback(async () => {
    const query = workspaceId ? '?workspace_id=' + encodeURIComponent(workspaceId) : '';
    const values = await api('/api/amazon-scraper/jobs' + query, undefined, 'GET');
    setJobs(values);
  }, [api, workspaceId]);
  const selectJob = (id) => onNavigate?.('amazon-scraper/run/' + encodeURIComponent(id));
  const advancePollEpoch = (id) => {
    const epoch = (pollEpochRef.current.get(id) || 0) + 1;
    pollEpochRef.current.set(id, epoch);
    setPollCycle((value) => value + 1);
    return epoch;
  };
  useEffect(() => {
    loadRuntime().catch((e) => setError(e.message));
  }, [loadRuntime]);
  useEffect(() => {
    if (view !== 'history') return;
    let live = true;
    setJobs([]);
    const query = workspaceId ? '?workspace_id=' + encodeURIComponent(workspaceId) : '';
    api('/api/amazon-scraper/jobs' + query, undefined, 'GET')
      .then((values) => {
        if (live) setJobs(values);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [view, workspaceId, api]);
  useEffect(() => {
    setPreview(null);
    setError('');
    setNotice('');
    setBusy(false);
    setPreviewBusy(false);
    previewRequestRef.current++;
  }, [workspaceId, view]);
  useEffect(() => {
    if (!selected) return;
    let alive = true;
    const ticket = { jobId: selected, generation: pollEpochRef.current.get(selected) || 0 };
    const refresh = async () => {
      try {
        const job = await api('/api/amazon-scraper/jobs/' + selected, undefined, 'GET');
        if (
          alive &&
          amazonPollIsCurrent(ticket, selectedRef.current, pollEpochRef.current.get(selected) || 0)
        )
          setJobs((xs) => mergeAmazonJobList(xs, [job]));
      } catch (e) {
        if (
          alive &&
          amazonPollIsCurrent(ticket, selectedRef.current, pollEpochRef.current.get(selected) || 0)
        )
          setError(e.message);
      }
    };
    refresh();
    const timer = setInterval(() => {
      const job = jobsRef.current.find((j) => j.id === selected);
      if (!job || ['queued', 'running', 'cancelling'].includes(job.status)) refresh();
    }, 2500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [selected, pollCycle, api, workspaceId]);
  useEffect(() => {
    const job = jobs.find((j) => j.id === selected);
    if (job) onWorkspaceChange?.(job.workspace_id);
  }, [jobs, selected, workspaceId, onWorkspaceChange]);
  const current = jobs.find((x) => x.id === selected && amazonJobInWorkspace(x, workspaceId)) || null;
  const snapshot = amazonInputSnapshot(input, marketplace, profile);
  const validPreview = amazonPreviewMatches(preview, snapshot) ? preview : null;
  const invalidatePreview = () => {
    previewRequestRef.current += 1;
    setPreview(null);
    setPreviewBusy(false);
  };
  const runPreview = async () => {
    const request = ++previewRequestRef.current;
    const requested = amazonInputSnapshot(input, marketplace, profile);
    setPreviewBusy(true);
    setError('');
    setNotice('');
    try {
      const value = await api('/api/amazon-scraper/preview', requested);
      if (request !== previewRequestRef.current) return;
      setPreview({ snapshot: requested, result: value });
      if (value.invalid?.length) setNotice(`有 ${value.invalid.length} 条输入无法识别，请检查后再开始。`);
    } catch (e) {
      if (request === previewRequestRef.current) setError(e.message);
    } finally {
      if (request === previewRequestRef.current) setPreviewBusy(false);
    }
  };
  const start = async () => {
    if (!workspaceId || !validPreview?.result?.items?.length) return;
    const frozen = validPreview.snapshot;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const job = await api('/api/amazon-scraper/jobs', { ...frozen, workspace_id: workspaceId });
      setJobs((xs) => mergeAmazonJobList(xs, [job]));
      selectJob(job.id);
      setPreview(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    if (!current) return;
    setDownloading(true);
    setError('');
    try {
      await downloadTaskFile(
        '/api/amazon-scraper/jobs/' + current.id + '/download',
        'Amazon-Listing-图片.xlsx'
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setDownloading(false);
    }
  };
  const action = async (kind) => {
    if (!current) return;
    const jobId = current.id;
    const generation = advancePollEpoch(jobId);
    if (kind === 'cancel')
      setJobs((xs) => xs.map((job) => (job.id === jobId ? optimisticAmazonCancel(job) : job)));
    setBusy(true);
    setError('');
    try {
      const job = await api(`/api/amazon-scraper/jobs/${jobId}/${kind}`, {});
      if ((pollEpochRef.current.get(jobId) || 0) === generation)
        setJobs((xs) => mergeAmazonJobList(xs, [job]));
    } catch (e) {
      if (kind === 'cancel')
        setJobs((xs) => xs.map((job) => (job.id === jobId ? rollbackAmazonCancel(job) : job)));
      if (selectedRef.current === jobId) setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="amazon-scraper-page">
      <header className="amazon-scraper-heading">
        <div>
          <h1>Amazon 图片采集</h1>
        </div>
        <div className={'amazon-runtime ' + (runtime?.available ? 'ready' : 'missing')}>
          <span className="runtime-dot" />
          <div>
            <b>{!runtime ? '检查浏览器中' : runtime.available ? '浏览器就绪' : '浏览器未就绪'}</b>
            <small>
              {runtime?.message ||
                (!runtime
                  ? '正在检查运行环境'
                  : runtime.available
                    ? '可开始采集'
                    : '请安装 Edge 或 Chrome 后重新检查')}
            </small>
          </div>
          <button onClick={() => loadRuntime().catch((e) => setError(e.message))} aria-label="重新检查浏览器">
            <RefreshCw size={15} />
          </button>
        </div>
        <nav className="amazon-tabs" aria-label="图片采集导航">
          <button className={view === 'new' ? 'primary' : ''} onClick={() => onNavigate?.('amazon-scraper')}>
            新建采集
          </button>
          <button
            className={view !== 'new' ? 'primary' : ''}
            onClick={() => onNavigate?.('amazon-scraper/history')}
          >
            任务记录
          </button>
        </nav>
      </header>

      {view === 'new' && runtime && !runtime.available && (
        <p className="amazon-message notice">
          请在项目目录运行 scripts/prepare-amazon-scraper-runtime.ps1
          准备采集环境，完成后点击「重新检查浏览器」。
        </p>
      )}
      {view === 'new' && (
        <ImageInput
          input={input}
          setInput={setInput}
          invalidatePreview={invalidatePreview}
          marketplace={marketplace}
          setMarketplace={setMarketplace}
          profile={profile}
          setProfile={setProfile}
          error={error}
          notice={notice}
          runPreview={runPreview}
          busy={busy}
          previewBusy={previewBusy}
          start={start}
          workspaceId={workspaceId}
          validPreview={validPreview}
          runtime={runtime}
        />
      )}
      {view === 'history' && (
        <ImageHistory
          loadJobs={loadJobs}
          setError={setError}
          error={error}
          jobs={jobs}
          workspaceId={workspaceId}
          selectJob={selectJob}
        />
      )}
      {view === 'run' && (
        <ImageProgress
          current={current}
          error={error}
          action={action}
          busy={busy}
          downloading={downloading}
          download={download}
        />
      )}
      <footer className="amazon-scraper-footer">
        结果工作簿包含 ASIN、标题和按 Listing 顺序排列的图片列；导入 Excel 后会建立独立工作表。
      </footer>
    </main>
  );
}
