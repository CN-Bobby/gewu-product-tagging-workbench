import React, { useEffect, useState } from 'react';

const toggle = (xs, x) => (xs.includes(x) ? xs.filter((v) => v !== x) : [...xs, x]);

export function WorkbenchTools({ kind, did, data, api, visualTagging = false, onClose, onProposal }) {
  const [value, setValue] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [tokens, setTokens] = useState([]),
    [definitions, setDefinitions] = useState({}),
    [refresh, setRefresh] = useState(false),
    [visualGoal, setVisualGoal] = useState('比较商品主体的款式结构、部件差异和图案边界'),
    [overview, setOverview] = useState(null);
  const repairKind = typeof kind === 'object' && (kind.job || kind.repairScope);
  const act = async (fn) => {
    setBusy(true);
    setError('');
    try {
      return await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const allowed = (r) =>
    r.eligible !== false &&
    (visualTagging ||
      !['image', 'both'].includes(data.columns.find((c) => c.id === r.column_id)?.definition.source));
  useEffect(() => {
    act(async () => {
      const path = kind.job
        ? '/api/jobs/' + kind.job
        : kind.repairScope
          ? `/api/drafts/${did}/repair-scopes/${kind.repairScope}`
          : `/api/drafts/${did}/${kind}`;
      const x = await api(path);
      setValue(x);
      if (repairKind) {
        const rows = kind.job ? x.repairable : x.items;
        setTokens(rows.filter(allowed).map((r) => r.token));
      }
    });
  }, [kind, did]);
  const title = kind.job
    ? '任务修复与执行记录'
    : kind.repairScope
      ? '跨任务精确修复'
      : kind === 'fields'
        ? '原始字段与用途'
        : '全量数据概览';
  const repairRows = value ? (kind.job ? value.repairable : value.items) || [] : [];
  const proposeRepair = async () => {
    const cols = new Set(repairRows.filter((r) => tokens.includes(r.token)).map((r) => r.column_id));
    const defs = Object.fromEntries(Object.entries(definitions).filter(([k]) => cols.has(k)));
    let proposal;
    if (kind.job)
      proposal = await api(`/api/drafts/${did}/jobs/${value.id}/repair`, {
        tokens,
        definitions: defs,
        refresh_images: visualTagging && refresh,
      });
    else {
      let scope = value;
      if (tokens.length !== value.tokens.length)
        scope = await api(`/api/drafts/${did}/repair-scopes`, { job_ids: value.job_ids, tokens });
      proposal = await api(`/api/drafts/${did}/repair-scopes/${scope.id}/propose`, {
        definitions: defs,
        refresh_images: visualTagging && refresh,
      });
    }
    onProposal(proposal);
    onClose();
  };
  const updateDefinition = (column, change) =>
    setDefinitions((values) => {
      const current = values[column.id] || column.definition;
      return { ...values, [column.id]: change(current) };
    });
  const sizeValueRule = (column) =>
    updateDefinition(column, (current) => ({
      ...current,
      result_shape: 'scalar_open',
      options: [],
      method: 'text_rule',
      fields: ['sku'],
      parser: { operation: 'size_value', field: 'sku', unknown: null },
    }));
  const sizeBandRule = (column) =>
    updateDefinition(column, (current) => {
      const options = current.options || [],
        pick = (pattern, fallback) => options.find((value) => pattern.test(value)) || fallback,
        values = [
          pick(/小童|幼童/, '小童/幼童'),
          pick(/中童/, '中童'),
          pick(/大童/, '大童'),
          pick(/青少年|teen/i, '青少年teen'),
        ],
        unknown = pick(/特殊|未知/, '特殊');
      return {
        ...current,
        result_shape: 'scalar_enum',
        options: [...new Set([...options, ...values, unknown])],
        method: 'text_rule',
        fields: ['sku'],
        parser: {
          operation: 'size_age',
          field: 'sku',
          bins: [
            { min: 0, max: 4, value: values[0] },
            { min: 4, max: 9, value: values[1] },
            { min: 9, max: 13, value: values[2] },
            { min: 13, max: null, value: values[3] },
          ],
          unknown,
        },
      };
    });
  return (
    <div className="modal-backdrop">
      <div className="modal tools-modal">
        <div className="panel-heading">
          <strong>{title}</strong>
          <button onClick={onClose}>关闭</button>
        </div>
        <div className="modal-body">
          {error && (
            <p role="alert" className="alert">
              {error}
            </p>
          )}
          {busy && <p role="status">正在处理…</p>}
          {value && kind === 'fields' && (
            <>
              <p>
                原始表头和顺序始终保留。用途用于联合读取文字；可把多列设为“详细信息”。销量各期间独立保留。修改用途可能使相关底稿和标签变为待更新，人工修正保留。
              </p>
              <button
                disabled={busy}
                onClick={() => act(async () => setValue(await api(`/api/drafts/${did}/fields/suggest`, {})))}
              >
                为不明确字段建议用途
              </button>
              <table className="tools-table">
                <thead>
                  <tr>
                    <th>原始表头</th>
                    <th>用途</th>
                    <th>样本与依据</th>
                  </tr>
                </thead>
                <tbody>
                  {value.fields.map((f) => (
                    <tr key={f.id}>
                      <td>
                        {f.index + 1}. {f.name}
                        <small>
                          {f.status === 'review' ? '待确认' : f.status === 'unmapped' ? '未归类' : '已识别'} ·{' '}
                          {f.nonempty} 行有值
                        </small>
                      </td>
                      <td>
                        <select
                          aria-label={'字段用途 ' + f.name}
                          value={f.suggested_role || f.role}
                          onChange={(e) =>
                            setValue((v) => ({
                              ...v,
                              fields: v.fields.map((x) =>
                                x.id === f.id ? { ...x, role: e.target.value, suggested_role: null } : x
                              ),
                            }))
                          }
                        >
                          {Object.entries(value.roles).map(([k, n]) => (
                            <option key={k} value={k}>
                              {n}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <small>{f.reason}</small>
                        <details>
                          <summary>查看原文样本</summary>
                          {f.samples.map((v, i) => (
                            <pre key={i}>{v}</pre>
                          ))}
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await api(`/api/drafts/${did}/fields/confirm`, {
                      revision: value.revision,
                      fields: value.fields.map((f) => ({ id: f.id, role: f.suggested_role || f.role })),
                    });
                    onClose();
                  })
                }
              >
                确认这些字段用途
              </button>
            </>
          )}
          {value && kind === 'profile' && (
            <>
              <p>
                {value.total} 件商品 · {value.basis}
              </p>
              <p>
                文字底稿：
                {Object.entries(value.text_status)
                  .map(([k, n]) => `${k} ${n}`)
                  .join(' · ')}
              </p>
              <table className="tools-table">
                <thead>
                  <tr>
                    <th>原始字段</th>
                    <th>缺失 / 不同值</th>
                    <th>常见值及数量</th>
                  </tr>
                </thead>
                <tbody>
                  {value.fields.map((f) => (
                    <tr key={f.id}>
                      <td>{f.name}</td>
                      <td>
                        {f.missing} / {f.distinct}
                      </td>
                      <td>
                        <details>
                          <summary>
                            {f.top_values
                              .slice(0, 2)
                              .map(([v, n]) => `${v.slice(0, 60)}（${n}）`)
                              .join('；')}
                          </summary>
                          {f.top_values.map(([v, n], i) => (
                            <p key={i}>
                              {v}（{n}）
                            </p>
                          ))}
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                代表商品 {value.representative_product_ids.length}{' '}
                件：按主图去重取样，只有执行下面的观察后才算实际识图。
              </p>
              {visualTagging && (
                <section>
                  <h4>同批比较代表主图</h4>
                  <p>最多24件，每组6件放入同一视觉上下文，帮助确认款式边界；不会自动创建或执行标签。</p>
                  <label>
                    本次观察目标
                    <textarea value={visualGoal} onChange={(e) => setVisualGoal(e.target.value)} />
                  </label>
                  <button
                    className="primary"
                    disabled={busy || visualGoal.trim().length < 3}
                    onClick={() =>
                      act(async () => {
                        const result = await api(`/api/drafts/${did}/profile/observe`, {
                          goal: visualGoal.trim(),
                          limit: 24,
                        });
                        setOverview(result);
                        setValue(await api(`/api/drafts/${did}/profile`));
                      })
                    }
                  >
                    观察并比较代表主图
                  </button>
                  {(overview || value.latest_visual_overview) && (
                    <details open>
                      <summary>查看最近一次视觉底稿</summary>
                      <pre>{JSON.stringify(overview || value.latest_visual_overview, null, 2)}</pre>
                    </details>
                  )}
                </section>
              )}
            </>
          )}
          {value && repairKind && (
            <>
              <p>
                {kind.job
                  ? `任务 ${value.id} · ${value.status}`
                  : `已冻结 ${value.job_ids.length} 个任务中的精确失败范围`}
                。修复只针对下面勾选的单元格，无需在主表逐行筛选。
              </p>
              <div className="button-row">
                <button onClick={() => setTokens(repairRows.filter(allowed).map((r) => r.token))}>
                  选择全部可修复项
                </button>
                <button onClick={() => setTokens([])}>清空选择</button>
              </div>
              <table className="tools-table">
                <thead>
                  <tr>
                    <th>选择</th>
                    <th>商品 / 标签</th>
                    <th>失败原因</th>
                  </tr>
                </thead>
                <tbody>
                  {repairRows.map((r) => (
                    <tr key={r.token}>
                      <td>
                        <input
                          aria-label={'修复 ' + r.row + ' ' + r.column}
                          type="checkbox"
                          disabled={!allowed(r)}
                          checked={tokens.includes(r.token)}
                          onChange={() => setTokens(toggle(tokens, r.token))}
                        />
                      </td>
                      <td>
                        第 {r.row} 行 · {r.anchor}
                        <small>
                          {r.column} · 标识来源 {r.identity_source || '未知'}
                          {!visualTagging &&
                          ['image', 'both'].includes(
                            data.columns.find((c) => c.id === r.column_id)?.definition.source
                          )
                            ? ' · 当前部署未启用视觉模型'
                            : ''}
                        </small>
                      </td>
                      <td>
                        {r.error}
                        <small>{r.reason}</small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!repairRows.length && <p>没有可修复的未完成标签单元格。</p>}
              <h4>修复前调整规则（可选）</h4>
              <p>
                兼容修订保留成功结果并只执行勾选范围；改变语义、区间、结果类型或执行方法时，后端会计算整列实际范围并在确认卡中明确显示。
              </p>
              {data.columns
                .filter((c) => repairRows.some((r) => tokens.includes(r.token) && r.column_id === c.id))
                .map((c) => {
                  const d = definitions[c.id] || c.definition;
                  return (
                    <details key={c.id}>
                      <summary>{c.definition.name}</summary>
                      <label>
                        判断定义
                        <textarea
                          value={d.definition}
                          onChange={(e) => updateDefinition(c, (x) => ({ ...x, definition: e.target.value }))}
                        />
                      </label>
                      <label>
                        命中条件
                        <textarea
                          value={d.judgment?.include || ''}
                          onChange={(e) =>
                            updateDefinition(c, (x) => ({
                              ...x,
                              judgment: { ...x.judgment, include: e.target.value },
                            }))
                          }
                        />
                      </label>
                      {!c.definition.attribute && (
                        <label>
                          结果类型
                          <select
                            value={
                              d.result_shape || ((d.options || []).length ? 'scalar_enum' : 'scalar_open')
                            }
                            onChange={(e) =>
                              updateDefinition(c, (x) => ({ ...x, result_shape: e.target.value }))
                            }
                          >
                            <option value="scalar_open">开放单值</option>
                            <option value="scalar_enum">候选单值</option>
                            <option value="multi_enum">多个候选</option>
                          </select>
                        </label>
                      )}
                      <label>
                        候选值（每行一个）
                        <textarea
                          value={(d.options || []).join('\n')}
                          onChange={(e) =>
                            updateDefinition(c, (x) => ({
                              ...x,
                              options: e.target.value
                                .split('\n')
                                .map((v) => v.trim())
                                .filter(Boolean),
                            }))
                          }
                        />
                      </label>
                      {c.definition.source === 'text' && (
                        <>
                          <label>
                            处理方式
                            <select
                              value={d.method || 'model'}
                              onChange={(e) => updateDefinition(c, (x) => ({ ...x, method: e.target.value }))}
                            >
                              <option value="model">文本模型</option>
                              <option value="text_rule">确定性文字规则</option>
                            </select>
                          </label>
                          <div className="button-row">
                            <button type="button" onClick={() => sizeValueRule(c)}>
                              尺码数字提取（零模型请求）
                            </button>
                            <button type="button" onClick={() => sizeBandRule(c)}>
                              年龄分段（零模型请求）
                            </button>
                          </div>
                          {d.method === 'text_rule' && (
                            <label>
                              确定性规则 JSON
                              <textarea
                                defaultValue={JSON.stringify(d.parser || {}, null, 2)}
                                onBlur={(e) => {
                                  try {
                                    const parser = JSON.parse(e.target.value);
                                    updateDefinition(c, (x) => ({ ...x, parser }));
                                  } catch {
                                    setError('确定性规则 JSON 格式无效');
                                  }
                                }}
                              />
                            </label>
                          )}
                        </>
                      )}
                    </details>
                  );
                })}
              {visualTagging && (
                <label className="checkline">
                  <input type="checkbox" checked={refresh} onChange={(e) => setRefresh(e.target.checked)} />
                  重新识别图片（否则复用已有证据）
                </label>
              )}
              <button
                className="primary"
                disabled={busy || !tokens.length}
                onClick={() => act(proposeRepair)}
              >
                生成 {tokens.length} 个单元格的修复提案
              </button>
              {kind.job && (
                <details>
                  <summary>计时、失败响应与冻结规则</summary>
                  <pre>
                    {JSON.stringify(
                      {
                        metrics: value.metrics,
                        errors: value.errors,
                        attempts: value.attempts,
                        columns: value.spec.columns,
                      },
                      null,
                      2
                    )}
                  </pre>
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
