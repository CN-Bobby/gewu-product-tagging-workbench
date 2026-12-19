import { amazonJobInWorkspace } from '../amazonScraperState.js';
import { STATUS } from '../images/presentation';
import React from 'react';
export function ImageHistory({ loadJobs, setError, error, jobs, workspaceId, selectJob }) {
  return (
    <section className="amazon-scraper-card amazon-history-card">
      <div className="card-title">
        <h2>采集任务记录</h2>
        <button onClick={() => void loadJobs().catch((e) => setError(e.message))}>刷新</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {jobs.filter((j) => amazonJobInWorkspace(j, workspaceId)).length ? (
        <div className="amazon-history-list">
          {jobs
            .filter((j) => amazonJobInWorkspace(j, workspaceId))
            .map((job) => (
              <button key={job.id} onClick={() => selectJob(job.id)}>
                <b>
                  {STATUS[job.status] || job.status} · {job.completed}/{job.total} 件
                </b>
                <small>
                  {new Date(job.created_at * 1000).toLocaleString()}
                  {!job.workspace_id ? ' · 未关联项目' : ''}
                </small>
              </button>
            ))}
        </div>
      ) : (
        <p>暂无采集任务。</p>
      )}
    </section>
  );
}
