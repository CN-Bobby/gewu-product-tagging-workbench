import { formPost } from './api.js';

export function uploadFile(workspaceId, file, kind, filename = file.name) {
  const form = new FormData();
  form.append('file', file, filename);
  form.append('kind', kind);
  return formPost(`/api/projects/${encodeURIComponent(workspaceId)}/library/upload`, form);
}
