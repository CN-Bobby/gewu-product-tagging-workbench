import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, CheckCircle2, CircleAlert, Pause, Play, RefreshCw } from 'lucide-react';
import { useTaskDraft } from './workbenchDraft';
import './amazonScraper.css';
import './amazonScraperLayout.css';
import {
  amazonRouteSelection,
  amazonJobInWorkspace,
  amazonInputSnapshot,
  amazonPollIsCurrent,
  amazonPreviewMatches,
  initialAmazonSelection,
  mergeAmazonJobList,
  optimisticAmazonCancel,
  rollbackAmazonCancel,
} from './amazonScraperState.js';

const SITES = [
  ['US', '美国'],
  ['UK', '英国'],
  ['DE', '德国'],
  ['FR', '法国'],
  ['IT', '意大利'],
  ['ES', '西班牙'],
  ['CA', '加拿大'],
  ['JP', '日本'],
  ['IN', '印度'],
  ['MX', '墨西哥'],
  ['BR', '巴西'],
  ['AU', '澳大利亚'],
  ['AE', '阿联酋'],
  ['NL', '荷兰'],
  ['SE', '瑞典'],
  ['PL', '波兰'],
  ['SG', '新加坡'],
  ['EG', '埃及'],
  ['SA', '沙特阿拉伯'],
  ['TR', '土耳其'],
];
const STATUS = {
  queued: '排队中',
  running: '采集中',
  cancelling: '正在取消',
  cancelled: '已取消',
  completed: '已完成',
  completed_with_errors: '部分失败',
  paused: '访问受限，已暂停',
  interrupted: '中断，可继续',
  failed: '失败',
  pending: '待处理',
  scraping: '正在抓取',
  ready: '已完成',
  needs_attention: '需稍后重试',
};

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
        <div className="amazon-scraper-layout">
          <section className="amazon-scraper-card amazon-input-card">
            <div className="card-title">
              <div>
                <h2>准备商品</h2>
              </div>
              <small>支持多行、空格或逗号分隔；每组最多100件</small>
            </div>
            <label className="amazon-label" htmlFor="amazon-input">
              商品 ASIN / Amazon 链接
            </label>
            <textarea
              id="amazon-input"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                invalidatePreview();
              }}
              placeholder={'B0XXXXXXXX\nhttps://www.amazon.com/dp/B0XXXXXXXX'}
              spellCheck="false"
            />
            <div className="amazon-form-row">
              <label>
                裸 ASIN 默认站点
                <select
                  value={marketplace}
                  onChange={(e) => {
                    setMarketplace(e.target.value);
                    invalidatePreview();
                  }}
                >
                  {SITES.map(([code, name]) => (
                    <option value={code} key={code}>
                      {name} ({code})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                访问档位
                <select
                  value={profile}
                  onChange={(e) => {
                    setProfile(e.target.value);
                    invalidatePreview();
                  }}
                >
                  <option value="stable">稳定 · 1 页面</option>
                  <option value="balanced">平衡 · 2 页面</option>
                  <option value="fast">快速 · 最多 4 页面</option>
                </select>
              </label>
            </div>
            <div className="amazon-policy">
              <CheckCircle2 size={15} />
              <span>有节奏地访问；遇到 CAPTCHA、429 或 503 自动降速冷却，连续受限会暂停并保留进度。</span>
            </div>
            {error && (
              <div className="amazon-message error">
                <CircleAlert size={15} />
                {error}
              </div>
            )}
            {notice && <div className="amazon-message notice">{notice}</div>}
            <div className="amazon-actions">
              <button onClick={runPreview} disabled={busy || previewBusy || !input.trim()}>
                <RefreshCw size={15} />
                预览输入
              </button>
              <button
                className="primary"
                onClick={start}
                disabled={
                  !workspaceId ||
                  busy ||
                  previewBusy ||
                  !validPreview?.result?.items?.length ||
                  !runtime?.available
                }
              >
                开始采集
                <Play size={14} />
              </button>
            </div>

            {validPreview && (
              <div className="amazon-preview">
                <b>预览：{validPreview.result.items.length} 个商品</b>
                <span>最多每件 {validPreview.result.max_images_per_product} 张 Listing 图片</span>
                {validPreview.result.duplicates_removed > 0 && (
                  <small>已去重 {validPreview.result.duplicates_removed} 条</small>
                )}
                {validPreview.result.invalid?.length > 0 && (
                  <small className="invalid-input">无法识别：{validPreview.result.invalid.join('、')}</small>
                )}
              </div>
            )}
          </section>
        </div>
      )}
      {view === 'history' && (
        <section className="amazon-scraper-card amazon-history-card">
          <div className="card-title">
            <h2>采集任务记录</h2>
            <button onClick={() => void loadJobs().catch((e) => setError(e.message))}>刷新</button>
          </div>
          {error && <p role="alert">{error}</p>}
          {jobs.filter((j) => amazonJobInWorkspace(j, workspaceId)).length ? (
            <div className="amazon-history-list">
              {jobs
                .filter((j) => amazonJobInWorkspace(j, workspaceId))
                .map((job) => (
                  <button key={job.id} onClick={() => selectJob(job.id)}>
                    <b>
                      {STATUS[job.status] || job.status} · {job.completed}/{job.total} 件
                    </b>
                    <small>
                      {new Date(job.created_at * 1000).toLocaleString()}
                      {!job.workspace_id ? ' · 未关联项目' : ''}
                    </small>
                  </button>
                ))}
            </div>
          ) : (
            <p>暂无采集任务。</p>
          )}
        </section>
      )}
      {view === 'run' && (
        <section className="amazon-scraper-card amazon-jobs-card">
          <div className="card-title">
            <div>
              <h2>采集详情</h2>
            </div>
            <small>最多两组同时运行，共享4个页面名额；其他按序排队</small>
          </div>
          {current ? (
            <>
              <div className="amazon-current-job">
                <div>
                  <span className={'amazon-state ' + current.status}>
                    {STATUS[current.status] || current.status}
                  </span>
                  <b>
                    {current.completed}/{current.total} 个商品已采集
                  </b>
                </div>
                <div className="amazon-progress">
                  <i
                    style={{
                      width: `${current.total ? Math.round((current.completed / current.total) * 100) : 0}%`,
                    }}
                  />
                </div>
                <small>
                  {current.profile} · 访问受限 {current.restricted_results || 0} 次 · 创建于{' '}
                  {new Date(current.created_at * 1000).toLocaleString()}
                </small>
                {current.status === 'queued' && (
                  <small className="amazon-queue-position">
                    {current.queue_position
                      ? `队列第 ${current.queue_position} 组 · 当前运行 ${current.active_job_count}/${current.max_concurrent_jobs} 组`
                      : `正在启动 · 当前运行 ${current.active_job_count}/${current.max_concurrent_jobs} 组`}
                  </small>
                )}
                {current.status === 'paused' && (
                  <small className="amazon-queue-position">
                    连续访问受限，后端已暂停派发并保留进度；检查连接后可继续重试。
                  </small>
                )}
                {current.status === 'cancelling' && (
                  <small className="amazon-queue-position">已请求取消，等待当前页面请求收尾。</small>
                )}
                {current.status === 'cancelled' && (
                  <small className="amazon-queue-position">
                    任务已取消，已完成结果保留；可继续重试剩余商品。
                  </small>
                )}
              </div>
              {error && (
                <div className="amazon-message error" role="alert">
                  {error}
                </div>
              )}
              {current.error && (
                <div className="amazon-message error">
                  <CircleAlert size={15} />
                  {current.error}
                </div>
              )}
              <div className="amazon-job-actions">
                {['queued', 'running'].includes(current.status) && (
                  <button onClick={() => action('cancel')} disabled={busy}>
                    <Pause size={14} />
                    取消
                  </button>
                )}
                {['paused', 'interrupted', 'completed_with_errors', 'failed', 'cancelled'].includes(
                  current.status
                ) &&
                  current.retryable > 0 && (
                    <button onClick={() => action('retry')} disabled={busy}>
                      <RefreshCw size={14} />
                      继续 / 重试
                    </button>
                  )}
                {current.can_download && (
                  <button className="amazon-download" disabled={downloading} onClick={() => void download()}>
                    <ArrowDownToLine size={14} />
                    {downloading ? '下载中…' : '下载导入工作簿'}
                  </button>
                )}
              </div>
              <div className="amazon-items">
                {current.items.map((item) => (
                  <div className="amazon-item" key={`${item.marketplace}-${item.asin}`}>
                    <div>
                      <b>{item.asin}</b>
                      <small>{item.title || SITES.find(([code]) => code === item.marketplace)?.[1]}</small>
                    </div>
                    <span className={'amazon-item-state ' + item.status}>
                      {STATUS[item.status] || item.status}
                      {item.image_count ? ` · ${item.image_count} 张` : ''}
                    </span>
                    {item.error && <p>{item.error}</p>}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="amazon-empty">
              <div className="empty-icon">
                <ArrowDownToLine size={21} />
              </div>
              <b>正在读取任务详情，或任务不存在。</b>
              {error && <p role="alert">{error}</p>}
            </div>
          )}
        </section>
      )}
      <footer className="amazon-scraper-footer">
        结果工作簿包含 ASIN、标题和按 Listing 顺序排列的图片列；导入 Excel 后会建立独立工作表。
      </footer>
    </main>
  );
}
