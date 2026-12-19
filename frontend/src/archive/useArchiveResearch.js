import { useCallback, useEffect, useState } from 'react';
import {
  applyGeneratedAnalysis,
  createDefaultOverviewModules,
  isCurrentPendingRun,
} from '../productArchiveOverview.js';

export function useArchiveResearch({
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
}) {
  const [sourceError, setSourceError] = useState('');
  const [overviewModules, setOverviewModules] = useState([]);
  const [overviewSources, setOverviewSources] = useState([]);
  const [savedAnalysisRun, setSavedAnalysisRun] = useState(null);
  const [selectedOverviewSources, setSelectedOverviewSources] = useState([]);
  const [overviewPreflight, setOverviewPreflight] = useState(null);
  const [overviewPreflightError, setOverviewPreflightError] = useState('');
  const [overviewRun, setOverviewRun] = useState(null);
  const [overviewRunId, setOverviewRunId] = useState('');
  const [categoryContext, setCategoryContext] = useState('');
  const [marketAnalysis, setMarketAnalysis] = useState(null);
  const [legacyEdit, setLegacyEdit] = useState(false);
  const [analysisEdit, setAnalysisEdit] = useState(false);
  const resetResearch = useCallback(
    async (value, current) => {
      setOverviewModules(createDefaultOverviewModules(value));
      setMarketAnalysis(value.market_analysis || null);
      setLegacyEdit(false);
      setAnalysisEdit(false);
      setCategoryContext(value.category || '');
      setOverviewRun(null);
      setOverviewRunId('');
      setSourceError('');
      const [sources, latest] = await Promise.all([
        api(`/api/product-archive/archives/${archiveId}/overview-sources`, undefined, 'GET').catch(
          () => null
        ),
        api(`/api/product-archive/archives/${archiveId}/overview-drafts/latest-open`, undefined, 'GET').catch(
          () => null
        ),
      ]);
      if (!current()) return;
      if (!sources) setSourceError('参考资料暂时无法加载');
      setOverviewSources(sources || []);
      setSelectedOverviewSources(
        (sources || []).filter((item) => item.selected_by_default && item.available).map((item) => item.id)
      );
      if (latest?.id) {
        setOverviewRunId(latest.id);
        sessionStorage.setItem(`pa-overview-run:${archiveId}`, latest.id);
      } else if (latest) {
        setOverviewRunId('');
        setOverviewRun(null);
        sessionStorage.removeItem(`pa-overview-run:${archiveId}`);
      }
    },
    [api, archiveId]
  );
  useEffect(() => {
    if (view !== 'overview' || !archiveId || !archive?.market_analysis_run_id) {
      setSavedAnalysisRun(null);
      return;
    }
    let active = true;
    setSavedAnalysisRun(null);
    api(
      `/api/product-archive/archives/${archiveId}/overview-drafts/${archive.market_analysis_run_id}`,
      undefined,
      'GET'
    )
      .then((value) => {
        if (active)
          setSavedAnalysisRun(
            value && Array.isArray(value.source_manifest)
              ? value
              : { source_manifest: [], snapshot_unavailable: true }
          );
      })
      .catch(() => {
        if (active) setSavedAnalysisRun({ source_manifest: [], snapshot_unavailable: true });
      });
    return () => {
      active = false;
    };
  }, [api, archiveId, view, archive?.market_analysis_run_id]);
  useEffect(() => {
    if (view !== 'overview' || !archiveId || !overviewRunId) return;
    let active = true;
    let timer;
    const poll = async () => {
      try {
        const value = await api(
          `/api/product-archive/archives/${archiveId}/overview-drafts/${overviewRunId}`,
          undefined,
          'GET'
        );
        if (!active) return;
        setOverviewRun(value);
        if (value.status === 'pending_review') {
          return;
        }
        if (value.status === 'ready') {
          const refreshed = await api(`/api/product-archive/archives/${archiveId}`, undefined, 'GET');
          if (active) setArchive(refreshed);
          return;
        }
        if (value.status === 'failed') {
          return;
        }
        timer = window.setTimeout(poll, 1200);
      } catch (err) {
        if (active) {
          setError(`读取建议任务状态失败：${err.message}。刷新页面后可恢复查询。`);
          timer = window.setTimeout(poll, 2500);
        }
      }
    };
    poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api, archiveId, view, overviewRunId]);
  useEffect(() => {
    if (view !== 'overview' || !archiveId) return;
    const saved = sessionStorage.getItem(`pa-overview-run:${archiveId}`);
    if (saved && !overviewRunId) setOverviewRunId(saved);
  }, [view, archiveId, overviewRunId]);
  const selectedOverviewSourcesKey = selectedOverviewSources.slice().sort().join('|');
  useEffect(() => {
    if (view !== 'overview' || !archiveId) return;
    if (!(categoryContext || archive?.category || '').trim()) {
      setOverviewPreflight(null);
      setOverviewPreflightError('');
      return;
    }
    let active = true;
    setOverviewPreflightError('');
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ category_context: categoryContext || archive?.category || '' });
      selectedOverviewSourcesKey
        .split('|')
        .filter(Boolean)
        .forEach((id) => params.append('selected_source_ids', id));
      api(`/api/product-archive/archives/${archiveId}/overview-drafts/preflight?${params}`, undefined, 'GET')
        .then((value) => {
          if (active) {
            setOverviewPreflight(value);
            setOverviewPreflightError('');
          }
        })
        .catch(() => {
          if (active) {
            setOverviewPreflight(null);
            setOverviewPreflightError('输入预估暂不可用；仍可开始调研，可能产生费用');
          }
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api, archiveId, view, categoryContext, archive?.category, selectedOverviewSourcesKey]);
  const generateOverview = () =>
    doTask(async () => {
      if (overviewRun?.status === 'running') throw Error('已有档案建议任务正在运行');
      const effectiveCategory = categoryContext.trim() || archive?.category || '';
      const value = await api(`/api/product-archive/archives/${archiveId}/overview-drafts`, {
        ...(effectiveCategory ? { category_context: effectiveCategory } : {}),
        selected_source_ids: selectedOverviewSources,
        public_research: true,
      });
      setOverviewRun(value);
      if (value.id) {
        setOverviewRunId(value.id);
        sessionStorage.setItem(`pa-overview-run:${archiveId}`, value.id);
      }
    });
  const recoverOverview = () =>
    doTask(async () => {
      if (overviewRun?.status !== 'failed' || !overviewRun?.recovery?.available)
        throw Error(overviewRun?.recovery?.reason || '当前分析无法离线恢复');
      const value = await api(
        `/api/product-archive/archives/${archiveId}/overview-drafts/${overviewRunId}/recover`,
        {},
        'POST'
      );
      setOverviewRun(value);
      if (value.id && value.id !== overviewRunId) {
        setOverviewRunId(value.id);
        sessionStorage.setItem(`pa-overview-run:${archiveId}`, value.id);
      }
      setNotice('已从原始结果离线恢复分析，现为待审核状态；保留或忽略前不会写入档案');
    });
  const analysisSuggestions = (suggestions) =>
    Object.fromEntries(
      Object.entries(suggestions || {}).filter(([key]) => key !== 'representative_keywords')
    );
  const legacyOverview = (modules) =>
    Object.fromEntries(
      ['product_name', 'product_function', 'target_audience', 'cultural_context', 'seasonality'].map(
        (key) => [
          key,
          (modules.find((module) => module.field_key === key)?.items || [])
            .map((item) => item.text)
            .filter(Boolean)
            .join('\n\n')
            .slice(0, 4000),
        ]
      )
    );
  const persistOverview = async (modules, decision, market = marketAnalysis) => {
    const editableModules = modules.filter((module) => !module.read_only);
    const suggestionGroups = analysisSuggestions(overviewRun?.suggestions ?? archive?.overview_suggestions);
    const allIds = [
      ...new Set(
        Object.values(suggestionGroups)
          .flat()
          .map((item) => item?.id)
          .filter(Boolean)
      ),
    ];
    const accepted_suggestion_ids = decision === 'accepted' ? allIds : [];
    const ignored_suggestion_ids = decision === 'ignored' ? allIds : [];
    const value = await api(
      `/api/product-archive/archives/${archiveId}`,
      {
        ...legacyOverview(modules),
        overview_modules: editableModules,
        ...(market ? { market_analysis: market } : {}),
        marketplace,
        category,
        data_month: dataMonth || archive?.data_month || '',
        accepted_suggestion_ids,
        ignored_suggestion_ids,
        expected_updated_at: archive?.updated_at,
      },
      'PATCH'
    ).catch((err) => {
      if (/HTTP 409|conflict|冲突|已被其他操作更新/i.test(err.message))
        throw Error(`保存冲突：档案已更新。请刷新并核对后再保存。 ${err.message}`);
      throw err;
    });
    setArchive(value);
    setOverviewModules(createDefaultOverviewModules(value));
    setMarketAnalysis(value.market_analysis || market || null);
    return value;
  };
  const saveOverview = () =>
    doTask(async () => {
      if (currentPendingAnalysis) throw Error('请先整体保留或忽略待审核的分析，再保存档案');
      await persistOverview(overviewModules);
      setOverviewRun(null);
      setOverviewRunId('');
      sessionStorage.removeItem(`pa-overview-run:${archiveId}`);
      setNotice('档案概况已保存');
    });
  const decideOverview = (decision) =>
    doTask(async () => {
      if (draftMarketAnalysis) {
        const response = await api(
          `/api/product-archive/archives/${archiveId}/overview-drafts/${overviewRunId}/review`,
          {
            decision,
            expected_updated_at: archive?.updated_at,
            ...(decision === 'accepted' ? { market_analysis: draftMarketAnalysis } : {}),
          },
          'POST'
        ).catch((err) => {
          if (/HTTP 409|conflict|冲突|已被其他操作更新/i.test(err.message))
            throw Error(`审核冲突：档案已更新。请刷新并核对后重新操作。 ${err.message}`);
          throw err;
        });
        const saved =
          response.archive || (await api(`/api/product-archive/archives/${archiveId}`, undefined, 'GET'));
        setArchive(saved);
        setMarketAnalysis(saved.market_analysis || null);
        setOverviewModules(createDefaultOverviewModules(saved));
        setOverviewRun(null);
        setOverviewRunId('');
        sessionStorage.removeItem(`pa-overview-run:${archiveId}`);
        setNotice(
          decision === 'accepted' ? '已整体保留分析，可继续编辑。' : '已整体忽略分析；档案原内容未改动。'
        );
        return;
      }
      let modules = overviewModules;
      if (decision === 'accepted')
        modules = applyGeneratedAnalysis(
          overviewModules,
          analysisSuggestions(overviewRun?.suggestions ?? archive?.overview_suggestions)
        );
      await persistOverview(modules, decision, marketAnalysis);
      setOverviewRun(null);
      setOverviewRunId('');
      sessionStorage.removeItem(`pa-overview-run:${archiveId}`);
      setNotice(
        decision === 'accepted' ? '已整体保留分析，可继续编辑。' : '已整体忽略分析；档案原内容未改动。'
      );
    });
  const suggestionGroups = analysisSuggestions(
    overviewRun?.suggestions ?? archive?.overview_suggestions ?? {}
  );
  const suggestionIds = [
    ...new Set(
      Object.values(suggestionGroups)
        .flat()
        .map((item) => item?.id)
        .filter(Boolean)
    ),
  ];
  const draftMarketAnalysis = overviewRun?.market_analysis || null;
  const hasSavedOverview =
    !!marketAnalysis ||
    overviewModules.some(
      (module) =>
        module.field_key !== 'workflow_keywords' &&
        module.items?.some((item) => String(item.text || '').trim())
    );
  const pendingAnalysis =
    (overviewRun?.status === 'ready' || overviewRun?.status === 'pending_review') &&
    (!!draftMarketAnalysis || suggestionIds.length > 0);
  const currentPendingAnalysis =
    pendingAnalysis && isCurrentPendingRun(overviewRun, archive?.market_analysis_run_id, savedAnalysisRun);
  const selectedKeywordSources = (run) =>
    (run?.selected_source_ids || []).filter((id) =>
      overviewSources.some((source) => source.id === id && source.type === 'keywords')
    );

  return {
    sourceError,
    setSourceError,
    overviewModules,
    setOverviewModules,
    overviewSources,
    setOverviewSources,
    savedAnalysisRun,
    setSavedAnalysisRun,
    selectedOverviewSources,
    setSelectedOverviewSources,
    overviewPreflight,
    setOverviewPreflight,
    overviewPreflightError,
    setOverviewPreflightError,
    overviewRun,
    setOverviewRun,
    overviewRunId,
    setOverviewRunId,
    categoryContext,
    setCategoryContext,
    marketAnalysis,
    setMarketAnalysis,
    legacyEdit,
    setLegacyEdit,
    analysisEdit,
    setAnalysisEdit,
    resetResearch,
    generateOverview,
    recoverOverview,
    saveOverview,
    decideOverview,
    suggestionGroups,
    suggestionIds,
    draftMarketAnalysis,
    hasSavedOverview,
    pendingAnalysis,
    currentPendingAnalysis,
    selectedKeywordSources,
  };
}
