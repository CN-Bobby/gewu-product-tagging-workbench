export async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const options = { method };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  return readResponse(await fetch(path, options));
}

export async function formPost(path, body) {
  return readResponse(await fetch(path, { method: 'POST', body }));
}

async function readResponse(response) {
  const value = await response.json().catch(() => null);
  if (response.ok) return value;
  const detail = value?.detail;
  const errors = detail?.errors?.length && Array.isArray(detail.errors) ? detail.errors.map(String) : [];
  const message = typeof detail === 'string' ? detail : detail?.message || errors[0];
  const error = new Error(message || `请求失败（HTTP ${response.status}）`);
  error.errors = errors.length ? errors : [error.message];
  error.detail = detail;
  throw error;
}
