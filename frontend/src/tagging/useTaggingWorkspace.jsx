import React, { useRef, useState, useEffect, useMemo } from 'react';
import { DEFAULT_PANEL, PANEL } from '../agentState';
import { PAGE } from '../workbenchFlow';
import { api } from '../api';
import { latestRequest } from '../taskRequests';
import { applyDraftEvent } from '../workbenchEvents';
import { columnName, pretty, LABEL } from '../tagging/worksheetValues';
import { imageDownloadSummary } from '../imageDownloadState';
import { matches, valueText, FilterEditor, ImageViewer } from '../sheetTools';
import { downloadTaskFile } from '../downloadTaskFile';
import { selectPending } from '../proposalState';
import { ProposalInbox } from '../tagging/ProposalInbox';
import { Plus, X, Table2 } from 'lucide-react';
import { StorageDialog } from '../settingsTools';
import { UploadDialog, TemplateDialog } from '../projectTools';
import { Conversation } from '../tagging/Conversation';
import { SheetHeading } from '../tagging/SheetHeading';
import { WorksheetToolbar } from '../tagging/WorksheetToolbar';
import { ProjectDispatch } from '../tagging/ProjectDispatch';
import { WorksheetGrid } from '../tagging/WorksheetGrid';
import { TaggingJobs } from '../tagging/TaggingJobs';
import { VersionHistory } from '../tagging/VersionHistory';
import { WorkbenchTools } from '../workbenchTools';
import { TextFacts } from '../tagging/TextFacts';
import { ColumnActions } from '../tagging/ColumnActions';
import { VisibleColumns } from '../tagging/VisibleColumns';
import { SourceLabelDialog } from '../sourceLabelTools';
import { NewLabel } from '../tagging/NewLabel';
import { RunLabels } from '../tagging/RunLabels';
import { ExportSheet } from '../tagging/ExportSheet';
import { CompareVersions } from '../tagging/CompareVersions';
import { JobDetail } from '../tagging/JobDetail';
export function useTaggingWorkspace({
  route,
  navigate,
  onWorkspaceChange,
  projectList,
  datasets,
  setDatasets,
  modelSettings,
  capabilities,
  textModel,
  setTextModel,
  visionModel,
  setVisionModel,
  setArchiveDispatchNotice,
}) {
  const page = route.page;
  const reload = useRef(null);
  const [projectFilter, setProjectFilter] = useState('');
  const [importFile, setImportFile] = useState(null),
    [templateOpen, setTemplateOpen] = useState(false),
    [forceRecompute, setForceRecompute] = useState(false),
    [storageOpen, setStorageOpen] = useState(false);
  const [did, setDid] = useState(''),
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
  const [name, setName] = useState(''),
    [definition, setDefinition] = useState(''),
    [source, setSource] = useState('text'),
    [connection, setConnection] = useState('连接中');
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
    [confirming, setConfirming] = useState('');
  const [agentMode, setAgentMode] = useState(DEFAULT_PANEL === PANEL.AGENT);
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
    const snapshots = latestRequest();
    reload.current = () =>
      snapshots.run(
        () => api('/api/drafts/' + did),
        (d) => {
          if (d.dataset.id !== did) return;
          const headers = d.dataset.headers.filter((h) => /^(SKU|详细参数)-.+属性$/.test(h));
          setRaw((current) => [...new Set([...current, ...headers])]);
          setData(d);
        },
        (e) => setError(e.message)
      );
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
          reload.current?.();
          return;
        }
        if (ev.kind === 'column') setVisible((v) => (v.includes(p.id) ? v : [...v, p.id]));
        setData((old) => applyDraftEvent(old, ev.kind, p));
      };
    });
    return () => {
      cancel = true;
      snapshots.cancel();
      reload.current = null;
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
    await downloadTaskFile('/api/drafts/' + did + '/export', '商品打标结果.xlsx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ columns: exports, version: version || null }),
    });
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
  useEffect(() => {
    if (currentProposal) {
      setAgentMode(true);
      setFocus(false);
    }
  }, [currentProposal?.id]);
  const proposalInbox = currentProposal && (
    <ProposalInbox
      setBound={setBound}
      setScope={setScope}
      currentProposal={currentProposal}
      data={data}
      scope={scope}
      visualAllowed={visualAllowed}
      proposalUsesVisual={proposalUsesVisual}
      confirming={confirming}
      handle={handle}
      confirm={confirm}
      did={did}
      otherPending={otherPending}
    />
  );
  if (page !== PAGE.TAGGING) return null;
  return {
    focus,
    rowHeight,
    hasApproval: !!currentProposal,
    projectId: data?.dataset?.workspace_id || projectFilter,
    header: (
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
    ),
    content: (
      <>
        {' '}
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
        {!data ? (
          <div className="empty">
            <Table2 size={38} />
            <h2>{did ? '正在打开工作表…' : '从一份商品表开始'}</h2>
            <p>支持嵌入图片的 Excel，保留所有原始字段。</p>
            <button onClick={() => file.current.click()}>导入 Excel</button>
          </div>
        ) : (
          <main className="workspace">
            <Conversation
              text={text}
              currentConversation={currentConversation}
              did={did}
              textModel={textModel}
              visionModel={visionModel}
              textCredential={textCredential}
              visionCredential={visionCredential}
              conversations={conversations}
              setCurrentConversation={setCurrentConversation}
              setText={setText}
              setTextModel={setTextModel}
              setVisionModel={setVisionModel}
              setBound={setBound}
              setConversations={setConversations}
              modelSettings={modelSettings}
              recycleConversation={recycleConversation}
              setRecycleConversation={setRecycleConversation}
              data={data}
              setNotice={setNotice}
              agentMode={agentMode}
              currentProposal={currentProposal}
              setAgentMode={setAgentMode}
              handle={handle}
              streaming={streaming}
              proposalInbox={proposalInbox}
              visualAllowed={visualAllowed}
              activeMessages={activeMessages}
              chatEnd={chatEnd}
              modelOptions={modelOptions}
            />

            <section className="sheet-panel">
              <SheetHeading
                version={version}
                data={data}
                shownColumns={shownColumns}
                handle={handle}
                pickVersion={pickVersion}
                setLeft={setLeft}
                setDiff={setDiff}
                setModal={setModal}
                running={running}
                did={did}
                setNotice={setNotice}
                setExports={setExports}
              />

              <WorksheetToolbar
                query={query}
                setQuery={setQuery}
                setModal={setModal}
                version={version}
                setTemplateOpen={setTemplateOpen}
                setFilterColumn={setFilterColumn}
                columns={columns}
                filters={filters}
                rowHeight={rowHeight}
                setRowHeight={setRowHeight}
                currentProposal={currentProposal}
                setFocus={setFocus}
                focus={focus}
                handle={handle}
                copy={copy}
                range={range}
                setExecuteColumns={setExecuteColumns}
                setForceRecompute={setForceRecompute}
              />

              <ProjectDispatch
                selected={selected}
                version={version}
                data={data}
                did={did}
                setArchiveDispatchNotice={setArchiveDispatchNotice}
                navigate={navigate}
                setNotice={setNotice}
                handle={handle}
              />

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
              <WorksheetGrid
                edit={edit}
                editing={editing}
                did={did}
                editValue={editValue}
                setEdit={setEdit}
                widths={widths}
                setWidths={setWidths}
                handle={handle}
                copy={copy}
                columns={columns}
                rows={rows}
                selected={selected}
                setSelected={setSelected}
                filters={filters}
                setSort={setSort}
                sort={sort}
                setFilterColumn={setFilterColumn}
                range={range}
                drag={drag}
                setRange={setRange}
                detailClick={detailClick}
                setDetail={setDetail}
                setImageProduct={setImageProduct}
                version={version}
                beginEdit={beginEdit}
                setEditValue={setEditValue}
                cellText={cellText}
              />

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
              <TaggingJobs
                jobsOpen={jobsOpen}
                setJobsOpen={setJobsOpen}
                data={data}
                handle={handle}
                setModal={setModal}
                did={did}
              />
            </section>
          </main>
        )}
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
          <VersionHistory
            setShowHistory={setShowHistory}
            repairJobIds={repairJobIds}
            handle={handle}
            did={did}
            setToolsPanel={setToolsPanel}
            data={data}
          />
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
          <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setModal(null)}>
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
                  <TextFacts
                    importTask={importTask}
                    imageDownload={imageDownload}
                    version={version}
                    handle={handle}
                    did={did}
                    setNotice={setNotice}
                    table={table}
                  />
                )}
                {modal === 'columns' && !version && (
                  <ColumnActions data={data} handle={handle} propose={propose} setModal={setModal} />
                )}
                {modal === 'columns' && (
                  <VisibleColumns
                    shownColumns={shownColumns}
                    visible={visible}
                    setVisible={setVisible}
                    version={version}
                    handle={handle}
                    did={did}
                    setData={setData}
                    setNotice={setNotice}
                    data={data}
                    raw={raw}
                    setRaw={setRaw}
                  />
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
                      reload.current?.();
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
                  <NewLabel
                    name={name}
                    setName={setName}
                    definition={definition}
                    setDefinition={setDefinition}
                    source={source}
                    setSource={setSource}
                    visualAllowed={visualAllowed}
                    handle={handle}
                    propose={propose}
                    data={data}
                    setModal={setModal}
                  />
                )}
                {modal === 'run' && (
                  <RunLabels
                    shownColumns={shownColumns}
                    canExecute={canExecute}
                    executeColumns={executeColumns}
                    setExecuteColumns={setExecuteColumns}
                    scope={scope}
                    setScope={setScope}
                    data={data}
                    rows={rows}
                    selected={selected}
                    forceRecompute={forceRecompute}
                    setForceRecompute={setForceRecompute}
                    executionColumns={executionColumns}
                    handle={handle}
                    propose={propose}
                    scopeIds={scopeIds}
                    setModal={setModal}
                  />
                )}
                {modal === 'export' && (
                  <ExportSheet
                    data={data}
                    shownColumns={shownColumns}
                    exports={exports}
                    setExports={setExports}
                    table={table}
                    handle={handle}
                    download={download}
                    version={version}
                  />
                )}
                {modal === 'compare' && (
                  <CompareVersions
                    left={left}
                    setLeft={setLeft}
                    data={data}
                    right={right}
                    setRight={setRight}
                    handle={handle}
                    setDiff={setDiff}
                    did={did}
                    diff={diff}
                  />
                )}
                {typeof modal === 'object' && <JobDetail modal={modal} />}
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
      </>
    ),
  };
}
