import { parseAsins, parseNodeIds } from '../keywordState';
import { Trash2, Plus } from 'lucide-react';
import React from 'react';
function GroupFields({ group, index, meta, onChange, onRemove, canRemove }) {
  const parsed = parseAsins(group.asinsText);
  const nodes = parseNodeIds(group.nodeIdsText);
  const mode = group.mode === 'node' ? 'node' : 'asin';
  return (
    <fieldset className="keyword-group">
      <legend hidden={!canRemove}>站点组 {index + 1}</legend>
      <div className="keyword-source">
        <label className="settings-field">
          <span className="field-label">站点</span>
          <select
            aria-label={'站点组 ' + (index + 1) + ' 站点'}
            value={group.marketplace}
            onChange={(event) => onChange({ marketplace: event.target.value })}
          >
            <option value="">请选择站点</option>
            {(meta ? meta.marketplaces : []).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="keyword-input-mode">
          <legend>取数方式</legend>
          <label>
            <input
              type="radio"
              name={'input-mode-' + group.key}
              checked={mode === 'asin'}
              onChange={() => onChange({ mode: 'asin' })}
            />
            指定 ASIN
          </label>
          <label>
            <input
              type="radio"
              name={'input-mode-' + group.key}
              checked={mode === 'node'}
              onChange={() => onChange({ mode: 'node' })}
            />
            Node 榜单
          </label>
        </fieldset>
      </div>
      {mode === 'asin' ? (
        <label className="settings-field">
          <span className="field-label">ASIN</span>
          <textarea
            aria-label={'站点组 ' + (index + 1) + ' ASIN'}
            value={group.asinsText}
            placeholder="每行一个，或用逗号、分号、顿号分隔"
            onChange={(event) => onChange({ asinsText: event.target.value })}
          />
          <small className="field-help">
            已识别 {parsed.valid.length} 个（去重后）；单站点组最多 20 个。
            {parsed.invalid.length > 0 ? ' 未识别：' + parsed.invalid.join('、') : ''}
          </small>
        </label>
      ) : (
        <div className="keyword-group-grid keyword-node-fields">
          <label className="settings-field">
            <span className="field-label">Node ID</span>
            <input
              aria-label={'站点组 ' + (index + 1) + ' Node ID'}
              value={group.nodeIdsText}
              placeholder="输入一个类目节点 ID"
              onChange={(event) => onChange({ nodeIdsText: event.target.value })}
            />
            <small className="field-help">
              每个站点组填写一个 Node；需要多个 Node 时新增站点组。已识别 {nodes.length} 个。
            </small>
          </label>
          <label className="settings-field">
            <span className="field-label">榜单取数条数</span>
            <select
              aria-label={'站点组 ' + (index + 1) + ' 榜单取数条数'}
              value={group.nodeTopN}
              onChange={(event) => onChange({ nodeTopN: Number(event.target.value) })}
            >
              {(meta ? meta.node_top_n_options : []).map((value) => (
                <option key={value} value={value}>
                  Top {value}
                </option>
              ))}
            </select>
            <small className="field-help">只对这个 Node 取对应数量。</small>
          </label>
        </div>
      )}
      {mode === 'node' && nodes.length > 1 && (
        <p className="keyword-input-warning" role="alert">
          一个站点组只能有一个 Node ID，请拆分为多个站点组。
        </p>
      )}
      {canRemove && (
        <div className="button-row">
          <button type="button" onClick={onRemove}>
            <Trash2 size={13} />
            移除这个站点组
          </button>
        </div>
      )}
    </fieldset>
  );
}
export function KeywordForm({
  form,
  meta,
  editGroup,
  edit,
  displayName,
  setDisplayName,
  modelRef,
  selectModel,
  modelOptions,
  onOpenSettings,
  busy,
  workspaceId,
  invalidNodeGroups,
  countBudget,
  credential,
  onSettings,
}) {
  return (
    <section className="keyword-card">
      {form.groups.map((group, index) => (
        <GroupFields
          key={group.key}
          group={group}
          index={index}
          meta={meta}
          canRemove={form.groups.length > 1}
          onChange={(patch) => editGroup(group.key, patch)}
          onRemove={() =>
            edit((current) => ({ groups: current.groups.filter((item) => item.key !== group.key) }))
          }
        />
      ))}
      <div className="button-row">
        <button
          onClick={() =>
            edit((current) => ({
              groups: [
                ...current.groups,
                {
                  key: 'g' + Date.now(),
                  marketplace: (meta && meta.marketplaces && meta.marketplaces[0]) || '',
                  mode: 'asin',
                  asinsText: '',
                  nodeIdsText: '',
                  nodeTopN: (meta && meta.node_top_n_options && meta.node_top_n_options[0]) || 50,
                },
              ],
            }))
          }
        >
          <Plus size={14} />
          再加一个站点组
        </button>
      </div>
      <details className="keyword-advanced">
        <summary>高级选项 · 任务名称、月份、矩阵与模型</summary>
        <label className="settings-field">
          <span className="field-label">任务名称</span>
          <input
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            placeholder="例如：核心词调研"
          />
        </label>
        <div className="keyword-group-grid">
          <label className="settings-field">
            <span className="field-label">数据月份</span>
            <input
              aria-label="数据月份"
              placeholder="202607（留空为执行当月）"
              value={form.dataMonth}
              onChange={(event) => edit(() => ({ dataMonth: event.target.value }))}
            />
            <small className="field-help">格式 yyyyMM，例如 202607。</small>
          </label>
          <label className="settings-field">
            <span className="field-label">矩阵月份</span>
            <input
              aria-label="矩阵月份"
              placeholder="留空跟随数据月份"
              value={form.matrixMonth}
              disabled={!form.matrixEnabled}
              onChange={(event) => edit(() => ({ matrixMonth: event.target.value }))}
            />
            <small className="field-help">仅矩阵启用时提交，格式同为 yyyyMM。</small>
          </label>
        </div>
        <label className="checkline">
          <input
            type="checkbox"
            checked={form.matrixEnabled}
            onChange={(event) => edit(() => ({ matrixEnabled: event.target.checked }))}
          />
          生成 ASIN × 关键词矩阵
        </label>
        <div className="keyword-group-grid">
          <label className="settings-field">
            <span className="field-label">任务文本模型</span>
            <select value={modelRef} onChange={(event) => selectModel(event.target.value)}>
              {modelOptions.map((item) => (
                <option key={item.ref} value={item.ref}>
                  {item.ref}
                </option>
              ))}
            </select>
          </label>
        </div>
        <small className="field-help">
          任务自动使用该服务在总设置中设为当前的 Key，并冻结模型和凭据编号。选择模型后须重新核算。
          <button className="text-link" onClick={() => onOpenSettings('models')}>
            设置模型
          </button>
        </small>
      </details>
      <div className="button-row">
        <button
          className="primary"
          disabled={!!busy || !workspaceId || invalidNodeGroups.length > 0}
          onClick={countBudget}
        >
          {busy === 'plan' ? '正在核算…' : '核算调用量'}
        </button>
        <span className="field-help">仅估算，不取数</span>
        {!credential?.configured && (
          <button className="text-link" onClick={onSettings}>
            配置 SellerSprite
          </button>
        )}
        {invalidNodeGroups.length > 0 && (
          <small className="keyword-input-warning">
            Node 榜单模式下每个站点组必须填写且只填写一个 Node ID。
          </small>
        )}
      </div>
    </section>
  );
}
