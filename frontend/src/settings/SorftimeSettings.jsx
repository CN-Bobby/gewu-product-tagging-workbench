import React, { useState, useEffect } from 'react';
export function SorftimeSettings({ api, section }) {
  const [sorftime, setSorftime] = useState({ endpoint: '', key_configured: false }),
    [sorftimeEndpoint, setSorftimeEndpoint] = useState(''),
    [sorftimeKey, setSorftimeKey] = useState(''),
    [sorftimeError, setSorftimeError] = useState(''),
    [sorftimeSaved, setSorftimeSaved] = useState(false),
    [sorftimeBusy, setSorftimeBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api('/api/settings/sorftime', undefined, 'GET')
      .then((value) => {
        if (live) {
          setSorftime(value);
          setSorftimeEndpoint(value.endpoint || '');
        }
      })
      .catch((e) => {
        if (live) setSorftimeError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  const saveSorftime = async () => {
    setSorftimeBusy(true);
    setSorftimeError('');
    setSorftimeSaved(false);
    try {
      const value = await api(
        '/api/settings/sorftime',
        { endpoint: sorftimeEndpoint, api_key: sorftimeKey },
        'PUT'
      );
      setSorftime(value);
      setSorftimeEndpoint(value.endpoint || '');
      setSorftimeKey('');
      setSorftimeSaved(true);
    } catch (e) {
      setSorftimeError(e.message);
    } finally {
      setSorftimeBusy(false);
    }
  };
  const clearSorftime = async () => {
    if (!window.confirm('清除寻龙诀和 Amazon 评论共用的 Sorftime Key？')) return;
    setSorftimeBusy(true);
    setSorftimeError('');
    try {
      const value = await api('/api/settings/sorftime', undefined, 'DELETE');
      setSorftime(value);
      setSorftimeEndpoint(value.endpoint || '');
      setSorftimeKey('');
    } catch (e) {
      setSorftimeError(e.message);
    } finally {
      setSorftimeBusy(false);
    }
  };
  return (
    <section hidden={!!section && section !== 'sorftime'} className="home-card sellersprite-settings">
      <div className="home-card-head">
        <div>
          <small>REVIEWS &amp; CATEGORY SCAN</small>
          <h3>Sorftime MCP</h3>
        </div>
        <span className={sorftime.key_configured ? 'configured-pill' : 'missing-pill'}>
          {sorftime.key_configured ? '已配置' : '未配置'}
        </span>
      </div>
      <p>Amazon 评论和寻龙诀共用此服务。修改这里会沿用原有 Sorftime 本机配置，不需要重复到业务页面填写。</p>
      <label className="settings-field">
        <span className="field-label">API 地址</span>
        <input
          aria-label="Sorftime API 地址"
          type="url"
          value={sorftimeEndpoint}
          onChange={(e) => {
            setSorftimeEndpoint(e.target.value);
            setSorftimeSaved(false);
          }}
          placeholder="https://…"
        />
      </label>
      <label className="settings-field">
        <span className="field-label">API Key</span>
        <input
          aria-label="Sorftime API Key"
          type="password"
          autoComplete="new-password"
          value={sorftimeKey}
          onChange={(e) => {
            setSorftimeKey(e.target.value);
            setSorftimeSaved(false);
          }}
          placeholder={sorftime.key_configured ? '已配置；留空保留现有 Key' : '输入 Sorftime API Key'}
          autoCapitalize="off"
          spellCheck="false"
        />
      </label>
      {sorftimeError && (
        <p role="alert" className="settings-error">
          {sorftimeError}
        </p>
      )}
      {sorftimeSaved && (
        <p role="status" className="settings-saved">
          Sorftime 连接已保存
        </p>
      )}
      <div className="button-row">
        <button
          className="primary"
          disabled={sorftimeBusy || !sorftimeEndpoint.trim()}
          onClick={saveSorftime}
        >
          {sorftimeBusy ? '保存中…' : '保存 Sorftime 连接'}
        </button>
        <button disabled={sorftimeBusy || !sorftime.key_configured} onClick={clearSorftime}>
          清除 Sorftime Key
        </button>
      </div>
    </section>
  );
}
