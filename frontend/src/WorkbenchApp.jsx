import React, { useState, useRef, useMemo, useEffect } from 'react';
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
import { ProductArchive } from './productArchive';
import { ProjectManager } from './projectManager';
import { UsageStatistics } from './usageStatistics';
import { AmazonScraper } from './amazonScraper';
import { AmazonReviewsVoc } from './amazonReviewsVoc';
import { Xunlongjue } from './Xunlongjue';
import { KeywordResearch } from './keywordResearch';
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
        <ProjectSidebar
          api={api}
          route={route}
          navigate={navigate}
          currentWorkspaceId={page === PAGE.TAGGING ? tagging?.projectId : workspaceId}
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
          {startupError && (
            <div role="alert" className="alert">
              {startupError}
              <button onClick={() => setStartupError('')}>
                <X size={16} />
              </button>
            </div>
          )}{' '}
          <ModuleBoundary key={group || page} navigate={navigate}>
            {page === PAGE.HOME ? (
              <WorkbenchHome api={api} models={modelSettings} onNavigate={navigate} />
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
            ) : (
              tagging?.content
            )}{' '}
          </ModuleBoundary>
        </div>
      </div>
    </div>
  );
}
