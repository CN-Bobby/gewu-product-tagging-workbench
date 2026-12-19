import { LABEL, canQueueStatus } from '../keyword/presentation';
import { isActiveStatus } from '../keywordState';
import React from 'react';
export function KeywordQueue({
  queue,
  resumableQueue,
  continueQueue,
  stopQueue,
  selectedTaskId,
  selectTask,
  reorder,
  showHidden,
  setShowHidden,
  selected,
  busy,
  enqueue,
  queueConfirmation,
  confirmEnqueue,
  setQueueConfirmation,
  recent,
  setSelected,
  projects,
  rename,
  hide,
  openDirectory,
  trash,
  nextCursor,
  refreshRecent,
}) {
  return (
    <section className="keyword-task-list-pane keyword-card keyword-list">
      <div className="list-heading">
        <div>
          <h3>全局执行队列</h3>
          <p>
            {queue.current
              ? '当前任务正在执行；其他任务会依次开始。'
              : queue.dispatch_enabled
                ? '队列已启动，任务会依次自动执行。'
                : '入队后会自动开始；工作台重启后需手动继续。'}
          </p>
        </div>
        {!queue.dispatch_enabled && !queue.current && resumableQueue && (
          <button onClick={continueQueue}>继续待执行任务</button>
        )}
        {queue.dispatch_enabled && <button onClick={stopQueue}>停止队列</button>}
      </div>
      {queue.items.length ? (
        queue.items.map((item, index) => {
          const id = item.run_id || item.id;
          return (
            <div
              className={'queue-item ' + (selectedTaskId === id ? 'selected' : '')}
              key={id}
              onClick={() => selectTask(id)}
            >
              <b>{index + 1}</b>
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  selectTask(id);
                }}
              >
                {item.display_name || id}
              </button>
              <small>
                {LABEL[item.status] || item.status} · {item.stage || '等待执行'}
              </small>
              <button
                disabled={!['created', 'queued'].includes(item.status) || id === queue.current}
                onClick={(event) => {
                  event.stopPropagation();
                  reorder(id, -1);
                }}
              >
                ↑
              </button>
              <button
                disabled={!['created', 'queued'].includes(item.status) || id === queue.current}
                onClick={(event) => {
                  event.stopPropagation();
                  reorder(id, 1);
                }}
              >
                ↓
              </button>
            </div>
          );
        })
      ) : (
        <p className="field-help">队列为空。</p>
      )}
      <h3>
        任务记录{' '}
        <label className="checkline">
          <input
            type="checkbox"
            checked={showHidden}
            onChange={(event) => setShowHidden(event.target.checked)}
          />
          显示隐藏任务
        </label>
      </h3>
      <button disabled={!selected.length || busy === 'queue'} onClick={() => enqueue(selected)}>
        核对所选任务
      </button>
      {queueConfirmation && (
        <section className="keyword-confirm-card" role="group" aria-label="排队确认">
          <h4>确认开始 {queueConfirmation.ids.length} 项任务</h4>
          <ol>
            {queueConfirmation.names.map((name, index) => (
              <li key={queueConfirmation.ids[index]}>{name}</li>
            ))}
          </ol>
          <p>合计预算：{queueConfirmation.total} 次取数调用。确认后按当前队列顺序执行。</p>
          <div className="button-row">
            <button className="primary" disabled={busy === 'queue'} onClick={confirmEnqueue}>
              确认并开始执行
            </button>
            <button disabled={busy === 'queue'} onClick={() => setQueueConfirmation(null)}>
              取消
            </button>
          </div>
        </section>
      )}
      {!recent.length && <p className="field-help">暂无任务记录</p>}
      {recent.map((item) => {
        const id = item.run_id || item.id;
        return (
          <article
            className={'keyword-task-row ' + (selectedTaskId === id ? 'selected' : '')}
            key={id}
            onClick={() => selectTask(id)}
          >
            <input
              type="checkbox"
              aria-label={'选择任务 ' + (item.display_name || id)}
              checked={selected.includes(id)}
              disabled={!canQueueStatus(item.status)}
              onClick={(event) => event.stopPropagation()}
              onChange={() => {
                setQueueConfirmation(null);
                setSelected((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]));
              }}
            />
            <span className={'keyword-state ' + item.status}>{LABEL[item.status] || item.status}</span>
            <button
              onClick={(event) => {
                event.stopPropagation();
                selectTask(id);
              }}
            >
              {item.display_name || id}
            </button>
            <small>
              {item.marketplaces?.join('、') || item.marketplace || '—'} · {item.asin_count ?? 0} ASIN /{' '}
              {item.node_count ?? 0} Node · {item.created_at || '—'} ·{' '}
              {projects.find((p) => p.id === item.workspace_id)?.name || '未关联项目'}
            </small>
            <details className="task-actions" onClick={(event) => event.stopPropagation()}>
              <summary>更多操作</summary>
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  rename(item);
                }}
              >
                重命名
              </button>
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  hide(item, !!item.hidden);
                }}
              >
                {item.hidden ? '恢复' : '隐藏'}
              </button>
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  openDirectory(item);
                }}
              >
                打开目录
              </button>
              <button
                disabled={isActiveStatus(item.status)}
                onClick={(event) => {
                  event.stopPropagation();
                  trash(item);
                }}
              >
                移入回收站
              </button>
            </details>
            {['failed', 'cancelled', 'interrupted'].includes(item.status) && (
              <button
                onClick={(event) => {
                  event.stopPropagation();
                  enqueue([id]);
                }}
              >
                缓存续跑
              </button>
            )}
          </article>
        );
      })}
      {nextCursor && <button onClick={() => refreshRecent(nextCursor, true)}>加载更多任务</button>}
    </section>
  );
}
