import { pretty } from '../tagging/worksheetValues';
import { Check } from 'lucide-react';
import { api } from '../api';
import React from 'react';
export function ProposalInbox({
  setBound,
  setScope,
  currentProposal,
  data,
  scope,
  visualAllowed,
  proposalUsesVisual,
  confirming,
  handle,
  confirm,
  did,
  otherPending,
}) {
  const proposalCard = (p, compact = false) =>
    compact ? (
      <button
        className="proposal-compact"
        key={p.id}
        onClick={() => {
          setBound(p.id);
          setScope('all');
        }}
      >
        <span>{p.title}</span>
        <small>{p.changes.length} 项变更 · 打开核对</small>
      </button>
    ) : (
      <section
        key={p.id}
        className={'proposal ' + (currentProposal?.id === p.id ? 'bound' : '')}
        onClick={() => setBound(p.id)}
      >
        <div className="eyebrow">当前待确认提案 · 修订 {p.group_revision || 1}</div>
        <h3>{p.title}</h3>
        {p.changes.map((ch, i) => (
          <div className="proposal-change" key={i}>
            {ch.kind === 'execute' ? (
              <>
                <b>
                  {ch.column_ids
                    .map(
                      (id) =>
                        data.columns.find((c) => c.id === id)?.definition.name ||
                        p.changes.find((c) => c.planned_id === id)?.definition.name ||
                        id
                    )
                    .join('、')}
                </b>
                <p>
                  {ch.product_ids.length} 件商品 · {ch.overwrite ? '覆盖已有结果' : '保留已有结果'} ·{' '}
                  {ch.refresh_images ? '重新分析图片' : '复用已有图片证据'}
                </p>
                {ch.repair_summary?.map((x) => (
                  <p className="impact-note" key={x.column_id}>
                    {x.name}：失败 {x.failed} · 实际重跑 {x.rerun} · 保留成功 {x.preserved_success} · 保护{' '}
                    {x.protected} · 预计请求 ≤ {x.estimated_requests}
                    {x.reason ? ' · ' + x.reason : ''}
                  </p>
                ))}
              </>
            ) : ch.kind === 'expand' ? (
              <>
                <b>{data.columns.find((c) => c.id === ch.column_id)?.definition.name} · 整类属性列</b>
                <p>{ch.attributes.join('、')}</p>
                <small>全部商品统一表头 · 不重新看图 · 仅迁移明确证据，其余留空；保留人工修正</small>
              </>
            ) : ch.kind === 'correct' ? (
              <>
                <b>修正 {data.columns.find((c) => c.id === ch.column_id)?.definition.name}</b>
                <p>
                  {ch.product_ids.length} 件 → {pretty(ch.value)}
                </p>
              </>
            ) : (
              <>
                <b>
                  {{
                    add: '新增',
                    revise: '修订',
                    collapse: '恢复单列',
                    archive_column: '归档列',
                    restore_column: '恢复列',
                  }[ch.kind] || ch.kind}{' '}
                  · {ch.definition.name}
                </b>
                <p>{ch.definition.definition}</p>
                <small>
                  {ch.definition.method === 'attribute'
                    ? '程序属性映射'
                    : ch.definition.method === 'mapping'
                      ? '程序映射'
                      : ch.definition.method === 'bins'
                        ? '数值区间'
                        : ch.definition.source === 'text'
                          ? '只读文字，不分析图片'
                          : '使用图片证据'}
                </small>
                {ch.kind === 'revise' && ch.impact && (
                  <p className="impact-note">
                    {ch.impact_mode === 'preserve_compatible'
                      ? `兼容修订：保留 ${ch.impact.preserved} 个已有结果`
                      : `语义修订：${ch.impact.invalidated} 个单元格将待更新`}
                  </p>
                )}
                {ch.definition.mapping && <pre>{pretty(ch.definition.mapping)}</pre>}
              </>
            )}
          </div>
        ))}
        {p.changes.some((ch) => ch.kind === 'execute') && (
          <select
            aria-label="确认商品范围"
            value={scope}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="all">提案全部商品</option>
            <option value="filtered">当前筛选结果</option>
            <option value="selected">当前勾选商品</option>
          </select>
        )}
        {!visualAllowed && proposalUsesVisual(p) && (
          <p className="capability-note">该提案需要自动视觉能力，当前配置不能确认；请先检查模型能力设置。</p>
        )}
        <div className="button-row">
          <button
            className="primary"
            disabled={confirming === p.id || (!visualAllowed && proposalUsesVisual(p))}
            onClick={(e) => {
              e.stopPropagation();
              handle(() => confirm(p));
            }}
          >
            <Check size={14} />
            {confirming === p.id
              ? '正在确认'
              : '确认' + (p.changes.some((c) => c.kind === 'execute') ? '并执行' : '变更')}
          </button>
          {p.changes.some((c) => c.kind === 'execute') && (
            <button
              disabled={confirming === p.id || (!visualAllowed && proposalUsesVisual(p))}
              onClick={(e) => {
                e.stopPropagation();
                handle(() => confirm(p, true));
              }}
            >
              抽样执行
            </button>
          )}
          <button
            className="subtle"
            disabled={confirming === p.id}
            onClick={(e) => {
              e.stopPropagation();
              handle(() => api(`/api/drafts/${did}/proposals/${p.id}/reject`, {}));
            }}
          >
            撤回
          </button>
        </div>
      </section>
    );

  return (
    <section className="proposal-inbox" aria-label="待确认打标提案">
      <div className="proposal-inbox-heading">
        <strong>待确认打标提案</strong>
        <span>请核对后决定是否执行</span>
      </div>
      <div className="proposal-inbox-body">
        {proposalCard(currentProposal)}
        {otherPending.length > 0 && (
          <details className="other-proposals">
            <summary>其他待确认 {otherPending.length}</summary>
            <div>{otherPending.map((p) => proposalCard(p, true))}</div>
          </details>
        )}
      </div>
    </section>
  );
}
