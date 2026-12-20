export const API = '/api/amazon-reviews';
export const MODE_LABEL = { asins: '指定 ASIN', ranked: '类目榜单', node_asins: '类目 + 指定 ASIN' };
export const STATUS = {
  created: '已创建',
  pending: '待处理',
  queued: '排队中',
  running: '执行中',
  collecting: '拉取评论',
  translating: '翻译中',
  cancelling: '正在取消',
  cancelled: '已取消',
  completed: '已完成',
  completed_with_errors: '部分失败',
  partial: '部分失败',
  paused: '已暂停',
  interrupted: '已中断',
  failed: '失败',
};
export function dateText(value) {
  if (!value) return '—';
  const date = new Date(typeof value === 'number' && value < 10000000000 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}
