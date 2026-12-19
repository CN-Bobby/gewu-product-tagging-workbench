export const statusNames = {
  queued: '排队中',
  pending: '等待中',
  running: '运行中',
  paused: '已暂停',
  pausing: '正在暂停',
  resuming: '正在继续',
  completed: '已完成',
  done: '已完成',
  succeeded: '已完成',
  all_done: '全部完成',
  partial_done: '阶段完成，可继续',
  not_started: '尚未开始',
  waiting_retry: '等待重试',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
};
export const runIdOf = (run) => String(run?.id ?? run?.run_id ?? '');
export const detailOf = (run) => String(run?.stage || run?.current_stage || run?.message || '');
export const formatDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
};
