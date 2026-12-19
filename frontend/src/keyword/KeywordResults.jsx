import { LABEL } from '../keyword/presentation';
import { isTerminalStatus, isActiveStatus, summarizeActivity } from '../keywordState';
import { Download } from 'lucide-react';
import React from 'react';
const bytesText = (value) => {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const size = Number(value);
  return size < 1024 ? size + ' B' : (size / 1024).toFixed(1) + ' KB';
};
export function KeywordResults({
  state,
  recent,
  queue,
  showProgress,
  download,
  readSnapshot,
  cancel,
  enqueue,
  openDirectory,
  projects,
  linkProject,
}) {
  return (
    <section className="keyword-process-pane keyword-card">
      {state.runId ? (
        <>
          <h3>
            {recent.find((x) => (x.run_id || x.id) === state.runId)?.display_name ||
              queue.items.find((x) => (x.run_id || x.id) === state.runId)?.display_name ||
              '任务详情'}{' '}
            · {LABEL[state.status] || state.status}
          </h3>
          {showProgress ? (
            <div className="keyword-progress">
              <b>{state.progress.stage || state.stage || '执行中'}</b>
              <span>
                {state.progress.done ?? '—'}
                {state.progress.total !== null && state.progress.total !== undefined
                  ? ' / ' + state.progress.total
                  : ''}{' '}
                {state.progress.unit || ''}
              </span>
              {state.progress.total > 0 ? (
                <div className="keyword-bar">
                  <i
                    style={{
                      width:
                        Math.min(100, Math.round((state.progress.done / state.progress.total) * 100)) + '%',
                    }}
                  />
                </div>
              ) : null}
              {state.progress.message && <small>{state.progress.message}</small>}
            </div>
          ) : (
            !isTerminalStatus(state.status) && (
              <p>当前阶段：{state.stage || state.message || '等待任务更新'}</p>
            )
          )}
          <h4>调研结果</h4>
          {state.artifacts.length ? (
            state.artifacts.map((item) => (
              <div className="keyword-artifact" key={item.name}>
                <span>{item.name}</span>
                <small>{bytesText(item.bytes)}</small>
                <button onClick={() => download(item.name)}>
                  <Download size={14} />
                  下载
                </button>
              </div>
            ))
          ) : (
            <p className="field-help">暂无可下载的结果。</p>
          )}
          {state.error && <p className="keyword-error">{state.error}</p>}
          <div className="button-row">
            <button onClick={() => readSnapshot(state.runId)}>刷新详情</button>
            {isActiveStatus(state.status) && <button onClick={cancel}>取消任务</button>}
            {['failed', 'cancelled', 'interrupted'].includes(state.status) && (
              <button onClick={() => enqueue([state.runId])}>缓存续跑</button>
            )}
            <button
              onClick={() =>
                openDirectory(
                  recent.find((x) => (x.run_id || x.id) === state.runId) || { run_id: state.runId }
                )
              }
            >
              打开目录
            </button>
          </div>
          <details key={state.runId}>
            <summary>所属项目 · {projects.find((p) => p.id === state.workspaceId)?.name || '未关联'}</summary>
            <label className="settings-field">
              <span className="field-label">所属项目</span>
              <select
                aria-label="所属项目"
                value={state.workspaceId || ''}
                disabled={isActiveStatus(state.status)}
                onChange={(event) => linkProject(event.target.value)}
              >
                <option value="">未关联</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
              <small className="field-help">
                未关联的历史任务可在此手动归档到项目。执行中的任务不可修改。
              </small>
            </label>
          </details>
          <details>
            <summary>任务活动与执行阶段</summary>
            <p>
              阶段：{state.stage || '—'} · 队列位置：{state.queuePosition ?? '—'} · 尝试：
              {state.attempt ?? 0}
            </p>
            <h4>最近活动</h4>
            <div className="recent-activity">
              {summarizeActivity(state.recentActivity).length ? (
                summarizeActivity(state.recentActivity).map((item, index) => (
                  <p key={item.sequence || index}>
                    <time>{item.at ? new Date(item.at).toLocaleTimeString() : ''}</time>
                    {item.text}
                  </p>
                ))
              ) : (
                <p>{state.progress?.message || state.message || '暂无活动记录'}</p>
              )}
            </div>
            <ol className="keyword-timeline">
              {state.timeline.map((item, index) => (
                <li key={index} className={item.status}>
                  <b>{item.stage}</b>
                  <span>{item.message || item.status}</span>
                  <small>{item.at || item.finished_at || ''}</small>
                </li>
              ))}
            </ol>
          </details>
          <details className="keyword-log">
            <summary>完整过程日志 · {state.log.length} 条</summary>
            {state.log.map((item) => (
              <p key={item.sequence}>
                <span>{item.sequence}</span>
                {item.line}
              </p>
            ))}
          </details>
        </>
      ) : (
        <>
          <h3>选择一个任务</h3>
          <p className="field-help">点击左侧队列或任务查看状态、进度、活动和产物。</p>
        </>
      )}
    </section>
  );
}
