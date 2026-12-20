import React, { useState, useEffect } from 'react';
import {
  TableProperties,
  Search,
  MessagesSquare,
  Images,
  Compass,
  BookOpen,
  ArrowUpRight,
  Telescope,
  TrendingUp,
} from 'lucide-react';
import { ProviderSettings } from './settingsTools';
import { SellerSpriteSettings } from './settings/SellerSpriteSettings';
import { SorftimeSettings } from './settings/SorftimeSettings';
import { BrightDataSettings } from './settings/BrightDataSettings';
import { WorkbenchAgentSettings } from './settings/WorkbenchAgentSettings';
export function WorkbenchHome({ api, models, onNavigate }) {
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
    ['selection-radar', '选品雷达', '每日候选池自动巡航，等你拍板', Telescope],
    ['rank-monitor', '榜单监控', '跟踪 Amazon 榜单排名，按期采集快照', TrendingUp],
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

export function GlobalSettings({ api, onModels, section, onNavigate }) {
  const sections = [
    ['models', '大模型 API'],
    ['sellersprite', 'SellerSprite'],
    ['sorftime', 'Sorftime'],
    ['brightdata', 'Bright Data'],
    ['workbench', '工作台与 Agent'],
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
      <SellerSpriteSettings api={api} section={section} />
      <SorftimeSettings api={api} section={section} />
      <BrightDataSettings api={api} section={section} />
      <WorkbenchAgentSettings api={api} section={section} />
    </main>
  );
}
