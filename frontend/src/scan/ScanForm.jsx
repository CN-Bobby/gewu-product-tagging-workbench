import { Map, CircleAlert, Activity, Play } from 'lucide-react';
import React from 'react';
const policyFields = [
  ['min_avg_sales', '近6月均销门槛', 1, 1],
  ['max_level', '最大层级', 1, 1],
  ['sales_decline_tolerance', '销量下降容忍', 0, 0.01],
  ['price_decline_tolerance', '价格下降容忍', 0, 0.01],
  ['min_r_squared', '最低 R²', 0, 0.01],
  ['batch_size', '批量', 1, 1],
  ['max_attempts', '最大尝试次数', 1, 1],
  ['max_data_lag_months', '最大数据滞后月', 0, 1],
];
export function ScanForm({
  settings,
  settingsLoading,
  onOpenSettings,
  settingsError,
  startRun,
  site,
  setSite,
  nodeId,
  setNodeId,
  category,
  setCategory,
  operator,
  setOperator,
  policy,
  setPolicy,
  maxNodes,
  setMaxNodes,
  presetId,
  setPresetId,
  setPresetName,
  presets,
  loadPreset,
  presetName,
  savePreset,
  presetBusy,
  deletePreset,
  presetError,
  startError,
  starting,
  workspaceId,
}) {
  return (
    <section className="xj-grid">
      <div className="xj-column">
        <div className="xj-connection">
          <span className={settings.key_configured ? 'configured-pill' : 'missing-pill'}>
            {settingsLoading ? '读取中' : settings.key_configured ? 'Sorftime 已配置' : 'Sorftime 未配置'}
          </span>
          <button type="button" onClick={() => onOpenSettings?.('sorftime')}>
            连接设置
          </button>
          {settingsError && <span role="alert">{settingsError}</span>}
        </div>
        <section className="home-card xj-card">
          <div className="home-card-head">
            <div>
              <h3>
                <Map size={16} />
                启动类目扫描
              </h3>
            </div>
          </div>
          <form className="xj-scan-form" onSubmit={startRun}>
            <div className="xj-form-row">
              <label className="settings-field">
                <span className="field-label">站点</span>
                <select aria-label="站点" value={site} onChange={(event) => setSite(event.target.value)}>
                  <option value="US">美国 · US</option>
                  <option value="CA">加拿大 · CA</option>
                  <option value="UK">英国 · UK</option>
                  <option value="DE">德国 · DE</option>
                  <option value="FR">法国 · FR</option>
                  <option value="IT">意大利 · IT</option>
                  <option value="ES">西班牙 · ES</option>
                  <option value="JP">日本 · JP</option>
                </select>
              </label>
              <label className="settings-field">
                <span className="field-label">类目 Node ID</span>
                <input
                  aria-label="类目 Node ID"
                  inputMode="numeric"
                  value={nodeId}
                  onChange={(event) => setNodeId(event.target.value)}
                  placeholder="例如 3760901"
                  required
                />
              </label>
            </div>
            <div className="xj-form-row">
              <label className="settings-field">
                <span className="field-label">类目名称</span>
                <input
                  aria-label="类目名称"
                  value={category}
                  onChange={(event) => setCategory(event.target.value)}
                  placeholder="例如 Patio, Lawn & Garden"
                  required
                />
              </label>
              <label className="settings-field">
                <span className="field-label">操作人</span>
                <input
                  aria-label="操作人"
                  value={operator}
                  onChange={(event) => setOperator(event.target.value)}
                  placeholder="可选"
                />
              </label>
            </div>
            <details className="xj-advanced">
              <summary>八项筛选策略与扫描上限</summary>
              <div className="xj-form-row xj-policy-grid">
                {policyFields.map(([key, label, min, step]) => (
                  <label className="settings-field" key={key}>
                    <span className="field-label">{label}</span>
                    <input
                      aria-label={label}
                      type="number"
                      min={min}
                      max={
                        ['sales_decline_tolerance', 'price_decline_tolerance', 'min_r_squared'].includes(key)
                          ? 1
                          : undefined
                      }
                      step={step}
                      value={policy[key]}
                      onChange={(event) =>
                        setPolicy((current) => ({
                          ...current,
                          [key]: event.target.value === '' ? '' : Number(event.target.value),
                        }))
                      }
                      required
                    />
                  </label>
                ))}
              </div>
              <label className="settings-field">
                <span className="field-label">最大节点数</span>
                <input
                  aria-label="最大节点数"
                  type="number"
                  min="1"
                  step="1"
                  value={maxNodes}
                  onChange={(event) => setMaxNodes(event.target.value)}
                  placeholder="不设上限"
                />
                <small className="field-help">达到上限后任务会标为未完整；可查看提醒并新建任务续跑。</small>
              </label>
            </details>
            <details className="xj-advanced">
              <summary>策略预设</summary>
              <div
                className="xj-preset-tools"
                style={{ display: 'flex', alignItems: 'end', flexWrap: 'wrap', gap: 8 }}
              >
                <label className="settings-field">
                  <span className="field-label">已保存的策略</span>
                  <select
                    aria-label="具名策略预设"
                    value={presetId}
                    onChange={(event) => {
                      const id = event.target.value;
                      setPresetId(id);
                      setPresetName(
                        String(presets.find((item) => String(item.preset_id ?? item.id) === id)?.name || '')
                      );
                    }}
                  >
                    <option value="">选择预设…</option>
                    {presets.map((item) => (
                      <option key={item.preset_id || item.id} value={item.preset_id || item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" onClick={loadPreset} disabled={!presetId}>
                  应用预设
                </button>
              </div>
              <div
                className="xj-preset-tools"
                style={{ display: 'flex', alignItems: 'end', flexWrap: 'wrap', gap: 8 }}
              >
                <label className="settings-field">
                  <span className="field-label">预设名称</span>
                  <input
                    aria-label="预设名称"
                    value={presetName}
                    onChange={(event) => setPresetName(event.target.value)}
                    placeholder="例如：美国站标准扫描"
                  />
                </label>
                <button type="button" onClick={() => void savePreset()} disabled={presetBusy}>
                  {presetBusy ? '保存中…' : presetId ? '更新预设' : '保存预设'}
                </button>
                <button type="button" onClick={() => void deletePreset()} disabled={presetBusy || !presetId}>
                  删除预设
                </button>
              </div>
              {presetError && (
                <p className="xj-error" role="alert">
                  <CircleAlert size={15} />
                  {presetError}
                </p>
              )}
            </details>
            {startError && (
              <p className="xj-error" role="alert">
                <CircleAlert size={15} />
                {startError}
              </p>
            )}
            <div className="xj-form-actions">
              <button
                className="primary"
                type="submit"
                disabled={starting || settingsLoading || !settings.key_configured || !workspaceId}
              >
                {starting ? (
                  <>
                    <Activity size={15} />
                    正在启动…
                  </>
                ) : (
                  <>
                    <Play size={15} />
                    开始扫描
                  </>
                )}
              </button>
              {!workspaceId && <span className="xj-muted">请先选择项目</span>}
              {!settingsLoading && !settings.key_configured && (
                <span className="xj-muted">先配置 Sorftime</span>
              )}
            </div>
          </form>
        </section>
      </div>
    </section>
  );
}
