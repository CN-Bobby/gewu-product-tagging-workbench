import { primaryCredentialForModel } from '../modelCredential';
export const STATUS = {
  uploaded: '已上传待运行',
  cleaned: '评论已清洗',
  extracting: '提取评论事件',
  reviewing: '复核事件证据',
  normalizing: '规范洞察标签',
  segmenting: '整理需求分群',
  journey: '构建用户旅程',
  compiling: '生成 HTML / Excel',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};
export const defaultCredential = (settings, model) => primaryCredentialForModel(settings, model);
export const dateText = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
};
