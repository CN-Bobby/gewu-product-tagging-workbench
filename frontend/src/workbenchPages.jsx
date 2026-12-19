import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Compass,
  Images,
  MessagesSquare,
  Search,
  TableProperties,
} from 'lucide-react';
import { ProviderSettings } from './settingsTools';

export function WorkbenchHome({ api, models, buildInfo, onNavigate }) {
  const [summary, setSummary] = useState(null),
    [usage, setUsage] = useState(null),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api('/api/home/summary', undefined, 'GET')
      .then((value) => {
        if (live) setSummary(value);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    api('/api/usage/summary?range=last30&bucket=day', undefined, 'GET')
      .then((value) => {
        if (live) setUsage(value);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const modelConfigured = !!models?.configured,
    keywordConfigured = !!summary?.configuration?.sellersprite?.configured;
  const tagging = summary?.recent_tagging_tasks || [],
    keywords = summary?.recent_keyword_tasks || [],
    xunlongjue = summary?.recent_xunlongjue_runs || [],
    recent = [
      ...tagging.map((item) => ({ ...item, kind: 'tagging' })),
      ...keywords.map((item) => ({ ...item, kind: 'keyword' })),
      ...xunlongjue.map((item) => ({ ...item, kind: 'xunlongjue' })),
    ]
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, 8);
  const tools = [
    ['tagging', '商品打标', '导入商品表，核对标签并批量打标', TableProperties],
    ['keyword', '关键词调研', '输入 ASIN 或榜单，查看流量关键词', Search],
    ['amazon-reviews-voc', '评论采集与 VOC', '采集评论，或分析已有评论表', MessagesSquare],
    ['amazon-scraper', '图片采集', '采集商品主图和副图，生成工作簿', Images],
    ['xunlongjue', '寻龙诀', '从类目榜单扫描市场机会', Compass],
    ['product-archive', '选品档案', '查看市场分析、样本和评论证据', BookOpen],
  ];
  const taskPath = (item) => {
    const id = encodeURIComponent(item.run_id || item.id);
    return item.kind === 'tagging'
      ? 'tagging/job/' + id + '/' + encodeURIComponent(item.dataset_id)
      : item.kind + '/run/' + id;
  };
  const missing = [
    !modelConfigured && '模型',
    !keywordConfigured && 'SellerSprite',
    !summary?.configuration?.xunlongjue?.key_configured && 'Sorftime',
  ].filter(Boolean);
  const labels = {
    done: '已完成',
    completed: '已完成',
    failed: '失败',
    running: '进行中',
    partial_done: '部分完成',
    queued: '排队中',
    created: '已创建',
    paused: '已暂停',
    cancelled: '已取消',
    interrupted: '已中断',
  };
  return (
    <main className="home-page tools-home">
      <header className="home-heading">
        <h1>工作台</h1>
        <button onClick={() => onNavigate('projects')}>
          项目资料 <ArrowUpRight size={14} />
        </button>
      </header>
      {error && (
        <div className="alert" role="alert">
          总览数据暂时无法读取，{error}
        </div>
      )}
      <section className="tool-links" aria-label="工作工具">
        {tools.map(([path, label, description, Icon]) => (
          <button key={path} onClick={() => onNavigate(path)}>
            <Icon size={21} />
            <span>
              <b>{label}</b>
              <small>{description}</small>
            </span>
            <ArrowUpRight size={16} />
          </button>
        ))}
      </section>
      <section className="home-card home-records">
        <h2>最近任务</h2>
        {recent.length ? (
          recent.map((item) => (
            <button
              className="home-recent"
              key={item.kind + (item.id || item.run_id)}
              onClick={() => onNavigate(taskPath(item))}
            >
              <span>{tools.find(([path]) => path === item.kind)?.[1]}</span>
              <b>
                {item.display_name ||
                  item.name ||
                  item.category ||
                  item.dataset_name ||
                  item.title ||
                  item.run_id ||
                  item.id}
              </b>
              <small>{labels[String(item.status).toLowerCase()] || item.status}</small>
              <ArrowUpRight size={14} />
            </button>
          ))
        ) : (
          <p className="home-empty">{summary ? '暂无最近任务' : '正在加载任务…'}</p>
        )}
      </section>
      <footer className="home-management">
        <button onClick={() => onNavigate('settings')}>
          总设置{summary && missing.length ? ' · 待配置 ' + missing.join('、') : ''}
        </button>
        <button onClick={() => onNavigate('usage')}>
          用量统计
          {usage
            ? ' · 近 30 天模型调用 ' + Number(usage.totals?.model_calls || 0).toLocaleString() + ' 次'
            : ''}
        </button>
      </footer>
    </main>
  );
}

export function GlobalSettings({ api, modelSettings, onModels, section, onNavigate }) {
  const [credential, setCredential] = useState(null),
    [secret, setSecret] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [sorftime, setSorftime] = useState({ endpoint: '', key_configured: false }),
    [sorftimeEndpoint, setSorftimeEndpoint] = useState(''),
    [sorftimeKey, setSorftimeKey] = useState(''),
    [sorftimeError, setSorftimeError] = useState(''),
    [sorftimeSaved, setSorftimeSaved] = useState(false),
    [sorftimeBusy, setSorftimeBusy] = useState(false);
  const [brightdata, setBrightdata] = useState({ key_configured: false }),
    [brightdataKey, setBrightdataKey] = useState(''),
    [brightdataError, setBrightdataError] = useState(''),
    [brightdataSaved, setBrightdataSaved] = useState(false),
    [brightdataBusy, setBrightdataBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api('/api/keyword-research/meta', undefined, 'GET')
      .then((value) => {
        if (live) setCredential(value.credential || null);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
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
  const sections = [
    ['models', '大模型 API'],
    ['sellersprite', 'SellerSprite'],
    ['sorftime', 'Sorftime'],
    ['brightdata', 'Bright Data'],
  ];
  return (
    <main className="global-settings-page">
      <header className="home-heading">
        <h1>总设置</h1>
        {section && (
          <button onClick={() => (history.state?.from ? history.back() : onNavigate('settings'))}>
            返回上一页
          </button>
        )}
      </header>
      <nav className="service-links" aria-label="服务配置">
        {sections.map(([id, label]) => (
          <button
            key={id}
            className={section === id ? 'primary' : ''}
            onClick={() => onNavigate('settings/' + id)}
          >
            {label}
          </button>
        ))}
      </nav>
      <section hidden={!!section && section !== 'models'} className="home-card settings-global-card">
        <ProviderSettings
          api={api}
          onSaved={async () => onModels(await api('/api/settings/models', undefined, 'GET'))}
        />
      </section>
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
    </main>
  );
}
