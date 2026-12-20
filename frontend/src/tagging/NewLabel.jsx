import React from 'react';
export function NewLabel({
  name,
  setName,
  definition,
  setDefinition,
  source,
  setSource,
  visualAllowed,
  handle,
  propose,
  data,
  setModal,
}) {
  return (
    <>
      <p>也可在左侧对话描述目标，让 Reasonix 先观察代表主图并完善定义。</p>
      <label>
        中文标签名称
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        判断定义与边界
        <textarea value={definition} onChange={(e) => setDefinition(e.target.value)} />
      </label>
      <label>
        证据来源
        <select value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="text">纯文字</option>
          {visualAllowed && <option value="image">商品主图</option>}
          {visualAllowed && <option value="both">文字和商品主图</option>}
        </select>
      </label>
      <button
        className="primary"
        disabled={!name || definition.length < 5}
        onClick={() =>
          handle(async () => {
            let key = 'tag_' + Date.now();
            await propose([
              {
                kind: 'add',
                definition: { key: key, name, definition, type: 'FACT', source, options: [] },
              },
              {
                kind: 'execute',
                targets: [{ column_id: '$' + key, product_ids: data.rows.map((r) => r.id) }],
                overwrite: false,
                refresh_images: false,
              },
            ]);
            setModal(null);
            setName('');
            setDefinition('');
          })
        }
      >
        生成待确认提案
      </button>
    </>
  );
}
