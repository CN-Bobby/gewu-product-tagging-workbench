import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ChevronDown, ExternalLink, Play, RefreshCw, Telescope } from 'lucide-react';
import './selectionRadar.css';

function fmtTime(value) {
  if (!value) return '—';
  try {
    return new Date(value).toLocaleString();
  } catch {
    return String(value);
  }
}

function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (!n) return '—';
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

export function SelectionRadar({ api }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [frameKey, setFrameKey] = useState(0);
  const [frameReady, setFrameReady] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const frameRef = useRef(null);
  const panelRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const value = await api('/api/selection-radar/status', undefined, 'GET');
      setStatus(value);
      setError('');
    } catch (e) {
      setError(e.message || '选品雷达状态读取失败');
    }
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!panelOpen) return undefined;
    const close = (event) => {
      if (!panelRef.current?.contains(event.target)) setPanelOpen(false);
    };
    const key = (event) => {
      if (event.key === 'Escape') setPanelOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', key);
    };
  }, [panelOpen]);

  const rebuild = async () => {
    setBusy('rebuild');
    setNotice('正在根据最新候选池重建选品工作台…');
    try {
      const result = await api('/api/selection-radar/rebuild', {}, 'POST');
      if (result.ok === false) throw new Error(result.stderr || '重建失败');
      setNotice('选品工作台已重建');
      setFrameKey((value) => value + 1);
      setFrameReady(false);
      await load();
    } catch (e) {
      setError(e.message || '重建失败');
    } finally {
      setBusy('');
    }
  };

  const runMode = async (mode) => {
    const label =
      { 'weekly-scan': '类目扫描', 'daily-enrich': '候选深挖', 'go-tracker': '立项跟踪' }[mode] || mode;
    setBusy(mode);
    setNotice(`已发起「${label}」，完成后会自动刷新…`);
    try {
      const result = await api('/api/selection-radar/cruise/run/' + mode, {}, 'POST');
      if (result.skipped)
        setNotice(
          `未执行：${result.reason === 'credentials_missing' ? '请先在总设置中配置 SellerSprite 密钥' : result.reason}`
        );
      else if (!result.ok) throw new Error((result.stderr || '').trim() || result.reason || '执行失败');
      else setNotice(`「${label}」已完成`);
      await load();
    } catch (e) {
      setError(e.message || '执行失败');
    } finally {
      setBusy('');
    }
  };

  const cruise = status?.cruise || {};
  const runs = cruise.runs || {};
  const schedule = cruise.schedule || [];
  const credentialsReady = cruise.credentials_ready !== false;
  const decisions = status?.decision_counts || {};
  const pending = status?.pending_review;
  const cruiseOffline = cruise.scheduler_enabled === false;
  const cruiseLabel = cruiseOffline ? '后台调度已关闭' : cruise.running ? '后台调度运行中' : '后台调度未启动';
  const hasFlag = cruise.sorftime_paused || !credentialsReady;

  return (
    <main className="selection-radar-page">
      <header className="selection-radar-bar">
        <div className="selection-radar-title">
          <Telescope size={17} />
          <h1>选品雷达</h1>
          <span className={'radar-pill' + (pending ? ' pending' : '')} title="尚未拍板的候选数">
            {pending == null ? '—' : pending + ' 款待拍板'}
          </span>
        </div>
        {hasFlag && (
          <span
            className="radar-flag"
            title={!credentialsReady ? cruise.credentials_reason : 'Sorftime 月度暂停'}
          >
            {!credentialsReady ? '缺 SellerSprite 密钥' : 'Sorftime 已暂停'}
          </span>
        )}
        <div className="selection-radar-panel-wrap" ref={panelRef}>
          <button
            type="button"
            className={'radar-panel-toggle' + (panelOpen ? ' open' : '')}
            aria-expanded={panelOpen}
            onClick={() => setPanelOpen((v) => !v)}
          >
            <Activity size={14} />
            {cruiseLabel}
            <ChevronDown size={14} />
          </button>
          {panelOpen && (
            <div className="radar-panel" role="dialog" aria-label="候选池概览与后台巡航">
              <section className="radar-panel-stats">
                <div>
                  <span>候选主池</span>
                  <b>{status?.clean_count ?? '—'}</b>
                  <small>
                    US {status?.site_counts?.US ?? '—'} · DE {status?.site_counts?.DE ?? '—'}
                  </small>
                </div>
                <div>
                  <span>已拍板</span>
                  <b>{(decisions.go || 0) + (decisions.watch || 0) + (decisions.kill || 0)}</b>
                  <small>
                    Go {decisions.go || 0} · 观望 {decisions.watch || 0} · 毙掉 {decisions.kill || 0}
                  </small>
                </div>
                <div>
                  <span>排雷拦截</span>
                  <b>{status?.rejected_count ?? '—'}</b>
                  <small>带电漏网 {status?.battery_leaks ?? '—'}</small>
                </div>
                <div>
                  <span>机会组 / 专题</span>
                  <b>{(status?.groups_count ?? '—') + ' / ' + (status?.clusters_count ?? '—')}</b>
                  <small>NEW {status?.new_count ?? '—'} 款待消化</small>
                </div>
                <div>
                  <span>上次刷新</span>
                  <b className="radar-time">{fmtTime(status?.generated_at)}</b>
                  <small>报告 {fmtBytes(status?.report_bytes)}</small>
                </div>
              </section>
              <section className="radar-panel-cruise">
                <div className="cruise-head">
                  <span className={'cruise-state' + (cruise.running ? ' on' : '')}>{cruiseLabel}</span>
                  {cruise.sorftime_paused && <span className="cruise-flag">Sorftime 已暂停</span>}
                  {!credentialsReady && (
                    <span className="cruise-flag warn" title={cruise.credentials_reason}>
                      缺 SellerSprite 密钥（在总设置配置）
                    </span>
                  )}
                  <span className="cruise-quota">
                    每日额度 {cruise.daily_new_target ?? '—'} 款 / {cruise.daily_max_mcp_calls ?? '—'} 次调用
                  </span>
                  <div className="grow" />
                  <div className="cruise-manual">
                    <button
                      type="button"
                      disabled={!!busy || !credentialsReady}
                      onClick={() => runMode('weekly-scan')}
                    >
                      {busy === 'weekly-scan' ? (
                        '扫描中…'
                      ) : (
                        <>
                          <Play size={13} />
                          现在扫描类目
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={!!busy || !credentialsReady}
                      onClick={() => runMode('daily-enrich')}
                    >
                      {busy === 'daily-enrich' ? (
                        '深挖中…'
                      ) : (
                        <>
                          <Play size={13} />
                          现在深挖候选
                        </>
                      )}
                    </button>
                    <button type="button" disabled={!!busy} onClick={() => runMode('go-tracker')}>
                      {busy === 'go-tracker' ? '跟踪中…' : '跟踪已立项'}
                    </button>
                  </div>
                </div>
                <div className="cruise-schedule">
                  {schedule.map((item) => (
                    <span
                      key={item.mode}
                      className={item.enabled ? '' : 'off'}
                      title={item.enabled ? '' : '已在配置中关闭'}
                    >
                      {item.label} ·{' '}
                      {runs[item.mode]
                        ? `${fmtTime(runs[item.mode].at)} ${runs[item.mode].skipped ? '已跳过' : runs[item.mode].ok ? '成功' : '失败'}`
                        : '尚未运行'}
                    </span>
                  ))}
                </div>
              </section>
            </div>
          )}
        </div>
        <div className="selection-radar-actions">
          <button
            type="button"
            onClick={() => {
              setFrameReady(false);
              setFrameKey((v) => v + 1);
              load();
            }}
          >
            <RefreshCw size={14} />
            刷新
          </button>
          <button type="button" className="primary" disabled={!!busy} onClick={rebuild}>
            {busy === 'rebuild' ? '重建中…' : '重建工作台'}
          </button>
          <button
            type="button"
            onClick={() => window.open('/api/selection-radar/report', '_blank', 'noopener')}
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
      {notice && (
        <div className="radar-notice" role="status" onClick={() => setNotice('')}>
          {notice}
        </div>
      )}

      <section className="selection-radar-frame-wrap">
        {!frameReady && <div className="radar-loading">正在加载选品工作台…</div>}
        <iframe
          key={frameKey}
          ref={frameRef}
          className="selection-radar-frame"
          title="选品雷达工作台"
          src={'/api/selection-radar/report?v=' + frameKey}
          onLoad={() => setFrameReady(true)}
        />
      </section>
    </main>
  );
}
