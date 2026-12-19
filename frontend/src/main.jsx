import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Plus,
  Download,
  Columns3,
  Save,
  Play,
  Pause,
  Send,
  RefreshCw,
  X,
  MessageSquare,
  Table2,
  History,
  Check,
  Search,
  ArrowUpRight,
  Trash2,
  RotateCcw,
  ImagePlus,
} from 'lucide-react';
import './style.css';
import './runtimeStatus.css';
import './worksheet.css';
import './beta5.css';
import './amazonScraper.css';
import './amazonReviews.css';
import './amazonReviewsVoc.css';
import './workbenchNavigation.css';
import { FilterEditor, ImageViewer, matches, valueText } from './sheetTools';
import { WorkbenchTools } from './workbenchTools';
import { UploadDialog, TemplateDialog } from './projectTools';
import { StorageDialog } from './settingsTools';
import { SourceLabelDialog } from './sourceLabelTools';
import { AgentPanel } from './agentPanel';
import { DEFAULT_PANEL, PANEL } from './agentState';
import { applyDraftEvent } from './workbenchEvents';
import { selectPending } from './proposalState';
import { imageDownloadSummary } from './imageDownloadState';
import { KeywordResearch } from './keywordResearch';
import { Xunlongjue } from './Xunlongjue';
import { AmazonScraper } from './amazonScraper';
import { AmazonReviewsVoc } from './amazonReviewsVoc';
import { ProductArchive } from './productArchive';
import { ProjectManager } from './projectManager';
import { ProjectSidebar } from './projectSidebar';
import { UsageStatistics } from './usageStatistics';
import { PAGE, PAGE_HOME } from './keywordState';
import { WorkbenchHome, GlobalSettings } from './workbenchPages';
import { WorkbenchNavigation, navigationPageLabel } from './workbenchNavigation';
import { ModuleBoundary, ProjectBar, useWorkbenchRoute } from './workbenchShell';
import './workbenchFlow.css';
import { claimUnassignedDraft } from './workbenchDraft';
const LABEL = {
  cancelled: '已取消',
  cancelling: '正在取消',
  pending: '待处理',
  ready: '已完成',
  unknown: '未知',
  failed: '失败',
  stale: '需要重算',
  review: '待确认',
  running: '执行中',
  queued: '排队中',
  pausing: '正在暂停',
  paused: '已暂停',
  completed: '已完成',
  resolved: '已收尾',
  partial: '部分失败',
  interrupted: '已中断',
};
import { api } from './api';
const pretty = (x) =>
    x == null
      ? '—'
      : typeof x === 'boolean'
        ? x
          ? '✓'
          : '❌'
        : typeof x === 'object'
          ? JSON.stringify(x, null, 2)
          : String(x),
  toggle = (xs, x) => (xs.includes(x) ? xs.filter((a) => a !== x) : [...xs, x]);
const columnName = (c, all) =>
  c.definition.name +
  (all.filter((x) => x.definition.name === c.definition.name).length > 1
    ? '（' +
      (c.origin?.schema_version
        ? '原规则' + c.origin.schema_version
        : '草稿列' + (all.findIndex((x) => x.id === c.id) + 1)) +
      '）'
    : '');
function QuestionCard({ question, onAnswer, answering, readOnly }) {
  const [selected, setSelected] = useState([]),
    [reply, setReply] = useState('');
  const pending = question.status === 'pending',
    answerable = pending && !readOnly;
  if (question.business)
    return (
      <section className={'question-card ' + question.status}>
        <h4>{question.prompt}</h4>
        {question.options.map((o) => (
          <label key={o.option_id}>
            <input
              type={question.multiple ? 'checkbox' : 'radio'}
              name={question.id}
              disabled={!answerable || answering}
              checked={selected.includes(o.option_id)}
              onChange={() =>
                setSelected((xs) => (question.multiple ? toggle(xs, o.option_id) : [o.option_id]))
              }
            />
            {o.label}
          </label>
        ))}
        {readOnly && pending ? (
          <p>历史问题只作查看；新的问题请在「Agent 会话」中回答。</p>
        ) : pending ? (
          <>
            <textarea
              aria-label="补充回答"
              placeholder="也可以直接输入自己的回答"
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              disabled={answering}
            />
            <button
              disabled={answering || (!selected.length && !reply.trim())}
              onClick={() => onAnswer(question, { option_ids: selected, text: reply })}
            >
              提交回答
            </button>
            <button disabled={answering} onClick={() => onAnswer(question, { skip: true })}>
              跳过问题并继续
            </button>
          </>
        ) : (
          <p>
            {question.status === 'skipped'
              ? '已跳过，未选择任何答案'
              : question.status === 'answered'
                ? '你的回答：' + question.selected_label
                : '问题已结束，可继续对话'}
          </p>
        )}
      </section>
    );
  return (
    <section className={'question-card ' + question.status}>
      <div className="question-kicker">{question.header || '需要你选择'}</div>
      <h4>{question.prompt}</h4>
      <div className="question-options">
        {question.options.map((option) => (
          <button
            key={option.option_id}
            disabled={!answerable || answering}
            className={question.selected_option_id === option.option_id ? 'selected' : ''}
            onClick={() => answerable && onAnswer(question, option)}
          >
            <b>{option.label}</b>
            {option.description && <span>{option.description}</span>}
          </button>
        ))}
      </div>
      {readOnly && pending && <p>历史问题只作查看；新的问题请在「Agent 会话」中回答。</p>}
      {question.status === 'answered' && <p>你的选择：{question.selected_label}</p>}
      {question.status === 'cancelled' && <p>本次问题已停止，未执行任何任务。</p>}
      {question.status === 'interrupted' && <p>问题交互已中断，请重新发送最后一条消息。</p>}
    </section>
  );
}
function ChatMessage({ message, legacy, questions, onAnswer, answering, onBind, readOnly }) {
  const presentation = message.presentation || {},
    assistant = message.role === 'assistant';
  const waiting = questions.some((q) => q.status === 'pending');
  const discussion = presentation.discussion || (message.status === 'running' ? '' : message.text);
  const technical = [...(presentation.technical_notes || [])];
  const hasTechnical = !!(
    technical.length ||
    Object.keys(message.technical || {}).length ||
    (presentation.activity || []).length
  );
  const progress = presentation.progress || {};
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (message.status !== 'running') return undefined;
    const timer = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(timer);
  }, [message.status]);
  const ago = (value) => {
    if (!value) return null;
    const seconds = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000));
    return seconds < 90 ? seconds + ' 秒' : Math.round(seconds / 60) + ' 分钟';
  };
  const stalled =
    message.status === 'running' &&
    progress.last_activity &&
    Date.now() - new Date(progress.last_activity).getTime() > 420000;
  const progressLine =
    message.status === 'running' && progress.tool_calls != null ? (
      <p className="message-status">
        已运行 {ago(progress.started_at) || '—'} · 最近活动 {ago(progress.last_activity) || '刚刚'}前 · 工具{' '}
        {progress.tool_calls} 次（失败 {progress.failed_calls || 0}）
        {progress.current_tool ? ' · 当前：' + progress.current_tool : ''}
        {stalled ? ' · 仍在工作，可能较慢' : ''}
      </p>
    ) : null;
  const label = waiting
    ? '等待选择'
    : message.status === 'running'
      ? '正在回复'
      : message.status === 'failed'
        ? '需要处理'
        : message.status === 'interrupted'
          ? '已停止'
          : '';
  if (legacy)
    return (
      <div className={'message ' + message.role}>
        <div className="message-name">
          {message.role === 'user' ? '你' : 'Reasonix'}
          <span>{label}</span>
        </div>
        <div className="message-text">
          <details>
            <summary>改造前的对话记录（展开查看）</summary>
            {message.text}
          </details>
        </div>
      </div>
    );
  const attachments = (message.events || [])
    .filter((x) => x.type === 'attachments')
    .flatMap((x) => x.attachments || []);
  if (!assistant)
    return (
      <div className="message user">
        <div className="message-name">
          你<span>{label}</span>
        </div>
        {attachments.length > 0 && (
          <div className="message-images">
            {attachments.map((a) => (
              <figure key={a.id}>
                <img
                  alt={'图' + a.number}
                  src={`/api/datasets/${message.dataset_id}/conversations/${message.conversation_id}/attachments/${a.id}?thumbnail=true`}
                />
                <figcaption>
                  图{a.number}
                  <button onClick={() => onBind(a)}>绑定商品</button>
                </figcaption>
              </figure>
            ))}
          </div>
        )}
        <div className="message-text">{message.text}</div>
      </div>
    );
  return (
    <div className="message assistant">
      <div className="message-name">
        Reasonix<span>{label}</span>
      </div>
      <div className="message-business">
        {presentation.heading && <div className="message-heading">{presentation.heading}</div>}
        {presentation.summary && message.error_code && (
          <p className="message-error">{presentation.summary}</p>
        )}
        {discussion ? (
          <div className="message-text">{discussion}</div>
        ) : message.status === 'running' && !waiting ? (
          <div className="message-status">正在理解当前工作表…</div>
        ) : null}
        {progressLine}
        {message.status === 'running' && (presentation.activity || []).length > 0 && (
          <div className="message-activity" data-tick={tick}>
            {(presentation.activity || []).map((item, index) => (
              <p key={index}>
                {item.title}
                {item.status ? ' · ' + item.status : ''}
              </p>
            ))}
          </div>
        )}
      </div>
      {questions.map((question) => (
        <QuestionCard
          key={question.id}
          question={question}
          answering={answering === question.id}
          onAnswer={onAnswer}
          readOnly={readOnly}
        />
      ))}
      {hasTechnical && (
        <details className="operation-log">
          <summary>{message.error_code ? '技术详情' : '操作记录'}</summary>
          {(presentation.activity || []).map((item, index) => (
            <p key={index}>
              {item.title}
              {item.status ? ' · ' + item.status : ''}
            </p>
          ))}
          {technical.map((item, index) => (
            <pre key={index}>{item}</pre>
          ))}
          {Object.keys(message.technical || {}).length > 0 && <pre>{pretty(message.technical)}</pre>}
        </details>
      )}
    </div>
  );
}
function App() {
  const [projectFilter, setProjectFilter] = useState(''),
    [projectList, setProjectList] = useState([]);
  const [importFile, setImportFile] = useState(null),
    [templateOpen, setTemplateOpen] = useState(false),
    [forceRecompute, setForceRecompute] = useState(false),
    [storageOpen, setStorageOpen] = useState(false),
    [vocHandoffNotice, setVocHandoffNotice] = useState('');
  const [datasets, setDatasets] = useState([]),
    [did, setDid] = useState(''),
    [data, setData] = useState(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [text, setText] = useState('');
  const [visible, setVisible] = useState([]),
    [raw, setRaw] = useState([]),
    [selected, setSelected] = useState([]),
    [query, setQuery] = useState(''),
    [sort, setSort] = useState(null),
    [filter, setFilter] = useState({ cid: '', value: '' }),
    [widths, setWidths] = useState({});
  const [modal, setModal] = useState(null),
    [detail, setDetail] = useState(null),
    [edit, setEdit] = useState(null),
    [editValue, setEditValue] = useState(''),
    [range, setRange] = useState(null),
    [bound, setBound] = useState(''),
    [scope, setScope] = useState('all');
  const [version, setVersion] = useState(''),
    [frozen, setFrozen] = useState(null),
    [left, setLeft] = useState(''),
    [right, setRight] = useState(''),
    [diff, setDiff] = useState(null),
    [exports, setExports] = useState([]);
  const [textModel, setTextModel] = useState('deepseek/deepseek-flash'),
    [visionModel, setVisionModel] = useState('deepseek/deepseek-flash'),
    [modelSettings, setModelSettings] = useState(null),
    [name, setName] = useState(''),
    [definition, setDefinition] = useState(''),
    [source, setSource] = useState('text'),
    [connection, setConnection] = useState('连接中'),
    [capabilities, setCapabilities] = useState({ visual_tagging: false, online_updates: false }),
    [buildInfo, setBuildInfo] = useState(null);
  const primaryCredentialFor = (ref) =>
    (modelSettings?.providers || []).find((provider) => provider.name === String(ref || '').split('/')[0])
      ?.primary_credential_id || '';
  const textCredential = primaryCredentialFor(textModel),
    visionCredential = primaryCredentialFor(visionModel);
  const [filters, setFilters] = useState([]),
    [filterColumn, setFilterColumn] = useState(null),
    [imageProduct, setImageProduct] = useState(null),
    [focus, setFocus] = useState(false),
    [jobsOpen, setJobsOpen] = useState(false),
    [rowHeight, setRowHeight] = useState(80),
    [executeColumns, setExecuteColumns] = useState([]),
    [prefsLoaded, setPrefsLoaded] = useState('');
  const chatEnd = useRef(),
    file = useRef(),
    drag = useRef(false),
    editing = useRef(false),
    versionRequest = useRef(0),
    draftView = useRef(null),
    detailClick = useRef(null);
  const [toolsPanel, setToolsPanel] = useState(null),
    [showHistory, setShowHistory] = useState(false),
    [confirming, setConfirming] = useState(''),
    [exitPending, setExitPending] = useState(false);
  const [agentMode, setAgentMode] = useState(DEFAULT_PANEL === PANEL.AGENT);
  const [runtimeStatus, setRuntimeStatus] = useState(null),
    [runtimeStatusError, setRuntimeStatusError] = useState('');
  const [dispatchMarketplace, setDispatchMarketplace] = useState('US'),
    [dispatchChildOnly, setDispatchChildOnly] = useState(true),
    [dispatchBusy, setDispatchBusy] = useState(false),
    [archiveDispatchNotice, setArchiveDispatchNotice] = useState(''),
    [autoVocPolicy, setAutoVocPolicy] = useState('completed_only');
  const {
    route,
    navigate,
    switchModule,
    workspaceId,
    onWorkspaceChange,
    onOpenSettings,
    group,
    rememberTask,
  } = useWorkbenchRoute();
  const page = route.page;
  const [projectError, setProjectError] = useState('');
  useEffect(() => {
    let ticket = 0;
    const refreshProjects = async () => {
      const current = ++ticket;
      try {
        const rows = await api('/api/projects', undefined, 'GET');
        if (current !== ticket) return;
        setProjectList(rows);
        setProjectError('');
        if (workspaceId && route.view !== 'run' && !rows.some((p) => p.id === workspaceId))
          onWorkspaceChange('');
      } catch (e) {
        if (current === ticket) setProjectError('项目加载失败，请刷新重试');
      }
    };
    refreshProjects();
    window.addEventListener('gewu-projects-changed', refreshProjects);
    return () => {
      ticket++;
      window.removeEventListener('gewu-projects-changed', refreshProjects);
    };
  }, [workspaceId, datasets, route.view]);
  useEffect(() => {
    if (page === PAGE.TAGGING && data?.dataset?.workspace_id && data.dataset.id === did)
      onWorkspaceChange(data.dataset.workspace_id);
  }, [page, did, data?.dataset?.workspace_id]);
  useEffect(() => {
    if (!route.jobId || !route.datasetId) return;
    if (route.datasetId !== did) {
      setDid(route.datasetId);
      setProjectFilter('');
      return;
    }
    if (data?.dataset?.id !== did) return;
    let live = true;
    api('/api/jobs/' + encodeURIComponent(route.jobId))
      .then((job) => {
        if (live) setModal({ job });
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [route.jobId, did, data?.dataset?.id]);
  const pageContext = useRef(null);
  const currentContext = useMemo(() => ({ route, workspaceId }), [route, workspaceId]);
  pageContext.current = currentContext;
  const navigateFromTool = (path, message) => {
    if (pageContext.current !== currentContext) return;
    if (group === 'amazon-reviews-voc') setVocHandoffNotice(message || '');
    navigate(path);
  };
  const toolProps = {
    api,
    workspaceId,
    route,
    onWorkspaceChange: rememberTask,
    onOpenSettings,
    onNavigate: navigateFromTool,
  };
  const [conversations, setConversations] = useState([]),
    [currentConversation, setCurrentConversation] = useState(''),
    [recycleConversation, setRecycleConversation] = useState('');
  const confirmKeys = useRef(new Map());
  const handle = async (fn) => {
    try {
      setError('');
      return await fn();
    } catch (e) {
      setError(e.message);
    }
  };
  const refreshRuntimeStatus = async () => {
    try {
      const value = await api('/api/runtime/status', undefined, 'GET');
      setRuntimeStatus(value);
      setRuntimeStatusError('');
      return value;
    } catch (e) {
      setRuntimeStatus(null);
      setRuntimeStatusError(e.message || '运行状态接口暂不可用');
      return null;
    }
  };
  useEffect(() => {
    refreshRuntimeStatus();
  }, []);
  const runtimeLabel = runtimeStatus
    ? `${String(runtimeStatus.profile || '运行状态').toUpperCase()} · ${runtimeStatus.external_effects?.policy || '未知'}`
    : runtimeStatusError
      ? '运行状态不可用'
      : '运行状态读取中';
  const exitWorkbench = async () => {
    if (exitPending || !window.confirm('退出工作台并关闭后台服务？当前运行中的任务会随服务关闭而停止。'))
      return;
    setExitPending(true);
    try {
      await api('/api/runtime/exit', {});
      let checks = 0;
      const poll = setInterval(async () => {
        checks++;
        try {
          const response = await fetch('/api/health', { cache: 'no-store' });
          if (response.ok) return;
        } catch {}
        clearInterval(poll);
        location.replace('about:blank');
      }, 400);
      setTimeout(() => {
        clearInterval(poll);
        if (checks >= 30) {
          setExitPending(false);
          window.alert('已发送关闭指令，但服务仍有响应。请查看 Run Center 状态后再重试。');
        }
      }, 12000);
    } catch (e) {
      setExitPending(false);
      window.alert('关闭服务失败：' + e.message);
    }
  };
  useEffect(() => {
    handle(async () => {
      let [settings, health] = await Promise.all([api('/api/settings/models'), api('/api/health')]);
      setCapabilities(health.capabilities || { visual_tagging: false, online_updates: false });
      setBuildInfo(health);
      setModelSettings(settings);
      if (settings.configured) {
        setTextModel(settings.defaults[0]);
        setVisionModel(settings.defaults[1]);
      }
    });
  }, []);
  useEffect(() => {
    if (page !== PAGE.TAGGING || datasets.length) return;
    api('/api/datasets')
      .then((ds) => {
        setDatasets(ds);
        if (ds.length) setDid(route.datasetId || ds[0].id);
      })
      .catch((e) => setError(e.message));
  }, [page]);
  useEffect(() => {
    setSelected([]);
  }, [did]);
  useEffect(() => {
    if (!did || page !== PAGE.TAGGING) return;
    let cancel = false,
      events;
    versionRequest.current++;
    draftView.current = null;
    clearTimeout(detailClick.current);
    setData(null);
    setVersion('');
    setFrozen(null);
    setRaw([]);
    setRange(null);
    setDetail(null);
    setBound('');
    setQuery('');
    setSort(null);
    setModal(null);
    setEdit(null);
    setImageProduct(null);
    setFilterColumn(null);
    setToolsPanel(null);
    setShowHistory(false);
    setScope('all');
    setText('');
    setNotice('');
    setError('');
    setPrefsLoaded('');
    setTemplateOpen(false);
    handle(async () => {
      let [d, threads] = await Promise.all([
        api('/api/drafts/' + did),
        api(`/api/datasets/${did}/conversations`),
      ]);
      if (cancel) return;
      setData(d);
      setConversations(threads);
      const first = threads.find((x) => !x.deleted);
      setCurrentConversation(first?.id || '');
      setText(first?.draft || '');
      if (first?.model) setTextModel(first.model);
      if (first?.vision_model) setVisionModel(first.vision_model);
      let pref = {};
      try {
        pref = JSON.parse(localStorage.getItem('worksheet:' + did) || '{}');
      } catch {}
      const importedAttributeHeaders = d.dataset.headers.filter((h) => /^(SKU|详细参数)-.+属性$/.test(h));
      setVisible(pref.visible || d.columns.map((c) => c.id));
      setRaw(
        pref.raw || [
          ...d.dataset.headers.filter((h) => !['图片', 'ASIN'].includes(h)).slice(0, 6),
          ...importedAttributeHeaders,
        ]
      );
      setFilters(pref.filters || []);
      setRowHeight(pref.rowHeight || 80);
      setWidths(pref.widths || {});
      setPrefsLoaded(did);
      setExecuteColumns([]);
      events = new EventSource(`/api/drafts/${did}/events?after=${d.cursor}`);
      events.onopen = () => setConnection('实时连接');
      events.onerror = () => setConnection('正在重连');
      events.onmessage = (e) => {
        let ev = JSON.parse(e.data),
          p = ev.payload;
        if (cancel) return;
        if (ev.kind === 'reload') {
          api('/api/drafts/' + did).then((d) => {
            if (!cancel) {
              const importedAttributeHeaders = d.dataset.headers.filter((h) =>
                /^(SKU|详细参数)-.+属性$/.test(h)
              );
              setRaw((current) => [...new Set([...current, ...importedAttributeHeaders])]);
              setData(d);
            }
          });
          return;
        }
        if (ev.kind === 'column') setVisible((v) => (v.includes(p.id) ? v : [...v, p.id]));
        setData((old) => applyDraftEvent(old, ev.kind, p));
      };
    });
    return () => {
      cancel = true;
      events?.close();
    };
  }, [did, page]);
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [data?.messages, data?.questions]);
  useEffect(() => {
    if (page !== PAGE.TAGGING || !did || !currentConversation) return;
    const timer = setTimeout(() => {
      api(`/api/datasets/${did}/conversations/${currentConversation}`, {
        draft: text,
        model: textModel,
        vision_model: visionModel,
        text_credential_id: textCredential || null,
        vision_credential_id: visionCredential || null,
      })
        .then((updated) => setConversations((xs) => xs.map((x) => (x.id === updated.id ? updated : x))))
        .catch((e) => setError(e.message));
    }, 500);
    return () => clearTimeout(timer);
  }, [page, did, currentConversation, text, textModel, visionModel, textCredential, visionCredential]);
  useEffect(() => {
    let up = () => (drag.current = false);
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);
  useEffect(() => {
    if (did && prefsLoaded === did && !version)
      localStorage.setItem('worksheet:' + did, JSON.stringify({ raw, visible, filters, rowHeight, widths }));
  }, [did, prefsLoaded, raw, visible, filters, rowHeight, widths, version]);
  useEffect(() => {
    let key = (e) => {
      if (e.key === 'Escape' && !imageProduct) setFocus(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [imageProduct]);
  const table = frozen || data,
    columns = useMemo(
      () => [
        { id: 'asin', name: '商品标识', fixed: true },
        { id: 'image', name: '图片', fixed: true },
        ...(table?.columns || [])
          .filter((c) => visible.includes(c.id) && !c.definition.expanded && !c.definition.archived)
          .map((c) => ({ ...c, name: columnName(c, table.columns) })),
        ...raw.map((h) => ({ id: 'raw:' + h, name: h, raw: h })),
      ],
      [table?.columns, visible, raw]
    );
  const shownColumns = (table?.columns || []).filter((c) => !c.definition.expanded && !c.definition.archived);
  const importTask = [...(data?.jobs || [])].reverse().find((job) => job.spec?.kind === 'text_facts');
  const imageDownload = imageDownloadSummary(data?.rows || [], data?.jobs || []);
  const startImageDownload = () =>
    handle(async () => {
      const task = await api(`/api/datasets/${did}/images/download`, {});
      setNotice(
        task.id
          ? `已安排下载 ${task.metrics.images_expected} 张缺失图片；不调用文字模型。`
          : '当前图片已下载齐全。'
      );
    });
  const cellText = (r, c) =>
    c.id === 'asin'
      ? r.anchor
      : c.id === 'image'
        ? ''
        : c.raw
          ? pretty(r.raw[c.raw])
          : c.definition?.attribute
            ? r.cells[c.id]?.status === 'ready'
              ? r.cells[c.id]?.value === true
                ? '✓'
                : r.cells[c.id]?.value === false
                  ? '❌'
                  : ''
              : ''
            : r.cells[c.id]?.status === 'ready'
              ? pretty(r.cells[c.id]?.value)
              : `【${LABEL[r.cells[c.id]?.status || 'pending']}】${r.cells[c.id]?.value ?? ''}`;
  const rows = useMemo(() => {
    let rs = (table?.rows || []).filter((r) => matches(r, filters, query));
    if (sort) {
      let c = columns.find((c) => c.id === sort.id);
      if (c)
        rs = [...rs].sort(
          (a, b) => cellText(a, c).localeCompare(cellText(b, c), 'zh', { numeric: true }) * sort.dir
        );
    }
    return rs;
  }, [table, query, sort, filters, columns]);
  const allFilterColumns = [
    { id: 'asin', name: columns[0].name },
    { id: 'image', name: '图片' },
    ...(table?.dataset.headers || []).filter((h) => h !== '图片').map((h) => ({ id: 'raw:' + h, name: h })),
    ...shownColumns.map((c) => ({ id: c.id, name: c.definition.name })),
  ];
  const scopeIds = () =>
    scope === 'selected'
      ? selected
      : scope === 'filtered'
        ? rows.map((r) => r.id)
        : data.rows.map((r) => r.id);
  const propose = async (changes) => {
    let p = await api(`/api/drafts/${did}/proposals`, {
      title: changes[0].kind === 'execute' ? '执行选定标签' : '标签变更',
      changes,
    });
    setBound(p.id);
    setScope('all');
    setFocus(false);
    setNotice('提案已准备，请在对话中一次确认。');
    return p;
  };
  const confirm = async (p, sample = false) => {
    let key = confirmKeys.current.get(p.id);
    if (!key) {
      key = crypto.randomUUID?.() || Date.now() + '-' + Math.random();
      confirmKeys.current.set(p.id, key);
    }
    setConfirming(p.id);
    try {
      await api(`/api/drafts/${did}/proposals/${p.id}/confirm`, {
        sample,
        text_model: textModel,
        vision_model: visionModel,
        text_credential_id: textCredential || undefined,
        vision_credential_id: visionCredential || undefined,
        confirmation_key: key,
        product_ids:
          p.changes.some((ch) => ch.kind === 'execute') && scope !== 'all'
            ? scopeIds().filter((id) =>
                p.changes.filter((ch) => ch.kind === 'execute').some((ch) => ch.product_ids.includes(id))
              )
            : undefined,
      });
      setNotice(sample ? '抽样任务已提交' : '提案已确认');
      setScope('all');
    } finally {
      setConfirming('');
    }
  };
  const saveConversationDraft = async (value = text, id = currentConversation) => {
    if (id)
      await api(`/api/datasets/${did}/conversations/${id}`, {
        draft: value,
        model: textModel,
        vision_model: visionModel,
        text_credential_id: textCredential || null,
        vision_credential_id: visionCredential || null,
      });
  };
  const switchConversation = async (id) => {
    await saveConversationDraft();
    const target = conversations.find((x) => x.id === id);
    setCurrentConversation(id);
    setText(target?.draft || '');
    if (target?.model) setTextModel(target.model);
    if (target?.vision_model) setVisionModel(target.vision_model);
    setBound('');
  };
  const createConversation = async () => {
    await saveConversationDraft();
    const item = await api(`/api/datasets/${did}/conversations`, { name: '新对话' });
    setConversations((xs) => [...xs, item]);
    setCurrentConversation(item.id);
    setText('');
    setBound('');
    const defaults = modelSettings?.defaults || [];
    if (defaults[0]) setTextModel(defaults[0]);
    if (defaults[1]) setVisionModel(defaults[1]);
  };
  const renameConversation = async () => {
    const item = conversations.find((x) => x.id === currentConversation),
      name = window.prompt('新的对话名称', item?.name || '');
    if (!name?.trim()) return;
    const updated = await api(`/api/datasets/${did}/conversations/${currentConversation}`, {
      name: name.trim(),
    });
    setConversations((xs) => xs.map((x) => (x.id === updated.id ? updated : x)));
  };
  const recycleCurrent = async () => {
    if (!currentConversation || !window.confirm('把此对话移入回收站？已确认的表格结果和任务不会删除。'))
      return;
    const updated = await api(`/api/datasets/${did}/conversations/${currentConversation}`, { deleted: true });
    const next = conversations.find((x) => !x.deleted && x.id !== currentConversation);
    setConversations((xs) => xs.map((x) => (x.id === updated.id ? updated : x)));
    setCurrentConversation(next?.id || '');
    setText(next?.draft || '');
  };
  const restoreConversation = async () => {
    if (!recycleConversation) return;
    const updated = await api(`/api/datasets/${did}/conversations/${recycleConversation}`, {
      deleted: false,
    });
    setConversations((xs) => xs.map((x) => (x.id === updated.id ? updated : x)));
    setRecycleConversation('');
    setCurrentConversation(updated.id);
    setText(updated.draft || '');
  };
  const destroyConversation = async () => {
    if (
      !recycleConversation ||
      !window.confirm('彻底删除这段聊天和原生会话文件？共享表格结果会保留，此操作不可恢复。')
    )
      return;
    await api(`/api/datasets/${did}/conversations/${recycleConversation}`, undefined, 'DELETE');
    setConversations((xs) => xs.filter((x) => x.id !== recycleConversation));
    setRecycleConversation('');
  };
  const bindAttachment = async (attachment) => {
    const value = window.prompt('输入商品标识（ASIN/SKU）或原始行号');
    if (!value) return;
    const row = data.rows.find((r) => r.anchor === value || String(r.row) === value.trim());
    if (!row) throw Error('未找到对应商品');
    await api(`/api/datasets/${did}/conversations/${currentConversation}/attachments/${attachment.id}/bind`, {
      product_id: row.id,
    });
    setNotice(`图${attachment.number}已绑定到 ${row.anchor}，批量使用补充图仍需在任务中确认。`);
  };
  const beginEdit = (r, c) => {
    setEdit({
      pid: r.id,
      cid: c.id,
      attribute: !!c.definition?.attribute,
      expected: r.cells[c.id]?.edit || 0,
    });
    setEditValue(
      c.definition?.attribute
        ? r.cells[c.id]?.value === true
          ? '✓'
          : r.cells[c.id]?.value === false
            ? '❌'
            : ''
        : (r.cells[c.id]?.value ?? '')
    );
    setDetail(null);
  };
  const saveEdit = async () => {
    if (!edit || editing.current) return;
    editing.current = true;
    try {
      await api(
        `/api/drafts/${did}/cells/${edit.pid}/${edit.cid}`,
        {
          value:
            editValue === ''
              ? null
              : edit?.attribute
                ? editValue === '✓'
                  ? true
                  : editValue === '❌'
                    ? false
                    : editValue
                : editValue,
          expected_edit: edit.expected,
        },
        'PATCH'
      );
      setEdit(null);
    } finally {
      editing.current = false;
    }
  };
  const copy = async () => {
    if (!range) return;
    let [r1, r2] = [range.start.r, range.end.r].sort((a, b) => a - b),
      [c1, c2] = [range.start.c, range.end.c].sort((a, b) => a - b);
    await navigator.clipboard.writeText(
      rows
        .slice(r1, r2 + 1)
        .map((r) =>
          columns
            .slice(c1, c2 + 1)
            .map((c) => cellText(r, c).replaceAll('\n', ' '))
            .join('\t')
        )
        .join('\n')
    );
    setNotice('选中区域已复制，可粘贴到 Excel。');
  };
  const upload = async (e) => {
    let f = e.target.files[0];
    if (f) setImportFile(f);
    e.target.value = '';
  };
  const download = async () => {
    let r = await fetch(`/api/drafts/${did}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ columns: exports, version: version || null }),
    });
    if (!r.ok) throw Error((await r.json()).detail);
    let url = URL.createObjectURL(await r.blob()),
      a = document.createElement('a');
    a.href = url;
    a.download = '商品打标结果.xlsx';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setModal(null);
  };
  const pickVersion = async (id) => {
    const request = ++versionRequest.current;
    if (!version && !draftView.current)
      draftView.current = { visible, raw, filters, rowHeight, widths, query, sort };
    const sheet = id ? await api(`/api/drafts/${did}/sheet?version=${id}`) : data;
    if (request !== versionRequest.current) return;
    setVersion(id);
    setFrozen(id ? sheet : null);
    if (id) {
      setVisible(
        sheet.columns.filter((c) => !c.definition.expanded && !c.definition.archived).map((c) => c.id)
      );
      setRaw(raw.filter((h) => sheet.dataset.headers.includes(h)));
      setFilters([]);
      setQuery('');
      setSort(null);
    } else if (draftView.current) {
      const view = draftView.current;
      setVisible(view.visible);
      setRaw(view.raw);
      setFilters(view.filters);
      setRowHeight(view.rowHeight);
      setWidths(view.widths);
      setQuery(view.query);
      setSort(view.sort);
      draftView.current = null;
    }
    setRange(null);
    setSelected([]);
    setDetail(null);
    setEdit(null);
    setFilterColumn(null);
    setImageProduct(null);
  };
  const resize = (e, c) => {
    e.preventDefault();
    e.stopPropagation();
    let start = e.clientX,
      w = widths[c.id] || 190;
    const move = (ev) => setWidths((x) => ({ ...x, [c.id]: Math.max(100, w + ev.clientX - start) }));
    const end = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', end);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', end);
  };
  const visualAllowed = capabilities.visual_tagging === true,
    canExecute = (c) =>
      c.definition.source !== 'manual' && (visualAllowed || !['image', 'both'].includes(c.definition.source)),
    executionColumns = shownColumns.filter(canExecute);
  const modelOptions = (modelSettings?.providers || []).flatMap((p) =>
    (p.model_refs || []).map((ref) => ({ ref, provider: p.name }))
  );
  const proposalUsesVisual = (p) =>
    p.changes.some(
      (ch) =>
        (['add', 'revise'].includes(ch.kind) && ['image', 'both'].includes(ch.definition?.source)) ||
        (ch.kind === 'execute' &&
          (ch.column_ids || []).some(
            (id) =>
              ['image', 'both'].includes(data.columns.find((c) => c.id === id)?.definition.source) ||
              ['image', 'both'].includes(p.changes.find((c) => c.planned_id === id)?.definition?.source)
          ))
    );
  const activeMessages = (data?.messages || []).filter((m) => m.conversation_id === currentConversation);
  const pending = selectPending(data?.proposals, did),
    currentProposal = pending.find((p) => p.id === bound) || pending[0],
    otherPending = pending.filter((p) => p.id !== currentProposal?.id),
    running = data?.jobs.some((j) => ['queued', 'running', 'pausing', 'cancelling'].includes(j.status)),
    streaming = activeMessages.some((m) => m.status === 'running'),
    repairJobIds =
      data?.jobs
        .filter(
          (j) => !j.archived && ['partial', 'paused', 'interrupted'].includes(j.status) && j.error_count
        )
        .map((j) => j.id) || [];
  const receiveProposal = (p) => {
    setBound(p.id);
    setScope('all');
    setFocus(false);
    setNotice('提案已准备，请在对话中核对范围并确认。');
  };
  const proposalCard = (p, compact = false) =>
    compact ? (
      <button
        className="proposal-compact"
        key={p.id}
        onClick={() => {
          setBound(p.id);
          setScope('all');
        }}
      >
        <span>{p.title}</span>
        <small>{p.changes.length} 项变更 · 打开核对</small>
      </button>
    ) : (
      <section
        key={p.id}
        className={'proposal ' + (currentProposal?.id === p.id ? 'bound' : '')}
        onClick={() => setBound(p.id)}
      >
        <div className="eyebrow">当前待确认提案 · 修订 {p.group_revision || 1}</div>
        <h3>{p.title}</h3>
        {p.changes.map((ch, i) => (
          <div className="proposal-change" key={i}>
            {ch.kind === 'execute' ? (
              <>
                <b>
                  {ch.column_ids
                    .map(
                      (id) =>
                        data.columns.find((c) => c.id === id)?.definition.name ||
                        p.changes.find((c) => c.planned_id === id)?.definition.name ||
                        id
                    )
                    .join('、')}
                </b>
                <p>
                  {ch.product_ids.length} 件商品 · {ch.overwrite ? '覆盖已有结果' : '保留已有结果'} ·{' '}
                  {ch.refresh_images ? '重新分析图片' : '复用已有图片证据'}
                </p>
                {ch.repair_summary?.map((x) => (
                  <p className="impact-note" key={x.column_id}>
                    {x.name}：失败 {x.failed} · 实际重跑 {x.rerun} · 保留成功 {x.preserved_success} · 保护{' '}
                    {x.protected} · 预计请求 ≤ {x.estimated_requests}
                    {x.reason ? ' · ' + x.reason : ''}
                  </p>
                ))}
              </>
            ) : ch.kind === 'expand' ? (
              <>
                <b>{data.columns.find((c) => c.id === ch.column_id)?.definition.name} · 整类属性列</b>
                <p>{ch.attributes.join('、')}</p>
                <small>全部商品统一表头 · 不重新看图 · 仅迁移明确证据，其余留空；保留人工修正</small>
              </>
            ) : ch.kind === 'correct' ? (
              <>
                <b>修正 {data.columns.find((c) => c.id === ch.column_id)?.definition.name}</b>
                <p>
                  {ch.product_ids.length} 件 → {pretty(ch.value)}
                </p>
              </>
            ) : (
              <>
                <b>
                  {{
                    add: '新增',
                    revise: '修订',
                    collapse: '恢复单列',
                    archive_column: '归档列',
                    restore_column: '恢复列',
                  }[ch.kind] || ch.kind}{' '}
                  · {ch.definition.name}
                </b>
                <p>{ch.definition.definition}</p>
                <small>
                  {ch.definition.method === 'attribute'
                    ? '程序属性映射'
                    : ch.definition.method === 'mapping'
                      ? '程序映射'
                      : ch.definition.method === 'bins'
                        ? '数值区间'
                        : ch.definition.source === 'text'
                          ? '只读文字，不分析图片'
                          : '使用图片证据'}
                </small>
                {ch.kind === 'revise' && ch.impact && (
                  <p className="impact-note">
                    {ch.impact_mode === 'preserve_compatible'
                      ? `兼容修订：保留 ${ch.impact.preserved} 个已有结果`
                      : `语义修订：${ch.impact.invalidated} 个单元格将待更新`}
                  </p>
                )}
                {ch.definition.mapping && <pre>{pretty(ch.definition.mapping)}</pre>}
              </>
            )}
          </div>
        ))}
        {p.changes.some((ch) => ch.kind === 'execute') && (
          <select
            aria-label="确认商品范围"
            value={scope}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="all">提案全部商品</option>
            <option value="filtered">当前筛选结果</option>
            <option value="selected">当前勾选商品</option>
          </select>
        )}
        {!visualAllowed && proposalUsesVisual(p) && (
          <p className="capability-note">该提案需要自动视觉能力，当前配置不能确认；请先检查模型能力设置。</p>
        )}
        <div className="button-row">
          <button
            className="primary"
            disabled={confirming === p.id || (!visualAllowed && proposalUsesVisual(p))}
            onClick={(e) => {
              e.stopPropagation();
              handle(() => confirm(p));
            }}
          >
            <Check size={14} />
            {confirming === p.id
              ? '正在确认'
              : '确认' + (p.changes.some((c) => c.kind === 'execute') ? '并执行' : '变更')}
          </button>
          {p.changes.some((c) => c.kind === 'execute') && (
            <button
              disabled={confirming === p.id || (!visualAllowed && proposalUsesVisual(p))}
              onClick={(e) => {
                e.stopPropagation();
                handle(() => confirm(p, true));
              }}
            >
              抽样执行
            </button>
          )}
          <button
            className="subtle"
            disabled={confirming === p.id}
            onClick={(e) => {
              e.stopPropagation();
              handle(() => api(`/api/drafts/${did}/proposals/${p.id}/reject`, {}));
            }}
          >
            撤回
          </button>
        </div>
      </section>
    );
  const dispatchToProject = async (kind) => {
    if (!selected.length) throw Error('请先勾选要推送的商品行');
    if (selected.length > 100) throw Error('一次最多选择 100 行');
    if (version) throw Error('请切回当前草稿后再创建下游任务');
    if (!data?.dataset?.workspace_id) throw Error('当前数据集没有项目归属，请先关联到项目');
    const taskName = kind === 'keywords' ? '关键词调研' : 'Amazon 评论采集';
    if (
      !window.confirm(
        `将所选 ${selected.length} 行商品推送到 ${taskName}（${dispatchMarketplace} 站）。${dispatchChildOnly ? '仅使用详情链接解析出的子 ASIN。' : ''}继续？`
      )
    )
      return;
    setDispatchBusy(true);
    try {
      const archive = await api(`/api/product-archive/datasets/${did}/ensure-archive`, {
        marketplace: dispatchMarketplace,
      });
      if (String(archive.workspace_id || '') !== String(data.dataset.workspace_id || ''))
        throw Error('当前数据集与项目档案归属不一致');
      if (!archive.mapping_confirmed) {
        setArchiveDispatchNotice(
          '已为当前数据集建立选品档案。请先在本页确认 ASIN 和商品详情链接等字段映射，再返回商品打标页继续推送。'
        );
        navigate(`product-archive/${archive.id}/samples`);
        return;
      }
      setArchiveDispatchNotice('');
      if (kind === 'keywords') {
        const result = await api(`/api/keyword-research/from-product-archive/${archive.id}/runs`, {
          product_ids: selected,
          workspace_id: data.dataset.workspace_id,
          child_only: dispatchChildOnly,
          dispatch: 'enqueue',
        });
        setNotice(`已创建 ${result.runs?.length || 0} 个关键词任务；逐 ASIN 流量矩阵已关闭。`);
      } else {
        const settings = await api('/api/amazon-reviews/settings', undefined, 'GET'),
          model = settings.default_model || settings.defaults?.[0],
          provider = settings.providers?.find((item) => item.name === String(model || '').split('/')[0]),
          credential =
            provider?.primary_credential_id ||
            provider?.credentials?.find((item) => item.enabled && item.authorized)?.id ||
            '';
        if (!model || !credential) throw Error('评论采集缺少已配置并授权的模型 Key，请先完成评论设置');
        const result = await api(`/api/amazon-reviews/from-product-archive/${archive.id}`, {
          product_ids: selected,
          workspace_id: data.dataset.workspace_id,
          child_only: dispatchChildOnly,
          model,
          credential_id: credential,
          auto_voc_policy: autoVocPolicy,
        });
        setNotice(`评论采集任务已创建：${result.id} · ${result.status}`);
      }
    } finally {
      setDispatchBusy(false);
    }
  };
  useEffect(() => {
    if (currentProposal) {
      setAgentMode(true);
      setFocus(false);
    }
  }, [currentProposal?.id]);
  const proposalInbox = currentProposal && (
    <section className="proposal-inbox" aria-label="待确认打标提案">
      <div className="proposal-inbox-heading">
        <strong>待确认打标提案</strong>
        <span>请核对后决定是否执行</span>
      </div>
      <div className="proposal-inbox-body">
        {proposalCard(currentProposal)}
        {otherPending.length > 0 && (
          <details className="other-proposals">
            <summary>其他待确认 {otherPending.length}</summary>
            <div>{otherPending.map((p) => proposalCard(p, true))}</div>
          </details>
        )}
      </div>
    </section>
  );
  return (
    <div
      className={
        'workbench ' +
        (page === PAGE.TAGGING ? '' : 'research-shell ') +
        (focus ? 'table-focus' : '') +
        (currentProposal ? ' has-agent-approval' : '')
      }
      style={{ '--row-height': rowHeight + 'px' }}
    >
      <header className="topbar">
        <div className="brand" role="button" onClick={() => navigate('home')}>
          <span className="brand-mark">格</span>
          <div>
            格物<span>商品工作台 · {buildInfo?.build_id || __APP_VERSION__}</span>
            {buildInfo && (buildInfo.build_mode === 'dev' || buildInfo.dirty) && (
              <span className="dev-badge">
                {buildInfo.build_mode === 'dev' ? '开发测试构建' : '开发版'}
                {buildInfo.dirty ? ' · 有未提交改动' : ''}
              </span>
            )}
          </div>
        </div>
        <WorkbenchNavigation page={page} routeKey={location.hash} navigate={switchModule} />
        <div className="topbar-context">
          {page === PAGE.TAGGING && (
            <>
              <select
                aria-label="项目筛选"
                value={projectFilter}
                onChange={(e) => {
                  const id = e.target.value;
                  setProjectFilter(id);
                  const match = datasets.find((d) => !id || d.workspace_id === id);
                  setDid(match?.id || '');
                  if (!match) setData(null);
                }}
              >
                <option value="">全部项目</option>
                {projectList.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select aria-label="数据集" value={did} onChange={(e) => setDid(e.target.value)}>
                {datasets
                  .filter((d) => !projectFilter || d.workspace_id === projectFilter)
                  .map((d) => (
                    <option value={d.id} key={d.id}>
                      {d.name}
                    </option>
                  ))}
              </select>
              <span className="connection">
                <i />
                {connection}
              </span>
              <button onClick={() => setStorageOpen(true)}>存储空间</button>
              <input type="file" accept=".xlsx" hidden ref={file} onChange={(e) => handle(() => upload(e))} />
              <button onClick={() => file.current.click()}>
                <Plus size={15} />
                导入 Excel
              </button>
            </>
          )}
          {(page === 'projects' || page === PAGE.USAGE) && (
            <span className="topbar-current-page" aria-current="page">
              {navigationPageLabel(page)}
            </span>
          )}
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="dev-badge runtime-badge"
            title="刷新运行状态"
            onClick={refreshRuntimeStatus}
          >
            {runtimeLabel}
          </button>
          <button onClick={() => history.back()} aria-label="返回上一页">
            返回
          </button>
          <button onClick={() => location.reload()} aria-label="刷新页面">
            刷新
          </button>
          <button className="exit-service" onClick={exitWorkbench} disabled={exitPending}>
            {exitPending ? '正在退出…' : '退出服务'}
          </button>
        </div>
      </header>
      <div className="app-body">
        <ProjectSidebar
          api={api}
          route={route}
          navigate={navigate}
          currentWorkspaceId={
            page === PAGE.TAGGING ? data?.dataset?.workspace_id || projectFilter : workspaceId
          }
        />
        <div className={'app-content' + (group ? ' has-task-bar' : '')}>
          {group && (
            <ProjectBar
              projects={projectList}
              workspaceId={workspaceId}
              api={api}
              error={projectError}
              onChange={(id) => {
                if (!workspaceId && route.view === 'new') claimUnassignedDraft(page, id);
                navigate(route.view === 'run' ? route.page : location.hash.slice(2), id);
              }}
            />
          )}
          {page === PAGE.TAGGING && storageOpen && (
            <StorageDialog api={api} onClose={() => setStorageOpen(false)} />
          )}
          {page === PAGE.TAGGING && importFile && (
            <UploadDialog
              file={importFile}
              api={api}
              onClose={() => setImportFile(null)}
              onImported={async (d) => {
                const ds = await api('/api/datasets');
                setData(null);
                setDatasets(ds);
                setProjectFilter(d.workspace_id);
                setDid(d.id);
                setImportFile(null);
              }}
            />
          )}
          {page === PAGE.TAGGING && templateOpen && data && (
            <TemplateDialog
              did={did}
              data={data}
              api={api}
              onClose={() => setTemplateOpen(false)}
              onProposal={receiveProposal}
            />
          )}
          {page === PAGE.TAGGING && error && (
            <div role="alert" className="alert">
              {error}
              <button onClick={() => setError('')}>
                <X size={16} />
              </button>
            </div>
          )}
          {page === PAGE.TAGGING && notice && (
            <div className="toast" onClick={() => setNotice('')}>
              {notice}
              <X size={13} />
            </div>
          )}
          <ModuleBoundary key={group || page} navigate={navigate}>
            {page === PAGE.HOME ? (
              <WorkbenchHome api={api} models={modelSettings} buildInfo={buildInfo} onNavigate={navigate} />
            ) : page === 'product-archive' ? (
              <ProductArchive
                key={route.archiveId || 'archive-list'}
                api={api}
                archiveId={route.archiveId}
                view={route.archiveView}
                dispatchNotice={archiveDispatchNotice}
                onNavigate={navigate}
                currentWorkspaceId={workspaceId}
                onWorkspaceChange={onWorkspaceChange}
              />
            ) : page === 'projects' ? (
              <ProjectManager
                key={[route.workspaceId, route.folderKind, route.trash].join(':')}
                api={api}
                route={route}
                navigate={navigate}
              />
            ) : page === PAGE.USAGE ? (
              <UsageStatistics
                api={api}
                projects={projectList}
                initialWorkspaceId={route.workspaceId || ''}
                onProjectSelect={(id) => navigate(id ? 'usage/' + encodeURIComponent(id) : 'usage')}
              />
            ) : page === PAGE.SETTINGS ? (
              <GlobalSettings
                api={api}
                section={route.section}
                onNavigate={navigate}
                modelSettings={modelSettings}
                onModels={(settings) => {
                  setModelSettings(settings);
                  if (settings.defaults?.[0]) setTextModel(settings.defaults[0]);
                  if (settings.defaults?.[1]) setVisionModel(settings.defaults[1]);
                }}
              />
            ) : page === PAGE.AMAZON_SCRAPER ? (
              <AmazonScraper {...toolProps} />
            ) : ['amazon-reviews', 'amazon-reviews-voc', PAGE.AMAZON_VOC].includes(page) ? (
              <AmazonReviewsVoc
                {...toolProps}
                initialRunId={route.runId}
                initialNotice={vocHandoffNotice}
                onNoticeConsumed={setVocHandoffNotice}
              />
            ) : page === PAGE.XUNLONGJUE ? (
              <Xunlongjue {...toolProps} />
            ) : page === PAGE.KEYWORD ? (
              <KeywordResearch
                {...toolProps}
                key={workspaceId}
                projects={projectList}
                selectedRunId={route.runId}
                onSelectRun={(id) => navigateFromTool('keyword/run/' + encodeURIComponent(id))}
                onSettings={() => onOpenSettings('sellersprite')}
              />
            ) : !data ? (
              <div className="empty">
                <Table2 size={38} />
                <h2>{did ? '正在打开工作表…' : '从一份商品表开始'}</h2>
                <p>支持嵌入图片的 Excel，保留所有原始字段。</p>
                <button onClick={() => file.current.click()}>导入 Excel</button>
              </div>
            ) : (
              <main className="workspace">
                <aside className="conversation">
                  <div className="panel-heading">
                    <MessageSquare size={18} />
                    <strong>{agentMode ? 'Agent 会话' : '一起完善标签'}</strong>
                    <button
                      disabled={!!currentProposal}
                      title={
                        currentProposal
                          ? '请先处理待确认提案'
                          : agentMode
                            ? '回到标签对话'
                            : '打开 Agent 会话'
                      }
                      onClick={() => setAgentMode((v) => !v)}
                    >
                      {agentMode ? '标签对话' : 'Agent 会话'}
                    </button>
                    <button title="新建对话" onClick={() => handle(createConversation)}>
                      <Plus size={15} />
                    </button>
                  </div>
                  <div className="conversation-switcher">
                    {conversations.some((x) => !x.deleted) ? (
                      <select
                        aria-label="切换对话"
                        value={currentConversation}
                        onChange={(e) => handle(() => switchConversation(e.target.value))}
                      >
                        {conversations
                          .filter((x) => !x.deleted)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                      </select>
                    ) : (
                      <button className="primary" onClick={() => handle(createConversation)}>
                        新建第一个对话
                      </button>
                    )}
                    <button disabled={!currentConversation} onClick={() => handle(renameConversation)}>
                      重命名
                    </button>
                    <button
                      title="移入回收站"
                      disabled={!currentConversation || streaming}
                      onClick={() => handle(recycleCurrent)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  {conversations.some((x) => x.deleted) && (
                    <div className="conversation-recycle">
                      <select
                        aria-label="回收站"
                        value={recycleConversation}
                        onChange={(e) => setRecycleConversation(e.target.value)}
                      >
                        <option value="">回收站</option>
                        {conversations
                          .filter((x) => x.deleted)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                      </select>
                      <button disabled={!recycleConversation} onClick={() => handle(restoreConversation)}>
                        <RotateCcw size={13} />
                        恢复
                      </button>
                      <button disabled={!recycleConversation} onClick={() => handle(destroyConversation)}>
                        彻底删除
                      </button>
                    </div>
                  )}
                  {agentMode ? (
                    <AgentPanel did={did} proposalInbox={proposalInbox} />
                  ) : (
                    <>
                      <div className="chat-scroll">
                        <div className="welcome">
                          <small>从观察到一张好用的表</small>
                          <h2>边聊，边整理。</h2>
                          <p>讨论、打标、修正、聚合，可以随时穿插。所有结果都留在右侧草稿里。</p>
                          {!visualAllowed && (
                            <p className="capability-note">
                              当前部署关闭了自动视觉打标；可双击图片查看高清原图并人工核对。
                            </p>
                          )}
                        </div>
                        {activeMessages.map((m) => (
                          <ChatMessage
                            key={m.id}
                            message={m}
                            legacy={data.legacy_message_ids?.includes(m.id)}
                            questions={(data.questions || []).filter((q) => q.message_id === m.id)}
                            onBind={(a) => handle(() => bindAttachment(a))}
                            readOnly
                          />
                        ))}
                        <div ref={chatEnd} />
                      </div>
                      <div className="chat-models">
                        <label>
                          对话
                          <select value={textModel} onChange={(e) => setTextModel(e.target.value)}>
                            {modelOptions.map((x) => (
                              <option key={'t' + x.ref} value={x.ref}>
                                {x.ref}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          看图
                          <select value={visionModel} onChange={(e) => setVisionModel(e.target.value)}>
                            {modelOptions.map((x) => (
                              <option key={'v' + x.ref} value={x.ref}>
                                {x.ref}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="compatibility-note">
                        <strong>旧版标签对话仅用于查看历史记录。</strong>
                        <span>新的对话与打标请使用「Agent 会话」；这里不再发起新的旧版 Agent 回合。</span>
                      </div>
                    </>
                  )}
                </aside>
                <section className="sheet-panel">
                  <div className="sheet-heading">
                    <div>
                      <div className="eyebrow">PRODUCT WORKSHEET</div>
                      <h1>
                        {version
                          ? '正式版本 V' + data.versions.find((v) => v.id === version)?.version
                          : '持续草稿'}
                        <span>
                          {data.rows.length} 件商品 · {shownColumns.length} 个标签
                        </span>
                      </h1>
                      <small className="source-meta" title={data.dataset.sha256}>
                        {data.dataset.source_filename || data.dataset.name} · {data.dataset.sheet} · SHA256{' '}
                        {data.dataset.sha256?.slice(0, 12)}…
                      </small>
                    </div>
                    <div className="button-row">
                      <select
                        aria-label="查看版本"
                        value={version}
                        onChange={(e) => handle(() => pickVersion(e.target.value))}
                      >
                        <option value="">当前草稿</option>
                        {data.versions.map((v) => (
                          <option key={v.id} value={v.id}>
                            V{v.version}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => {
                          setLeft(data.versions[0]?.id || '');
                          setDiff(null);
                          setModal('compare');
                        }}
                      >
                        <History size={15} />
                        比较
                      </button>
                      <button
                        disabled={!!version || running}
                        title={running ? '请先暂停任务' : '冻结当前草稿'}
                        onClick={() =>
                          handle(async () => {
                            let v = await api(`/api/drafts/${did}/versions`, {});
                            setNotice(`V${v.version} 已保存，继续编辑草稿不会改变这个版本。`);
                          })
                        }
                      >
                        <Save size={15} />
                        保存版本
                      </button>
                      <button
                        className="primary"
                        onClick={() => {
                          setExports(shownColumns.map((c) => c.id));
                          setModal('export');
                        }}
                      >
                        <Download size={15} />
                        导出
                      </button>
                    </div>
                  </div>
                  <div className="sheet-toolbar">
                    <div className="search">
                      <Search size={15} />
                      <input
                        aria-label="搜索商品"
                        placeholder="搜索 ASIN、商品或标签"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                    </div>
                    <button onClick={() => setModal('columns')}>
                      <Columns3 size={15} />
                      列管理
                    </button>
                    <button onClick={() => setModal('facts')}>文字底稿</button>
                    <button disabled={!!version} onClick={() => setTemplateOpen(true)}>
                      标签标准
                    </button>
                    <button disabled={!!version} onClick={() => setModal('adopt')}>
                      已有标签反推/接入
                    </button>
                    <button onClick={() => setFilterColumn(columns.find((c) => !c.fixed)?.id || 'asin')}>
                      筛选{filters.length ? ' · ' + filters.length + '列' : ''}
                    </button>
                    <select
                      aria-label="行高预设"
                      value={[48, 80, 120].includes(rowHeight) ? rowHeight : ''}
                      onChange={(e) => setRowHeight(Number(e.target.value))}
                    >
                      <option value="">自定义行高</option>
                      <option value="48">紧凑</option>
                      <option value="80">标准</option>
                      <option value="120">大图</option>
                    </select>
                    <input
                      className="row-height-input"
                      aria-label="统一行高"
                      type="number"
                      min="40"
                      max="200"
                      value={rowHeight}
                      onChange={(e) =>
                        setRowHeight(Math.min(200, Math.max(40, Number(e.target.value) || 40)))
                      }
                    />
                    <button
                      disabled={!!currentProposal}
                      title={currentProposal ? '请先处理待确认提案' : undefined}
                      onClick={() => setFocus(!focus)}
                    >
                      {focus ? '返回对话' : '表格专注'}
                    </button>
                    <button onClick={() => handle(copy)} disabled={!range}>
                      复制区域
                    </button>
                    <div className="grow" />
                    <button disabled={!!version} onClick={() => setModal('add')}>
                      <Plus size={15} />
                      新增标签
                    </button>
                    <button
                      disabled={!!version}
                      onClick={() => {
                        setExecuteColumns([]);
                        setForceRecompute(false);
                        setModal('run');
                      }}
                    >
                      <Play size={15} />
                      安排打标
                    </button>
                  </div>
                  <div className="workflow-dispatch-bar">
                    <div className="workflow-dispatch-copy">
                      <b>数据流转</b>
                      <span>已勾选 {selected.length} 行 · 最多 100 行</span>
                    </div>
                    <label>
                      站点
                      <select
                        aria-label="推送任务站点"
                        value={dispatchMarketplace}
                        onChange={(e) => setDispatchMarketplace(e.target.value)}
                      >
                        {['US', 'UK', 'DE', 'CA', 'FR', 'JP', 'IT', 'ES'].map((site) => (
                          <option key={site} value={site}>
                            {site}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="checkline">
                      <input
                        type="checkbox"
                        checked={dispatchChildOnly}
                        onChange={(e) => setDispatchChildOnly(e.target.checked)}
                      />
                      只推送商品详情链接中的子 ASIN
                    </label>
                    <label>
                      VOC 交接
                      <select
                        aria-label="评论完成后的 VOC 交接策略"
                        value={autoVocPolicy}
                        onChange={(e) => setAutoVocPolicy(e.target.value)}
                      >
                        <option value="completed_only">仅完整成功后自动创建 VOC</option>
                        <option value="any_exported">部分失败但有评论时也启动 VOC</option>
                      </select>
                    </label>
                    <div className="grow" />
                    <button
                      disabled={!selected.length || !!version || dispatchBusy}
                      onClick={() => handle(() => dispatchToProject('keywords'))}
                    >
                      推送关键词调研
                    </button>
                    <button
                      className="primary"
                      disabled={!selected.length || !!version || dispatchBusy}
                      onClick={() => handle(() => dispatchToProject('reviews'))}
                    >
                      启动 Amazon 评论采集
                    </button>
                  </div>
                  {(filters.length > 0 || query) && (
                    <div className="filter-summary">
                      <b>
                        显示 {rows.length}/{data.rows.length} 行 · 已筛选 {filters.length} 列
                      </b>
                      {filters.map((f) => (
                        <button key={f.column_id} onClick={() => setFilterColumn(f.column_id)}>
                          {allFilterColumns.find((c) => c.id === f.column_id)?.name || '已隐藏字段'}：
                          {f.values ? f.values.map((v) => valueText(v) || '空白').join(' / ') : '全部值'}
                          {f.keywords?.length ? ' · ' + f.keywords.join(' / ') : ''}
                          {f.states?.length ? ' · ' + f.states.map((x) => LABEL[x]).join(' / ') : ''}
                          <span
                            onClick={(e) => {
                              e.stopPropagation();
                              setFilters((fs) => fs.filter((x) => x.column_id !== f.column_id));
                            }}
                          >
                            ×
                          </span>
                        </button>
                      ))}
                      <button
                        onClick={() => {
                          setFilters([]);
                          setQuery('');
                        }}
                      >
                        清除全部
                      </button>
                    </div>
                  )}
                  <div
                    className="table-wrap"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if ((e.ctrlKey || e.metaKey) && e.key === 'c' && !edit) {
                        e.preventDefault();
                        handle(copy);
                      }
                    }}
                  >
                    <table
                      className="product-table"
                      style={{
                        width:
                          42 +
                          columns.reduce(
                            (s, c) =>
                              s + (c.id === 'asin' ? 144 : c.id === 'image' ? 100 : widths[c.id] || 190),
                            0
                          ),
                      }}
                    >
                      <colgroup>
                        <col style={{ width: 42 }} />
                        {columns.map((c) => (
                          <col
                            key={c.id}
                            style={{
                              width: c.id === 'asin' ? 144 : c.id === 'image' ? 100 : widths[c.id] || 190,
                            }}
                          />
                        ))}
                      </colgroup>
                      <thead>
                        <tr>
                          <th className="select-col">
                            <input
                              aria-label="选择全部可见商品"
                              type="checkbox"
                              checked={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
                              onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])}
                            />
                          </th>
                          {columns.map((c) => (
                            <th
                              key={c.id}
                              className={
                                (c.fixed ? 'fixed ' + c.id : '') +
                                (filters.some((f) => f.column_id === c.id) ? ' filtered-column' : '')
                              }
                              onClick={() =>
                                c.id !== 'image' &&
                                setSort({ id: c.id, dir: sort?.id === c.id ? -sort.dir : 1 })
                              }
                            >
                              <span className="header-name">{c.name}</span>
                              <button
                                className="header-filter"
                                aria-label={'筛选 ' + c.name}
                                title={'筛选 ' + c.name}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFilterColumn(c.id);
                                }}
                              >
                                {filters.some((f) => f.column_id === c.id) ? '▼●' : '▽'}
                              </button>
                              {sort?.id === c.id ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                              {!c.fixed && <span className="resizer" onMouseDown={(e) => resize(e, c)} />}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, ri) => (
                          <tr key={r.id} className={selected.includes(r.id) ? 'row-selected' : ''}>
                            <td className="select-col">
                              <input
                                aria-label={'选择 ' + r.anchor}
                                type="checkbox"
                                checked={selected.includes(r.id)}
                                onChange={() => setSelected(toggle(selected, r.id))}
                              />
                            </td>
                            {columns.map((c, ci) => {
                              let cell = r.cells[c.id],
                                tag = !c.fixed && !c.raw,
                                hl =
                                  range &&
                                  ri >= Math.min(range.start.r, range.end.r) &&
                                  ri <= Math.max(range.start.r, range.end.r) &&
                                  ci >= Math.min(range.start.c, range.end.c) &&
                                  ci <= Math.max(range.start.c, range.end.c);
                              return (
                                <td
                                  key={c.id}
                                  className={`${c.fixed ? 'fixed ' + c.id : ''} ${hl ? 'range' : ''} ${tag ? 'tag-cell' : ''}`}
                                  onMouseDown={(e) => {
                                    if (e.target.tagName === 'INPUT') return;
                                    drag.current = true;
                                    setRange({ start: { r: ri, c: ci }, end: { r: ri, c: ci } });
                                  }}
                                  onMouseEnter={() => {
                                    if (drag.current)
                                      setRange((a) => (a ? { ...a, end: { r: ri, c: ci } } : a));
                                  }}
                                  title={
                                    c.id === 'asin'
                                      ? `来源：${{ asin: 'ASIN', sku: 'SKU', parent_asin: '父ASIN', row: '原始行号' }[r.identity_source] || '未知'}`
                                      : tag
                                        ? LABEL[cell?.status || 'pending']
                                        : undefined
                                  }
                                  onClick={() => {
                                    if (tag && !edit) {
                                      clearTimeout(detailClick.current);
                                      detailClick.current = setTimeout(
                                        () => setDetail({ pid: r.id, cid: c.id }),
                                        500
                                      );
                                    }
                                  }}
                                  onDoubleClick={() => {
                                    clearTimeout(detailClick.current);
                                    if (c.id === 'image') setImageProduct(r.id);
                                    else if (tag && !version) beginEdit(r, c);
                                  }}
                                >
                                  {c.id === 'image' ? (
                                    r.assets.some((a) => a.path) ? (
                                      <img
                                        loading="lazy"
                                        alt={r.anchor}
                                        src={'/api/assets/' + r.assets.find((a) => a.path).id}
                                      />
                                    ) : (
                                      <small>无图片</small>
                                    )
                                  ) : edit?.pid === r.id && edit?.cid === c.id ? (
                                    edit.attribute ? (
                                      <select
                                        autoFocus
                                        aria-label="修改属性单元格"
                                        value={editValue}
                                        onChange={(e) => setEditValue(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') handle(saveEdit);
                                          if (e.key === 'Escape') setEdit(null);
                                        }}
                                        onBlur={() => handle(saveEdit)}
                                      >
                                        <option value="">空白／未知</option>
                                        <option value="✓">✓ 明确命中</option>
                                        <option value="❌">❌ 明确不命中</option>
                                      </select>
                                    ) : (
                                      <input
                                        autoFocus
                                        aria-label="修改单元格"
                                        value={editValue}
                                        onChange={(e) => setEditValue(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') handle(saveEdit);
                                          if (e.key === 'Escape') setEdit(null);
                                        }}
                                        onBlur={() => handle(saveEdit)}
                                      />
                                    )
                                  ) : (
                                    <>
                                      <span
                                        className={
                                          tag && cell?.status !== 'ready'
                                            ? 'cell-status ' + (cell?.status || 'pending')
                                            : ''
                                        }
                                      >
                                        {cellText(r, c)}
                                      </span>
                                      {c.definition?.attribute && cell?.status !== 'ready' && (
                                        <small className={'attribute-state ' + (cell?.status || 'pending')}>
                                          {LABEL[cell?.status || 'pending']}
                                        </small>
                                      )}
                                      {cell?.evidence?.reuse_source && (
                                        <small className="manual-mark" title="严格匹配复用，点击查看来源">
                                          {cell.evidence.reuse_source.manual ? '复用人工' : '复用'}
                                        </small>
                                      )}
                                      {cell?.manual && <small className="manual-mark">人</small>}
                                      {cell?.conflict && <small className="conflict-mark">有冲突</small>}
                                    </>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!rows.length && <div className="empty">没有匹配的商品</div>}
                  </div>
                  <div className="sheet-foot">
                    <span>
                      {rows.length} 行可见 · 已选 {selected.length} 行
                    </span>
                    <span>单击查看证据 · 双击修改 · 拖动选择区域 · 表头排序</span>
                    <span>
                      <i className="dot" />
                      自动保存
                    </span>
                  </div>
                  <div className={'jobs ' + (!jobsOpen ? 'collapsed' : '')}>
                    <div className="jobs-title">
                      <button onClick={() => setJobsOpen(!jobsOpen)}>
                        {jobsOpen ? '收起任务' : '展开任务'}
                      </button>
                      <strong>执行任务</strong>
                      <span>
                        {data.jobs.filter((j) => ['running', 'queued'].includes(j.status)).length} 个运行 ·{' '}
                        {data.jobs.filter((j) => !j.archived && j.status === 'partial').length} 个待处理
                      </span>
                    </div>
                    <div className="jobs-scroll">
                      {!data.jobs.length ? (
                        <p>选定标签后安排打标，结果会逐步填入表格。</p>
                      ) : (
                        [...data.jobs]
                          .filter((j) => !j.archived)
                          .sort((a, b) => b.created_at.localeCompare(a.created_at))
                          .slice(0, 5)
                          .map((j) => (
                            <div className="job" key={j.id}>
                              <div className="job-summary">
                                <span className={'job-state ' + j.status}>{LABEL[j.status]}</span>
                                <b>
                                  {j.spec.kind === 'image_download'
                                    ? '图片下载'
                                    : j.spec.kind === 'text_facts'
                                      ? '上传文字拆解'
                                      : j.spec.columns.map((c) => c.definition.name).join('、')}
                                </b>
                                <span>
                                  {j.spec.kind === 'image_download'
                                    ? `${j.metrics.images_completed || 0}/${j.metrics.images_expected || 0} 张图片`
                                    : `${j.completed_count ?? j.completed?.length ?? 0}/${j.expected_count ?? Object.keys(j.spec.expected || {}).length} 单元格`}
                                </span>
                                <span>
                                  {j.spec.kind === 'image_download'
                                    ? `失败 ${j.metrics.images_failed || 0} 张`
                                    : `${j.spec.sample ? '抽样' : '直接执行'} · ${j.spec.product_count ?? j.spec.product_ids?.length ?? 0} 件`}
                                </span>
                              </div>
                              <div className="job-actions">
                                <small>
                                  请求 {j.metrics.requests || 0} · 视觉 {j.metrics.vision_requests || 0} ·
                                  缓存 {j.metrics.cache_hits || 0}
                                  {j.metrics.wall_seconds != null
                                    ? ` · ${j.metrics.wall_seconds.toFixed(1)}s`
                                    : ''}
                                </small>
                                {['queued', 'running'].includes(j.status) && (
                                  <button onClick={() => handle(() => api(`/api/jobs/${j.id}/stop`, {}))}>
                                    <Pause size={13} />
                                    暂停
                                  </button>
                                )}
                                {['queued', 'running', 'pausing'].includes(j.status) && (
                                  <button onClick={() => handle(() => api(`/api/jobs/${j.id}/cancel`, {}))}>
                                    取消
                                  </button>
                                )}
                                {['partial', 'paused', 'interrupted'].includes(j.status) && (
                                  <button onClick={() => handle(() => api(`/api/jobs/${j.id}/resume`, {}))}>
                                    <RefreshCw size={13} />
                                    继续
                                  </button>
                                )}
                                <button
                                  onClick={() =>
                                    handle(async () => setModal({ job: await api('/api/jobs/' + j.id) }))
                                  }
                                >
                                  详情
                                </button>
                                {!['queued', 'running', 'pausing', 'cancelling'].includes(j.status) && (
                                  <button
                                    onClick={() =>
                                      handle(() =>
                                        api(`/api/drafts/${did}/jobs/${j.id}/disposition`, {
                                          action: 'archive',
                                        })
                                      )
                                    }
                                  >
                                    归档
                                  </button>
                                )}
                              </div>
                              {Object.keys(j.metrics.definition_gaps || {}).length > 0 && (
                                <div className="definition-gaps">
                                  <b>待整理特征</b>
                                  <span>
                                    {Object.values(j.metrics.definition_gaps)
                                      .map((g) => `${g.column_name}：${g.values.join('、')}`)
                                      .join('；')}
                                  </span>
                                  <small>
                                    这里只汇总，不会自动拆列。请在对话中选择需要保留的特征后，再生成一次变更提案。
                                  </small>
                                </div>
                              )}
                            </div>
                          ))
                      )}
                    </div>
                  </div>
                </section>
              </main>
            )}
          </ModuleBoundary>
          {data && page === PAGE.TAGGING && (
            <div className="utility-dock">
              <button disabled={!!version} onClick={() => setToolsPanel('fields')}>
                字段用途
              </button>
              <button onClick={() => setToolsPanel('profile')}>数据概览</button>
              {imageDownload.total > 0 && (
                <button
                  disabled={!!version || imageDownload.active || !imageDownload.missing}
                  onClick={startImageDownload}
                >
                  {imageDownload.active
                    ? '图片下载中'
                    : imageDownload.missing
                      ? `下载缺失图片（${imageDownload.missing}）`
                      : '图片已齐'}
                </button>
              )}
              <button onClick={() => setShowHistory(!showHistory)}>任务与局部修复</button>
            </div>
          )}
          {page === PAGE.TAGGING && data && showHistory && (
            <div className="detail-drawer">
              <div className="panel-heading">
                <strong>全部任务与局部修复</strong>
                <button onClick={() => setShowHistory(false)}>关闭</button>
              </div>
              <div className="drawer-body">
                {repairJobIds.length > 0 && (
                  <button
                    className="primary repair-all"
                    onClick={() =>
                      handle(async () => {
                        const scope = await api(`/api/drafts/${did}/repair-scopes`, {
                          job_ids: repairJobIds,
                        });
                        setToolsPanel({ repairScope: scope.id });
                      })
                    }
                  >
                    汇总修复 {repairJobIds.length} 个任务的失败项
                  </button>
                )}
                {[...data.jobs].reverse().map((j) => (
                  <section key={j.id}>
                    <b>
                      {j.spec.kind === 'text_facts'
                        ? '文字底稿'
                        : j.spec.columns.map((c) => c.definition.name).join('、')}
                    </b>
                    <p>
                      {LABEL[j.status]} · {j.archived ? '已归档' : '保留在任务区'}
                    </p>
                    <button onClick={() => setToolsPanel({ job: j.id })}>查看失败项 / 局部修复</button>
                    {!['queued', 'running', 'pausing', 'cancelling'].includes(j.status) && (
                      <button
                        onClick={() =>
                          handle(() =>
                            api(`/api/drafts/${did}/jobs/${j.id}/disposition`, {
                              action: j.archived ? 'restore' : 'archive',
                            })
                          )
                        }
                      >
                        {j.archived ? '恢复任务记录' : '归档任务记录'}
                      </button>
                    )}
                  </section>
                ))}
              </div>
            </div>
          )}
          {page === PAGE.TAGGING && toolsPanel && data && (
            <WorkbenchTools
              kind={toolsPanel}
              did={did}
              data={data}
              api={api}
              visualTagging={visualAllowed}
              onClose={() => setToolsPanel(null)}
              onProposal={receiveProposal}
            />
          )}
          {page === PAGE.TAGGING &&
            detail &&
            table &&
            (() => {
              let r = table.rows.find((r) => r.id === detail.pid),
                c = table.columns.find((c) => c.id === detail.cid),
                cell = r?.cells[detail.cid];
              if (!c) return null;
              return (
                <div className="detail-drawer">
                  <div className="panel-heading">
                    <strong>单元格详情</strong>
                    <button onClick={() => setDetail(null)}>
                      <X size={17} />
                    </button>
                  </div>
                  <div className="drawer-body">
                    <small>{r.anchor}</small>
                    <h2>{c.definition.name}</h2>
                    <div className="big-value">{pretty(cell?.value)}</div>
                    <p>
                      {LABEL[cell?.status || 'pending']} · 定义修订 {c.revision}
                    </p>
                    {[
                      ['原始观察', cell?.raw_value],
                      ['人工修正', cell?.manual],
                      ['定义与规则', c.definition],
                      ['证据与执行来源', cell?.evidence],
                      ['冲突候选', cell?.conflict],
                    ].map(([n, v]) => (
                      <section key={n}>
                        <h4>{n}</h4>
                        <pre>{pretty(v)}</pre>
                      </section>
                    ))}
                    {!version && <button onClick={() => beginEdit(r, c)}>修改这个值</button>}
                  </div>
                </div>
              );
            })()}
          {modal && page === PAGE.TAGGING && (
            <div
              className="modal-backdrop"
              onMouseDown={(e) => e.target === e.currentTarget && setModal(null)}
            >
              <div className="modal">
                <div className="panel-heading">
                  <strong>
                    {typeof modal === 'object'
                      ? '任务详情'
                      : {
                          columns: '选择展示的列',
                          export: '导出工作表',
                          compare: '比较版本',
                          add: '新增标签提案',
                          adopt: '已有标签反推与接入',
                          run: '安排打标',
                          filter: '筛选标签值',
                          facts: '文字信息底稿',
                        }[modal]}
                  </strong>
                  <button onClick={() => setModal(null)}>
                    <X size={18} />
                  </button>
                </div>
                <div className="modal-body">
                  {modal === 'facts' && (
                    <>
                      <p>
                        工作台默认文本模型会整理 SKU
                        与详细参数的属性列。原文保留；同名属性按来源分列，缺失值留空。
                      </p>
                      {importTask && (
                        <p>
                          文字属性：{importTask.metrics?.attributes_completed || 0}/
                          {importTask.metrics?.attributes_expected || 0} 完成
                        </p>
                      )}
                      {imageDownload.total > 0 && (
                        <p>
                          图片：{imageDownload.saved}/{imageDownload.total} 已下载 · 尚缺{' '}
                          {imageDownload.missing}
                          {imageDownload.job
                            ? ` · 最近下载任务${LABEL[imageDownload.job.status] || imageDownload.job.status}`
                            : ''}
                        </p>
                      )}
                      {!version && (
                        <button
                          disabled={imageDownload.active}
                          onClick={() =>
                            handle(async () => {
                              const task = await api(`/api/drafts/${did}/text-records/extract`, {});
                              setNotice(`已安排导入整理任务 ${task.id}；成功项会复用。`);
                            })
                          }
                        >
                          提取／重试属性与图片
                        </button>
                      )}
                      {table.rows.map((r) => (
                        <details key={r.id}>
                          <summary>
                            {r.anchor} · {r.text_record ? LABEL[r.text_record.status] : '尚未提取'}
                          </summary>
                          {r.text_record?.error && <p>{r.text_record.error}</p>}
                          <pre>{pretty(r.text_record?.content)}</pre>
                          <h4>原文与来源</h4>
                          <pre>{pretty(r.text_record?.source || r.fields)}</pre>
                        </details>
                      ))}
                    </>
                  )}
                  {modal === 'columns' && !version && (
                    <>
                      <h4>标签结构与回收区</h4>
                      <p>归档保留值和证据；恢复单列会把多命中保留为待确认，不自动取舍。</p>
                      {data.columns
                        .filter((c) => !c.definition.parent_id || c.definition.archived)
                        .map((c) => (
                          <div className="export-order" key={c.id}>
                            <span>
                              {c.definition.name}
                              {c.definition.archived ? '（已归档）' : ''}
                            </span>
                            <button
                              onClick={() =>
                                handle(async () => {
                                  await propose([
                                    {
                                      kind: c.definition.archived ? 'restore_column' : 'archive_column',
                                      column_id: c.id,
                                    },
                                  ]);
                                  setModal(null);
                                })
                              }
                            >
                              {c.definition.archived ? '恢复' : '归档'}
                            </button>
                            {c.definition.expanded && (
                              <button
                                onClick={() =>
                                  handle(async () => {
                                    await propose([{ kind: 'collapse', column_id: c.id }]);
                                    setModal(null);
                                  })
                                }
                              >
                                恢复为单列
                              </button>
                            )}
                          </div>
                        ))}
                    </>
                  )}
                  {modal === 'columns' && (
                    <>
                      <h4>标签列</h4>
                      {shownColumns.map((c) => (
                        <div className="source-label-row" key={c.id}>
                          <label className="checkline">
                            <input
                              type="checkbox"
                              checked={visible.includes(c.id)}
                              onChange={() => setVisible(toggle(visible, c.id))}
                            />
                            {c.definition.name}
                            {c.definition.adopted_source ? '（原列续打）' : ''}
                          </label>
                          {c.definition.adopted_source && !version && (
                            <button
                              onClick={() =>
                                handle(async () => {
                                  const updated = await api(`/api/drafts/${did}/source-labels/${c.id}`, {
                                    active: !c.definition.adoption_active,
                                  });
                                  setData((old) => ({
                                    ...old,
                                    columns: old.columns.map((x) => (x.id === updated.id ? updated : x)),
                                  }));
                                  setNotice(
                                    updated.definition.adoption_active
                                      ? '已恢复原列续打和原位导出。'
                                      : '已停用接管；原字段和历史结果仍保留。'
                                  );
                                })
                              }
                            >
                              {c.definition.adoption_active ? '停用接管' : '恢复接管'}
                            </button>
                          )}
                        </div>
                      ))}
                      <h4>原始字段 · ASIN 和图片固定显示</h4>
                      <div className="field-list">
                        {data.dataset.headers
                          .filter((h) => !['ASIN', '图片'].includes(h))
                          .map((h) => (
                            <label className="checkline" key={h}>
                              <input
                                type="checkbox"
                                checked={raw.includes(h)}
                                onChange={() => setRaw(toggle(raw, h))}
                              />
                              {h}
                            </label>
                          ))}
                      </div>
                    </>
                  )}
                  {modal === 'adopt' && (
                    <SourceLabelDialog
                      did={did}
                      data={data}
                      api={api}
                      textModel={textModel}
                      visionModel={visionModel}
                      textCredential={textCredential}
                      visionCredential={visionCredential}
                      onClose={() => setModal(null)}
                      onDone={(result) => {
                        setNotice(
                          `${result.mode === 'revised' ? '已修订现有标准；' : '已接入；'}已保护 ${result.counts.protected} 个人工值，${result.counts.blank} 个空白待补，${result.counts.review} 个待复核。`
                        );
                        load();
                      }}
                    />
                  )}
                  {modal === 'filter' && (
                    <>
                      <label>
                        标签列
                        <select
                          value={filter.cid}
                          onChange={(e) => setFilter({ ...filter, cid: e.target.value })}
                        >
                          <option value="">不筛选</option>
                          {shownColumns.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.definition.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        值包含
                        <input
                          value={filter.value}
                          onChange={(e) => setFilter({ ...filter, value: e.target.value })}
                        />
                      </label>
                      <button onClick={() => setModal(null)}>应用筛选</button>
                    </>
                  )}
                  {modal === 'add' && (
                    <>
                      <p>也可在左侧对话描述目标，让 Reasonix 先观察代表主图并完善定义。</p>
                      <label>
                        中文标签名称
                        <input value={name} onChange={(e) => setName(e.target.value)} />
                      </label>
                      <label>
                        判断定义与边界
                        <textarea value={definition} onChange={(e) => setDefinition(e.target.value)} />
                      </label>
                      <label>
                        证据来源
                        <select value={source} onChange={(e) => setSource(e.target.value)}>
                          <option value="text">纯文字</option>
                          {visualAllowed && <option value="image">商品主图</option>}
                          {visualAllowed && <option value="both">文字和商品主图</option>}
                        </select>
                      </label>
                      <button
                        className="primary"
                        disabled={!name || definition.length < 5}
                        onClick={() =>
                          handle(async () => {
                            let key = 'tag_' + Date.now();
                            await propose([
                              {
                                kind: 'add',
                                definition: { key: key, name, definition, type: 'FACT', source, options: [] },
                              },
                              {
                                kind: 'execute',
                                targets: [{ column_id: '$' + key, product_ids: data.rows.map((r) => r.id) }],
                                overwrite: false,
                                refresh_images: false,
                              },
                            ]);
                            setModal(null);
                            setName('');
                            setDefinition('');
                          })
                        }
                      >
                        生成待确认提案
                      </button>
                    </>
                  )}
                  {modal === 'run' && (
                    <>
                      <p>选择本次执行的标签，与列显示无关。已有人工修正默认保留。</p>
                      <div className="tag-list">
                        {shownColumns.map((c) => {
                          const disabled = !canExecute(c),
                            reason =
                              c.definition.source === 'manual' ? '仅人工，不自动打标' : '视觉模型未启用';
                          return (
                            <label key={c.id} title={disabled ? reason : ''}>
                              <input
                                type="checkbox"
                                disabled={disabled}
                                checked={executeColumns.includes(c.id)}
                                onChange={() => setExecuteColumns(toggle(executeColumns, c.id))}
                              />
                              {c.definition.name}
                              {disabled ? '（' + reason + '）' : ''}
                            </label>
                          );
                        })}
                      </div>
                      <label>
                        商品范围
                        <select value={scope} onChange={(e) => setScope(e.target.value)}>
                          <option value="all">全部 {data.rows.length} 件</option>
                          <option value="filtered">筛选结果 {rows.length} 件</option>
                          <option value="selected">勾选商品 {selected.length} 件</option>
                        </select>
                      </label>
                      <label className="checkline">
                        <input
                          type="checkbox"
                          checked={forceRecompute}
                          onChange={(e) => setForceRecompute(e.target.checked)}
                        />
                        强制重算已有结果（执行后发生的人工修改仍受保护）
                      </label>
                      <button
                        className="primary"
                        disabled={
                          !executeColumns.length ||
                          executeColumns.some((id) => !executionColumns.some((c) => c.id === id))
                        }
                        onClick={() =>
                          handle(async () => {
                            await propose([
                              {
                                kind: 'execute',
                                targets: executeColumns.map((column_id) => ({
                                  column_id,
                                  product_ids: scopeIds(),
                                })),
                                overwrite: forceRecompute,
                                force_recompute: forceRecompute,
                                reuse_results: !forceRecompute,
                                refresh_images: false,
                              },
                            ]);
                            setModal(null);
                          })
                        }
                      >
                        生成执行提案
                      </button>
                      <p>
                        确认时选择直接执行或抽样 min(20,
                        选定商品数)。视觉任务按一件商品一张主图执行，任务详情分别显示视觉请求和缓存。
                      </p>
                    </>
                  )}
                  {modal === 'export' && (
                    <>
                      <p>保留全部 {data.dataset.headers.length} 个原始字段和图片，仅附加勾选标签。</p>
                      {shownColumns.map((c) => (
                        <label className="checkline" key={c.id}>
                          <input
                            type="checkbox"
                            checked={exports.includes(c.id)}
                            onChange={() => setExports(toggle(exports, c.id))}
                          />
                          {c.definition.name}
                        </label>
                      ))}
                      <h4>附加列顺序</h4>
                      {exports.map((cid, i) => (
                        <div className="export-order" key={cid}>
                          <span>
                            {i + 1}. {table.columns.find((c) => c.id === cid)?.definition.name}
                          </span>
                          <button
                            disabled={!i}
                            onClick={() =>
                              setExports((xs) => {
                                let a = [...xs];
                                [a[i - 1], a[i]] = [a[i], a[i - 1]];
                                return a;
                              })
                            }
                          >
                            上移
                          </button>
                        </div>
                      ))}
                      <button className="primary" onClick={() => handle(download)}>
                        <Download size={15} />
                        导出{version ? '正式版本' : '当前草稿'}
                      </button>
                    </>
                  )}
                  {modal === 'compare' && (
                    <>
                      <div className="compare-picks">
                        <select
                          aria-label="比较左侧版本"
                          value={left}
                          onChange={(e) => setLeft(e.target.value)}
                        >
                          <option value="">选择正式版本</option>
                          {data.versions.map((v) => (
                            <option key={v.id} value={v.id}>
                              V{v.version}
                            </option>
                          ))}
                        </select>
                        <span>→</span>
                        <select
                          aria-label="比较右侧版本"
                          value={right}
                          onChange={(e) => setRight(e.target.value)}
                        >
                          <option value="">当前草稿</option>
                          {data.versions.map((v) => (
                            <option key={v.id} value={v.id}>
                              V{v.version}
                            </option>
                          ))}
                        </select>
                        <button
                          disabled={!left}
                          onClick={() =>
                            handle(async () =>
                              setDiff(
                                await api(
                                  `/api/drafts/${did}/compare?left=${left}${right ? '&right=' + right : ''}`
                                )
                              )
                            )
                          }
                        >
                          比较
                        </button>
                      </div>
                      {diff && (
                        <>
                          <p>{diff.length} 处差异</p>
                          {diff.map((d, i) => (
                            <div className="difference" key={i}>
                              <b>
                                {d.asin || '定义'} · {d.column}
                              </b>
                              <p>
                                {pretty(d.kind === 'definition' ? d.before?.definition : d.before)} →{' '}
                                {pretty(d.kind === 'definition' ? d.after?.definition : d.after)}
                              </p>
                            </div>
                          ))}
                        </>
                      )}
                    </>
                  )}
                  {typeof modal === 'object' && (
                    <>
                      <p>
                        {LABEL[modal.job.status]} · {modal.job.id}
                      </p>
                      {Object.keys(modal.job.metrics.definition_gaps || {}).length > 0 && (
                        <>
                          <h4>待整理特征（未自动拆列）</h4>
                          <pre>{pretty(modal.job.metrics.definition_gaps)}</pre>
                        </>
                      )}
                      <h4>计时与请求</h4>
                      <pre>{pretty(modal.job.metrics)}</pre>
                      <p>
                        model_seconds 为并发请求累计等待，wall_seconds
                        为墙钟用时，两者不能相减。vision_seconds 是其中视觉部分。
                      </p>
                      <h4>失败项</h4>
                      <pre>{pretty(modal.job.errors)}</pre>
                      <h4>执行时冻结的规则</h4>
                      <pre>{pretty(modal.job.spec.columns)}</pre>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
          {filterColumn && data && (
            <FilterEditor
              columnId={filterColumn}
              columns={allFilterColumns}
              rows={table.rows}
              filters={filters}
              search={query}
              onClose={() => setFilterColumn(null)}
              onApply={(cid, f) =>
                setFilters((fs) => [...fs.filter((x) => x.column_id !== cid), ...(f ? [f] : [])])
              }
            />
          )}
          {imageProduct && (
            <ImageViewer rows={rows} productId={imageProduct} onClose={() => setImageProduct(null)} />
          )}
        </div>
      </div>
    </div>
  );
}
createRoot(document.getElementById('root')).render(<App />);
