import {
  fmt,
  pct,
  Stat,
  Dist,
  Concentration,
  KeywordSignals,
  ProductThumb,
  ImageLightbox,
  PriceDistribution,
  TagSlicers,
} from './ArchiveMetrics.jsx';
export function ArchiveResults(props) {
  const {
    act,
    api,
    archiveId,
    onNavigate,
    archive,
    setArchive,
    lightbox,
    setLightbox,
    error,
    notice,
    setNotice,
  } = props;
  const metrics = archive.metrics,
    competition = metrics?.competition || {};
  return (
    <>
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
    </>
  );
}
import React from 'react';
