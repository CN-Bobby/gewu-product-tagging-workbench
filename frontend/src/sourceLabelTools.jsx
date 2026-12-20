import React, { useEffect, useMemo, useState } from 'react';

const IMAGE = '__image__',
  TEXT = '__text_record__';
const pct = (value) => `${Math.round((value || 0) * 1000) / 10}%`;
const show = (value) =>
  value == null ? '空' : typeof value === 'object' ? JSON.stringify(value) : String(value);

export function SourceLabelDialog({
  did,
  data,
  api,
  textModel,
  visionModel,
  textCredential,
  visionCredential,
  onClose,
  onDone,
}) {
  const [header, setHeader] = useState(''),
    [profile, setProfile] = useState(null),
    [fields, setFields] = useState([]),
    [definition, setDefinition] = useState('');
  const [draft, setDraft] = useState(null),
    [standard, setStandard] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [estimate, setEstimate] = useState(null),
    [acceptLimited, setAcceptLimited] = useState(false),
    [answers, setAnswers] = useState({}),
    [existing, setExisting] = useState([]);
  const availableHeaders = useMemo(
    () => data.dataset.headers.filter((h) => !existing.some((x) => x.source_header === h)),
    [data, existing]
  );
  useEffect(() => {
    let active = true;
    api(`/api/drafts/${did}/source-label-drafts`, undefined, 'GET')
      .then((items) => active && setExisting(items.filter((x) => x.status !== 'confirmed')))
      .catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [did]);
  const loadProfile = async (value) => {
    setHeader(value);
    setDraft(null);
    setStandard(null);
    setEstimate(null);
    if (!value) {
      setProfile(null);
      setDefinition('');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const p = await api(
        `/api/drafts/${did}/source-label-profile?header=${encodeURIComponent(value)}`,
        undefined,
        'GET'
      );
      setProfile(p);
      setFields(p.evidence_options.recommended);
      setDefinition(p.adopted?.definition || '');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (xs, x) => (xs.includes(x) ? xs.filter((v) => v !== x) : [...xs, x]);
  const create = async (mode) => {
    setBusy(true);
    setError('');
    try {
      const d = await api(`/api/drafts/${did}/source-label-drafts`, {
        header,
        name: header,
        mode,
        definition,
        evidence_fields: fields,
      });
      setDraft(d);
      setStandard(d.standard);
      if (mode === 'infer') {
        await api(`/api/drafts/${did}/source-label-drafts/${d.id}/analyze`, {
          text_model: textModel,
          vision_model: visionModel,
          text_credential_id: textCredential || undefined,
          vision_credential_id: visionCredential || undefined,
        });
        setDraft({ ...d, status: 'analyzing' });
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const retryAnalyze = async () => {
    setBusy(true);
    setError('');
    try {
      await api(`/api/drafts/${did}/source-label-drafts/${draft.id}/analyze`, {
        text_model: textModel,
        vision_model: visionModel,
        text_credential_id: textCredential || undefined,
        vision_credential_id: visionCredential || undefined,
      });
      setDraft({ ...draft, status: 'analyzing' });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const recover = async () => {
    setBusy(true);
    setError('');
    try {
      const d = await api(`/api/drafts/${did}/source-label-drafts/${draft.id}/recovery`, {});
      setDraft(d);
      setStandard(d.standard);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const baseline = async () => {
    setBusy(true);
    setError('');
    try {
      const d = await api(`/api/drafts/${did}/source-label-drafts/${draft.id}/baseline`, {});
      setDraft(d);
      setStandard(d.standard);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const failureFacts = (d) => {
    const a = d.attempts || {},
      r = d.recovery || {};
    return [
      (a.vision_requests || 0) > 0
        ? `本轮已保存 ${a.vision_requests} 次视觉请求，重试时复用，不重复计费。`
        : '本轮没有产生视觉证据，重试会按需重新请求图片。',
      r.available
        ? `已找到本轮保存的模型输出（${r.chars} 字，finish_reason=${r.finish_reason}），可直接重建草案。`
        : '没有找到可复用的模型输出。',
    ].join('');
  };
  const resumeDraft = async (item) => {
    setError('');
    try {
      setHeader(item.source_header);
      setProfile(item.profile);
      setFields(item.evidence_fields || []);
      setDefinition(item.manual_definition || '');
      const fresh = await api(`/api/drafts/${did}/source-label-drafts/${item.id}`, undefined, 'GET');
      setDraft(fresh);
      setStandard(fresh.standard);
      setAcceptLimited(!!fresh.accepted_limited_coverage);
      if (fresh.status === 'expansion_recommended')
        setEstimate(
          await api(
            `/api/drafts/${did}/source-label-drafts/${item.id}/expansion-estimate?target_limit=60`,
            undefined,
            'GET'
          )
        );
    } catch (e) {
      setError(e.message);
    }
  };
  useEffect(() => {
    if (!draft?.id || draft.status !== 'analyzing') return;
    let cancelled = false;
    const poll = async () => {
      try {
        const d = await api(`/api/drafts/${did}/source-label-drafts/${draft.id}`, undefined, 'GET');
        if (cancelled) return;
        setDraft(d);
        if (d.standard) setStandard(d.standard);
        if (d.status === 'analyzing') setTimeout(poll, 900);
        else if (d.status === 'expansion_recommended')
          setEstimate(
            await api(
              `/api/drafts/${did}/source-label-drafts/${d.id}/expansion-estimate?target_limit=60`,
              undefined,
              'GET'
            )
          );
      } catch (e) {
        if (!cancelled) setError(e.message);
      }
    };
    const timer = setTimeout(poll, 700);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft?.id, draft?.status]);
  const save = async () => {
    const d = await api(
      `/api/drafts/${did}/source-label-drafts/${draft.id}`,
      { standard, accepted_limited_coverage: acceptLimited },
      'PATCH'
    );
    setDraft(d);
    return d;
  };
  const answerQuestions = async () => {
    const payload = (standard.questions || [])
      .slice(0, 3)
      .map((_, i) => ({ question_index: i, answer: (answers[i] || '').trim() }))
      .filter((x) => x.answer);
    if (!payload.length) return null;
    const d = await api(`/api/drafts/${did}/source-label-drafts/${draft.id}/answers`, { answers: payload });
    setDraft(d);
    setStandard(d.standard);
    return d;
  };
  const expand = async () => {
    setBusy(true);
    setError('');
    try {
      await save();
      await api(`/api/drafts/${did}/source-label-drafts/${draft.id}/expand`, {
        confirmed_estimate: true,
        target_limit: 60,
        text_model: textModel,
        vision_model: visionModel,
        text_credential_id: textCredential || undefined,
        vision_credential_id: visionCredential || undefined,
      });
      setDraft({ ...draft, status: 'analyzing' });
      setEstimate(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await save();
      const answered = await answerQuestions();
      const finalStandard = answered?.standard || standard;
      const result = await api(`/api/drafts/${did}/source-label-drafts/${draft.id}/confirm`, {
        standard: finalStandard,
        accepted_limited_coverage: acceptLimited,
      });
      onDone(result);
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const choices = profile
    ? [
        ...profile.evidence_options.fields.filter((x) => !x.embedded_image),
        ...profile.evidence_options.special,
      ]
    : [];
  const rowBy = useMemo(() => Object.fromEntries((data.rows || []).map((row) => [row.id, row])), [data.rows]);
  const Samples = ({ ids = [] }) => {
    const rows = ids
      .map((id) => rowBy[id])
      .filter(Boolean)
      .slice(0, 6);
    return rows.length ? (
      <div className="source-samples">
        {rows.map((row) => {
          const asset = (row.assets || []).find((x) => x.path);
          return (
            <figure key={row.id}>
              {asset ? (
                <img loading="lazy" alt={row.anchor} src={'/api/assets/' + asset.id} />
              ) : (
                <div>无图</div>
              )}
              <figcaption>{row.anchor}</figcaption>
            </figure>
          );
        })}
      </div>
    ) : null;
  };
  const split = (value) =>
    value
      .split('；')
      .map((x) => x.trim())
      .filter(Boolean);
  const changeObserved = (index, key, value) =>
    setStandard({
      ...standard,
      observed_human_values: standard.observed_human_values.map((x, i) =>
        i === index ? { ...x, [key]: value } : x
      ),
    });
  const changeCandidate = (index, key, value) =>
    setStandard({
      ...standard,
      model_discovered_candidates: standard.model_discovered_candidates.map((x, i) =>
        i === index ? { ...x, [key]: value } : x
      ),
    });
  return (
    <>
      {error && (
        <p role="alert" className="settings-error">
          {error}
        </p>
      )}
      {!draft && (
        <>
          <p>
            已有人工标签只作为局部参考，系统会同时查看一部分未标商品以发现遗漏候选；不会自动清洗或修改原值。
          </p>
          {existing.length > 0 && (
            <details open>
              <summary>继续未完成草案 {existing.length}</summary>
              {existing.map((item) => (
                <div className="source-label-row" key={item.id}>
                  <span>
                    {item.source_header} ·{' '}
                    {{
                      profiled: '待分析',
                      analyzing: '分析中',
                      failed: '失败待重试',
                      review_required: '待审核',
                      needs_answers: '待回答',
                      expansion_recommended: '建议扩样',
                    }[item.status] || item.status}
                  </span>
                  <button onClick={() => resumeDraft(item)}>继续</button>
                </div>
              ))}
            </details>
          )}
          <label>
            已有标签列
            <select value={header} onChange={(e) => loadProfile(e.target.value)}>
              <option value="">请选择</option>
              {availableHeaders.map((h) => (
                <option key={h}>{h}</option>
              ))}
            </select>
          </label>
          {profile && (
            <>
              {profile.adopted && (
                <div className="capability-note">
                  <b>此原列已接入为“{profile.adopted.name}”</b>
                  <p>
                    反推确认后修订现有标签标准，不新增重复列；人工值继续保护，未标或AI结果按新定义更新状态。
                  </p>
                </div>
              )}
              <div className="source-profile">
                <b>
                  {profile.labeled_count} 行已有值 · {profile.blank_count} 行空白（{pct(profile.blank_ratio)}
                  ）
                </b>
                <span>
                  {profile.distinct_count} 个原始值 · {profile.available_image_count} 件有图
                </span>
              </div>
              {profile.image_evidence?.notice && (
                <div className="capability-note">
                  <b>图片证据</b>
                  <p>{profile.image_evidence.notice}</p>
                </div>
              )}
              <details open>
                <summary>自动提取的已有值</summary>
                {profile.human_values.map((x) => (
                  <p key={x.id}>
                    {show(x.value)}：{x.count} 行 · 可用图 {x.image_count}
                  </p>
                ))}
              </details>
              <div className="capability-note">
                <b>程序一致性线索</b>
                <p>
                  疑似分隔符：
                  {Object.keys(profile.separator_counts || {}).length
                    ? Object.entries(profile.separator_counts)
                        .map(([k, v]) => `${show(k)}（${v}个值）`)
                        .join('、')
                    : '未发现'}
                  ；表面同义写法组 {profile.surface_equivalent_groups?.length || 0}；疑似错别字对{' '}
                  {profile.possible_typo_pairs?.length || 0}；单例或多值异常{' '}
                  {profile.anomaly_value_ids?.length || 0}。这些都只供复核，不会清洗原值。
                </p>
              </div>
              <label>
                判断定义与边界
                <textarea
                  value={definition}
                  onChange={(e) => setDefinition(e.target.value)}
                  placeholder="可以自己填写，也可以留空后点击反推定义"
                />
              </label>
              <fieldset>
                <legend>反推使用的数据列</legend>
                <p>系统已按字段用途预选；取消无关列可降低成本。</p>
                {choices
                  .filter((x) => x.id !== header)
                  .map((x) => (
                    <label className="checkline" key={x.id}>
                      <input
                        type="checkbox"
                        checked={fields.includes(x.id)}
                        onChange={() => setFields((v) => toggle(v, x.id))}
                      />
                      {x.name}
                      {x.nonempty != null ? ` · ${x.nonempty} 行有值` : ''}
                      {x.note ? <small>（{x.note}）</small> : null}
                    </label>
                  ))}
              </fieldset>
              <p>首轮最多 24 件：优先覆盖人工值，同时至少三分之一来自未标行；扩样前会另行显示请求量。</p>
              <div className="button-row">
                <button
                  disabled={busy || !header || !fields.length || definition.trim().length < 5}
                  onClick={() => create('manual')}
                >
                  使用人工定义进入审核
                </button>
                <button
                  className="primary"
                  disabled={busy || !header || !fields.length}
                  onClick={() => create('infer')}
                >
                  {busy ? '正在准备…' : '反推定义'}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {draft && draft.status === 'analyzing' && <p>正在分析已标与未标样本。任务可恢复，关闭窗口不会取消。</p>}
      {draft && !standard && draft.status !== 'analyzing' && (
        <div className="capability-note">
          <b>反推任务尚未生成标准草案</b>
          <p>{draft.status === 'failed' ? failureFacts(draft) : '可以继续启动本轮分析。'}</p>
          <div className="button-row">
            <button disabled={busy} onClick={retryAnalyze}>
              继续／重试反推
            </button>
            {draft.recovery?.available && (
              <button disabled={busy} onClick={recover}>
                用已保存的模型输出重建草案（不再请求模型）
              </button>
            )}
            <button disabled={busy} onClick={baseline}>
              生成程序基线草案
            </button>
          </div>
        </div>
      )}
      {draft && standard && draft.status !== 'analyzing' && (
        <>
          <p>
            {draft.profile.labeled_count} 行人工参考 · 已分析 {draft.sampled_product_ids?.length || 0}{' '}
            件（已标 {draft.coverage?.labeled_count || 0}、未标 {draft.coverage?.unlabeled_count || 0}
            ）。模型发现值仍是候选，确认前不会写入任何商品。
          </p>
          {standard.generation?.source === 'program' && (
            <div className="capability-note">
              <b>程序基线 · 未经过模型核验 · 视觉未执行</b>
              <p>此草案仅由程序统计与人工已有值生成，不含模型结论。</p>
            </div>
          )}
          {standard.generation?.recovered_from_attempt && (
            <div className="capability-note">
              <b>已复用本轮保存的模型输出</b>
              <p>未重新请求模型，不产生新费用。</p>
            </div>
          )}
          {standard.generation?.truncated && (
            <div className="capability-note">
              <b>模型输出达到上限，已按可用内容生成草案</b>
              <p>
                缺失区块（{(standard.generation.missing_keys || []).join('、') || '无'}
                ）以程序默认补齐，请重点核对这几部分。
              </p>
            </div>
          )}
          {draft.generated_at && (
            <small>
              生成：{new Date(draft.generated_at).toLocaleString()} · 文本模型{' '}
              {draft.last_models?.text || '未记录'} · 视觉模型 {draft.last_models?.vision || '未使用'} ·
              本轮请求 文本 {draft.attempts?.text_requests ?? '未记录'} / 视觉{' '}
              {draft.attempts?.vision_requests ?? '未记录'} · 证据列{' '}
              {(draft.evidence_fields || [])
                .map((x) => (x === IMAGE ? '商品主图（已导入图片资产）' : x === TEXT ? '文字底稿' : x))
                .join('、')}
            </small>
          )}
          <label>
            标签总定义
            <textarea
              value={standard.target || ''}
              onChange={(e) => setStandard({ ...standard, target: e.target.value })}
            />
          </label>
          <div className="settings-grid">
            <label>
              结果类型
              <select
                value={standard.cardinality || 'unclear'}
                onChange={(e) => setStandard({ ...standard, cardinality: e.target.value })}
              >
                <option value="single">单选</option>
                <option value="multiple">多选</option>
                <option value="unclear">尚不明确</option>
              </select>
            </label>
            <label>
              证据来源
              <select
                value={standard.source || 'both'}
                onChange={(e) => setStandard({ ...standard, source: e.target.value })}
              >
                <option value="image">图片</option>
                <option value="both">文字和图片</option>
                <option value="text">文字</option>
                <option value="manual">仅人工</option>
              </select>
            </label>
          </div>
          {standard.visual_suitability && (
            <div className="capability-note">
              <b>是否适合依据图片判断：{standard.visual_suitability.status}</b>
              <p>{standard.visual_suitability.reason}</p>
            </div>
          )}
          <h4>人工已有值</h4>
          {(standard.observed_human_values || []).map((x, i) => (
            <details key={x.id}>
              <summary>
                {show(x.value)} · {x.count} 行
              </summary>
              <label>
                正向特征
                <textarea
                  value={(x.positive_features || []).join('；')}
                  onChange={(e) => changeObserved(i, 'positive_features', [e.target.value])}
                  onBlur={(e) => changeObserved(i, 'positive_features', split(e.target.value))}
                />
              </label>
              <label>
                排除边界
                <textarea
                  value={(x.exclude || []).join('；')}
                  onChange={(e) => changeObserved(i, 'exclude', [e.target.value])}
                  onBlur={(e) => changeObserved(i, 'exclude', split(e.target.value))}
                />
              </label>
              <Samples ids={x.representative_product_ids} />
            </details>
          ))}
          <h4>从未标样本发现的候选</h4>
          {(standard.model_discovered_candidates || []).length ? (
            (standard.model_discovered_candidates || []).map((x, i) => (
              <div className="source-candidate" key={i}>
                <div>
                  <input
                    aria-label={'候选值' + (i + 1)}
                    value={x.value || ''}
                    onChange={(e) => changeCandidate(i, 'value', e.target.value)}
                  />
                  <select
                    value={x.status || 'tentative'}
                    onChange={(e) => changeCandidate(i, 'status', e.target.value)}
                  >
                    <option value="supported">纳入正式候选</option>
                    <option value="tentative">暂定，继续复核</option>
                    <option value="unresolved">未解决，不接入</option>
                  </select>
                </div>
                <label>
                  正向特征
                  <textarea
                    value={(x.positive_features || []).join('；')}
                    onChange={(e) => changeCandidate(i, 'positive_features', [e.target.value])}
                    onBlur={(e) => changeCandidate(i, 'positive_features', split(e.target.value))}
                  />
                </label>
                <label>
                  排除边界
                  <textarea
                    value={(x.exclude || []).join('；')}
                    onChange={(e) => changeCandidate(i, 'exclude', [e.target.value])}
                    onBlur={(e) => changeCandidate(i, 'exclude', split(e.target.value))}
                  />
                </label>
                <span>证据商品 {(x.supporting_product_ids || []).length}</span>
                <Samples ids={x.supporting_product_ids} />
              </div>
            ))
          ) : (
            <p>本轮没有发现明确的新候选。</p>
          )}
          {(standard.conflicts || []).length > 0 && (
            <details open>
              <summary>待复核冲突 {standard.conflicts.length}</summary>
              {standard.conflicts.map((x, i) => (
                <div key={i}>
                  <p>
                    {x.product_id} · {x.type} · {x.reason}
                  </p>
                  <Samples ids={[x.product_id]} />
                </div>
              ))}
            </details>
          )}
          <details>
            <summary>空白与无法判断的处理</summary>
            <label>
              未知
              <input
                value={standard.unknown_policy || ''}
                onChange={(e) => setStandard({ ...standard, unknown_policy: e.target.value })}
              />
            </label>
            <label>
              不适用
              <input
                value={standard.not_applicable_policy || ''}
                onChange={(e) => setStandard({ ...standard, not_applicable_policy: e.target.value })}
              />
            </label>
            <label>
              图片无法判断
              <input
                value={standard.image_unjudgeable_policy || ''}
                onChange={(e) => setStandard({ ...standard, image_unjudgeable_policy: e.target.value })}
              />
            </label>
          </details>
          {(standard.normalization_suggestions || []).length > 0 && (
            <details>
              <summary>独立的合并/改名/纠错建议（不会自动应用）</summary>
              {standard.normalization_suggestions.map((x, i) => (
                <p key={i}>
                  {show(x.from)} → {show(x.to)} · {x.kind} · {x.reason}
                </p>
              ))}
            </details>
          )}
          {(standard.questions || []).length > 0 && (
            <details open>
              <summary>关键问题（可回答，也可留空跳过；最多三项）</summary>
              {standard.questions.slice(0, 3).map((x, i) => (
                <label key={i}>
                  {i + 1}. {x.question}
                  {(x.options || []).length > 0 && <small> 可参考：{x.options.map(show).join(' / ')}</small>}
                  <input
                    value={answers[i] || ''}
                    onChange={(e) => setAnswers({ ...answers, [i]: e.target.value })}
                    placeholder="输入你的判定；留空即跳过"
                  />
                </label>
              ))}
            </details>
          )}
          {draft.status === 'expansion_recommended' && (
            <div className="capability-note">
              <b>建议补看样本</b>
              <p>
                {estimate
                  ? `新增 ${estimate.product_count} 件、${estimate.image_count} 张图，预计视觉请求 ${estimate.estimated_vision_requests} 次、文本归纳 1 次。`
                  : '正在估算…'}
              </p>
              <button disabled={busy || !estimate?.product_count} onClick={expand}>
                补看样本，最多扩到60件
              </button>
              <label className="checkline">
                <input
                  type="checkbox"
                  checked={acceptLimited}
                  onChange={(e) => setAcceptLimited(e.target.checked)}
                />
                不扩样，接受当前覆盖不足
              </label>
            </div>
          )}
          <div className="button-row">
            <button
              onClick={() => {
                setDraft(null);
                setStandard(null);
              }}
            >
              重新选择
            </button>
            <button
              className="primary"
              disabled={
                busy || !standard.target || (draft.status === 'expansion_recommended' && !acceptLimited)
              }
              onClick={confirm}
            >
              {draft.profile?.adopted ? '确认修订并保护人工值' : '确认接入并保护人工值'}
            </button>
          </div>
        </>
      )}
    </>
  );
}
