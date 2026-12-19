import { MODE_LABEL } from '../reviews/presentation';
import { BookOpenCheck, LoaderCircle, Play } from 'lucide-react';
import React from 'react';
const SITES = [
  ['US', '美国'],
  ['GB', '英国'],
  ['DE', '德国'],
  ['FR', '法国'],
  ['IT', '意大利'],
  ['ES', '西班牙'],
  ['CA', '加拿大'],
  ['JP', '日本'],
  ['IN', '印度'],
  ['MX', '墨西哥'],
  ['BR', '巴西'],
  ['AU', '澳大利亚'],
  ['AE', '阿联酋'],
  ['SA', '沙特'],
];
export function ReviewForm({
  workflowCopy,
  mode,
  setMode,
  site,
  setSite,
  rankLimit,
  setRankLimit,
  nodeId,
  setNodeId,
  effectiveSource,
  asinText,
  setAsinText,
  parsedAsins,
  invalidAsins,
  collectionSource,
  setCollectionSource,
  translateEnabled,
  model,
  chooseModel,
  modelOptions,
  loading,
  wootRankedUnsupported,
  brightdataModeUnsupported,
  credentialId,
  onOpenSettings,
  sorftimeNeeded,
  sorftimeReady,
  brightdataNeeded,
  brightdataReady,
  canSubmit,
  start,
  busy,
  workflowMode,
}) {
  return (
    <section className="ar-card ar-form-card">
      <div className="ar-card-title">
        <div>
          <h2>创建评论任务</h2>
        </div>
        <small>{workflowCopy.task}</small>
      </div>
      <fieldset className="ar-mode">
        <legend>输入方式</legend>
        {Object.entries(MODE_LABEL).map(([value, label]) => (
          <label className={mode === value ? 'selected' : ''} key={value}>
            <input
              type="radio"
              name="ar-mode"
              value={value}
              checked={mode === value}
              onChange={() => setMode(value)}
            />
            <span>
              <b>{label}</b>
              <small>
                {value === 'ranked'
                  ? '按类目销量榜单选取商品'
                  : value === 'asins'
                    ? '仅处理指定商品'
                    : '先取类目榜单，再限定指定商品'}
              </small>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="ar-form-grid">
        <label>
          Amazon 站点
          <select value={site} onChange={(e) => setSite(e.target.value)}>
            {SITES.map(([code, name]) => (
              <option key={code} value={code}>
                {name} ({code})
              </option>
            ))}
          </select>
        </label>
        {mode === 'ranked' && (
          <label>
            榜单规模
            <select value={rankLimit} onChange={(e) => setRankLimit(Number(e.target.value))}>
              <option value={50}>Top 50</option>
              <option value={100}>Top 100</option>
            </select>
          </label>
        )}
      </div>
      {mode !== 'asins' && (
        <label className="ar-input-label">
          类目 Node ID
          <input
            value={nodeId}
            onChange={(e) => setNodeId(e.target.value)}
            placeholder="输入 Sorftime 类目节点 ID"
            spellCheck="false"
          />
        </label>
      )}
      {mode !== 'ranked' && (
        <label className="ar-input-label">
          {effectiveSource === 'woot' || effectiveSource === 'auto' ? 'ASIN 或 Woot 评论链接' : 'ASIN 列表'}
          <textarea
            value={asinText}
            onChange={(e) => setAsinText(e.target.value)}
            placeholder={
              effectiveSource === 'woot' || effectiveSource === 'auto'
                ? '每行一个 ASIN 或 Woot 评论链接\nB0XXXXXXXX'
                : '每行一个，也支持逗号分隔\nB0XXXXXXXX'
            }
            spellCheck="false"
          />
          <small>
            已识别 {parsedAsins.length} 个唯一 ASIN
            {invalidAsins.length ? ` · ${invalidAsins.length} 个输入无法识别` : ''}
          </small>
          {invalidAsins.length > 0 && (
            <span className="ar-inline-error">
              请修正：{invalidAsins.slice(0, 4).join('、')}
              {invalidAsins.length > 4 ? '…' : ''}
            </span>
          )}
        </label>
      )}
      <details className="ar-advanced">
        <summary>采集来源与模型</summary>
        {site === 'US' && (
          <label className="ar-input-label ar-source-select">
            评论采集方式
            <select value={collectionSource} onChange={(e) => setCollectionSource(e.target.value)}>
              <option value="auto">自动：Woot 优先，必要时 Sorftime 兜底</option>
              <option value="sorftime">仅 Sorftime MCP（每个 ASIN 最多 100 条，最近一年）</option>
              <option value="woot">仅 Woot 爬虫（需精确商品匹配，不自动切换）</option>
              <option value="brightdata">Bright Data（需总设置 Key；每个 ASIN 最多 20 条）</option>
            </select>
            <small>
              自动模式需配置 Sorftime。Bright Data 是独立付费来源，不会自动回退调用；需直接 ASIN
              模式并在总设置配置 Key。
            </small>
          </label>
        )}
        {translateEnabled && (
          <div className="ar-model-settings">
            <div className="ar-model-grid">
              <label>
                翻译模型
                <select
                  value={model}
                  onChange={(e) => chooseModel(e.target.value)}
                  disabled={!modelOptions.length}
                >
                  <option value="">选择模型</option>
                  {modelOptions.map((item) => (
                    <option key={item.ref} value={item.ref}>
                      {item.ref}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!loading && !modelOptions.length && (
              <p className="ar-help">没有可用模型配置。请先在“总设置”配置模型和授权 Key，再返回此处。</p>
            )}
          </div>
        )}
      </details>

      {effectiveSource === 'brightdata' && (
        <p className="ar-help ar-cost-warning">Bright Data 按成功返回的评论计费，创建前需要确认费用。</p>
      )}
      <details className="ar-callout">
        <summary>采集与翻译说明</summary>
        <div>
          <BookOpenCheck size={16} />
          <span>
            {wootRankedUnsupported
              ? 'Woot 需要 ASIN 对应的商品链接；榜单模式没有粘贴商品链接的位置，请切换到 Sorftime MCP。'
              : brightdataModeUnsupported
                ? 'Bright Data 目前仅支持美国站“指定 ASIN”模式；请切换输入方式，或选择 Sorftime。'
                : effectiveSource === 'brightdata'
                  ? 'Bright Data 会按美国站商品链接采集，每个 ASIN 最多 20 条；选中后创建任务前还会再次确认。结果仍可能受商品无评论、服务商可见范围和账户状态影响。'
                  : effectiveSource === 'auto'
                    ? mode === 'asins'
                      ? '自动模式先在 Woot 公开目录核对精确 ASIN；目录无匹配、搜索达到 200 个候选页上限或读取不完整时改用 Sorftime。Woot 每个 ASIN 可能产生 20 次以上请求；Sorftime 每次最多返回最近一年内 100 条，使用两次 Both 调用且不分页。'
                      : '当前榜单/类目输入由 Sorftime 处理；每个 ASIN 最多返回最近一年内 100 条，两次 Both 调用不构成分页。'
                    : effectiveSource === 'woot'
                      ? '仅 Woot：按 5 个星级 × 4 种排序组合抓取并去重；每个 ASIN 可能产生 20 次以上请求。没有精确商品匹配或接口异常时不会自动改用其他来源。'
                      : 'Sorftime 每次最多返回最近一年内的 100 条评论；每个 ASIN 使用 Both 参数调用两次并按评论日期、标题和正文去重，这两次调用不构成分页。'}
            {translateEnabled ? '模块会逐条翻译有内容的评论标题和正文。' : '本次跳过翻译，仅保留评论原文。'}
          </span>
        </div>
      </details>
      {(wootRankedUnsupported || brightdataModeUnsupported) && (
        <p className="ar-help">该来源不支持当前输入方式，请在采集来源中切换到 Sorftime。</p>
      )}
      {!loading && (
        <div className="ar-required">
          {translateEnabled && (!model || !credentialId) && (
            <button onClick={() => onOpenSettings?.('models')}>配置翻译模型</button>
          )}
          {sorftimeNeeded && !sorftimeReady && (
            <button onClick={() => onOpenSettings?.('sorftime')}>配置 Sorftime</button>
          )}
          {brightdataNeeded && !brightdataReady && (
            <button onClick={() => onOpenSettings?.('brightdata')}>配置 Bright Data</button>
          )}
        </div>
      )}
      <div className="ar-actions">
        <button className="ar-primary" disabled={!canSubmit} onClick={start}>
          {busy ? <LoaderCircle className="ar-spin" size={15} /> : <Play size={15} />}
          {workflowMode === 'combined' ? '采集并分析评论' : '开始采集评论'}
        </button>
      </div>
    </section>
  );
}
