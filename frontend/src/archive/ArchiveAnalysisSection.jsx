import { RefreshCw, Save } from 'lucide-react';
import {
  overviewSourceLabel,
  overviewFieldLabel,
  overviewPhaseLabel,
  overviewBasisLabel,
  sourceDisplayName,
  ResearchRunSummary,
  ResearchStructureSummary,
  sourceDateCoverage,
  archiveDateCoverage,
  researchScopeLabel,
  sourceProductionDate,
  AnalysisSourceSummary,
} from './ArchiveResearchParts.jsx';
import MarketAnalysisEditor from '../MarketAnalysisEditor';
import { emptyMarketAnalysis } from '../marketAnalysis';
export function ArchiveAnalysisSection(props) {
  const {
    api,
    archiveId,
    archive,
    marketplace,
    setMarketplace,
    category,
    setCategory,
    dataMonth,
    setDataMonth,
    overviewModules,
    setOverviewModules,
    overviewSources,
    savedAnalysisRun,
    selectedOverviewSources,
    setSelectedOverviewSources,
    overviewPreflight,
    overviewPreflightError,
    busy,
    error,
    overviewRun,
    setOverviewRun,
    categoryContext,
    setCategoryContext,
    marketAnalysis,
    setMarketAnalysis,
    legacyEdit,
    analysisEdit,
    setAnalysisEdit,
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
  } = props;
  return (
    <>
      <section className="pa-section">
        <div className="pa-section-title">
          <span>01</span>
          <div>
            <small>PRODUCT / MARKET OVERVIEW</small>
            <h2>产品与市场概况</h2>
          </div>
          <em>手动修改可覆盖系统建议</em>
        </div>
        <details
          className={
            overviewRun?.status === 'running'
              ? 'ma-generate-disclosure is-running'
              : currentPendingAnalysis
                ? 'ma-generate-disclosure is-pending'
                : 'ma-generate-disclosure'
          }
          open={
            overviewRun?.status === 'running' ||
            currentPendingAnalysis ||
            !marketAnalysis ||
            !!error ||
            overviewRun?.status === 'failed'
          }
        >
          <summary>{currentPendingAnalysis ? '待审核分析' : '生成新分析'}</summary>
          <div className="pa-overview-generate">
            <p>
              先由模型知识建立品类结构，再用公开资料核验当前市场事实，最后让档案资料校正和补充。档案资料只代表本项目样本，不会被外推为整个市场。
            </p>
            <div className="pa-research-preflight" aria-live="polite">
              <b>
                {overviewPreflight?.model?.name
                  ? `本次模型：${overviewPreflight.model.provider ? `${overviewPreflight.model.provider} · ` : ''}${overviewPreflight.model.name}`
                  : overviewPreflight
                    ? '模型未配置或不可用'
                    : (categoryContext || archive?.category || '').trim()
                      ? overviewPreflightError || '正在估算输入'
                      : '请先展开研究范围并填写品类'}
              </b>
              <span>
                预计本地文字 {overviewPreflight?.estimate?.input_tokens ?? '—'} token · 图片{' '}
                {overviewPreflight?.estimate?.image_count ?? 0} 张
              </span>
              {overviewPreflight?.model?.reasoning_name && (
                <small>
                  {overviewPreflight.research_engine === 'reasonix_cli_skill'
                    ? 'Reasonix 综合研究模型：'
                    : '研究规划与补查模型：'}
                  {overviewPreflight.model.reasoning_provider
                    ? `${overviewPreflight.model.reasoning_provider} · `
                    : ''}
                  {overviewPreflight.model.reasoning_name}
                </small>
              )}
              {overviewPreflight?.research_engine === 'reasonix_cli_skill' ? (
                <small>
                  上限：Reasonix 最多 12 轮工具调用、6 次公开搜索、8
                  篇网页读取；模型请求次数和费用随实际研究步骤变化。输出会经过结构与来源校验。
                </small>
              ) : (
                <small>
                  上限：模型请求 3 次（规划、根据首轮资料补查、统一综合）；公开检索 6 次、网页 12 篇、真实
                  HTTP 请求 24 次（计入重定向）；最终输出最多 16,000 token。预估不含未检索网页；费用未知。
                </small>
              )}
            </div>
            <details className="pa-research-setup pa-research-scope">
              <summary>
                调整本次研究范围 <span>{categoryContext || archive.category || '未设置品类'}</span>
              </summary>
              <label>
                研究范围
                <input
                  value={categoryContext}
                  disabled={overviewRun?.status === 'running'}
                  onChange={(event) => setCategoryContext(event.target.value)}
                  placeholder={archive.category || '输入本次研究品类'}
                />
              </label>
              <small>默认使用档案品类；可按本次研究需要调整。</small>
            </details>
            <section className="pa-research-date-coverage" aria-label="研究资料日期范围">
              <div>
                <small>档案数据月份</small>
                <b>{archiveDateCoverage(archive)}</b>
              </div>
              <div>
                <small>本次所选资料覆盖范围</small>
                <b>
                  {selectedOverviewSources.length
                    ? selectedOverviewSources
                        .map((id) =>
                          sourceDateCoverage(overviewSources.find((source) => source.id === id) || {})
                        )
                        .filter((value, index, all) => all.indexOf(value) === index)
                        .join(' · ')
                    : '未选择资料'}
                </b>
              </div>
              <p>日期仅说明资料覆盖范围；档案月份不用于筛选资料或判断季节性。</p>
            </section>
            <fieldset className="pa-overview-source-list">
              <legend>本次分析的业务产物</legend>
              <p>
                只把这些已完成档案产物作为校正依据；也可不选本地资料。系统会将选定资料交给 Reasonix Skill
                做一次综合研究，最多 12 轮工具调用、6 次公开搜索和 8
                篇网页读取；模型请求次数随实际研究步骤变化，失败后不会自动重试。
              </p>
              {overviewSources.map((source) => (
                <label key={source.id} className={!source.available ? 'unavailable' : ''}>
                  <input
                    type="checkbox"
                    disabled={!source.available || busy || overviewRun?.status === 'running'}
                    checked={selectedOverviewSources.includes(source.id)}
                    onChange={(event) =>
                      setSelectedOverviewSources((ids) =>
                        event.target.checked ? [...ids, source.id] : ids.filter((id) => id !== source.id)
                      )
                    }
                  />
                  <span>
                    <b>{source.name}</b>
                    <small>
                      {overviewSourceLabel(source.type)} · {source.status} · 产出时间{' '}
                      {sourceProductionDate(source)} · 覆盖范围 {sourceDateCoverage(source)} ·{' '}
                      {source.coverage}
                      {!source.available ? ' · 当前无法读取' : ''}
                    </small>
                  </span>
                </label>
              ))}
              {!overviewSources.length && (
                <small>当前档案没有可选的打标表、关键词表、评论表或 VOC HTML 报告。</small>
              )}
            </fieldset>
            <button
              className="primary pa-start-research"
              disabled={
                busy ||
                overviewRun?.status === 'running' ||
                !(categoryContext.trim() || archive.category || '').trim()
              }
              onClick={generateOverview}
            >
              <RefreshCw size={14} />
              {overviewRun?.status === 'running' ? '调研进行中' : '开始调研'}
            </button>
            <small className="pa-research-cost-consent">
              开始后会调用当前模型并进行公开检索，可能产生模型或检索费用；具体用量与费用取决于实际运行。
            </small>
            {overviewRun?.status === 'running' && (
              <div className="overview-progress-stage" role="status">
                <b>分析阶段：{overviewPhaseLabel(overviewRun.phase)}</b>
                {overviewRun.research_engine === 'reasonix_cli_skill' ? (
                  <small>
                    Reasonix Skill · 模型：
                    {overviewRun.model_snapshot?.uses_vision
                      ? overviewRun.model_snapshot?.model_ref
                      : overviewRun.model_snapshot?.reasoning_model_ref || '—'}{' '}
                    · 最多 {overviewRun.usage_estimate?.agent_steps_max ?? 12} 轮工具调用、6 次搜索、8
                    篇网页读取；模型调用次数和费用取决于实际运行。
                  </small>
                ) : (
                  <small>
                    研究规划模型：
                    {overviewRun.model_snapshot?.reasoning_model_ref ||
                      overviewRun.model_snapshot?.model_ref ||
                      '—'}{' '}
                    · 综合模型：{overviewRun.model_snapshot?.model_ref || '—'} · 已发起{' '}
                    {overviewRun.model_requests_used ?? 0} /{' '}
                    {overviewRun.usage_estimate?.model_requests_max ?? 3} 次模型请求 · 最多 6 次搜索、12
                    篇网页、24 次 HTTP 请求 · 费用未知。
                  </small>
                )}
              </div>
            )}
            {overviewRun?.status === 'running' && (
              <AnalysisSourceSummary
                manifest={
                  overviewRun?.source_manifest?.length
                    ? overviewRun.source_manifest
                    : overviewSources
                        .filter((source) => selectedOverviewSources.includes(source.id))
                        .map((source) => ({ ...source, selected: true }))
                }
                issues={overviewRun?.source_read_issues}
              />
            )}
            {overviewRun?.research_plan && <ResearchRunSummary run={overviewRun} />}
            {overviewRun?.status === 'failed' && (
              <div role="alert" className="overview-progress-stage overview-failed">
                <b>分析未完成：{overviewRun.error || '请检查失败阶段和诊断信息'}</b>
                <small>
                  失败阶段：{overviewPhaseLabel(overviewRun.phase)} ·{' '}
                  {overviewRun.model_attempted ? '模型请求已发出' : '模型请求尚未发出'} ·{' '}
                  {overviewRun.usage?.quality === 'measured'
                    ? `模型报告输入 ${overviewRun.usage.input_tokens ?? '未知'} / 输出 ${overviewRun.usage.output_tokens ?? '未知'} token`
                    : overviewRun.usage?.quality === 'estimated'
                      ? '用量为估算'
                      : '实际用量未知'}{' '}
                  ·{' '}
                  {overviewRun.usage?.cost_status === 'measured'
                    ? `已报告费用 ${overviewRun.usage.cost_amount} ${overviewRun.usage.cost_currency}`
                    : '已知费用：未知'}
                </small>
                {overviewRun.recovery?.available ? (
                  <button type="button" disabled={busy} onClick={recoverOverview}>
                    离线恢复分析结果
                  </button>
                ) : (
                  <small>
                    离线恢复不可用：
                    {overviewRun.recovery?.reason ||
                      overviewRun.diagnostics?.recovery?.reason ||
                      '没有可恢复的原始结果'}
                  </small>
                )}
              </div>
            )}
            {pendingAnalysis && !draftMarketAnalysis && (
              <details className="ma-old-draft-disclosure" open={currentPendingAnalysis || !hasSavedOverview}>
                <summary>
                  {currentPendingAnalysis ? '待审核的旧版分析' : '历史未采纳分析'} ·{' '}
                  {overviewRun.created_at
                    ? new Date(overviewRun.created_at).toLocaleString('zh-CN')
                    : '时间未记录'}{' '}
                  · {suggestionIds.length} 条内容
                </summary>
                <section className="overview-suggestion-preview" aria-label="整体分析建议预览">
                  <header>
                    <div>
                      <small>ONE CONNECTED ANALYSIS</small>
                      <h3>整体分析结果</h3>
                    </div>
                    <span>
                      {overviewRun.public_research_status === 'completed'
                        ? '已检索公开资料'
                        : overviewRun.public_research_status === 'unavailable'
                          ? '公开检索暂不可用'
                          : overviewRun.public_research_status === 'no_results'
                            ? '公开检索无结果'
                            : overviewRun.public_research_status === 'partial'
                              ? '公开检索部分成功'
                              : '未联网检索'}{' '}
                      · {suggestionIds.length} 条结论
                    </span>
                  </header>
                  {overviewRun.public_research_status === 'partial' && (
                    <div className="overview-research-warning" role="status">
                      <b>公开资料检索部分完成</b>
                      <span>
                        搜索失败 {overviewRun.public_research_diagnostics?.search_failures ?? 0} 次 ·
                        网页读取失败 {overviewRun.public_research_diagnostics?.page_fetch_failures ?? 0} 次 ·{' '}
                        {overviewRun.research_engine === 'reasonix_cli_skill'
                          ? `网页读取 ${overviewRun.public_research_diagnostics?.page_fetch_attempts ?? 0} / ${overviewRun.public_research_diagnostics?.page_fetch_limit ?? 8} 次`
                          : `已用 HTTP 请求 ${overviewRun.public_research_diagnostics?.http_get_requests ?? 0} / ${overviewRun.public_research_diagnostics?.http_get_request_limit ?? 24} 次`}{' '}
                        · 档案资料读取问题 {overviewRun.source_read_issues?.length ?? 0}{' '}
                        项。结论中的「模型推断 · 待验证」请结合来源审阅。
                      </span>
                    </div>
                  )}
                  {overviewRun.diagnostics?.quality_warnings?.length > 0 && (
                    <div className="overview-quality-warning" role="status">
                      <b>
                        {overviewRun.diagnostics.quality_warnings.length} 条描述偏短，建议重点核对信息是否充分
                      </b>
                      <ul>
                        {overviewRun.diagnostics.quality_warnings.slice(0, 4).map((item, index) => (
                          <li key={`${item.field}-${item.index}-${index}`}>
                            {overviewFieldLabel(item.field)}
                            {item.segment_id ? ` · ${item.segment_id}` : ''}：{item.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {overviewRun.diagnostics && (
                    <ResearchStructureSummary diagnostics={overviewRun.diagnostics} />
                  )}
                  {Object.entries(suggestionGroups).map(([field, items]) => (
                    <section className="overview-preview-field" key={field}>
                      <h4>{overviewFieldLabel(field)}</h4>
                      {items.map((suggestion, index) => (
                        <article className="overview-preview-item" key={suggestion.id || `${field}-${index}`}>
                          <div className="overview-preview-meta">
                            {suggestion.segment_id && (
                              <b>
                                {suggestion.segment_id}
                                {suggestion.segment_name ? ` · ${suggestion.segment_name}` : ''}
                              </b>
                            )}
                            <span
                              className={
                                suggestion.segment_classification === 'supported'
                                  ? 'overview-segment-supported'
                                  : suggestion.segment_classification === 'hypothesis'
                                    ? 'overview-segment-hypothesis'
                                    : 'overview-segment-unclassified'
                              }
                            >
                              {suggestion.segment_classification === 'supported'
                                ? '档案中有线索'
                                : suggestion.segment_classification === 'hypothesis'
                                  ? '模型推断 · 待验证'
                                  : '细分未分级'}
                            </span>
                            <span>{overviewBasisLabel(suggestion.basis)}</span>
                          </div>
                          <p>{suggestion.text}</p>
                          {suggestion.source_ids?.length > 0 && (
                            <small className="pa-segment-meta">
                              对照资料：
                              {suggestion.source_ids
                                .map((id) => sourceDisplayName(id, overviewRun))
                                .join('、')}
                            </small>
                          )}
                          {suggestion.basis_note && <small>{suggestion.basis_note}</small>}
                          {suggestion.limits && <small>适用边界：{suggestion.limits}</small>}
                          {(suggestion.links || []).length > 0 && (
                            <div className="overview-preview-links">
                              依据：
                              {suggestion.links.map((link, linkIndex) => (
                                <a
                                  key={link.evidence_id || link.url || linkIndex}
                                  href={link.url}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {link.title || link.publisher || `来源 ${linkIndex + 1}`}
                                </a>
                              ))}
                            </div>
                          )}
                        </article>
                      ))}
                    </section>
                  ))}
                  <p className="overview-cost-note">
                    本地输入预估 {overviewRun.usage_estimate?.input_tokens ?? '未知'} token · 输出上限{' '}
                    {overviewRun.usage_estimate?.output_tokens_max ?? '未知'} token。
                    {overviewRun.research_engine === 'reasonix_cli_skill'
                      ? `Reasonix 报告输入 ${overviewRun.usage?.input_tokens ?? '未知'} / 输出 ${overviewRun.usage?.output_tokens ?? '未知'} token；`
                      : `实际用量：${overviewRun.usage?.quality === 'measured' ? '模型已报告' : overviewRun.usage?.quality === 'estimated' ? '估算' : '未知'}；`}
                    {(overviewRun.usage_estimate?.image_count ?? 0) > 0 &&
                      `图片观察：${overviewRun.visual_input_status === 'analyzed' ? `已分析 ${overviewRun.usage?.image_count ?? overviewRun.usage_estimate.image_count} 张` : '未完成，请查看资料问题'}；`}
                    {overviewRun.usage?.cost_status === 'measured'
                      ? `Reasonix 报告费用 ${overviewRun.usage.cost_amount} ${overviewRun.usage.cost_currency}，不含图片观察及检索可能产生的费用。`
                      : '总费用未知，未核验全部服务费率。'}
                  </p>
                </section>
              </details>
            )}
            {currentPendingAnalysis && (
              <>
                {draftMarketAnalysis && (
                  <details className="ma-pending" open={currentPendingAnalysis}>
                    <summary>
                      <span>
                        <small>最新分析 · 待审核</small>
                        <small>研究范围：{researchScopeLabel(overviewRun)}</small>
                        <b>
                          {draftMarketAnalysis.schema_version === 3
                            ? '查看细分市场分析'
                            : '查看商品形态与需求情境'}
                        </b>
                      </span>
                      <time>
                        {overviewRun.created_at
                          ? new Date(overviewRun.created_at).toLocaleString('zh-CN')
                          : '时间未记录'}
                      </time>
                    </summary>
                    {overviewRun.recovered_from_failed_cli && (
                      <p role="alert" className="ma-recovery-warning">
                        {overviewRun.review_warning ||
                          'Reasonix 运行失败；以下是从已保存原文离线恢复的待审稿，请重点核对来源与结论。'}{' '}
                      </p>
                    )}
                    <MarketAnalysisEditor
                      value={draftMarketAnalysis}
                      onChange={(value) =>
                        setOverviewRun((current) => ({ ...current, market_analysis: value }))
                      }
                      readOnly={draftMarketAnalysis.schema_version === 3}
                      seasonalityChart={{ api, archiveId, sourceIds: selectedKeywordSources(overviewRun) }}
                      sourceManifest={[
                        ...(overviewSources || []),
                        ...(savedAnalysisRun?.source_manifest || []),
                        ...(savedAnalysisRun?.citations || []),
                        ...(overviewRun?.source_manifest || []),
                        ...(overviewRun?.citations || []),
                      ]}
                    />
                  </details>
                )}
                <AnalysisSourceSummary
                  manifest={overviewRun?.source_manifest}
                  issues={overviewRun?.source_read_issues}
                />
                <div className="pa-analysis-decision">
                  <div>
                    <b>整份分析已准备好</b>
                    <small>
                      {draftMarketAnalysis
                        ? `本次分析 ${overviewRun.created_at ? new Date(overviewRun.created_at).toLocaleString('zh-CN') : '时间未记录'}；可整体保留或忽略。`
                        : `${suggestionIds.length} 条待审核建议；可整体保留或忽略。`}
                    </small>
                  </div>
                  <div>
                    <button type="button" disabled={busy} onClick={() => decideOverview('accepted')}>
                      保留整份分析
                    </button>
                    <button
                      type="button"
                      className="quiet"
                      disabled={busy}
                      onClick={() => decideOverview('ignored')}
                    >
                      忽略整份分析
                    </button>
                  </div>
                </div>
              </>
            )}
            {(overviewRun?.status === 'ready' || overviewRun?.status === 'pending_review') &&
              !draftMarketAnalysis &&
              !suggestionIds.length && (
                <p role="status">
                  分析已完成，但没有产生可保存的建议；请查看过滤原因，或直接编辑、增加模块。
                </p>
              )}
            {overviewRun?.diagnostics && (
              <details className="pa-analysis-diagnostics">
                <summary>查看分析覆盖与过滤说明</summary>
                <p>
                  分析阶段：{overviewPhaseLabel(overviewRun.phase)} · 公开资料状态：
                  {overviewRun.public_research_status || '未记录'} · 识别{' '}
                  {overviewRun.diagnostics.segments?.length || 0} 个细分；本次选用资料{' '}
                  {overviewRun.source_manifest?.filter((item) => item.selected).length || 0} 项。
                </p>
                {overviewRun.input_routing && (
                  <p>文本输入：{overviewRun.input_routing.text_chars || 0} 字符。</p>
                )}
                {overviewRun.public_research_diagnostics?.message && (
                  <p>{overviewRun.public_research_diagnostics.message}</p>
                )}
                {overviewRun.public_research_diagnostics?.search_attempts != null && (
                  <p>
                    公开搜索：{overviewRun.public_research_diagnostics.search_successes || 0}/
                    {overviewRun.public_research_diagnostics.search_attempts} 次成功；
                    {overviewRun.research_engine === 'reasonix_cli_skill'
                      ? `网页读取 ${overviewRun.public_research_diagnostics.page_fetch_attempts ?? 0}/${overviewRun.public_research_diagnostics.page_fetch_limit ?? 8}`
                      : `真实 HTTP 请求 ${overviewRun.public_research_diagnostics.http_get_requests ?? 0}/${overviewRun.public_research_diagnostics.http_get_request_limit ?? 24}`}
                    ；候选 {overviewRun.public_research_diagnostics.candidate_count || 0} 个；读取{' '}
                    {overviewRun.public_research_diagnostics.page_fetch_successes || 0} 篇。
                  </p>
                )}
                {overviewRun.source_read_issues?.map((item, index) => (
                  <p key={`source-${index}`}>
                    资料读取未完成：{item.source_id} · {item.reason}
                  </p>
                ))}
                {overviewRun.diagnostics.segments?.length > 5 && (
                  <p>
                    识别到 {overviewRun.diagnostics.segments.length} 个细分，超过 5
                    个细分仅作为质量提示，不会阻断其他模块审核。
                  </p>
                )}
                {(overviewRun.diagnostics.module_gaps || overviewRun.diagnostics.missing_fields)?.length >
                  0 && (
                  <div>
                    {(overviewRun.diagnostics.module_gaps || overviewRun.diagnostics.missing_fields).map(
                      (item, index) => {
                        const field = typeof item === 'string' ? item : item.field || item.name || '未知字段';
                        const reason = typeof item === 'string' ? '' : item.reason;
                        return (
                          <p key={`${field}-${index}`}>
                            未生成模块：{overviewFieldLabel(field)}
                            {reason ? ` · ${reason}` : ''}
                          </p>
                        );
                      }
                    )}
                  </div>
                )}
                {overviewRun.filtered_reasons?.map((item, index) => (
                  <p key={index}>
                    {item.field}：{item.reason}
                  </p>
                ))}
                {overviewRun.needs_validation &&
                  Object.entries(overviewRun.needs_validation).map(([field, item]) => (
                    <p key={field}>
                      {field}待验证：{item.reason}
                    </p>
                  ))}
              </details>
            )}
          </div>
        </details>
        {marketAnalysis ? (
          <details className="ma-saved-analysis" open={!currentPendingAnalysis}>
            <summary>已保存版本 · 当前档案正文</summary>
            <>
              {marketAnalysis.schema_version === 3 ? (
                <>
                  <div className="ma-v3-toolbar">
                    <span>
                      已保存分析 · 当前样本与细分市场{' '}
                      <small>研究范围：{researchScopeLabel(savedAnalysisRun)}</small>
                    </span>
                    <button type="button" onClick={() => setAnalysisEdit((value) => !value)}>
                      {analysisEdit ? '阅读模式' : '编辑分析'}
                    </button>
                  </div>
                  <MarketAnalysisEditor
                    value={marketAnalysis}
                    onChange={setMarketAnalysis}
                    legacyModules={overviewModules}
                    setLegacyModules={setOverviewModules}
                    readOnly={!analysisEdit}
                    seasonalityChart={
                      !(currentPendingAnalysis && draftMarketAnalysis?.schema_version === 3)
                        ? { api, archiveId, sourceIds: selectedKeywordSources(savedAnalysisRun) }
                        : null
                    }
                    sourceManifest={[
                      ...(overviewSources || []),
                      ...(savedAnalysisRun?.source_manifest || []),
                      ...(savedAnalysisRun?.citations || []),
                      ...(overviewRun?.source_manifest || []),
                      ...(overviewRun?.citations || []),
                    ]}
                  />
                  {archive.market_analysis_run_id && savedAnalysisRun && (
                    <details className="ma-v3-sources">
                      <summary>本次使用资料</summary>
                      <AnalysisSourceSummary
                        manifest={savedAnalysisRun.source_manifest}
                        issues={savedAnalysisRun.source_read_issues}
                        unavailable={savedAnalysisRun.snapshot_unavailable}
                      />
                    </details>
                  )}
                </>
              ) : (
                <>
                  <div className="ma-legacy-intro">
                    <div>
                      <small>已保存分析 · 研究范围：{researchScopeLabel(savedAnalysisRun)}</small>
                      <h3>{marketAnalysis.schema_version === 3 ? '当前样本与细分市场' : '品类与需求结构'}</h3>
                      <p>
                        {marketAnalysis.schema_version === 3
                          ? '每个细分的五项结论均可继续修订。'
                          : '商品形态、需求情境及其关联均可继续修订。'}
                      </p>
                    </div>
                    <button type="button" onClick={() => setAnalysisEdit((value) => !value)}>
                      {analysisEdit ? '阅读模式' : '编辑分析'}
                    </button>
                  </div>
                  {archive.market_analysis_run_id && savedAnalysisRun && (
                    <AnalysisSourceSummary
                      manifest={savedAnalysisRun.source_manifest}
                      issues={savedAnalysisRun.source_read_issues}
                      unavailable={savedAnalysisRun.snapshot_unavailable}
                    />
                  )}
                  <MarketAnalysisEditor
                    value={marketAnalysis}
                    onChange={setMarketAnalysis}
                    legacyModules={overviewModules}
                    setLegacyModules={setOverviewModules}
                    readOnly={!analysisEdit}
                    sourceManifest={[
                      ...(overviewSources || []),
                      ...(savedAnalysisRun?.source_manifest || []),
                      ...(savedAnalysisRun?.citations || []),
                      ...(overviewRun?.source_manifest || []),
                      ...(overviewRun?.citations || []),
                    ]}
                  />
                </>
              )}
            </>
          </details>
        ) : (
          <>
            <div className="ma-legacy-intro">
              <div>
                <small>历史档案结构</small>
                <h3>尚无商品形态与需求情境关联</h3>
                <p>旧内容按资料中已有的细分编号阅读；商品形态未记录，暂不推测。</p>
              </div>
            </div>
            {hasSavedOverview && <AnalysisSourceSummary historical />}
            <MarketAnalysisEditor
              value={emptyMarketAnalysis()}
              onChange={() => {}}
              legacyModules={overviewModules}
              setLegacyModules={setOverviewModules}
              readOnly={!legacyEdit}
              legacyOnly
              sourceManifest={overviewSources}
            />
          </>
        )}
        <div className="pa-overview-actions">
          <label>
            站点
            <input
              value={marketplace}
              onChange={(event) => setMarketplace(event.target.value.toUpperCase())}
            />
          </label>
          <label>
            品类
            <input value={category} onChange={(event) => setCategory(event.target.value)} />
          </label>
          <label>
            数据月份
            <input type="month" value={dataMonth} onChange={(event) => setDataMonth(event.target.value)} />
          </label>
          <small className="pa-save-note">模块结构和编辑内容统一保存；若版本已更新，会提示保存冲突。</small>
          <button className="primary" disabled={busy} onClick={saveOverview}>
            <Save size={14} />
            保存概况
          </button>
        </div>
      </section>
    </>
  );
}
import React from 'react';
