import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Check,
  ChevronRight,
  FileSpreadsheet,
  ImageOff,
  LoaderCircle,
  Plus,
  RefreshCw,
  Save,
  Search,
  Upload,
  X,
} from 'lucide-react';
import './productArchive.css';
import './productArchiveCompetition.css';
import { useTaskDraft } from './workbenchDraft';
import { ArchivePageTabs, ReviewOriginalsPage, VocResultsPage } from './productArchiveLinkedPages';
import {
  applyGeneratedAnalysis,
  createDefaultOverviewModules,
  isCurrentPendingRun,
} from './productArchiveOverview';
import MarketAnalysisEditor from './MarketAnalysisEditor';
import { emptyMarketAnalysis } from './marketAnalysis';
import './marketAnalysis.css';
import './productArchiveReading.css';

const ROLES = [
  ['asin', 'ASIN'],
  ['url', '商品详情链接'],
  ['product_name', '产品名称'],
  ['brand', '品牌'],
  ['monthly_sales', '月销量'],
  ['revenue', '销售额'],
  ['price', '价格'],
  ['seller_country', '卖家国家/地区'],
  ['fulfillment', '配送方式'],
  ['review_count', '评分数'],
  ['rating', '评分星级'],
  ['listing_date', '上架时间'],
];
const fmt = (value, digits = 0) =>
  value == null || value === ''
    ? '—'
    : Number(value).toLocaleString('zh-CN', { maximumFractionDigits: digits });
const pct = (value) => (value == null ? '—' : `${(Number(value) * 100).toFixed(1)}%`);
const rate = (dist, item) =>
  dist?.total_units && item.units != null && Number(item.units) > 0
    ? Math.max(2, Math.min(100, (item.units / dist.total_units) * 100))
    : 0;
const localAssetUrl = (value) =>
  typeof value === 'string' && value.startsWith('/api/') && !value.startsWith('//') && !/[\\\s]/.test(value)
    ? value
    : null;
async function formPost(path, form) {
  const response = await fetch(path, { method: 'POST', body: form });
  const raw = await response.text();
  let value;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {}
  if (!response.ok) throw Error(value?.detail || `请求失败（HTTP ${response.status}）`);
  return value;
}

function Stat({ label, value, note }) {
  return (
    <div className="pa-stat">
      <span>{label}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  );
}
function Dist({ title, data, dimension = '区间' }) {
  const buckets = data?.buckets || [];
  return (
    <section className={`pa-dist${data?.available ? '' : ' is-unavailable'}`}>
      <div className="pa-dist-head">
        {title && <h4>{title}</h4>}
        <span>{data?.available ? '销量加权' : '未映射'}</span>
      </div>
      {!data?.available ? (
        <p className="pa-muted">原表没有对应字段，暂无分布数据。</p>
      ) : buckets.length ? (
        <>
          <div
            className="pa-dist-table-wrap"
            tabIndex={0}
            role="region"
            aria-label={`${title || '价格分布'}表，可横向滚动`}
          >
            <table className="pa-dist-table">
              <thead>
                <tr>
                  <th scope="col">{dimension}</th>
                  <th scope="col">销量占比</th>
                  <th scope="col">链接数</th>
                  <th scope="col">链接占比</th>
                </tr>
              </thead>
              <tbody>
                {buckets.map((item, index) => (
                  <tr key={item.label + index}>
                    <th scope="row">{item.label}</th>
                    <td>
                      <div className="pa-share-cell">
                        <span className="pa-bar-track" aria-hidden="true">
                          <i style={{ width: `${rate(data, item)}%` }} />
                        </span>
                        <strong>{pct(item.unit_share)}</strong>
                      </div>
                    </td>
                    <td>{fmt(item.link_count)}</td>
                    <td>{pct(item.link_share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pa-missing">
            缺失或不可解析：{data?.missing?.rows ?? '—'} 行 · {fmt(data?.missing?.units)} 件销量 ·{' '}
            {pct(data?.missing?.unit_share)} ·{' '}
            {data?.missing?.link_count == null
              ? '链接数待接入'
              : `${fmt(data.missing.link_count)} 个链接 · ${pct(data.missing.link_share)}`}
          </p>
        </>
      ) : (
        <div className="pa-empty pa-dist-empty">暂无可用分布数据</div>
      )}
    </section>
  );
}
function Concentration({ title, data }) {
  const units = data?.unit_concentration || {},
    revenue = data?.revenue_concentration || {},
    unitTop = units.cr3 || {},
    unitTop10 = units.cr10 || {},
    salesTop = revenue.cr3 || {},
    salesTop10 = revenue.cr10 || {};
  return (
    <section className="pa-concentration">
      <header>
        <h4>{title}</h4>
        <span>{data?.entity_count ?? '—'} 个样本实体</span>
      </header>
      <dl className="pa-concentration-metrics">
        <div>
          <dt>销量前 3</dt>
          <dd>{pct(unitTop.share)}</dd>
        </div>
        <div>
          <dt>销量前 10</dt>
          <dd>{pct(unitTop10.share)}</dd>
        </div>
        <div>
          <dt>销售额前 3</dt>
          <dd>{pct(salesTop.share)}</dd>
        </div>
        <div>
          <dt>销售额前 10</dt>
          <dd>{pct(salesTop10.share)}</dd>
        </div>
      </dl>
    </section>
  );
}
function KeywordSignals({ insights }) {
  const terms = insights?.representative_terms || [],
    summary = insights?.summary || {},
    sources = insights?.sources || [],
    months = [...new Set(sources.map((item) => item.data_month).filter(Boolean))];
  return (
    <section className="pa-keyword-signals">
      <div className="pa-dist-head">
        <h4>关键词需求信号</h4>
        <span>{summary.representative_term_count ?? terms.length} 个代表词</span>
      </div>
      <div className="pa-stat-grid">
        <Stat
          label="代表词搜索量中位数"
          value={fmt(summary.searches_median)}
          note="唯一代表词的搜索量中位数，不累加"
        />
        <Stat
          label="建议竞价中位数"
          value={summary.bid_median == null ? '—' : fmt(summary.bid_median, 2)}
          note="每个词的建议竞价在下表单独显示"
        />
        <Stat
          label="Top 3 点击 / 转化信号"
          value={`${pct(summary.top3_click_median)} / ${pct(summary.top3_conversion_median)}`}
          note="各词点击与转化集中度中位数"
        />
      </div>
      {terms.length ? (
        <div
          className="pa-table-wrap pa-competition-table"
          tabIndex={0}
          role="region"
          aria-label="代表关键词表，可横向滚动"
        >
          <table>
            <thead>
              <tr>
                <th scope="col">代表关键词</th>
                <th>搜索量</th>
                <th>建议竞价</th>
                <th>Top 3 点击</th>
                <th>Top 3 转化</th>
                <th>数据月份</th>
              </tr>
            </thead>
            <tbody>
              {terms.map((term, index) => (
                <tr key={`${term.keyword}-${index}`}>
                  <td>{term.keyword}</td>
                  <td>{fmt(term.searches)}</td>
                  <td>{term.bid == null ? '—' : fmt(term.bid, 2)}</td>
                  <td>{pct(term.top3ClickingRate)}</td>
                  <td>{pct(term.top3ConversionRate)}</td>
                  <td>{term.data_month || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="pa-muted">暂无已归档的关键词代表词信号。</p>
      )}
      <p className="pa-method-note">
        搜索量为代表词搜索量中位数；不同关键词可能覆盖重叠需求，不可相加为市场总量。来源月份：
        {months.join('、') || '—'}；来源记录 {sources.length} 组，共{' '}
        {fmt(sources.reduce((sum, item) => sum + (Number(item.keyword_count) || 0), 0))} 个词候选。Top 3
        点击与转化为各词的集中度信号，不代表商品转化率。
      </p>
    </section>
  );
}
function Provenance({ source }) {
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
function overviewSourceLabel(type) {
  return (
    {
      tagged_workbook: '档案关联打标表（含图片）',
      keywords: '关键词任务产出表格',
      reviews: '评论任务产出表格',
      voc: 'VOC HTML 报告',
    }[type] || '档案业务资料'
  );
}
function overviewFieldLabel(field) {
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
function overviewPhaseLabel(phase) {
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
function overviewBasisLabel(basis) {
  return { observation: '资料观察', synthesis: '跨来源综合', inference: '通识推断' }[basis] || '分析结论';
}
function ResearchQueryList({ queries, coverage, prefix }) {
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
function sourceDisplayName(id, run) {
  const source = run?.source_manifest?.find((item) => item.id === id);
  if (source?.name) return source.name;
  if (id?.startsWith('keyword:'))
    return run?.source_manifest?.find((item) => item.type === 'keywords')?.name || '已完成关键词任务';
  const citation = run?.citations?.find(
    (item) => item.id === id || item.source_id === id || item.evidence_id === id
  );
  return citation?.title || id;
}
function ResearchRunSummary({ run }) {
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
function ResearchStructureSummary({ diagnostics }) {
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
function ProductThumb({ src, label, detail, onOpen }) {
  const safe = localAssetUrl(src);
  return (
    <button
      type="button"
      className={`pa-thumb${safe ? '' : ' pa-thumb-empty'}`}
      aria-label={safe ? `放大查看 ${label}` : `${label}暂无图片`}
      onClick={() => safe && onOpen({ src: safe, label, detail })}
      disabled={!safe}
    >
      {safe ? <img loading="lazy" src={safe} alt={label} /> : <ImageOff size={17} />}
    </button>
  );
}
function ImageLightbox({ image, onClose }) {
  useEffect(() => {
    if (!image) return;
    const close = (event) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [image, onClose]);
  if (!image) return null;
  return (
    <div className="pa-lightbox" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="pa-lightbox-panel" role="dialog" aria-modal="true" aria-label="商品图片预览">
        <header>
          <div>
            <b>{image.label}</b>
            {image.detail && <small>{image.detail}</small>}
          </div>
          <button type="button" className="pa-lightbox-close" aria-label="关闭图片预览" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <img src={image.src} alt={image.label} />
      </section>
    </div>
  );
}
function PriceDistribution({ data }) {
  const [mode, setMode] = useState('bands'),
    points = data?.price_points || [],
    hasChart = points.length > 0;
  return (
    <section className="pa-dist pa-price-dist">
      <div className="pa-price-heading">
        <div className="pa-dist-head">
          <h4>价格分布</h4>
          <span>{data?.available ? `${data.currency || '站点货币'} · 固定区间` : '未映射'}</span>
        </div>
        <div className="pa-view-toggle" role="group" aria-label="价格图和区间图">
          <button
            type="button"
            className={mode === 'bands' ? 'active' : ''}
            aria-pressed={mode === 'bands'}
            onClick={() => setMode('bands')}
          >
            价格区间
          </button>
          <button
            type="button"
            className={mode === 'chart' ? 'active' : ''}
            aria-pressed={mode === 'chart'}
            disabled={!hasChart}
            onClick={() => setMode('chart')}
          >
            <BarChart3 size={14} />
            价格 &amp; 销量 / 链接数
          </button>
        </div>
      </div>
      {mode === 'chart' ? (
        <PriceChart points={points} currency={data?.currency} />
      ) : (
        <Dist title="" data={data} />
      )}
    </section>
  );
}
function PriceChart({ points, currency }) {
  if (!points.length) return <div className="pa-empty pa-chart-empty">暂无精确价格数据</div>;
  const width = 720,
    height = 270,
    left = 54,
    right = 25,
    top = 20,
    bottom = 43,
    maxUnits = Math.max(1, ...points.map((point) => Number(point.units) || 0)),
    maxLinks = Math.max(1, ...points.map((point) => Number(point.link_count) || 0)),
    x = (index) => left + (points.length === 1 ? 0 : (index * (width - left - right)) / (points.length - 1)),
    yUnits = (value) => height - bottom - (Number(value || 0) / maxUnits) * (height - top - bottom),
    yLinks = (value) => height - bottom - (Number(value || 0) / maxLinks) * (height - top - bottom),
    line = points.map((point, index) => `${x(index)},${yUnits(point.units)}`).join(' '),
    area = `${x(0)},${height - bottom} ${line} ${x(points.length - 1)},${height - bottom}`;
  return (
    <>
      <div className="pa-chart-scroll">
        <svg
          className="pa-price-chart"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="按实际售价排序的销量面积图与链接数折线图"
        >
          <defs>
            <linearGradient id="pa-sales-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#6c956d" stopOpacity=".5" />
              <stop offset="100%" stopColor="#b8c99a" stopOpacity=".06" />
            </linearGradient>
          </defs>
          <line x1={left} y1={top} x2={left} y2={height - bottom} className="pa-chart-axis" />
          <line
            x1={left}
            y1={height - bottom}
            x2={width - right}
            y2={height - bottom}
            className="pa-chart-axis"
          />
          <polygon points={area} fill="url(#pa-sales-fill)" />
          <polyline
            points={line}
            className="pa-chart-sales-point"
            fill="none"
            stroke="#4d7a52"
            strokeWidth="2"
          />
          {points.map((point, index) => (
            <g key={`${point.price}-${index}`}>
              <circle cx={x(index)} cy={yUnits(point.units)} r="3" className="pa-chart-sales-point">
                <title>{`${fmt(point.price, 2)} ${currency || ''} · 销量 ${fmt(point.units)} · 链接 ${point.link_count ?? '—'}`}</title>
              </circle>
              <circle cx={x(index)} cy={yLinks(point.link_count)} r="3.5" className="pa-chart-link-point">
                <title>{`${fmt(point.price, 2)} ${currency || ''} · 链接 ${point.link_count ?? '—'}`}</title>
              </circle>
            </g>
          ))}
          <text x={left} y={height - 12} className="pa-chart-label">
            {fmt(points[0].price, 2)}
          </text>
          <text x={width - right} y={height - 12} textAnchor="end" className="pa-chart-label">
            {fmt(points.at(-1).price, 2)}
          </text>
          <text x={left - 9} y={top + 5} textAnchor="end" className="pa-chart-label">
            {fmt(maxUnits)}
          </text>
        </svg>
      </div>
      <div className="pa-chart-legend">
        <span>
          <i className="pa-legend-sales" />
          销量（左轴）
        </span>
        <span>
          <i className="pa-legend-links" />
          链接数（右轴）
        </span>
        <small>
          价格 {currency || ''} · 最高销量 {fmt(maxUnits)} · 最多链接 {fmt(maxLinks)}
        </small>
      </div>
    </>
  );
}
function TagSlicers({ archive, onChange }) {
  const slicers = Array.isArray(archive?.tag_slicers) ? archive.tag_slicers : [],
    selected = archive?.current_filter || {};
  return (
    <section className="pa-tag-slicers" aria-label="Data X 标签筛选">
      <div>
        <small>DATA X FILTERS</small>
        <b>标签切片</b>
      </div>
      <div className="pa-tag-selects">
        {slicers.map((item, index) => {
          const key = item.key || item.id || String(index);
          return (
            <label key={key}>
              {item.label || item.name || key}
              <select
                value={selected[key] || ''}
                onChange={(event) => onChange({ ...selected, [key]: event.target.value })}
              >
                <option value="">全部</option>
                {(item.values || []).map((value) => (
                  <option value={value.value} key={value.value}>
                    {value.label} · {fmt(value.link_count)} 链接
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
      <button type="button" onClick={() => onChange({})} disabled={!Object.keys(selected).length}>
        清除切片
      </button>
      <p>按当前 Dataset 最近保存的 Data X 版本切片，重新计算本页档案指标。</p>
    </section>
  );
}
function sourceDateCoverage(source) {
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
function archiveDateCoverage(archive) {
  return archive?.data_month || '未设置档案数据月份';
}
function researchScopeLabel(run) {
  if (!run) return '读取中';
  return String(run.research_scope?.category_context || run.category_context || '研究范围未记录');
}
function sourceProductionDate(source) {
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
function AnalysisSourceSummary({ manifest = [], issues = [], unavailable = false, historical = false }) {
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

export function ProductArchive({
  api,
  archiveId = '',
  view = 'list',
  dispatchNotice = '',
  onNavigate,
  currentWorkspaceId = '',
  onWorkspaceChange,
}) {
  const [needsFile, setNeedsFile] = useTaskDraft(currentWorkspaceId, 'archive.needsFile', false);
  const sampleRequest = useRef(0),
    archiveRequest = useRef(0);
  const [sourceError, setSourceError] = useState('');
  const [archives, setArchives] = useState([]),
    [datasets, setDatasets] = useState([]),
    [projects, setProjects] = useState([]),
    [archive, setArchive] = useState(null),
    [sample, setSample] = useState(null),
    [lightbox, setLightbox] = useState(null),
    [workspaceId, setWorkspaceId] = useState(currentWorkspaceId),
    [marketplace, setMarketplace] = useState('US'),
    [category, setCategory] = useState(''),
    [dataMonth, setDataMonth] = useState(''),
    [newProjectName, setNewProjectName] = useState(''),
    [selectedFile, setSelectedFile] = useState(null),
    [replaceFile, setReplaceFile] = useState(null),
    [datasetId, setDatasetId] = useState(''),
    [mapping, setMapping] = useState({}),
    [overview, setOverview] = useState({}),
    [overviewModules, setOverviewModules] = useState([]),
    [overviewSources, setOverviewSources] = useState([]),
    [savedAnalysisRun, setSavedAnalysisRun] = useState(null),
    [selectedOverviewSources, setSelectedOverviewSources] = useState([]),
    [overviewPreflight, setOverviewPreflight] = useState(null),
    [overviewPreflightError, setOverviewPreflightError] = useState(''),
    [query, setQuery] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [overviewRun, setOverviewRun] = useState(null),
    [overviewRunId, setOverviewRunId] = useState(''),
    [categoryContext, setCategoryContext] = useState(''),
    [acceptedSuggestions, setAcceptedSuggestions] = useState({}),
    [ignoredSuggestions, setIgnoredSuggestions] = useState({});
  const [marketAnalysis, setMarketAnalysis] = useState(null),
    [legacyEdit, setLegacyEdit] = useState(false),
    [analysisEdit, setAnalysisEdit] = useState(false);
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
  const loadLists = useCallback(async () => {
    const [list, data, projectList] = await Promise.all([
      api('/api/product-archive/archives', undefined, 'GET'),
      api('/api/product-archive/datasets', undefined, 'GET'),
      api('/api/projects', undefined, 'GET'),
    ]);
    setArchives(list || []);
    setDatasets(data || []);
    setProjects(projectList || []);
    if (!datasetId && data?.length)
      setDatasetId(data.find((d) => d.workspace_id === currentWorkspaceId)?.id || '');
  }, [api, datasetId]);
  const loadArchive = useCallback(async () => {
    if (!archiveId) return;
    const ticket = ++archiveRequest.current;
    const value = await api(`/api/product-archive/archives/${archiveId}`, undefined, 'GET');
    if (ticket !== archiveRequest.current) return;
    setArchive(value);
    if (value.workspace_id) onWorkspaceChange?.(value.workspace_id);
    setMapping(value.mapping || {});
    setOverview(value.overview || {});
    setOverviewModules(createDefaultOverviewModules(value));
    setMarketAnalysis(value.market_analysis || null);
    setLegacyEdit(false);
    setAnalysisEdit(false);
    setMarketplace(value.marketplace || 'US');
    setCategory(value.category || '');
    setDataMonth(value.data_month || '');
    setWorkspaceId(value.workspace_id || '');
    setCategoryContext(value.category || '');
    setSourceError('');
    const [sources, latest] = await Promise.all([
      api(`/api/product-archive/archives/${archiveId}/overview-sources`, undefined, 'GET').catch(() => null),
      api(`/api/product-archive/archives/${archiveId}/overview-drafts/latest-open`, undefined, 'GET').catch(
        () => null
      ),
    ]);
    if (ticket !== archiveRequest.current) return;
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
  }, [api, archiveId]);
  const loadSamples = useCallback(
    async (reset = false) => {
      if (!archiveId) return;
      const ticket = ++sampleRequest.current;
      const params = new URLSearchParams({ query, offset: '0', limit: '50' });
      const value = await api(
        `/api/product-archive/archives/${archiveId}/samples?${params}`,
        undefined,
        'GET'
      );
      if (ticket !== sampleRequest.current) return;
      setSample(value);
      if (value.workspace_id || value.dataset?.workspace_id)
        onWorkspaceChange?.(value.workspace_id || value.dataset.workspace_id);
      if (reset) {
        setMapping(value.mapping || {});
        setDatasetId(value.dataset?.id || '');
      }
    },
    [api, archiveId, query]
  );
  useEffect(() => {
    setError('');
    setNotice('');
    if (view === 'list') loadLists().catch((err) => setError(err.message));
    else if (view === 'samples')
      Promise.all([
        loadSamples(true),
        api('/api/product-archive/datasets', undefined, 'GET'),
        api('/api/projects', undefined, 'GET'),
      ])
        .then(([, data, projectList]) => {
          setDatasets(data || []);
          setProjects(projectList || []);
        })
        .catch((err) => setError(err.message));
    else loadArchive().catch((err) => setError(err.message));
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
  useEffect(() => {
    if (view !== 'samples' || !archiveId) return;
    const timer = setTimeout(() => loadSamples().catch((err) => setError(err.message)), 250);
    return () => {
      clearTimeout(timer);
      sampleRequest.current++;
    };
  }, [query, view, archiveId]);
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
        window.setTimeout(poll, 1200);
      } catch (err) {
        if (active) {
          setError(`读取建议任务状态失败：${err.message}。刷新页面后可恢复查询。`);
          window.setTimeout(poll, 2500);
        }
      }
    };
    poll();
    return () => {
      active = false;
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
  const doTask = (task) =>
    act(async () => {
      await task();
    });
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
    setOverview(value.overview || {});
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
        setOverview(saved.overview || {});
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
      const value = await api(`/api/product-archive/archives/${archiveId}/dataset`, {
        dataset_id: datasetId,
      });
      setArchive(value);
      setNotice('已绑定新 Dataset；请确认字段映射');
      await loadSamples(true);
    });
  const replaceSample = () =>
    doTask(async () => {
      if (!replaceFile) throw Error('请先选择 .xlsx 文件');
      const form = new FormData();
      form.append('file', replaceFile);
      if (archive?.workspace_id) form.append('workspace_id', archive.workspace_id);
      const value = await formPost(`/api/product-archive/archives/${archiveId}/import`, form);
      setArchive(value);
      setMapping(value.mapping || {});
      setReplaceFile(null);
      setNotice('新 Dataset 已导入；请确认字段映射');
      await loadSamples(true);
    });
  useEffect(
    () => () => {
      archiveRequest.current++;
      sampleRequest.current++;
    },
    [archiveId, view]
  );
  if (view === 'list')
    return (
      <main className="pa-page">
        <header className="pa-heading">
          <div>
            <div className="eyebrow">PRODUCT ARCHIVE</div>
            <h1>选品档案</h1>
            <p>市场判断、样本来源与下游验证，在同一份可追溯档案中连接。</p>
          </div>
        </header>
        {error && (
          <div role="alert" className="alert">
            {error}
          </div>
        )}
        <section className="home-card pa-archive-list">
          <div className="home-card-head">
            <div>
              <small>MARKET DOSSIERS</small>
              <h3>已有市场档案</h3>
            </div>
            <button onClick={() => loadLists().catch((err) => setError(err.message))}>
              <RefreshCw size={14} />
              刷新
            </button>
          </div>
          {archives.length ? (
            archives.map((item) => (
              <button
                className="pa-archive-row"
                key={item.id}
                onClick={() => onNavigate(`product-archive/${item.id}`)}
              >
                <span>{item.marketplace}</span>
                <b>
                  {item.category || item.title}
                  {item.dataset?.workspace_name && <small>项目：{item.dataset.workspace_name}</small>}
                </b>
                <small>
                  {item.data_month || '未设置月份'} · {item.dataset?.count || 0} 条样本
                </small>
                <i>{item.mapping_confirmed ? '映射已确认' : '待确认映射'}</i>
                <ChevronRight size={16} />
              </button>
            ))
          ) : (
            <p className="pa-muted">暂无档案；关联已有数据集或导入 SellerSprite Excel 开始。</p>
          )}
        </section>
        <details className="archive-add">
          <summary>新建档案 · 关联数据集或导入 Excel</summary>
          <div className="pa-start-grid">
            <section className="home-card pa-start-card">
              <div className="home-card-head">
                <div>
                  <small>LINK EXISTING DATASET</small>
                  <h3>关联已有数据集</h3>
                </div>
                <FileSpreadsheet size={20} />
              </div>
              <p>只读取原始样本，不修改标签数据，也不启动模型任务。</p>
              <label>
                商品数据集
                <select value={datasetId} onChange={(event) => setDatasetId(event.target.value)}>
                  <option value="">选择数据集</option>
                  {datasets.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name} · {item.count} 行 · v{item.version}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                站点
                <select value={marketplace} onChange={(event) => setMarketplace(event.target.value)}>
                  {['US', 'UK', 'DE', 'CA', 'FR', 'JP', 'IT', 'ES'].map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </label>
              <div className="pa-form-row">
                <label>
                  品类
                  <input
                    value={category}
                    onChange={(event) => setCategory(event.target.value)}
                    placeholder="例如：女童泳装"
                  />
                </label>
                <label>
                  数据月份
                  <input
                    type="month"
                    value={dataMonth}
                    onChange={(event) => setDataMonth(event.target.value)}
                  />
                </label>
              </div>
              <button className="primary" disabled={busy || !datasetId} onClick={createArchive}>
                <Plus size={15} />
                创建档案
              </button>
            </section>
            <section className="home-card pa-start-card">
              <div className="home-card-head">
                <div>
                  <small>IMPORT SAMPLE</small>
                  <h3>导入 SellerSprite Excel</h3>
                </div>
                <Upload size={20} />
              </div>
              <p>导入商品样本并新建档案；不触发模型调用。</p>
              <label>
                保存到项目
                <select value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)}>
                  <option value="">新建项目目录</option>
                  {projects.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              {!workspaceId && (
                <label>
                  新项目名称
                  <input
                    value={newProjectName}
                    onChange={(event) => setNewProjectName(event.target.value)}
                    placeholder="例如：泳衣选品"
                  />
                </label>
              )}
              <label>
                选择文件
                <input
                  type="file"
                  accept=".xlsx"
                  onChange={(event) => {
                    setSelectedFile(event.target.files?.[0] || null);
                    setNeedsFile(!!event.target.files?.length);
                  }}
                />
                {needsFile && !selectedFile && <small>浏览器无法恢复本地文件，请重新选择 Excel。</small>}
              </label>
              <label>
                站点
                <select value={marketplace} onChange={(event) => setMarketplace(event.target.value)}>
                  {['US', 'UK', 'DE', 'CA', 'FR', 'JP', 'IT', 'ES'].map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </label>
              <div className="pa-form-row">
                <label>
                  品类
                  <input
                    value={category}
                    onChange={(event) => setCategory(event.target.value)}
                    placeholder="例如：女童泳装"
                  />
                </label>
                <label>
                  数据月份
                  <input
                    type="month"
                    value={dataMonth}
                    onChange={(event) => setDataMonth(event.target.value)}
                  />
                </label>
              </div>
              <button className="primary" disabled={busy || !selectedFile} onClick={importNew}>
                <Upload size={15} />
                导入并确认映射
              </button>
            </section>
          </div>
        </details>
      </main>
    );
  if (view === 'reviews')
    return <ReviewOriginalsPage api={api} archiveId={archiveId} archive={archive} onNavigate={onNavigate} />;
  if (view === 'voc')
    return <VocResultsPage api={api} archiveId={archiveId} archive={archive} onNavigate={onNavigate} />;
  if (view === 'samples')
    return (
      <SamplesPage
        api={api}
        archiveId={archiveId}
        archive={archive}
        datasets={datasets}
        projects={projects}
        sample={sample}
        mapping={mapping}
        setMapping={setMapping}
        query={query}
        setQuery={setQuery}
        datasetId={datasetId}
        setDatasetId={setDatasetId}
        replaceFile={replaceFile}
        setReplaceFile={setReplaceFile}
        bindDataset={bindDataset}
        replaceSample={replaceSample}
        confirmMapping={confirmMapping}
        busy={busy}
        error={error}
        notice={notice}
        dispatchNotice={dispatchNotice}
        onNavigate={onNavigate}
      />
    );
  if (!archive)
    return (
      <main className="pa-page">
        <p className="pa-muted">{error || '正在读取市场档案…'}</p>
      </main>
    );
  const metrics = archive.metrics,
    competition = metrics?.competition || {};
  return (
    <main className="pa-page pa-dossier">
      {sourceError && (
        <div role="alert">
          {sourceError}
          <button onClick={() => loadArchive().catch((err) => setError(err.message))}>重试</button>
        </div>
      )}
      <ArchivePageTabs archiveId={archiveId} active="overview" onNavigate={onNavigate} />
      <button className="pa-back" onClick={() => onNavigate('product-archive')}>
        <ArrowLeft size={14} />
        返回市场档案
      </button>
      <header className="pa-heading">
        <div>
          <div className="eyebrow">PRODUCT ARCHIVE · {archive.marketplace}</div>
          <h1>{String(archive.category || '').trim() || '选品档案'}</h1>
          <p>
            {archive.dataset?.name || '未命名数据集'} · {metrics?.sample_rows ?? archive.dataset?.count ?? 0}{' '}
            条样本
          </p>
        </div>
        <div>
          <span className={`pa-phase ${archive.mapping_confirmed ? 'pa-ready' : 'pa-pending'}`}>
            {archive.mapping_confirmed ? '映射已确认' : '待确认映射'}
          </span>
          <button
            className="pa-sample-link"
            onClick={() => onNavigate(`product-archive/${archiveId}/samples`)}
          >
            查看样本 <ArrowUpRight size={14} />
          </button>
        </div>
      </header>
      <div className="pa-summary-strip">
        {[
          ['站点', archive.marketplace],
          ['品类', archive.category || '—'],
          ['数据月份', archive.data_month || '—'],
          ['样本量', fmt(archive.dataset?.count)],
          ['映射状态', archive.mapping_confirmed ? '已确认' : '待确认'],
        ].map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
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
      <section className="pa-section">
        <div className="pa-section-title">
          <span>02</span>
          <div>
            <small>MARKET SIZE</small>
            <h2>市场体量</h2>
          </div>
          <em>仅描述当前筛选样本</em>
        </div>
        {metrics ? (
          <>
            <div className="pa-stat-grid">
              <Stat
                label="样本月销量"
                value={fmt(metrics.market_size?.sample_monthly_sales)}
                note={`${fmt(metrics.analysis_rows)} 个分析商品 · ${fmt(metrics.duplicate_asins_removed)} 个重复 ASIN 已按最大销量去重`}
              />
              <Stat
                label="销售额"
                value={metrics.revenue?.amount == null ? '—' : fmt(metrics.revenue.amount, 2)}
                note={
                  metrics.revenue?.basis === 'source'
                    ? '读取原表销售额'
                    : metrics.revenue?.estimated
                      ? '缺失项按价格 × 月销量估算'
                      : '无可计算销售额'
                }
              />
              <Stat
                label="代表词搜索量中位数"
                value={fmt(metrics.market_size?.keyword_search_volume)}
                note="中位数不是市场总搜索量，不可加总"
              />
            </div>
            <div className="pa-method-note">
              统计范围为当前样本 {fmt(metrics.sample_rows)} 行；销售额口径：
              {metrics.revenue?.basis === 'source'
                ? '原表销售额'
                : metrics.revenue?.basis === 'estimated_price_times_sales'
                  ? '价格 × 月销量估算'
                  : metrics.revenue?.basis === 'mixed_source_and_estimate'
                    ? '原表销售额优先，缺失项按价格 × 月销量估算'
                    : '不可计算'}
              。关键词搜索量取唯一代表词中位数；不累加重叠关键词。
            </div>
          </>
        ) : (
          <div className="pa-empty pa-action-empty">
            <p>确认字段映射后计算样本销量与销售额统计。</p>
            <button className="primary" onClick={() => onNavigate(`product-archive/${archiveId}/samples`)}>
              去确认映射并生成快照
            </button>
          </div>
        )}
      </section>
      <section className="pa-section pa-section-competition">
        <div className="pa-section-title">
          <span>03</span>
          <div>
            <small>COMPETITIVE STRUCTURE</small>
            <h2>竞争结构</h2>
          </div>
          <em>分布按销量加权 · 缺失单独显示</em>
        </div>
        {archive.integrations?.keyword_research ? (
          <KeywordSignals insights={archive.integrations.keyword_research} />
        ) : (
          <div className="pa-traffic-pending">
            <div>
              <small>KEYWORD TRAFFIC</small>
              <b>关键词需求信号</b>
            </div>
            <div className="pa-traffic-values">
              <span>
                推荐竞价<strong>暂无查询</strong>
              </span>
              <span>
                Top 3 点击<strong>暂无查询</strong>
              </span>
              <span>
                Top 3 转化<strong>暂无查询</strong>
              </span>
            </div>
            <p>完成并归档关键词调研后显示代表词、数据月份及指标中位数。</p>
          </div>
        )}
        {Array.isArray(archive.tag_slicers) && archive.tag_slicers.length > 0 ? (
          <TagSlicers
            archive={archive}
            onChange={(filters) =>
              act(async () => {
                const value = await api(`/api/product-archive/archives/${archiveId}/filter`, { filters });
                setArchive(value);
                setNotice('档案指标已按 Data X 标签重新计算');
              })
            }
          />
        ) : (
          <p className="pa-tag-pending">
            {archive.data_x_version
              ? '当前 Data X 暂无可用标签值。'
              : '保存一次 Data X 版本后，可按标签切片重算档案指标。'}
          </p>
        )}
        <div className="pa-competition-group-head">
          <h3>份额与头部商品</h3>
          <p>先看销量和销售额集中程度，再看具体商品与品牌。</p>
        </div>
        <div className="pa-concentration-grid">
          <Concentration title="ASIN 集中度" data={competition.asin} />
          <Concentration title="品牌集中度" data={competition.brand} />
        </div>
        <div className="pa-top-tables">
          <section className="pa-dist pa-top-asin">
            <div className="pa-dist-head">
              <h4>Top ASIN · 按样本销量</h4>
              <span>从高到低 · {competition.asin?.top_by_units?.length || 0} 条</span>
            </div>
            {(competition.asin?.top_by_units || []).length ? (
              <div
                className="pa-table-wrap pa-competition-table"
                tabIndex={0}
                role="region"
                aria-label="Top ASIN 排名表，可横向滚动"
              >
                <table>
                  <thead>
                    <tr>
                      <th scope="col">排名</th>
                      <th scope="col">图片</th>
                      <th scope="col">ASIN</th>
                      <th scope="col">销量（件）</th>
                      <th scope="col">销量占比</th>
                      <th scope="col">销售额占比</th>
                    </tr>
                  </thead>
                  <tbody>
                    {competition.asin.top_by_units.map((item, index) => (
                      <tr key={item.name}>
                        <td className="pa-rank">{String(index + 1).padStart(2, '0')}</td>
                        <td>
                          <ProductThumb src={item.image_url} label={item.name} onOpen={setLightbox} />
                        </td>
                        <td className="pa-asin-id">{item.name}</td>
                        <td>{fmt(item.units)}</td>
                        <td>{pct(item.unit_share)}</td>
                        <td>{pct(item.revenue_share)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="pa-empty pa-dist-empty">暂无 ASIN 排名</div>
            )}
          </section>
          <section className="pa-dist pa-top-brands">
            <div className="pa-dist-head">
              <h4>Top 品牌 · 按样本销量</h4>
              <span>点击品牌查看商品图片</span>
            </div>
            {(competition.brand?.top_by_units || []).length ? (
              <div className="pa-brand-list">
                <div className="pa-brand-columns" aria-hidden="true">
                  <span>排名 · 品牌</span>
                  <span>销量（件）</span>
                  <span>销量占比</span>
                  <span>销售额占比</span>
                  <span>图片</span>
                </div>
                {[...competition.brand.top_by_units]
                  .sort((a, b) => (Number(b.units) || 0) - (Number(a.units) || 0))
                  .map((item, index) => (
                    <details className="pa-brand-card" key={item.name}>
                      <summary className="pa-brand-summary">
                        <span className="pa-brand-name">
                          <i>{String(index + 1).padStart(2, '0')}</i>
                          <b>{item.name}</b>
                        </span>
                        <span>{fmt(item.units)}</span>
                        <span>{pct(item.unit_share)}</span>
                        <span>{pct(item.revenue_share)}</span>
                        <span className="pa-brand-image-count">{(item.images || []).length} 张</span>
                      </summary>
                      {(item.images || []).length ? (
                        <div
                          className="pa-brand-images"
                          tabIndex={0}
                          role="region"
                          aria-label={`${item.name} 商品图片，可横向滚动`}
                        >
                          <span className="pa-brand-scroll-hint" aria-hidden="true">
                            图片可横向滚动 →
                          </span>
                          {[...item.images]
                            .sort((a, b) => (Number(b.units) || 0) - (Number(a.units) || 0))
                            .map((image, imageIndex) => (
                              <div
                                className="pa-brand-image"
                                key={`${image.asin || item.name}-${imageIndex}`}
                              >
                                <ProductThumb
                                  src={image.image_url}
                                  label={image.asin || item.name}
                                  detail={`${fmt(image.units)} 件`}
                                  onOpen={setLightbox}
                                />
                                <small>{image.asin || 'ASIN'}</small>
                              </div>
                            ))}
                        </div>
                      ) : (
                        <p className="pa-brand-images-empty">暂无本地商品图片</p>
                      )}
                    </details>
                  ))}
              </div>
            ) : (
              <div className="pa-empty pa-dist-empty">暂无品牌排名</div>
            )}
          </section>
        </div>
        <div className="pa-competition-group-head">
          <h3>样本特征分布</h3>
          <p>绿条表示该区间在样本销量中的占比；右侧同时列出链接数及其占比。</p>
        </div>
        <div className="pa-dist-grid">
          <Dist title="卖家国家/地区" data={competition.seller_country} dimension="国家/地区" />
          <Dist title="履约方式 · FBA / FBM / AMZ" data={competition.fulfillment} dimension="履约方式" />
          <Dist title="评分数" data={competition.review_count} />
          <Dist title="评分星级" data={competition.rating} />
          <PriceDistribution data={competition.price} />
          <Dist title="上架时间" data={competition.listing_age} />
        </div>
        <div className="pa-method-note">
          销量集中度按样本销量排序；销售额集中度按可计算销售额排序。百分比的分母是当前样本的可计算总量，不代表全市场份额。各分布按缺失单独显示。此处不生成单一“竞争分”。
        </div>
      </section>
      {error && (
        <div role="alert" className="alert">
          {error}
        </div>
      )}
      {notice && <div className="pa-toast">{notice}</div>}
      <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />
    </main>
  );
}

function SamplesPage(props) {
  const {
    api,
    archiveId,
    archive,
    datasets,
    sample,
    mapping,
    setMapping,
    query,
    setQuery,
    datasetId,
    setDatasetId,
    replaceFile,
    setReplaceFile,
    bindDataset,
    replaceSample,
    confirmMapping,
    busy,
    error,
    notice,
    dispatchNotice,
    onNavigate,
  } = props;
  const headers = sample?.dataset?.headers || sample?.headers || [],
    rows = sample?.rows || [];
  return (
    <main className="pa-page pa-samples-page">
      <button className="pa-back" onClick={() => onNavigate(`product-archive/${archiveId}`)}>
        <ArrowLeft size={14} />
        返回市场档案
      </button>
      <header className="pa-heading">
        <div>
          <div className="eyebrow">PRODUCT ARCHIVE · SAMPLE DATA</div>
          <h1>样本信息</h1>
          <p>原始 Dataset 只读；字段映射确认后冻结样本快照并计算档案指标。</p>
        </div>
        <span className="pa-phase">{sample?.mapping_confirmed ? '映射已确认' : '待确认映射'}</span>
      </header>
      {error && (
        <div role="alert" className="alert">
          {error}
        </div>
      )}
      {dispatchNotice && (
        <div className="pa-dispatch-handoff">
          <span>{dispatchNotice}</span>
          <button type="button" onClick={() => onNavigate('tagging')}>
            返回商品打标
          </button>
        </div>
      )}
      <div className="pa-sample-source">
        <div>
          <small>当前数据集</small>
          <b>{sample?.dataset?.name || '正在读取…'}</b>
          <span>
            {fmt(sample?.total ?? sample?.dataset?.count)} 行 · v{sample?.dataset?.version ?? '—'}
          </span>
        </div>
        <div>
          <small>源文件</small>
          <b>{sample?.dataset?.source_filename || '—'}</b>
          <span>{sample?.dataset?.sheet || '—'}</span>
        </div>
        <label>
          切换 Dataset
          <select value={datasetId} onChange={(event) => setDatasetId(event.target.value)}>
            {datasets.map((item) => (
              <option value={item.id} key={item.id}>
                {item.name} · {item.count} 行
              </option>
            ))}
          </select>
        </label>
        <button
          className="pa-refresh"
          disabled={busy || !datasetId || datasetId === sample?.dataset?.id}
          onClick={bindDataset}
        >
          绑定所选 Dataset
        </button>
      </div>
      <div className="pa-sample-source">
        <label>
          导入另一个样本文件
          <input
            type="file"
            accept=".xlsx"
            onChange={(event) => setReplaceFile(event.target.files?.[0] || null)}
          />
        </label>
        <button className="pa-refresh" disabled={busy || !replaceFile} onClick={replaceSample}>
          <Upload size={14} />
          导入并绑定
        </button>
        <label className="pa-search">
          <Search size={15} />
          <input
            aria-label="搜索样本"
            placeholder="按 ASIN、产品名搜索"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <span>{sample?.mapping_confirmed ? '映射已冻结' : '确认映射以启用档案分析'}</span>
      </div>
      <div className="pa-layout">
        <section className="home-card pa-mapping">
          <div className="home-card-head">
            <div>
              <small>FIELD MAPPING</small>
              <h3>字段映射</h3>
            </div>
            <span>{sample?.mapping_confirmed ? '已确认' : '待确认'}</span>
          </div>
          <p>字段映射用于档案统计与下游任务；不会改写 Dataset 原始列。</p>
          <div className="pa-map-grid">
            {ROLES.map(([role, label]) => (
              <label key={role}>
                <span>{label}</span>
                <select
                  aria-label={`${label}映射`}
                  value={mapping[role] || ''}
                  onChange={(event) => setMapping({ ...mapping, [role]: event.target.value || null })}
                >
                  <option value="">不映射</option>
                  {headers.map((header) => (
                    <option value={header} key={header}>
                      {header}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <button className="primary" disabled={busy || !headers.length} onClick={confirmMapping}>
            <Check size={14} />
            确认映射并生成快照
          </button>
          {sample?.duplicate_asins != null && (
            <p className="pa-page-note">
              重复 ASIN：{fmt(sample.duplicate_asins)}；缺失值只在指标中标注，不补齐。
            </p>
          )}
        </section>
        <section className="home-card pa-preview">
          <div className="home-card-head">
            <div>
              <small>READ ONLY PREVIEW</small>
              <h3>只读预览</h3>
            </div>
            <span>
              {rows.length} / {fmt(sample?.total ?? sample?.dataset?.count)} 行
            </span>
          </div>
          <p className="pa-warning">此处只读显示导入样本；原始数据不会在档案页编辑或删除。</p>
          <div className="pa-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>行</th>
                  {headers.slice(0, 10).map((header) => (
                    <th key={header}>{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.row}</td>
                    {headers.slice(0, 10).map((header) => (
                      <td key={header} title={String(row.raw?.[header] ?? '')}>
                        {String(row.raw?.[header] ?? '—')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pa-page-note">
            显示当前筛选结果前 50 行。下游任务从商品打标页勾选并推送；默认使用详情链接中的子 ASIN。
          </p>
        </section>
      </div>
      {notice && <div className="pa-toast">{notice}</div>}
    </main>
  );
}
