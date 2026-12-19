import React, { useEffect, useState } from 'react';
export function Provenance({ source }) {
  const type = source?.source_type;
  const label =
    type === 'manual'
      ? '人工编辑'
      : type === 'keyword_research'
        ? '关键词调研'
        : type === 'amazon_voc'
          ? 'Amazon VOC'
          : type
            ? '系统生成'
            : '尚无来源记录';
  return (
    <small className="pa-provenance">
      来源：{label}
      {source?.updated_at ? ` · ${new Date(source.updated_at).toLocaleDateString('zh-CN')}` : ''}
    </small>
  );
}
export function overviewSourceLabel(type) {
  return (
    {
      tagged_workbook: '档案关联打标表（含图片）',
      keywords: '关键词任务产出表格',
      reviews: '评论任务产出表格',
      voc: 'VOC HTML 报告',
    }[type] || '档案业务资料'
  );
}
export function overviewFieldLabel(field) {
  return (
    {
      product_name: '产品概况',
      product_function: '产品与功能',
      target_audience: '目标人群',
      usage_scenarios: '使用场景',
      buying_motives: '需求与动机',
      cultural_context: '文化与环境',
      seasonality: '季节性',
    }[field] || field
  );
}
export function overviewPhaseLabel(phase) {
  return (
    {
      queued: '等待开始',
      preparing_sources: '整理已选档案资料',
      image_observation: '观察关联商品图片',
      reasonix_research: 'Reasonix 正在检索与综合分析',
      research_planning: '制定首轮研究问题',
      public_research: '首轮公开资料检索',
      research_gap_analysis: '根据已读资料检查研究缺口',
      targeted_research: '第二轮定向核验',
      holistic_analysis: '统一综合分析',
      validating: '校验分析结构与来源',
      ready: '等待你审核',
      source_preparation: '准备资料失败',
      model_analysis: '模型分析失败',
    }[phase] || '处理中'
  );
}
export function overviewBasisLabel(basis) {
  return { observation: '资料观察', synthesis: '跨来源综合', inference: '通识推断' }[basis] || '分析结论';
}
export function ResearchQueryList({ queries, coverage, prefix }) {
  const labels = {
      running: '正在搜索',
      completed: '已找到资料',
      partial: '部分找到',
      no_candidates: '无搜索结果',
      search_failed: '搜索失败',
      page_read_failed: '网页未能读取',
      candidates_found: '候选待读取',
      budget_exhausted: '达到请求上限',
    },
    failureLabels = {
      search_challenge: '搜索服务暂时限制',
      network_timeout: '连接超时',
      network_connection_error: '网络连接失败',
      http_budget_exhausted: '达到请求上限',
      search_unavailable: '检索服务暂不可用',
    };
  return (
    <ul>
      {queries.map((query, index) => {
        const record = coverage[index] || {};
        const failure =
          failureLabels[record.failure_code] ||
          (/^http_\d{3}$/.test(record.failure_code || '') ? '来源服务器返回错误' : '');
        return (
          <li key={`${prefix}-${index}`}>
            {query}
            <small>
              {labels[record.status] || '待执行'}
              {failure ? ` · ${failure}` : ''} · 命中 {record.source_ids?.length ?? 0} 篇
            </small>
          </li>
        );
      })}
    </ul>
  );
}
export function sourceDisplayName(id, run) {
  const source = run?.source_manifest?.find((item) => item.id === id);
  if (source?.name) return source.name;
  if (id?.startsWith('keyword:'))
    return run?.source_manifest?.find((item) => item.type === 'keywords')?.name || '已完成关键词任务';
  const citation = run?.citations?.find(
    (item) => item.id === id || item.source_id === id || item.evidence_id === id
  );
  return citation?.title || id;
}
export function ResearchRunSummary({ run }) {
  const plan = run?.research_plan || {},
    coverage = run?.research_coverage || {};
  const [expanded, setExpanded] = useState(run?.status === 'running');
  useEffect(() => {
    if (run?.status === 'running') setExpanded(true);
    else if (run?.status === 'ready') setExpanded(false);
  }, [run?.status]);
  if (!Object.keys(plan).length) return null;
  return (
    <details
      className="pa-research-summary"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        {plan.mode === 'reasonix_skill'
          ? `Reasonix 研究记录 · 已读 ${coverage.first_round_sources ?? 0} 篇公开资料`
          : `研究问题与检索记录 · 首轮 ${coverage.first_round_sources ?? 0} 篇 · 补查 ${coverage.adaptive_sources ?? 0} 篇`}
      </summary>
      {(plan.questions || []).length > 0 && (
        <section>
          <b>{plan.mode === 'reasonix_skill' ? '本轮研究问题' : '初始研究问题'}</b>
          <ul>
            {plan.questions.map((item, index) => (
              <li key={`q-${index}`}>{item}</li>
            ))}
          </ul>
        </section>
      )}
      {(plan.initial_queries || []).length > 0 && (
        <section>
          <b>{plan.mode === 'reasonix_skill' ? '公开资料查询' : '首轮查询'}</b>
          <ResearchQueryList
            queries={plan.initial_queries}
            coverage={coverage.first_round_query_coverage || []}
            prefix="i"
          />
        </section>
      )}
      {(plan.findings || []).length > 0 && (
        <section className="pa-research-findings">
          <b>{plan.mode === 'reasonix_skill' ? '有来源支持的发现' : '首轮发现（基于已读资料）'}</b>
          {plan.findings.map((item, index) => (
            <article key={`f-${index}`}>
              <p>{item.text}</p>
              <small>
                依据：{(item.evidence_ids || []).map((id) => sourceDisplayName(id, run)).join('、')}
              </small>
            </article>
          ))}
        </section>
      )}
      {(plan.adaptive_questions || []).length > 0 && (
        <section>
          <b>根据首轮资料补查</b>
          <ul>
            {plan.adaptive_questions.map((item, index) => (
              <li key={`a-${index}`}>{item}</li>
            ))}
          </ul>
        </section>
      )}
      {(plan.adaptive_queries || []).length > 0 && (
        <section>
          <b>补查查询</b>
          <ResearchQueryList
            queries={plan.adaptive_queries}
            coverage={coverage.adaptive_query_coverage || []}
            prefix="aq"
          />
        </section>
      )}
      <small>这里只展示研究问题、来源支持的阶段发现、搜索词和来源覆盖，不展示模型隐藏思维过程。</small>
    </details>
  );
}
export function ResearchStructureSummary({ diagnostics }) {
  const segments = diagnostics?.segments || [],
    forms = diagnostics?.product_forms || [],
    checks = diagnostics?.needs_validation || [];
  if (!segments.length && !forms.length && !checks.length) return null;
  return (
    <details className="overview-structure-summary">
      <summary>
        细分、商品形态与待验证项 · {segments.length} 个细分 · {forms.length} 种形态 · {checks.length} 项待验证
      </summary>
      {segments.length > 0 && (
        <section>
          <b>市场细分</b>
          {segments.map((item) => (
            <article key={item.id}>
              <strong>
                {item.id} · {item.name}
              </strong>
              <small
                className={
                  item.classification === 'supported'
                    ? 'overview-segment-supported'
                    : 'overview-segment-hypothesis'
                }
              >
                {item.classification === 'supported' ? '档案中有线索' : '模型推断 · 待验证'}
              </small>
              <p>{item.description}</p>
            </article>
          ))}
          <p className="pa-muted">
            “档案中有线索”表示已选档案资料可供对照，不代表细分人群规模或需求已被验证。
          </p>
        </section>
      )}
      {forms.length > 0 && (
        <section>
          <b>商品形态</b>
          {forms.map((item) => (
            <article key={item.id}>
              <strong>{item.name}</strong>
              <p>{item.description}</p>
              {item.distinguishing_evidence && <small>{item.distinguishing_evidence}</small>}
            </article>
          ))}
        </section>
      )}
      {checks.length > 0 && (
        <section>
          <b>需要进一步验证</b>
          {checks.map((item, index) => (
            <p key={`${item.segment_id || 'market'}-${index}`}>
              {item.segment_id && <strong>{item.segment_id} · </strong>}
              {item.text}
            </p>
          ))}
        </section>
      )}
    </details>
  );
}
export function sourceDateCoverage(source) {
  const range = source?.date_range || source?.coverage_dates || source?.period;
  if (typeof range === 'string' && range.trim()) return range.trim();
  const start = source?.date_from || source?.period_start || source?.start_date || source?.month_start;
  const end = source?.date_to || source?.period_end || source?.end_date || source?.month_end;
  if (start && end) return start === end ? String(start) : String(start) + ' 至 ' + String(end);
  if (start || end) return String(start || end);
  if (Array.isArray(source?.months) && source.months.length)
    return String(source.months[0]) + ' 至 ' + String(source.months.at(-1));
  return '资料未提供覆盖范围';
}
export function archiveDateCoverage(archive) {
  return archive?.data_month || '未设置档案数据月份';
}
export function researchScopeLabel(run) {
  if (!run) return '读取中';
  return String(run.research_scope?.category_context || run.category_context || '研究范围未记录');
}
export function sourceProductionDate(source) {
  const value = source?.created_at || source?.date;
  if (!value) return '产出时间未记录';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? String(value)
    : parsed.toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
}
export function AnalysisSourceSummary({
  manifest = [],
  issues = [],
  unavailable = false,
  historical = false,
}) {
  const sources = (Array.isArray(manifest) ? manifest : []).filter(
    (item) => item?.selected && ['tagged_workbook', 'keywords', 'reviews', 'voc'].includes(item.type)
  );
  const unread = new Set((Array.isArray(issues) ? issues : []).map((item) => item.source_id));
  return (
    <section className="pa-analysis-sources" aria-label="本次使用资料">
      <div className="pa-analysis-sources-head">
        <div>
          <small>ANALYSIS SOURCES</small>
          <h3>
            本次使用资料 <span>{unavailable || historical ? '—' : `${sources.length} 项`}</span>
          </h3>
        </div>
        <p>仅列出本次分析选用的业务资料；公开网页依据见具体结论。</p>
      </div>
      {historical ? (
        <p className="pa-analysis-sources-empty">
          旧版分析未保存资料快照，无法可靠倒推本次使用了哪些文件；新分析会在这里记录。
        </p>
      ) : unavailable ? (
        <p className="pa-analysis-sources-empty" role="status">
          这份分析的资料快照暂时无法读取，请刷新后再查看。
        </p>
      ) : sources.length ? (
        <ul>
          {sources.map((item) => (
            <li key={item.id}>
              <span>
                {overviewSourceLabel(item.type)}
                {unread.has(item.id) && <em>读取未完成</em>}
              </span>
              <b title={item.name}>{item.name || '未命名资料'}</b>
              {item.coverage && <small>{item.coverage}</small>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="pa-analysis-sources-empty">本次未选用档案业务资料。</p>
      )}
    </section>
  );
}
