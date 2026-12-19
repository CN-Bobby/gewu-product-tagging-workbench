import { SITES } from '../images/presentation';
import { CheckCircle2, CircleAlert, RefreshCw, Play } from 'lucide-react';
import React from 'react';
export function ImageInput({
  input,
  setInput,
  invalidatePreview,
  marketplace,
  setMarketplace,
  profile,
  setProfile,
  error,
  notice,
  runPreview,
  busy,
  previewBusy,
  start,
  workspaceId,
  validPreview,
  runtime,
}) {
  return (
    <div className="amazon-scraper-layout">
      <section className="amazon-scraper-card amazon-input-card">
        <div className="card-title">
          <div>
            <h2>准备商品</h2>
          </div>
          <small>支持多行、空格或逗号分隔；每组最多100件</small>
        </div>
        <label className="amazon-label" htmlFor="amazon-input">
          商品 ASIN / Amazon 链接
        </label>
        <textarea
          id="amazon-input"
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            invalidatePreview();
          }}
          placeholder={'B0XXXXXXXX\nhttps://www.amazon.com/dp/B0XXXXXXXX'}
          spellCheck="false"
        />
        <div className="amazon-form-row">
          <label>
            裸 ASIN 默认站点
            <select
              value={marketplace}
              onChange={(e) => {
                setMarketplace(e.target.value);
                invalidatePreview();
              }}
            >
              {SITES.map(([code, name]) => (
                <option value={code} key={code}>
                  {name} ({code})
                </option>
              ))}
            </select>
          </label>
          <label>
            访问档位
            <select
              value={profile}
              onChange={(e) => {
                setProfile(e.target.value);
                invalidatePreview();
              }}
            >
              <option value="stable">稳定 · 1 页面</option>
              <option value="balanced">平衡 · 2 页面</option>
              <option value="fast">快速 · 最多 4 页面</option>
            </select>
          </label>
        </div>
        <div className="amazon-policy">
          <CheckCircle2 size={15} />
          <span>有节奏地访问；遇到 CAPTCHA、429 或 503 自动降速冷却，连续受限会暂停并保留进度。</span>
        </div>
        {error && (
          <div className="amazon-message error">
            <CircleAlert size={15} />
            {error}
          </div>
        )}
        {notice && <div className="amazon-message notice">{notice}</div>}
        <div className="amazon-actions">
          <button onClick={runPreview} disabled={busy || previewBusy || !input.trim()}>
            <RefreshCw size={15} />
            预览输入
          </button>
          <button
            className="primary"
            onClick={start}
            disabled={
              !workspaceId ||
              busy ||
              previewBusy ||
              !validPreview?.result?.items?.length ||
              !runtime?.available
            }
          >
            开始采集
            <Play size={14} />
          </button>
        </div>

        {validPreview && (
          <div className="amazon-preview">
            <b>预览：{validPreview.result.items.length} 个商品</b>
            <span>最多每件 {validPreview.result.max_images_per_product} 张 Listing 图片</span>
            {validPreview.result.duplicates_removed > 0 && (
              <small>已去重 {validPreview.result.duplicates_removed} 条</small>
            )}
            {validPreview.result.invalid?.length > 0 && (
              <small className="invalid-input">无法识别：{validPreview.result.invalid.join('、')}</small>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
