import React, { useState } from 'react';
import { api } from '../api';
export function ProjectDispatch({
  selected,
  version,
  data,
  did,
  setArchiveDispatchNotice,
  navigate,
  setNotice,
  handle,
}) {
  const [dispatchMarketplace, setDispatchMarketplace] = useState('US'),
    [dispatchChildOnly, setDispatchChildOnly] = useState(true),
    [dispatchBusy, setDispatchBusy] = useState(false),
    [autoVocPolicy, setAutoVocPolicy] = useState('completed_only');
  const dispatchToProject = async (kind) => {
    if (!selected.length) throw Error('请先勾选要推送的商品行');
    if (selected.length > 100) throw Error('一次最多选择 100 行');
    if (version) throw Error('请切回当前草稿后再创建下游任务');
    if (!data?.dataset?.workspace_id) throw Error('当前数据集没有项目归属，请先关联到项目');
    const taskName = kind === 'keywords' ? '关键词调研' : 'Amazon 评论采集';
    if (
      !window.confirm(
        `将所选 ${selected.length} 行商品推送到 ${taskName}（${dispatchMarketplace} 站）。${dispatchChildOnly ? '仅使用详情链接解析出的子 ASIN。' : ''}继续？`
      )
    )
      return;
    setDispatchBusy(true);
    try {
      const archive = await api(`/api/product-archive/datasets/${did}/ensure-archive`, {
        marketplace: dispatchMarketplace,
      });
      if (String(archive.workspace_id || '') !== String(data.dataset.workspace_id || ''))
        throw Error('当前数据集与项目档案归属不一致');
      if (!archive.mapping_confirmed) {
        setArchiveDispatchNotice(
          '已为当前数据集建立选品档案。请先在本页确认 ASIN 和商品详情链接等字段映射，再返回商品打标页继续推送。'
        );
        navigate(`product-archive/${archive.id}/samples`);
        return;
      }
      setArchiveDispatchNotice('');
      if (kind === 'keywords') {
        const result = await api(`/api/keyword-research/from-product-archive/${archive.id}/runs`, {
          product_ids: selected,
          workspace_id: data.dataset.workspace_id,
          child_only: dispatchChildOnly,
          dispatch: 'enqueue',
        });
        setNotice(`已创建 ${result.runs?.length || 0} 个关键词任务；逐 ASIN 流量矩阵已关闭。`);
      } else {
        const settings = await api('/api/amazon-reviews/settings', undefined, 'GET'),
          model = settings.default_model || settings.defaults?.[0],
          provider = settings.providers?.find((item) => item.name === String(model || '').split('/')[0]),
          credential =
            provider?.primary_credential_id ||
            provider?.credentials?.find((item) => item.enabled && item.authorized)?.id ||
            '';
        if (!model || !credential) throw Error('评论采集缺少已配置并授权的模型 Key，请先完成评论设置');
        const result = await api(`/api/amazon-reviews/from-product-archive/${archive.id}`, {
          product_ids: selected,
          workspace_id: data.dataset.workspace_id,
          child_only: dispatchChildOnly,
          model,
          credential_id: credential,
          auto_voc_policy: autoVocPolicy,
        });
        setNotice(`评论采集任务已创建：${result.id} · ${result.status}`);
      }
    } finally {
      setDispatchBusy(false);
    }
  };

  return (
    <div className="workflow-dispatch-bar">
      <div className="workflow-dispatch-copy">
        <b>数据流转</b>
        <span>已勾选 {selected.length} 行 · 最多 100 行</span>
      </div>
      <label>
        站点
        <select
          aria-label="推送任务站点"
          value={dispatchMarketplace}
          onChange={(e) => setDispatchMarketplace(e.target.value)}
        >
          {['US', 'UK', 'DE', 'CA', 'FR', 'JP', 'IT', 'ES'].map((site) => (
            <option key={site} value={site}>
              {site}
            </option>
          ))}
        </select>
      </label>
      <label className="checkline">
        <input
          type="checkbox"
          checked={dispatchChildOnly}
          onChange={(e) => setDispatchChildOnly(e.target.checked)}
        />
        只推送商品详情链接中的子 ASIN
      </label>
      <label>
        VOC 交接
        <select
          aria-label="评论完成后的 VOC 交接策略"
          value={autoVocPolicy}
          onChange={(e) => setAutoVocPolicy(e.target.value)}
        >
          <option value="completed_only">仅完整成功后自动创建 VOC</option>
          <option value="any_exported">部分失败但有评论时也启动 VOC</option>
        </select>
      </label>
      <div className="grow" />
      <button
        disabled={!selected.length || !!version || dispatchBusy}
        onClick={() => handle(() => dispatchToProject('keywords'))}
      >
        推送关键词调研
      </button>
      <button
        className="primary"
        disabled={!selected.length || !!version || dispatchBusy}
        onClick={() => handle(() => dispatchToProject('reviews'))}
      >
        启动 Amazon 评论采集
      </button>
    </div>
  );
}
