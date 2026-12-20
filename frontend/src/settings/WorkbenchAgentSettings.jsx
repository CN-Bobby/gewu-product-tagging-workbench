import React, { useState, useEffect } from 'react';

export function WorkbenchAgentSettings({ api, section }) {
  const [workbench, setWorkbench] = useState(null),
    [dataDir, setDataDir] = useState(''),
    [reasonixPath, setReasonixPath] = useState(''),
    [workbenchError, setWorkbenchError] = useState(''),
    [workbenchNotice, setWorkbenchNotice] = useState(''),
    [workbenchBusy, setWorkbenchBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api('/api/settings/workbench', undefined, 'GET')
      .then((value) => {
        if (live) {
          setWorkbench(value);
          setDataDir(value.data_dir?.data_dir || '');
          setReasonixPath(value.agent?.path || '');
        }
      })
      .catch((e) => {
        if (live) setWorkbenchError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  const saveDataDir = async () => {
    setWorkbenchBusy(true);
    setWorkbenchError('');
    setWorkbenchNotice('');
    try {
      const value = await api(
        '/api/settings/workbench/data-dir',
        { data_dir: dataDir },
        'PUT'
      );
      setWorkbench((current) => ({ ...(current || {}), ...value }));
      setDataDir(value.data_dir?.data_dir || dataDir);
      setWorkbenchNotice('数据目录已保存。重启工作台后生效。');
    } catch (e) {
      setWorkbenchError(e.message);
    } finally {
      setWorkbenchBusy(false);
    }
  };
  const saveReasonix = async () => {
    setWorkbenchBusy(true);
    setWorkbenchError('');
    setWorkbenchNotice('');
    try {
      const agent = await api('/api/settings/workbench/reasonix', { path: reasonixPath }, 'PUT');
      setWorkbench((current) => ({ ...(current || {}), agent }));
      setWorkbenchNotice(
        agent.available ? 'Reasonix 路径已保存，Agent 会话可用。' : '已清除 Reasonix 路径。'
      );
    } catch (e) {
      setWorkbenchError(e.message);
    } finally {
      setWorkbenchBusy(false);
    }
  };
  return (
    <section
      hidden={!!section && section !== 'workbench'}
      className="home-card sellersprite-settings"
    >
      <div className="home-card-head">
        <div>
          <small>WORKBENCH &amp; AGENT</small>
          <h3>工作台与 Agent</h3>
        </div>
        <span className={workbench?.agent?.available ? 'configured-pill' : 'missing-pill'}>
          {workbench?.agent?.available ? 'Agent 可用' : 'Agent 未安装'}
        </span>
      </div>
      <label className="settings-field">
        <span className="field-label">数据目录</span>
        <input
          aria-label="数据目录"
          type="text"
          value={dataDir}
          onChange={(e) => setDataDir(e.target.value)}
          placeholder="例如 D:\数据打标项目\local-dev-data"
        />
      </label>
      <p>
        工作台的数据库、缓存、报告、凭据和巡航数据都保存在这个目录；换机器时带走它即可。
      </p>
      {workbench?.data_dir?.current_data_dir && (
        <small>
          当前进程正在使用：{workbench.data_dir.current_data_dir}
          {workbench.data_dir.restart_required ? ' · 重启后切换' : ''}
        </small>
      )}
      <div className="button-row">
        <button
          className="primary"
          disabled={workbenchBusy || !dataDir.trim()}
          onClick={saveDataDir}
        >
          {workbenchBusy ? '保存中…' : '保存数据目录'}
        </button>
      </div>
      <label className="settings-field">
        <span className="field-label">Reasonix 程序路径（可选）</span>
        <input
          aria-label="Reasonix 程序路径"
          type="text"
          value={reasonixPath}
          onChange={(e) => setReasonixPath(e.target.value)}
          placeholder="例如 D:\数据打标项目\storage\build-tools\reasonix.exe"
        />
      </label>
      <p>
        只有「Agent 会话」和打标对话需要 Reasonix；其余功能不依赖它。留空表示自动查找或不可用。
      </p>
      {workbenchError && (
        <p role="alert" className="settings-error">
          {workbenchError}
        </p>
      )}
      {workbenchNotice && (
        <p role="status" className="settings-saved">
          {workbenchNotice}
        </p>
      )}
      <div className="button-row">
        <button className="primary" disabled={workbenchBusy} onClick={saveReasonix}>
          {workbenchBusy ? '保存中…' : '保存 Agent 设置'}
        </button>
      </div>
    </section>
  );
}
