export function bindArchiveDataset(request, archiveId, datasetId) {
  return request(`/api/product-archive/archives/${archiveId}/dataset`, { dataset_id: datasetId });
}

export function replaceArchiveSample(request, archiveId, file, workspaceId) {
  const form = new FormData();
  form.append('file', file);
  if (workspaceId) form.append('workspace_id', workspaceId);
  return request(`/api/product-archive/archives/${archiveId}/import`, form);
}
