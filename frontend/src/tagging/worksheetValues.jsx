export const LABEL = {
  cancelled: '已取消',
  cancelling: '正在取消',
  pending: '待处理',
  ready: '已完成',
  unknown: '未知',
  failed: '失败',
  stale: '需要重算',
  review: '待确认',
  running: '执行中',
  queued: '排队中',
  pausing: '正在暂停',
  paused: '已暂停',
  completed: '已完成',
  resolved: '已收尾',
  partial: '部分失败',
  interrupted: '已中断',
};
export const pretty = (x) =>
    x == null
      ? '—'
      : typeof x === 'boolean'
        ? x
          ? '✓'
          : '❌'
        : typeof x === 'object'
          ? JSON.stringify(x, null, 2)
          : String(x),
  toggle = (xs, x) => (xs.includes(x) ? xs.filter((a) => a !== x) : [...xs, x]);
export const columnName = (c, all) =>
  c.definition.name +
  (all.filter((x) => x.definition.name === c.definition.name).length > 1
    ? '（' +
      (c.origin?.schema_version
        ? '原规则' + c.origin.schema_version
        : '草稿列' + (all.findIndex((x) => x.id === c.id) + 1)) +
      '）'
    : '');
