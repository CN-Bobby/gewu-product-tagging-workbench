import { ImageOff, X, BarChart3 } from 'lucide-react';
import React, { useEffect, useState } from 'react';
export const ROLES = [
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
export const fmt = (value, digits = 0) =>
  value == null || value === ''
    ? '—'
    : Number(value).toLocaleString('zh-CN', { maximumFractionDigits: digits });
export const pct = (value) => (value == null ? '—' : `${(Number(value) * 100).toFixed(1)}%`);
export const rate = (dist, item) =>
  dist?.total_units && item.units != null && Number(item.units) > 0
    ? Math.max(2, Math.min(100, (item.units / dist.total_units) * 100))
    : 0;
export const localAssetUrl = (value) =>
  typeof value === 'string' && value.startsWith('/api/') && !value.startsWith('//') && !/[\\\s]/.test(value)
    ? value
    : null;
export function Stat({ label, value, note }) {
  return (
    <div className="pa-stat">
      <span>{label}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  );
}
export function Dist({ title, data, dimension = '区间' }) {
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
export function Concentration({ title, data }) {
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
export function KeywordSignals({ insights }) {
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
export function ProductThumb({ src, label, detail, onOpen }) {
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
export function ImageLightbox({ image, onClose }) {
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
export function PriceDistribution({ data }) {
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
export function PriceChart({ points, currency }) {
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
export function TagSlicers({ archive, onChange }) {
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
