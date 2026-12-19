import { api } from '../api';
import { LABEL } from '../tagging/worksheetValues';
import React from 'react';
export function VersionHistory({ setShowHistory, repairJobIds, handle, did, setToolsPanel, data }) {
  return (
    <div className="detail-drawer">
      <div className="panel-heading">
        <strong>全部任务与局部修复</strong>
        <button onClick={() => setShowHistory(false)}>关闭</button>
      </div>
      <div className="drawer-body">
        {repairJobIds.length > 0 && (
          <button
            className="primary repair-all"
            onClick={() =>
              handle(async () => {
                const scope = await api(`/api/drafts/${did}/repair-scopes`, {
                  job_ids: repairJobIds,
                });
                setToolsPanel({ repairScope: scope.id });
              })
            }
          >
            汇总修复 {repairJobIds.length} 个任务的失败项
          </button>
        )}
        {[...data.jobs].reverse().map((j) => (
          <section key={j.id}>
            <b>
              {j.spec.kind === 'text_facts'
                ? '文字底稿'
                : j.spec.columns.map((c) => c.definition.name).join('、')}
            </b>
            <p>
              {LABEL[j.status]} · {j.archived ? '已归档' : '保留在任务区'}
            </p>
            <button onClick={() => setToolsPanel({ job: j.id })}>查看失败项 / 局部修复</button>
            {!['queued', 'running', 'pausing', 'cancelling'].includes(j.status) && (
              <button
                onClick={() =>
                  handle(() =>
                    api(`/api/drafts/${did}/jobs/${j.id}/disposition`, {
                      action: j.archived ? 'restore' : 'archive',
                    })
                  )
                }
              >
                {j.archived ? '恢复任务记录' : '归档任务记录'}
              </button>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
