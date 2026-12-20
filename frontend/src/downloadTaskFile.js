export async function downloadTaskFile(url, filename, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    let message = '';
    try {
      const body = await response.json();
      message = typeof body.detail === 'string' ? body.detail : '';
    } catch {}
    throw new Error(message || '下载失败，请重试。');
  }
  const blob = await response.blob();
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}
