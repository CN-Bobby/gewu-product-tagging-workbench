import React, { useCallback, useEffect, useState } from 'react';
import { FolderOpen, Plus } from 'lucide-react';
import { ProjectNameDialog } from './projectNameDialog';
import { parseWorkbenchRoute, taskGroup } from './workbenchFlow';
import { readDraft, writeDraft } from './workbenchDraft';

export class ModuleBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="module-failure" role="alert">
        <h2>这个页面暂时无法显示</h2>
        <p>可重试当前页面，或从上方导航继续使用其他工具。</p>
        <button onClick={() => this.setState({ failed: false })}>重试当前页面</button>
        <button onClick={() => this.props.navigate('home')}>返回总览</button>
      </section>
    );
  }
}

const activeKey = 'gewu:workbench:workspace';
const lastPath = (workspace, group) => 'gewu:last:' + encodeURIComponent(workspace) + ':' + group;
export function useWorkbenchRoute() {
  const routeFromHash = () => parseWorkbenchRoute(location.hash);
  const [route, setRoute] = useState(routeFromHash);
  const [workspaceId, setWorkspace] = useState(() => history.state?.workspaceId ?? readDraft(activeKey, ''));
  const group = taskGroup(route.page);
  const onWorkspaceChange = useCallback((id) => setWorkspace(String(id || '')), []);
  const rememberTask = useCallback(
    (id) => {
      if (!group || route.view !== 'run') return;
      const owner = String(id || history.state?.workspaceId || '');
      writeDraft(lastPath(owner, group), location.hash.slice(2));
      if (id) onWorkspaceChange(id);
    },
    [route, group]
  );
  useEffect(() => {
    const changed = () => {
      setRoute(routeFromHash());
      if (history.state?.workspaceId != null) onWorkspaceChange(history.state.workspaceId);
    };
    window.addEventListener('hashchange', changed);
    window.addEventListener('popstate', changed);
    return () => {
      window.removeEventListener('hashchange', changed);
      window.removeEventListener('popstate', changed);
    };
  }, []);
  useEffect(() => {
    if (route.page === 'projects' && route.workspaceId) onWorkspaceChange(route.workspaceId);
  }, [route]);
  useEffect(() => {
    writeDraft(activeKey, workspaceId);
    history.replaceState({ ...history.state, workspaceId }, '');
    if (group && route.view !== 'run') writeDraft(lastPath(workspaceId, group), location.hash.slice(2));
  }, [workspaceId, route]);
  const navigate = useCallback((path, project) => {
    const next = String(path).replace(/^#?\/?/, '');
    const hash = '#/' + next;
    if (location.hash === hash && project === undefined) return;
    const nextProject = project ?? history.state?.workspaceId ?? '';
    const state = { workspaceId: nextProject, from: location.hash || '#/home' };
    if (next.startsWith('settings/') && location.hash.startsWith('#/settings/') && history.state?.from)
      history.replaceState({ ...state, from: history.state.from }, '', hash);
    else history.pushState(state, '', hash);
    if (project !== undefined) onWorkspaceChange(project);
    setRoute(parseWorkbenchRoute(hash));
  }, []);
  const switchModule = (path) => {
    const target = taskGroup(path);
    const previous = target && target !== group ? readDraft(lastPath(workspaceId, target), '') : '';
    navigate(previous && taskGroup(parseWorkbenchRoute(previous).page) === target ? previous : path);
  };
  const onOpenSettings = useCallback((section) => navigate('settings/' + section), [navigate]);
  return {
    route,
    navigate,
    switchModule,
    onWorkspaceChange,
    workspaceId,
    group,
    onOpenSettings,
    rememberTask,
  };
}

export function ProjectBar({ projects, workspaceId, api, onChange, error }) {
  const [creating, setCreating] = useState(false);
  return (
    <div className="task-project-bar">
      <label>
        <FolderOpen size={15} />
        当前项目
        <select aria-label="当前项目" value={workspaceId} onChange={(e) => onChange(e.target.value)}>
          <option value="" disabled>
            请选择项目
          </option>
          {projects.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <button type="button" onClick={() => setCreating(true)}>
        <Plus size={14} />
        新建项目
      </button>
      {error ? (
        <small role="alert">{error}</small>
      ) : (
        !workspaceId && <small>选择或新建项目后即可提交任务</small>
      )}
      {creating && (
        <ProjectNameDialog
          api={api}
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            setCreating(false);
            onChange(saved.id);
            window.dispatchEvent(new Event('gewu-projects-changed'));
          }}
        />
      )}
    </div>
  );
}
