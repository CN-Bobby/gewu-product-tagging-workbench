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
    return { page, section: ['sellersprite', 'models', 'sorftime', 'brightdata'].includes(id) ? id : '' };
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
