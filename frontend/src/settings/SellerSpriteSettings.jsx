import React, { useState, useEffect } from 'react';
export function SellerSpriteSettings({ api, section }) {
  const [credential, setCredential] = useState(null),
    [secret, setSecret] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api('/api/keyword-research/meta', undefined, 'GET')
      .then((value) => {
        if (live) setCredential(value.credential || null);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const value = await api('/api/keyword-research/credentials', { secret_key: secret });
      setCredential(value);
      setSecret('');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const clear = async () => {
    if (!window.confirm('清除 SellerSprite 本机密钥？')) return;
    setBusy(true);
    setError('');
    try {
      const value = await api('/api/keyword-research/credentials', {}, 'DELETE');
      setCredential(value);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section hidden={!!section && section !== 'sellersprite'} className="home-card sellersprite-settings">
      <div className="home-card-head">
        <div>
          <small>KEYWORD RESEARCH</small>
          <h3>SellerSprite MCP</h3>
        </div>
        <span className={credential?.configured ? 'configured-pill' : 'missing-pill'}>
          {credential?.configured ? '已配置' : '未配置'}
        </span>
      </div>
      <p>关键词调研与选品档案共用此连接。密钥保留在当前本机凭据文件中，不进入任务记录。</p>
      <label className="settings-field">
        <span className="field-label">MCP 密钥</span>
        <input
          aria-label="SellerSprite MCP 密钥"
          type="password"
          autoComplete="new-password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          placeholder="输入新密钥后保存；留空不会更改现有密钥"
        />
      </label>
      {credential?.updated_at && <small>更新于 {new Date(credential.updated_at).toLocaleString()}</small>}
      {error && (
        <p role="alert" className="settings-error">
          {error}
        </p>
      )}
      <div className="button-row">
        <button className="primary" disabled={busy || !secret.trim()} onClick={save}>
          {busy ? '保存中…' : '保存密钥'}
        </button>
        <button disabled={busy || !credential?.configured} onClick={clear}>
          清除密钥
        </button>
      </div>
    </section>
  );
}
