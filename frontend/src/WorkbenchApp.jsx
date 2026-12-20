import React, { useState, useRef, useMemo, useEffect, lazy, Suspense } from 'react';
import { useWorkbenchRoute, ProjectBar, ModuleBoundary } from './workbenchShell';
import { useProjects } from './useProjects';
import { api } from './api';
import { useTaggingWorkspace } from './tagging/useTaggingWorkspace';
import { PAGE } from './workbenchFlow';
import { WorkbenchHeader } from './WorkbenchHeader';
import { ProjectSidebar } from './projectSidebar';
import { claimUnassignedDraft } from './workbenchDraft';
import { X } from 'lucide-react';
import { WorkbenchHome, GlobalSettings } from './workbenchPages';

const KeywordResearch = lazy(() =>
  import('./keywordResearch').then((module) => ({ default: module.KeywordResearch }))
);
const ProductArchive = lazy(() =>
  import('./productArchive').then((module) => ({ default: module.ProductArchive }))
);
const Xunlongjue = lazy(() => import('./Xunlongjue').then((module) => ({ default: module.Xunlongjue })));
const AmazonScraper = lazy(() =>
  import('./amazonScraper').then((module) => ({ default: module.AmazonScraper }))
);
const AmazonReviewsVoc = lazy(() =>
  import('./amazonReviewsVoc').then((module) => ({ default: module.AmazonReviewsVoc }))
);
const UsageStatistics = lazy(() =>
  import('./usageStatistics').then((module) => ({ default: module.UsageStatistics }))
);
const ProjectManager = lazy(() =>
  import('./projectManager').then((module) => ({ default: module.ProjectManager }))
);
const SelectionRadar = lazy(() =>
  import('./selectionRadar').then((module) => ({ default: module.SelectionRadar }))
);
const RankMonitor = lazy(() =>
  import('./rankMonitor').then((module) => ({ default: module.RankMonitor }))
);

export function WorkbenchApp() {
  const [datasets, setDatasets] = useState([]);
  const [vocHandoffNotice, setVocHandoffNotice] = useState('');
  const [textModel, setTextModel] = useState('deepseek/deepseek-flash'),
    [visionModel, setVisionModel] = useState('deepseek/deepseek-flash'),
    [modelSettings, setModelSettings] = useState(null);
  const [capabilities, setCapabilities] = useState({ visual_tagging: false, online_updates: false }),
    [buildInfo, setBuildInfo] = useState(null);
  const [archiveDispatchNotice, setArchiveDispatchNotice] = useState('');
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
  const { projectList, projectError } = useProjects({ workspaceId, route, onWorkspaceChange }, datasets);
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
  const [startupError, setStartupError] = useState('');
  useEffect(() => {
    let live = true;
    Promise.all([api('/api/settings/models'), api('/api/health')])
      .then(([settings, health]) => {
        if (!live) return;
        setCapabilities(health.capabilities || { visual_tagging: false, online_updates: false });
        setBuildInfo(health);
        setModelSettings(settings);
        if (settings.configured) {
          setTextModel(settings.defaults[0]);
          setVisionModel(settings.defaults[1]);
        }
      })
      .catch((e) => {
        if (live) setStartupError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  const tagging = useTaggingWorkspace({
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
  });
  function renderPage() {
    switch (page) {
      case PAGE.HOME:
        return <WorkbenchHome api={api} models={modelSettings} onNavigate={navigate} />;
      case 'product-archive':
        return (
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
        );
      case 'projects':
        return (
          <ProjectManager
            key={[route.workspaceId, route.folderKind, route.trash].join(':')}
            api={api}
            route={route}
            navigate={navigate}
          />
        );
      case PAGE.USAGE:
        return (
          <UsageStatistics
            api={api}
            projects={projectList}
            initialWorkspaceId={route.workspaceId || ''}
            onProjectSelect={(id) => navigate(id ? 'usage/' + encodeURIComponent(id) : 'usage')}
          />
        );
      case PAGE.SETTINGS:
        return (
          <GlobalSettings
            api={api}
            section={route.section}
            onNavigate={navigate}
            onModels={(settings) => {
              setModelSettings(settings);
              if (settings.defaults?.[0]) setTextModel(settings.defaults[0]);
              if (settings.defaults?.[1]) setVisionModel(settings.defaults[1]);
            }}
          />
        );
      case PAGE.AMAZON_SCRAPER:
        return <AmazonScraper {...toolProps} />;
      case 'amazon-reviews':
      case 'amazon-reviews-voc':
      case PAGE.AMAZON_VOC:
        return (
          <AmazonReviewsVoc
            {...toolProps}
            initialNotice={vocHandoffNotice}
            onNoticeConsumed={setVocHandoffNotice}
          />
        );
      case PAGE.XUNLONGJUE:
        return <Xunlongjue {...toolProps} />;
      case 'selection-radar':
        return <SelectionRadar api={api} onNavigate={navigate} />;
      case 'rank-monitor':
        return <RankMonitor api={api} onNavigate={navigate} />;
      case PAGE.KEYWORD:
        return (
          <KeywordResearch
            {...toolProps}
            key={workspaceId}
            projects={projectList}
            selectedRunId={route.runId}
            onSelectRun={(id) => navigateFromTool('keyword/run/' + encodeURIComponent(id))}
            onSettings={() => onOpenSettings('sellersprite')}
          />
        );
      case PAGE.TAGGING:
        return tagging?.content;
      default:
        return null;
    }
  }
  return (
    <div
      className={
        'workbench ' +
        (page === PAGE.TAGGING ? '' : 'research-shell ') +
        (tagging?.focus ? 'table-focus' : '') +
        (tagging?.hasApproval ? ' has-agent-approval' : '')
      }
      style={{ '--row-height': (tagging?.rowHeight || 80) + 'px' }}
    >
      <WorkbenchHeader buildInfo={buildInfo} navigate={navigate} page={page} switchModule={switchModule}>
        {tagging?.header}
      </WorkbenchHeader>{' '}
      <div className="app-body">
        {!['selection-radar', 'rank-monitor'].includes(page) && (
          <ProjectSidebar
            api={api}
            route={route}
            navigate={navigate}
            currentWorkspaceId={page === PAGE.TAGGING ? tagging?.projectId : workspaceId}
          />
        )}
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
          {startupError && (
            <div role="alert" className="alert">
              {startupError}
              <button onClick={() => setStartupError('')}>
                <X size={16} />
              </button>
            </div>
          )}
          <ModuleBoundary key={group || page} navigate={navigate}>
            <Suspense fallback={<p role="status">正在加载页面…</p>}>{renderPage()}</Suspense>
          </ModuleBoundary>
        </div>
      </div>
    </div>
  );
}
