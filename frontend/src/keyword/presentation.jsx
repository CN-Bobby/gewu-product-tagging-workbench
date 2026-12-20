export const LABEL = {
  created: '已创建',
  queued: '排队中',
  running: '执行中',
  cancelling: '正在取消',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
  skipped: '已跳过',
  idle: '尚未发起',
};
export const canQueueStatus = (status) =>
  ['created', 'failed', 'cancelled', 'interrupted', 'skipped'].includes(status);
