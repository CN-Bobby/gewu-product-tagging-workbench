import React, { useCallback, useEffect, useState } from 'react';
import { Activity, ExternalLink, RefreshCw, TrendingUp } from 'lucide-react';
import './rankMonitor.css';

export function RankMonitor({ api }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [frameKey, setFrameKey] = useState(0);
  const [frameReady, setFrameReady] = useState(false);

  const load = useCallback(async () => {
    try {
      const value = await api('/api/rank-monitor/status', undefined, 'GET');
      setStatus(value);
      setError('');
    } catch (e) {
      setError(e.message || '榜单监控状态读取失败');
    }
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  const refresh = () => {
    setFrameReady(false);
    setFrameKey((v) => v + 1);
    load();
  };

  const credential = status?.credential || {};
  const scheduler = status?.scheduler || {};
  const schedulerOff = scheduler.enabled === false;
  const schedulerLabel = schedulerOff
    ? '后台调度已关闭'
    : scheduler.running
      ? '后台调度运行中'
      : '后台调度未启动';
  const dueCount = (status?.due_today || []).length;

  return (
    <main className="rank-monitor-page">
      <header className="rank-monitor-bar">
        <div className="rank-monitor-title">
          <TrendingUp size={17} />
          <h1>榜单监控</h1>
          <span className="rank-pill">
            监控 {status?.active ?? '—'} / {status?.boards ?? '—'} 个榜单
          </span>
          {dueCount > 0 && <span className="rank-pill due">今日待采 {dueCount}</span>}
        </div>
        {!credential.configured && (
          <span className="rank-flag" title="请到 总设置 → SellerSprite 填写密钥">
            缺 SellerSprite 密钥
          </span>
        )}
        <span className="rank-meta" title="后台每天 0:00–8:00 窗口采集当天到期榜单">
          <Activity size={13} />
          {schedulerLabel}
          {status?.next_due && <span> · 下次 {status.next_due}</span>}
          {status?.last_day && <span> · 最近采集 {status.last_day}</span>}
        </span>
        <div className="rank-monitor-actions">
          <button type="button" onClick={refresh}>
            <RefreshCw size={14} />
            刷新
          </button>
          <button
            type="button"
            onClick={() => window.open('/api/rank-monitor/page', '_blank', 'noopener')}
            title="新标签打开完整界面"
          >
            <ExternalLink size={14} />
          </button>
        </div>
      </header>

      {error && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}

      <section className="rank-monitor-frame-wrap">
        {!frameReady && <div className="rank-loading">正在加载榜单监控…</div>}
        <iframe
          key={frameKey}
          className="rank-monitor-frame"
          title="榜单监控工作台"
          src={'/api/rank-monitor/page?v=' + frameKey}
          onLoad={() => setFrameReady(true)}
        />
      </section>
    </main>
  );
}
