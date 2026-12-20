export const PAGE = {
  HOME: 'home',
  TAGGING: 'tagging',
  KEYWORD: 'keyword',
  AMAZON_SCRAPER: 'amazon-scraper',
  AMAZON_VOC: 'amazon-voc',
  XUNLONGJUE: 'xunlongjue',
  SELECTION_RADAR: 'selection-radar',
  RANK_MONITOR: 'rank-monitor',
  SETTINGS: 'settings',
  USAGE: 'usage',
};
export const PAGE_HOME = PAGE.HOME;

export const MAIN_NAV_ITEMS = [
  { id: PAGE_HOME, label: '总览', path: 'home' },
  { id: PAGE.TAGGING, label: '商品打标', path: 'tagging' },
  { id: 'product-archive', label: '选品档案', path: 'product-archive' },
  { id: PAGE.KEYWORD, label: '关键词调研', path: 'keyword' },
  { id: 'amazon-reviews-voc', label: 'Amazon 评论 + VOC', path: 'amazon-reviews-voc' },
  { id: PAGE.AMAZON_SCRAPER, label: 'Amazon 图片采集', path: 'amazon-scraper' },
  { id: PAGE.XUNLONGJUE, label: '寻龙诀', path: 'xunlongjue' },
  { id: 'selection-radar', label: '选品雷达', path: 'selection-radar' },
  { id: 'rank-monitor', label: '榜单监控', path: 'rank-monitor' },
  { id: PAGE.SETTINGS, label: '总设置', path: 'settings' },
];

const PROJECT_ITEM = { id: 'projects', label: '项目资料', path: 'projects' };

export function selectedNavigationId(page) {
  return reviewGoals.has(page) ? 'amazon-reviews-voc' : page;
}

export function navigationPageLabel(page) {
  if (page === 'projects') return PROJECT_ITEM.label;
  if (page === PAGE.USAGE) return '用量统计';
  return MAIN_NAV_ITEMS.find((item) => item.id === selectedNavigationId(page))?.label || '总览';
}

const tools = new Set([
  'keyword',
  'amazon-reviews-voc',
  'amazon-reviews',
  'amazon-voc',
  'amazon-scraper',
  'xunlongjue',
]);
const reviewGoals = new Map([
  ['amazon-reviews-voc', 'combined'],
  ['amazon-reviews', 'reviews_only'],
  ['amazon-voc', 'voc_only'],
]);
export const taskGroup = (page) =>
  reviewGoals.has(page) ? 'amazon-reviews-voc' : tools.has(page) ? page : '';
function decode(value = '') {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
export function parseWorkbenchRoute(hash) {
  const [page, id = '', action = '', item = ''] = String(hash || '')
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean);
  if (page === 'selection-radar')
    return { page, tab: ['picks', 'all', 'clusters'].includes(id) ? id : '', view: 'selection' };
  if (page === 'rank-monitor') return { page, view: 'rank' };
  if (tools.has(page)) {
    const runId = id === 'run' ? decode(action) : '';
    return {
      page,
      runId,
      goal: reviewGoals.get(page),
      view: runId ? 'run' : ['queue', 'history'].includes(id) ? 'history' : 'new',
    };
  }
  if (page === 'projects')
    return {
      page,
      workspaceId: decode(id),
      folderKind: action === 'folders' ? decode(item) : '',
      artifactId: action === 'files' ? decode(item) : '',
      trash: action === 'trash',
    };
  if (page === 'product-archive')
    return {
      page,
      archiveId: decode(id),
      archiveView: !id ? 'list' : ['samples', 'reviews', 'voc'].includes(action) ? action : 'overview',
    };
  if (page === 'usage') return { page, workspaceId: decode(id) };
  if (page === 'settings')
    return {
      page,
      section: ['sellersprite', 'models', 'sorftime', 'brightdata', 'workbench'].includes(id) ? id : '',
    };
  if (page === 'tagging') return { page, jobId: id === 'job' ? decode(action) : '', datasetId: decode(item) };
  return { page: 'home' };
}

export function mergeTaskPage(previous, rows, append, hasMorePages) {
  if (!append && !hasMorePages) return rows;
  const key = (row) => row.run_id || row.id;
  const map = new Map((append ? previous : rows).map((row) => [key(row), row]));
  for (const row of append ? rows : previous) if (append || !map.has(key(row))) map.set(key(row), row);
  return [...map.values()];
}
