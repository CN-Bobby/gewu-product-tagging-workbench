import { useCallback, useEffect, useRef, useState } from 'react';
import { useTaskDraft } from '../workbenchDraft';
import { formPost } from '../api.js';
import { useArchiveSamples } from './useArchiveSamples.js';
import { useArchiveResearch } from './useArchiveResearch.js';
import { createRequestGate } from './archiveRequests.js';
export function useProductArchive({
  api,
  archiveId = '',
  view = 'list',
  currentWorkspaceId = '',
  onWorkspaceChange,
  onNavigate,
}) {
  const [needsFile, setNeedsFile] = useTaskDraft(currentWorkspaceId, 'archive.needsFile', false);
  const archiveRequest = useRef(0);
  const listRequests = useRef(createRequestGate());
  const [archives, setArchives] = useState([]);
  const [datasets, setDatasets] = useState([]);
  const [projects, setProjects] = useState([]);
  const [archive, setArchive] = useState(null);
  const [lightbox, setLightbox] = useState(null);
  const [workspaceId, setWorkspaceId] = useState(currentWorkspaceId);
  const [marketplace, setMarketplace] = useState('US');
  const [category, setCategory] = useState('');
  const [dataMonth, setDataMonth] = useState('');
  const [newProjectName, setNewProjectName] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const act = useCallback(async (task) => {
    setBusy(true);
    setError('');
    try {
      return await task();
    } catch (err) {
      setError(err.message || '请求失败');
      return null;
    } finally {
      setBusy(false);
    }
  }, []);
  const doTask = useCallback((task) => act(task), [act]);
  const samples = useArchiveSamples({
    api,
    archiveId,
    view,
    archive,
    setArchive,
    onWorkspaceChange,
    doTask,
    setNotice,
    setError,
  });
  const { datasetId, setDatasetId, setMapping, loadSamples } = samples;
  const research = useArchiveResearch({
    api,
    archiveId,
    view,
    archive,
    setArchive,
    marketplace,
    category,
    dataMonth,
    doTask,
    setError,
    setNotice,
  });
  const { resetResearch } = research;
  const loadLists = useCallback(async () => {
    const current = listRequests.current.issue();
    let list, data, projectList;
    try {
      [list, data, projectList] = await Promise.all([
        api('/api/product-archive/archives', undefined, 'GET'),
        api('/api/product-archive/datasets', undefined, 'GET'),
        api('/api/projects', undefined, 'GET'),
      ]);
    } catch (err) {
      if (current()) throw err;
      return;
    }
    if (!current()) return;
    setArchives(list || []);
    setDatasets(data || []);
    setProjects(projectList || []);
    if (!datasetId && data?.length)
      setDatasetId(data.find((d) => d.workspace_id === currentWorkspaceId)?.id || '');
  }, [api, datasetId, currentWorkspaceId, setDatasetId]);
  const loadArchive = useCallback(async () => {
    if (!archiveId) return;
    const ticket = ++archiveRequest.current;
    const value = await api(`/api/product-archive/archives/${archiveId}`, undefined, 'GET');
    if (ticket !== archiveRequest.current) return;
    setArchive(value);
    if (value.workspace_id) onWorkspaceChange?.(value.workspace_id);
    setMapping(value.mapping || {});
    setMarketplace(value.marketplace || 'US');
    setCategory(value.category || '');
    setDataMonth(value.data_month || '');
    setWorkspaceId(value.workspace_id || '');
    await resetResearch(value, () => ticket === archiveRequest.current);
  }, [api, archiveId, resetResearch]);
  useEffect(() => {
    let active = true;
    setError('');
    setNotice('');
    const reportError = (err) => active && setError(err.message);
    if (view === 'list') loadLists().catch(reportError);
    else if (view === 'samples')
      Promise.all([
        loadSamples(true),
        api('/api/product-archive/datasets', undefined, 'GET'),
        api('/api/projects', undefined, 'GET'),
      ])
        .then(([, data, projectList]) => {
          if (!active) return;
          setDatasets(data || []);
          setProjects(projectList || []);
        })
        .catch(reportError);
    else loadArchive().catch(reportError);
    return () => {
      active = false;
    };
  }, [view, archiveId]);
  useEffect(() => {
    let active = true;
    const refreshProjects = () => {
      if (view === 'list') loadLists().catch((err) => active && setError(err.message));
      else if (view === 'samples')
        api('/api/projects', undefined, 'GET')
          .then((value) => {
            if (active) setProjects(Array.isArray(value) ? value : []);
          })
          .catch((err) => active && setError(err.message));
    };
    window.addEventListener('gewu-projects-changed', refreshProjects);
    return () => {
      active = false;
      window.removeEventListener('gewu-projects-changed', refreshProjects);
    };
  }, [api, loadLists, view]);
  const createArchive = () =>
    doTask(async () => {
      if (!datasetId) throw Error('请先选择一个商品数据集');
      const value = await api('/api/product-archive/archives', {
        dataset_id: datasetId,
        marketplace,
        category,
        data_month: dataMonth,
      });
      onNavigate(`product-archive/${value.id}`);
    });
  const importNew = () =>
    doTask(async () => {
      if (!selectedFile) throw Error('请先选择 .xlsx 文件');
      let project = workspaceId;
      if (!project) {
        const value = await api('/api/projects', {
          name: (newProjectName || selectedFile.name.replace(/\.xlsx$/i, '')).trim() || '选品项目',
        });
        project = value.id;
        setWorkspaceId(project);
      }
      const form = new FormData();
      form.append('file', selectedFile);
      form.append('marketplace', marketplace);
      form.append('category', category);
      form.append('data_month', dataMonth);
      form.append('workspace_id', project);
      const value = await formPost('/api/product-archive/import', form);
      setNeedsFile(false);
      window.dispatchEvent(new Event('gewu-projects-changed'));
      onWorkspaceChange?.(project);
      onNavigate(`product-archive/${value.id}/samples`);
    });
  useEffect(
    () => () => {
      archiveRequest.current++;
      listRequests.current.invalidate();
    },
    [archiveId, view]
  );
  return {
    act,
    archives,
    datasets,
    projects,
    setDatasets,
    setProjects,
    archive,
    setArchive,
    lightbox,
    setLightbox,
    workspaceId,
    setWorkspaceId,
    marketplace,
    setMarketplace,
    category,
    setCategory,
    dataMonth,
    setDataMonth,
    newProjectName,
    setNewProjectName,
    selectedFile,
    setSelectedFile,
    needsFile,
    setNeedsFile,
    busy,
    error,
    setError,
    notice,
    setNotice,
    createArchive,
    importNew,
    loadLists,
    loadArchive,
    ...samples,
    ...research,
  };
}
