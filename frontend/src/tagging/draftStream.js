import { applyDraftEvent } from '../workbenchEvents.js';

export function watchDraft({
  did,
  cursor,
  setConnection,
  setData,
  setVisible,
  reload,
  onError,
  open = (path) => new EventSource(path),
}) {
  let active = true;
  const events = open(`/api/drafts/${did}/events?after=${cursor}`);
  events.onopen = () => active && setConnection('实时连接');
  events.onerror = () => active && setConnection('正在重连');
  events.onmessage = (event) => {
    if (!active) return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      onError('无法读取工作表更新，正在重新加载。');
      reload();
      return;
    }
    const { kind, payload } = message;
    if (kind === 'reload') return reload();
    if (kind === 'column') setVisible((ids) => (ids.includes(payload.id) ? ids : [...ids, payload.id]));
    setData((previous) => applyDraftEvent(previous, kind, payload));
  };
  return () => {
    active = false;
    events.close();
  };
}
