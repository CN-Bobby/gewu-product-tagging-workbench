import { api } from '../api';
import { toggle, LABEL } from '../tagging/worksheetValues';
import React from 'react';
export function WorksheetGrid({
  edit,
  editing,
  did,
  editValue,
  setEdit,
  widths,
  setWidths,
  handle,
  copy,
  columns,
  rows,
  selected,
  setSelected,
  filters,
  setSort,
  sort,
  setFilterColumn,
  range,
  drag,
  setRange,
  detailClick,
  setDetail,
  setImageProduct,
  version,
  beginEdit,
  setEditValue,
  cellText,
}) {
  const saveEdit = async () => {
    if (!edit || editing.current) return;
    editing.current = true;
    try {
      await api(
        `/api/drafts/${did}/cells/${edit.pid}/${edit.cid}`,
        {
          value:
            editValue === ''
              ? null
              : edit?.attribute
                ? editValue === '✓'
                  ? true
                  : editValue === '❌'
                    ? false
                    : editValue
                : editValue,
          expected_edit: edit.expected,
        },
        'PATCH'
      );
      setEdit(null);
    } finally {
      editing.current = false;
    }
  };
  const resize = (e, c) => {
    e.preventDefault();
    e.stopPropagation();
    let start = e.clientX,
      w = widths[c.id] || 190;
    const move = (ev) => setWidths((x) => ({ ...x, [c.id]: Math.max(100, w + ev.clientX - start) }));
    const end = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', end);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', end);
  };

  return (
    <div
      className="table-wrap"
      tabIndex={0}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'c' && !edit) {
          e.preventDefault();
          handle(copy);
        }
      }}
    >
      <table
        className="product-table"
        style={{
          width:
            42 +
            columns.reduce(
              (s, c) => s + (c.id === 'asin' ? 144 : c.id === 'image' ? 100 : widths[c.id] || 190),
              0
            ),
        }}
      >
        <colgroup>
          <col style={{ width: 42 }} />
          {columns.map((c) => (
            <col
              key={c.id}
              style={{
                width: c.id === 'asin' ? 144 : c.id === 'image' ? 100 : widths[c.id] || 190,
              }}
            />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th className="select-col">
              <input
                aria-label="选择全部可见商品"
                type="checkbox"
                checked={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
                onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])}
              />
            </th>
            {columns.map((c) => (
              <th
                key={c.id}
                className={
                  (c.fixed ? 'fixed ' + c.id : '') +
                  (filters.some((f) => f.column_id === c.id) ? ' filtered-column' : '')
                }
                onClick={() =>
                  c.id !== 'image' && setSort({ id: c.id, dir: sort?.id === c.id ? -sort.dir : 1 })
                }
              >
                <span className="header-name">{c.name}</span>
                <button
                  className="header-filter"
                  aria-label={'筛选 ' + c.name}
                  title={'筛选 ' + c.name}
                  onClick={(e) => {
                    e.stopPropagation();
                    setFilterColumn(c.id);
                  }}
                >
                  {filters.some((f) => f.column_id === c.id) ? '▼●' : '▽'}
                </button>
                {sort?.id === c.id ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
                {!c.fixed && <span className="resizer" onMouseDown={(e) => resize(e, c)} />}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={r.id} className={selected.includes(r.id) ? 'row-selected' : ''}>
              <td className="select-col">
                <input
                  aria-label={'选择 ' + r.anchor}
                  type="checkbox"
                  checked={selected.includes(r.id)}
                  onChange={() => setSelected(toggle(selected, r.id))}
                />
              </td>
              {columns.map((c, ci) => {
                let cell = r.cells[c.id],
                  tag = !c.fixed && !c.raw,
                  hl =
                    range &&
                    ri >= Math.min(range.start.r, range.end.r) &&
                    ri <= Math.max(range.start.r, range.end.r) &&
                    ci >= Math.min(range.start.c, range.end.c) &&
                    ci <= Math.max(range.start.c, range.end.c);
                return (
                  <td
                    key={c.id}
                    className={`${c.fixed ? 'fixed ' + c.id : ''} ${hl ? 'range' : ''} ${tag ? 'tag-cell' : ''}`}
                    onMouseDown={(e) => {
                      if (e.target.tagName === 'INPUT') return;
                      drag.current = true;
                      setRange({ start: { r: ri, c: ci }, end: { r: ri, c: ci } });
                    }}
                    onMouseEnter={() => {
                      if (drag.current) setRange((a) => (a ? { ...a, end: { r: ri, c: ci } } : a));
                    }}
                    title={
                      c.id === 'asin'
                        ? `来源：${{ asin: 'ASIN', sku: 'SKU', parent_asin: '父ASIN', row: '原始行号' }[r.identity_source] || '未知'}`
                        : tag
                          ? LABEL[cell?.status || 'pending']
                          : undefined
                    }
                    onClick={() => {
                      if (tag && !edit) {
                        clearTimeout(detailClick.current);
                        detailClick.current = setTimeout(() => setDetail({ pid: r.id, cid: c.id }), 500);
                      }
                    }}
                    onDoubleClick={() => {
                      clearTimeout(detailClick.current);
                      if (c.id === 'image') setImageProduct(r.id);
                      else if (tag && !version) beginEdit(r, c);
                    }}
                  >
                    {c.id === 'image' ? (
                      r.assets.some((a) => a.path) ? (
                        <img
                          loading="lazy"
                          alt={r.anchor}
                          src={'/api/assets/' + r.assets.find((a) => a.path).id}
                        />
                      ) : (
                        <small>无图片</small>
                      )
                    ) : edit?.pid === r.id && edit?.cid === c.id ? (
                      edit.attribute ? (
                        <select
                          autoFocus
                          aria-label="修改属性单元格"
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handle(saveEdit);
                            if (e.key === 'Escape') setEdit(null);
                          }}
                          onBlur={() => handle(saveEdit)}
                        >
                          <option value="">空白／未知</option>
                          <option value="✓">✓ 明确命中</option>
                          <option value="❌">❌ 明确不命中</option>
                        </select>
                      ) : (
                        <input
                          autoFocus
                          aria-label="修改单元格"
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handle(saveEdit);
                            if (e.key === 'Escape') setEdit(null);
                          }}
                          onBlur={() => handle(saveEdit)}
                        />
                      )
                    ) : (
                      <>
                        <span
                          className={
                            tag && cell?.status !== 'ready'
                              ? 'cell-status ' + (cell?.status || 'pending')
                              : ''
                          }
                        >
                          {cellText(r, c)}
                        </span>
                        {c.definition?.attribute && cell?.status !== 'ready' && (
                          <small className={'attribute-state ' + (cell?.status || 'pending')}>
                            {LABEL[cell?.status || 'pending']}
                          </small>
                        )}
                        {cell?.evidence?.reuse_source && (
                          <small className="manual-mark" title="严格匹配复用，点击查看来源">
                            {cell.evidence.reuse_source.manual ? '复用人工' : '复用'}
                          </small>
                        )}
                        {cell?.manual && <small className="manual-mark">人</small>}
                        {cell?.conflict && <small className="conflict-mark">有冲突</small>}
                      </>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="empty">没有匹配的商品</div>}
    </div>
  );
}
