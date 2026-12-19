import { Play } from 'lucide-react';
import React from 'react';
export function BudgetConfirmation({ displayName, plan, workspaceId, busy, invalidNodeGroups, start }) {
  return (
    <section className="keyword-card keyword-confirm-card">
      <h3>预算与执行</h3>
      <p>
        任务：<b>{displayName.trim() || '关键词调研（自动命名）'}</b> · 预计 {plan.budget?.planned_total ?? 0}{' '}
        次 SellerSprite 调用。
      </p>
      <p className="field-help">选择下方动作后立即创建。开始执行会提交队列；仅保存会保持“已创建”状态。</p>
      <div className="button-row">
        <button
          className="primary"
          disabled={!workspaceId || busy || invalidNodeGroups.length > 0}
          onClick={() => start('enqueue')}
        >
          <Play size={14} />
          确认并开始调研
        </button>
        <button
          disabled={!workspaceId || busy || invalidNodeGroups.length > 0}
          onClick={() => start('create')}
        >
          仅保存任务
        </button>
      </div>
    </section>
  );
}
