import React, { useState, useEffect } from 'react';
export function BrightDataSettings({ api, section }) {
  const [brightdata, setBrightdata] = useState({ key_configured: false }),
    [brightdataKey, setBrightdataKey] = useState(''),
    [brightdataError, setBrightdataError] = useState(''),
    [brightdataSaved, setBrightdataSaved] = useState(false),
    [brightdataBusy, setBrightdataBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api('/api/settings/brightdata', undefined, 'GET')
      .then((value) => {
        if (live) setBrightdata(value);
      })
      .catch((e) => {
        if (live) setBrightdataError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  const saveBrightdata = async () => {
    setBrightdataBusy(true);
    setBrightdataError('');
    setBrightdataSaved(false);
    try {
      const value = await api('/api/settings/brightdata', { api_key: brightdataKey }, 'PUT');
      setBrightdata(value);
      setBrightdataKey('');
      setBrightdataSaved(true);
    } catch (e) {
      setBrightdataError(e.message);
    } finally {
      setBrightdataBusy(false);
    }
  };
  const clearBrightdata = async () => {
    if (!window.confirm('清除当前本机保存的 Bright Data API Key？')) return;
    setBrightdataBusy(true);
    setBrightdataError('');
    try {
      const value = await api('/api/settings/brightdata', undefined, 'DELETE');
      setBrightdata(value);
      setBrightdataKey('');
    } catch (e) {
      setBrightdataError(e.message);
    } finally {
      setBrightdataBusy(false);
    }
  };
  return (
    <section hidden={!!section && section !== 'brightdata'} className="home-card sellersprite-settings">
      <div className="home-card-head">
        <div>
          <small>AMAZON REVIEWS · OPTIONAL PAID SOURCE</small>
          <h3>Bright Data 评论 API</h3>
        </div>
        <span className={brightdata.key_configured ? 'configured-pill' : 'missing-pill'}>
          {brightdata.key_configured ? '已配置' : '未配置'}
        </span>
      </div>
      <p>
        用于采集 Woot 或 Sorftime 未覆盖的美国站指定 ASIN。每个 ASIN 最多请求 20 条评论；Key
        加密保存在当前本机，不会写入任务或日志。服务商账户的免费额度用完后，后续成功返回的评论可能产生费用。
      </p>
      <label className="settings-field">
        <span className="field-label">API Key</span>
        <input
          aria-label="Bright Data API Key"
          type="password"
          autoComplete="new-password"
          value={brightdataKey}
          onChange={(e) => {
            setBrightdataKey(e.target.value);
            setBrightdataSaved(false);
          }}
          placeholder={brightdata.key_configured ? '已配置；填写新 Key 可替换' : '输入 Bright Data API Key'}
          autoCapitalize="off"
          spellCheck="false"
        />
      </label>
      {brightdataError && (
        <p role="alert" className="settings-error">
          {brightdataError}
        </p>
      )}
      {brightdataSaved && (
        <p role="status" className="settings-saved">
          Bright Data Key 已加密保存
        </p>
      )}
      <div className="button-row">
        <button
          className="primary"
          disabled={brightdataBusy || !brightdataKey.trim()}
          onClick={saveBrightdata}
        >
          {brightdataBusy ? '保存中…' : '保存 Bright Data Key'}
        </button>
        <button disabled={brightdataBusy || !brightdata.key_configured} onClick={clearBrightdata}>
          清除 Bright Data Key
        </button>
      </div>
    </section>
  );
}
