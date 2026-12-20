import { useState, useCallback, useLayoutEffect } from 'react';

export const draftKey = (workspace, field) =>
  'gewu:form:1:' + encodeURIComponent(workspace || '') + ':' + field;
const initialValue = (value) => (typeof value === 'function' ? value() : value);
export function readDraft(key, fallback) {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw != null) return JSON.parse(raw);
  } catch {
    /* Storage may be disabled, corrupt or full. */
  }
  return initialValue(fallback);
}
export function writeDraft(key, value) {
  try {
    sessionStorage.setItem(
      key,
      JSON.stringify(value, (field, item) =>
        /^(?:credential_?id|api_?key|secret_?key|secret|password|token|planHash|authorization)$/i.test(
          field
        ) ||
        (typeof Blob !== 'undefined' && item instanceof Blob)
          ? undefined
          : item
      )
    );
  } catch {
    /* An in-memory form remains usable without session storage. */
  }
}

// Store only explicit form fields. Never persist a request, service configuration or file.
export function useTaskDraft(workspace, field, fallback) {
  const key = draftKey(workspace, field);
  const [saved, setSaved] = useState(() => ({ key, value: readDraft(key, fallback) }));
  if (saved.key !== key) setSaved({ key, value: readDraft(key, fallback) });
  useLayoutEffect(() => {
    writeDraft(saved.key, saved.value);
  }, [saved]);
  const update = useCallback(
    (change) =>
      setSaved((current) =>
        current.key !== key
          ? current
          : {
              key,
              value: typeof change === 'function' ? change(current.value) : change,
            }
      ),
    [key]
  );
  return [saved.value, update];
}

// Claim only the current tool's unassigned input on the first explicit project choice.
// Existing project drafts always take precedence. Never transfer A's input to B.
export function claimUnassignedDraft(page, project) {
  const prefix = {
    keyword: 'keyword.',
    xunlongjue: 'xj.',
    'amazon-scraper': 'amazon.',
    'amazon-reviews': 'reviews.',
    'amazon-reviews-voc': 'reviews.',
    'amazon-voc': 'voc.',
  }[page];
  if (!prefix || !project) return;
  try {
    const source = draftKey('', prefix),
      target = draftKey(project, prefix);
    const keys = Object.keys(sessionStorage);
    if (keys.some((key) => key.startsWith(target))) return;
    const fields = keys.filter((key) => key.startsWith(source));
    for (const key of fields)
      sessionStorage.setItem(target + key.slice(source.length), sessionStorage.getItem(key));
    for (const key of fields) sessionStorage.removeItem(key);
  } catch {
    /* Storage is optional. */
  }
}
