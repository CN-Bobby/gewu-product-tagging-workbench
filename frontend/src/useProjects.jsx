import { useState, useEffect } from 'react';
import { api } from './api';
export function useProjects({ workspaceId, route, onWorkspaceChange }, datasets) {
  const [projectList, setProjectList] = useState([]);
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
  return { projectList, projectError };
}
