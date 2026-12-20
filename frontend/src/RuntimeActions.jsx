import React, { useState, useEffect } from 'react';
import { api } from './api';
export function RuntimeActions() {
  const [exitPending, setExitPending] = useState(false);
  const [runtimeStatus, setRuntimeStatus] = useState(null),
    [runtimeStatusError, setRuntimeStatusError] = useState('');
  const refreshRuntimeStatus = async () => {
    try {
      const value = await api('/api/runtime/status', undefined, 'GET');
      setRuntimeStatus(value);
      setRuntimeStatusError('');
      return value;
    } catch (e) {
      setRuntimeStatus(null);
      setRuntimeStatusError(e.message || '运行状态接口暂不可用');
      return null;
    }
  };
  useEffect(() => {
    refreshRuntimeStatus();
  }, []);
  const runtimeLabel = runtimeStatus
    ? `${String(runtimeStatus.profile || '运行状态').toUpperCase()} · ${runtimeStatus.external_effects?.policy || '未知'}`
    : runtimeStatusError
      ? '运行状态不可用'
      : '运行状态读取中';
  const exitWorkbench = async () => {
    if (exitPending || !window.confirm('退出工作台并关闭后台服务？当前运行中的任务会随服务关闭而停止。'))
      return;
    setExitPending(true);
    try {
      await api('/api/runtime/exit', {});
      let checks = 0;
      const poll = setInterval(async () => {
        checks++;
        try {
          const response = await fetch('/api/health', { cache: 'no-store' });
          if (response.ok) return;
        } catch {}
        clearInterval(poll);
        location.replace('about:blank');
      }, 400);
      setTimeout(() => {
        clearInterval(poll);
        if (checks >= 30) {
          setExitPending(false);
          window.alert('已发送关闭指令，但服务仍有响应。请查看 Run Center 状态后再重试。');
        }
      }, 12000);
    } catch (e) {
      setExitPending(false);
      window.alert('关闭服务失败：' + e.message);
    }
  };
  return (
    <div className="topbar-actions">
      <button
        type="button"
        className="dev-badge runtime-badge"
        title="刷新运行状态"
        onClick={refreshRuntimeStatus}
      >
        {runtimeLabel}
      </button>
      <button onClick={() => history.back()} aria-label="返回上一页">
        返回
      </button>
      <button onClick={() => location.reload()} aria-label="刷新页面">
        刷新
      </button>
      <button className="exit-service" onClick={exitWorkbench} disabled={exitPending}>
        {exitPending ? '正在退出…' : '退出服务'}
      </button>
    </div>
  );
}
