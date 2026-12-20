export const AMAZON_REVIEWS_VOC_GOALS = Object.freeze({
  COMBINED: 'combined',
  REVIEWS_ONLY: 'reviews_only',
  VOC_ONLY: 'voc_only',
});

export const AMAZON_REVIEWS_VOC_DEFAULT_GOAL = AMAZON_REVIEWS_VOC_GOALS.COMBINED;
export const AMAZON_REVIEWS_VOC_TRANSLATION_DEFAULT = true;

const VALID_GOALS = new Set(Object.values(AMAZON_REVIEWS_VOC_GOALS));

export function reviewsVocPath(goal, view = 'new', runId = '') {
  const page =
    goal === 'reviews_only' ? 'amazon-reviews' : goal === 'voc_only' ? 'amazon-voc' : 'amazon-reviews-voc';
  if (view === 'run' && runId) return `${page}/run/${encodeURIComponent(runId)}`;
  return view === 'history' ? `${page}/history` : page;
}

export function linkedAmazonWorkspace(item) {
  return String(item?.workspace_id || '');
}

export function scopedAmazonItems(items, workspaceId) {
  if (!workspaceId || !Array.isArray(items)) return [];
  return items.filter((item) => linkedAmazonWorkspace(item) === String(workspaceId));
}

export function amazonHistoryItems(items, workspaceId) {
  if (!Array.isArray(items)) return [];
  return items.filter(
    (item) => !linkedAmazonWorkspace(item) || linkedAmazonWorkspace(item) === String(workspaceId || '')
  );
}

export function attachAmazonRunWorkspace(runs, projects) {
  const byId = new Map((Array.isArray(projects) ? projects : []).map((project) => [project.id, project]));
  return (Array.isArray(runs) ? runs : []).map((run) => {
    const project = byId.get(run.project_id);
    return {
      ...run,
      workspace_id: run.workspace_id || project?.workspace_id || '',
      project_name: run.project_name || project?.name || '',
    };
  });
}

export function normalizeAmazonReviewsVocGoal(value) {
  return VALID_GOALS.has(value) ? value : AMAZON_REVIEWS_VOC_DEFAULT_GOAL;
}

export function parseAmazonReviewsVocRunId(hash) {
  const parts = String(hash || '')
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean);
  if (parts[0] !== 'amazon-voc' || parts[1] !== 'run' || !parts[2]) return '';
  try {
    return decodeURIComponent(parts[2]);
  } catch {
    return parts[2];
  }
}

export function initialAmazonReviewsVocState({ initialRunId = '', hash = '' } = {}) {
  const runId = String(initialRunId || parseAmazonReviewsVocRunId(hash) || '');
  return {
    goal: runId ? AMAZON_REVIEWS_VOC_GOALS.VOC_ONLY : AMAZON_REVIEWS_VOC_DEFAULT_GOAL,
    translateEnabled: AMAZON_REVIEWS_VOC_TRANSLATION_DEFAULT,
    initialRunId: runId,
  };
}

export function defaultAmazonReviewsVocWorkspaceId(workspaces) {
  return Array.isArray(workspaces) && workspaces.length ? String(workspaces[0]?.id || '') : '';
}
