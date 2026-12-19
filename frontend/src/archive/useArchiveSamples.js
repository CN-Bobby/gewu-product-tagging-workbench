import { useCallback, useEffect, useRef, useState } from 'react';
import { formPost } from '../api.js';
import { bindArchiveDataset, replaceArchiveSample } from './sampleRequests.js';
import { createRequestGate } from './archiveRequests.js';

export function useArchiveSamples({
  api,
  archiveId,
  view,
  archive,
  setArchive,
  onWorkspaceChange,
  doTask,
  setNotice,
  setError,
}) {
  const gate = useRef(createRequestGate());
  const resetPending = useRef(false);
  const [sample, setSample] = useState(null);
  const [replaceFile, setReplaceFile] = useState(null);
  const [datasetId, setDatasetId] = useState('');
  const [mapping, setMapping] = useState({});
  const [query, setQuery] = useState('');
  const loadSamples = useCallback(
    async (reset = false) => {
      if (!archiveId) return;
      if (reset) resetPending.current = true;
      const current = gate.current.issue();
      const params = new URLSearchParams({ query, offset: '0', limit: '50' });
      try {
        const value = await api(
          `/api/product-archive/archives/${archiveId}/samples?${params}`,
          undefined,
          'GET'
        );
        if (!current()) return;
        setSample(value);
        if (value.workspace_id || value.dataset?.workspace_id)
          onWorkspaceChange?.(value.workspace_id || value.dataset.workspace_id);
        if (resetPending.current) {
          resetPending.current = false;
          setMapping(value.mapping || {});
          setDatasetId(value.dataset?.id || '');
        }
      } catch (err) {
        if (current()) throw err;
      }
    },
    [api, archiveId, query, onWorkspaceChange]
  );
  useEffect(() => {
    if (view !== 'samples' || !archiveId) return;
    const timer = setTimeout(() => loadSamples().catch((err) => setError(err.message)), 250);
    return () => {
      clearTimeout(timer);
      gate.current.invalidate();
    };
  }, [loadSamples, view, archiveId, setError]);

  const confirmMapping = () =>
    doTask(async () => {
      const value = await api(`/api/product-archive/archives/${archiveId}/mapping`, { mapping }, 'PUT');
      setArchive(value);
      setNotice('字段映射已确认，指标已按冻结快照计算');
      await loadSamples();
    });
  const bindDataset = () =>
    doTask(async () => {
      if (!datasetId || datasetId === sample?.dataset?.id) throw Error('请选择一个不同的商品数据集');
      gate.current.invalidate();
      const value = await bindArchiveDataset(api, archiveId, datasetId);
      setArchive(value);
      setNotice('已绑定新 Dataset；请确认字段映射');
      await loadSamples(true);
    });
  const replaceSample = () =>
    doTask(async () => {
      if (!replaceFile) throw Error('请先选择 .xlsx 文件');
      gate.current.invalidate();
      const value = await replaceArchiveSample(
        formPost,
        archiveId,
        replaceFile,
        archive?.workspace_id || sample?.workspace_id || sample?.dataset?.workspace_id
      );
      setArchive(value);
      setMapping(value.mapping || {});
      setReplaceFile(null);
      setNotice('新 Dataset 已导入；请确认字段映射');
      await loadSamples(true);
    });
  return {
    sample,
    setSample,
    replaceFile,
    setReplaceFile,
    datasetId,
    setDatasetId,
    mapping,
    setMapping,
    query,
    setQuery,
    loadSamples,
    confirmMapping,
    bindDataset,
    replaceSample,
  };
}
