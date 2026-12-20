/* 05 选品工作台 · V4 老板极简审阅版（100vh 双栏 App · 完全离线 · 0 外网请求） */
(() => {
  'use strict';

  const DATA = window.__WORKBENCH_DATA__ || { meta: {}, items: [], rejected: [], clusters: [] };
  const META = DATA.meta || {};
  const ITEMS = DATA.items || [];
  const REJECTED = DATA.rejected || [];
  const CLUSTERS = DATA.clusters || [];
  const LEAF_INSIGHTS = Array.isArray(DATA.leaf_insights) ? DATA.leaf_insights : [];
  const GROUPS = DATA.groups || [];
  const GROUP_BY_ID = {};
  GROUPS.forEach((g) => { GROUP_BY_ID[g.group_id] = g; });
  const CRUISE = META.cruise || {};
  const T1_HTML = window.__T1_PATCHED_HTML__ || '';
  const STORAGE_KEY = 'amz-daily-workbench:v2';
  const DEFAULT_MONTHS = (META.default_target_months || [9, 10, 11, 12]).slice();
  const RHYTHM = '12月打样改款 → 明年5-6月大货 → 8月入仓 → 9-12月吃旺季';

  const state = {
    activeTab: 'picks',
    siteFilter: 'ALL',
    decisions: {},
    categoryBlacklist: {},
    filters: {
      search: '', decisionState: 'all', aiFilter: '', hideKilled: false,
      priceMin: '', priceMax: '', reviewsMin: '', ratingMin: '', intakeDate: '',
      sort: 'recommended', radarMode: 'none', targetMonths: DEFAULT_MONTHS.slice(),
      evergreenProof: false,
    },
    selectedAsin: null,
    selectedClusterId: null,
    selectedGroupId: null,
    drawerOpen: false,
    drawerTab: 'audit',
    moreOpen: false,
    exportOpen: false,
    galleryIndex: 0,
    chartMode: 'product',
    variantCompare: false,
    lightbox: null,
  };
  const DECISION_STATES = ['all', 'pending', 'go', 'watch', 'kill'];
  const DECISION_STATE_LABEL = { all: '全部', pending: '待审阅', go: '已立项', watch: '观望中', kill: '已淘汰' };
  const DECISION_STATE_ICON = { all: '🗂', pending: '⏳', go: '✅', watch: '🟡', kill: '❌' };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeHttpUrl = (u) => {
    const s = String(u == null ? '' : u).trim();
    return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
  };
  const extAnchor = (url, labelHtml, cls, attrs = '') => {
    const u = safeHttpUrl(url);
    if (!u) return '';
    return '<a class="' + esc(cls || 'ext-link-btn') + '" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer"' + (attrs ? ' ' + attrs : '') + '>' + labelHtml + '</a>';
  };
  const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
  const itemCurrency = (item) => (item && (item.currency || ((item.site || 'US') === 'DE' ? 'EUR' : 'USD'))) || 'USD';
  const fmtMoney = (v, d = 2, currency = 'USD') => {
    if (v == null) return '—';
    const sym = String(currency).toUpperCase() === 'EUR' ? '€' : '$';
    return (Number(v) < 0 ? '-' + sym : sym) + Math.abs(Number(v)).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  };
  const fmtSiteMoney = (item, v, d = 2) => fmtMoney(v, d, itemCurrency(item));
  const fmtNum = (v) => (v == null ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }));
  const fmtCompact = (v, currency = 'USD') => {
    const n = Number(v) || 0;
    const abs = Math.abs(n);
    const sym = String(currency).toUpperCase() === 'EUR' ? '€' : '$';
    if (abs >= 1e6) return sym + (n / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return sym + (n / 1e3).toFixed(abs >= 1e4 ? 0 : 1) + 'k';
    return sym + abs.toFixed(0);
  };
  const fmtSiteCompact = (item, v) => fmtCompact(v, itemCurrency(item));
  const fmtPct = (v, d = 1) => (v == null ? '—' : Number(v).toFixed(d) + '%');
  const fmtSignedPct = (v) => (v == null ? '—' : (Number(v) > 0 ? '+' : '') + Number(v).toFixed(1) + '%');
  const siteFlag = (site) => (String(site || 'US').toUpperCase() === 'DE' ? '🇩🇪' : '🇺🇸');
  const siteShort = (site) => (String(site || 'US').toUpperCase() === 'DE' ? '🇩🇪德站' : '🇺🇸美站');
  const siteLabel = (site) => (String(site || 'US').toUpperCase() === 'DE' ? '🇩🇪 德国站 DE' : '🇺🇸 美国站 US');
  const fmtSalesCn = (n) => {
    if (n == null) return '月销 —';
    const v = Number(n);
    if (v >= 10000) return '月销 ' + (v / 10000).toFixed(2).replace(/\.?0+$/, '') + '万';
    return '月销 ' + fmtNum(v);
  };
  const fmtReviewsCn = (n) => {
    if (n == null) return '—评';
    const v = Number(n);
    if (v >= 10000) return (v / 10000).toFixed(2).replace(/\.?0+$/, '') + '万评';
    return fmtNum(v) + '评';
  };
  const hasNumVal = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const fmtCountPlain = (v) => hasNumVal(v) ? fmtNum(Number(v)) : '—';
  const hasReviewCount = (item) => !!(item && item.review_count !== null && item.review_count !== undefined && item.review_count !== '');
  const cardDataLine = (item) => {
    const base = siteFlag(item.site) + ' ' + fmtSiteMoney(item, item.price) + ' · ' + fmtSalesCn(item.monthly_sales);
    if (hasReviewCount(item)) {
      return base + ' · 评数 ' + fmtCountPlain(item.review_count) + ' · 评分数 ' + fmtCountPlain(item.ratings_count);
    }
    return base + ' · ' + fmtReviewsCn(item.ratings_count);
  };
  const ratingCountTileHtml = (item) => {
    const ratingTxt = item.rating != null ? Number(item.rating).toFixed(1) + '★' : '—';
    const rcTxt = hasReviewCount(item) ? ('评数 ' + fmtCountPlain(item.review_count)) : '评数 —';
    return '<div class="stat-tile rating-count-tile" data-rating-count-tile="1">' +
      '<div class="l">评分 / 评分数 / 评数</div>' +
      '<div class="v">' + ratingTxt + '</div>' +
      '<div class="s"><span data-ratings-count="1">评分数 ' + fmtCountPlain(item.ratings_count) + '</span> · <span data-review-count="' + (hasReviewCount(item) ? '1' : '0') + '">' + rcTxt + '</span></div>' +
      '<div class="s">写入评论 ' + fmtNum(item.reviews_written) + '</div></div>';
  };
  const verdictClass = (v) => (v === 'Go' ? 'go' : v === 'Watch' ? 'watch' : 'nogo');
  const verdictIcon = (v) => (v === 'Go' ? '🟢' : v === 'Watch' ? '🟡' : '🔴');
  const verdictText = (v) => (v === 'Go' ? '🟢 Go' : v === 'Watch' ? '🟡 Watch' : '🔴 NoGo');
  const decisionClass = (dec) => (dec === 'go' ? 'good' : dec === 'watch' ? 'warn' : dec === 'kill' ? 'bad' : '');
  const INTAKE_DATES_DESC = (() => {
    const set = new Set();
    ITEMS.forEach((it) => { if (it.first_seen_date) set.add(String(it.first_seen_date)); });
    return Array.from(set).sort().reverse();
  })();
  const LATEST_INTAKE_DATE = INTAKE_DATES_DESC.length ? INTAKE_DATES_DESC[0] : '';
  // 跨日滚动：当天无新品入池时，把最新一批入池当作「今日新收获」，避免今日批次丢掉微标
  const GENERATED_TODAY_STR = String(META.generated_date || '');
  const TODAY_STR = (GENERATED_TODAY_STR && ITEMS.some((it) => String(it.first_seen_date || '') === GENERATED_TODAY_STR))
    ? GENERATED_TODAY_STR : LATEST_INTAKE_DATE;
  const intakeDatesDescAll = () => {
    const set = new Set(INTAKE_DATES_DESC);
    ITEMS.forEach((it) => { if (it.first_seen_date) set.add(String(it.first_seen_date)); });
    return Array.from(set).sort().reverse();
  };
  const intakeBadgeHtml = (item) => {
    const d = String((item && item.first_seen_date) || '');
    if (!d) return '';
    if (d === TODAY_STR) return '<span class="intake-badge today">今日新收获</span>';
    if (d === LATEST_INTAKE_DATE) return '<span class="intake-badge latest">最新入池</span>';
    return '';
  };

  /* ---------- Storage & decisions ---------- */
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        decisions: state.decisions,
        categoryBlacklist: state.categoryBlacklist,
        targetMonths: state.filters.targetMonths,
        hideKilled: state.filters.hideKilled,
      }));
    } catch (e) { /* offline/file 环境容错 */ }
  }
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.decisions === 'object' && parsed.decisions) state.decisions = parsed.decisions;
      if (parsed && typeof parsed.categoryBlacklist === 'object' && parsed.categoryBlacklist) state.categoryBlacklist = parsed.categoryBlacklist;
      if (parsed && Array.isArray(parsed.targetMonths) && parsed.targetMonths.length) {
        const ms = parsed.targetMonths.map(Number).filter((m) => Number.isInteger(m) && m >= 1 && m <= 12);
        if (ms.length) state.filters.targetMonths = Array.from(new Set(ms)).sort((a, b) => a - b);
      }
      if (parsed && typeof parsed.hideKilled === 'boolean') state.filters.hideKilled = parsed.hideKilled;
    } catch (e) { /* ignore */ }
  }
  function getDecision(asin) {
    const rec = state.decisions[asin];
    return rec ? (rec.decision || null) : null;
  }
  function getNote(asin) {
    const rec = state.decisions[asin];
    return rec && rec.note ? rec.note : '';
  }
  function decisionText(dec) {
    return dec === 'go' ? '🟢 立项 Go' : dec === 'watch' ? '🟡 观望' : dec === 'kill' ? '🔴 淘汰' : '未拍板';
  }
  function setDecision(asin, dec) {
    if (!asin) return;
    const prev = state.decisions[asin] || {};
    const noteEl = $('#decisionNote');
    const note = noteEl ? noteEl.value : (prev.note || '');
    if (prev.decision === dec) {
      state.decisions[asin] = { decision: null, note, updatedAt: new Date().toISOString() };
      toast('已取消拍板标记');
    } else {
      state.decisions[asin] = { decision: dec, note, updatedAt: new Date().toISOString() };
      toast(dec === 'go' ? '已标记 🟢 立项 Go' : dec === 'watch' ? '已标记 🟡 观望' : '已标记 🔴 淘汰（不再推荐）');
    }
    saveState();
    const list = state.activeTab === 'clusters' ? [] : visibleItems();
    if (!list.some((x) => x.asin === state.selectedAsin) && list.length) {
      state.selectedAsin = list[0].asin;
      state.galleryIndex = 0;
    }
    const ws = $('.workspace');
    const keepScroll = ws ? ws.scrollTop : 0;
    renderAll();
    const ws2 = $('.workspace');
    if (ws2 && keepScroll > 0) ws2.scrollTop = keepScroll;
  }

  /* ---------- Season helpers (mirrors engine, used by advanced filter) ---------- */
  function sortedMonths(ms) {
    const arr = (ms || state.filters.targetMonths || DEFAULT_MONTHS).map(Number).filter((m) => m >= 1 && m <= 12);
    return Array.from(new Set(arr)).sort((a, b) => a - b);
  }
  function monthsLabel(ms) {
    return sortedMonths(ms).map((m) => m + '月').join('、');
  }
  function sumCal(profile, months) {
    const cal = (profile && profile.calendar_share_pct) || {};
    return months.reduce((s, m) => s + (Number(cal[String(m)]) || 0), 0);
  }
  function evalTarget(item, monthsArg) {
    const months = sortedMonths(monthsArg || state.filters.targetMonths);
    const p = (item.trend && item.trend.product_profile) || {};
    const c = (item.trend && item.trend.category_profile) || {};
    const prodObs = (p.calendar_observed_months || []).length;
    const ps = sumCal(p, months);
    const cs = sumCal(c, months);
    let heat, basis;
    if (p.reliable && prodObs === 12) { heat = ps; basis = '单品24个月完整趋势'; }
    else if (prodObs >= 4) { heat = 0.65 * ps + 0.35 * cs; basis = '单品趋势数据不足：65% 单品 + 35% 类目'; }
    else { heat = cs; basis = '单品趋势数据不足：改用类目24个月兜底'; }
    const uniform = months.length / 12 * 100;
    const peakCal = prodObs >= 4 ? p.peak_calendar_month : c.peak_calendar_month;
    const peakInTarget = !!peakCal && months.indexOf(Number(peakCal)) >= 0;
    const prodYoy = (typeof p.yoy_growth_pct === 'number') ? p.yoy_growth_pct : null;
    const catYoy = (typeof c.yoy_growth_pct === 'number') ? c.yoy_growth_pct : null;
    const yoy = prodYoy !== null ? prodYoy : catYoy;
    const notDeclining = yoy !== null && yoy >= -5.0;
    const pain = (item.reviews && item.reviews.pain) || {};
    const painCount = Number(pain.cluster_count || 0);
    const reviewHook = (item.reviews && (item.reviews.neg_total || 0) > 0) && (painCount > 0 || !!item.curated);
    const inRadar = !!(notDeclining && reviewHook && (heat >= 38.0 || (peakInTarget && heat >= 33.4)));
    return { inRadar, months, heat: round1(heat), uniform: round1(uniform), basis, yoy, notDeclining, reviewHook, score: round1(heat) };
  }
  function isMomentumBlackHorse(item) {
    const p = (item.trend && item.trend.product_profile) || {};
    return typeof p.yoy_growth_pct === 'number' && p.yoy_growth_pct >= 10;
  }
  function evalPainValue(item) {
    const rating = (typeof item.rating === 'number') ? item.rating : null;
    const pain = (item.reviews && item.reviews.pain) || {};
    const hc = Number(pain.high_conf_count || 0);
    const neg = Number((item.reviews && item.reviews.neg_total) || 0);
    const ratingLow = rating !== null && rating <= 4.3;
    return { inRadar: !!(ratingLow || (hc >= 2 && neg >= 8)), ratingLow, highConfCount: hc, negTotal: neg };
  }

  /* ---------- Filtering / sorting / visibility ---------- */
  function matchesSite(item) {
    if (!state.siteFilter || state.siteFilter === 'ALL') return true;
    return String(item.site || 'US').toUpperCase() === state.siteFilter;
  }
  function itemHay(item) {
    const pain = (item.reviews && item.reviews.pain) || {};
    const tags = (pain.tags || []).concat((pain.clusters || []).map((c) => c.label || ''));
    const hooks = ((item.commercial && item.commercial.action_hooks) || []).map((h) => (h.label || '') + ' ' + (h.suggestion || ''));
    return [item.asin, item.title, item.brand, item.category_root, item.category_path, item.leaf_node_id,
      item.first_seen_date, item.cn_short_name, item.cn_intro, item.usage_context, item.selection_reason,
      ...tags, ...hooks].join(' ').toLowerCase();
  }
  function matchesDecisionState(item) {
    const st = state.filters.decisionState || 'all';
    if (st === 'all') return true;
    const d = getDecision(item.asin);
    if (st === 'pending') return !d;
    if (st === 'go' || st === 'watch' || st === 'kill') return d === st;
    return true;
  }
  function matchesAuxFilters(item) {
    const f = state.filters;
    if (!matchesSite(item)) return false;
    const verdict = item.commercial ? item.commercial.verdict : '';
    if (f.aiFilter && verdict !== f.aiFilter) return false;
    if (f.intakeDate && String(item.first_seen_date || '') !== String(f.intakeDate)) return false;
    if (f.evergreenProof && !item.evergreen_cross_month) return false;
    if (f.radarMode && f.radarMode !== 'none') {
      if (f.radarMode === 'target' && !evalTarget(item).inRadar) return false;
      if (f.radarMode === 'evergreen' && !(item.radar && item.radar.evergreen && item.radar.evergreen.in_evergreen)) return false;
      if (f.radarMode === 'momentum' && !isMomentumBlackHorse(item)) return false;
      if (f.radarMode === 'pain' && !evalPainValue(item).inRadar) return false;
    }
    if (f.search) {
      const q = f.search.trim().toLowerCase();
      if (q && itemHay(item).indexOf(q) < 0) return false;
    }
    if (f.priceMin !== '' && f.priceMin != null && (item.price == null || Number(item.price) < Number(f.priceMin))) return false;
    if (f.priceMax !== '' && f.priceMax != null && (item.price == null || Number(item.price) > Number(f.priceMax))) return false;
    if (f.reviewsMin !== '' && f.reviewsMin != null && (item.ratings_count || 0) < Number(f.reviewsMin)) return false;
    if (f.ratingMin && (item.rating || 0) < Number(f.ratingMin)) return false;
    return true;
  }
  function matchesFilters(item) {
    return matchesAuxFilters(item) && matchesDecisionState(item);
  }
  function decisionStateCounts() {
    // 口径与左栏 100% 严格一致：站点+Tab+入池日期+搜索+更多筛选（除拍板状态本身）=同一基集，
    // 再独立按每个拍板态 buildUnits 后求和；合并组按组内命中款数(hitCount)计（与组卡 🎯 命中 N 款 完全一致）。
    const counts = { all: 0, pending: 0, go: 0, watch: 0, kill: 0 };
    if (state.activeTab === 'clusters') return counts;
    const base = baseItemsRaw();
    const countFor = (st) => buildUnits(base, st).reduce((n, u) => {
      if (st === 'all') return n + ((u.hitAsins && u.hitAsins.length) ? u.hitAsins.length : ((u.members || []).length || 1));
      return n + (Number(u.hitCount) || 0);
    }, 0);
    counts.all = countFor('all');
    ['pending', 'go', 'watch', 'kill'].forEach((st) => { counts[st] = countFor(st); });
    return counts;
  }
  function moreFilterActive() {
    const f = state.filters;
    return !!(f.priceMin !== '' || f.priceMax !== '' || f.reviewsMin !== '' || f.ratingMin !== '' ||
      (f.radarMode && f.radarMode !== 'none') || f.evergreenProof || (f.sort && f.sort !== 'recommended') || f.aiFilter);
  }
  function verdictRank(v) {
    return v === 'Go' ? 0 : v === 'Watch' ? 1 : 2;
  }
  function recommendedCompare(a, b) {
    const ca = a.commercial || {};
    const cb = b.commercial || {};
    const ra = verdictRank(ca.verdict);
    const rb = verdictRank(cb.verdict);
    if (ra !== rb) return ra - rb;
    const sa = Number(ca.total_score || 0);
    const sb = Number(cb.total_score || 0);
    if (sb !== sa) return sb - sa;
    const ma = Number(a.monthly_sales || 0);
    const mb = Number(b.monthly_sales || 0);
    if (mb !== ma) return mb - ma;
    return String(a.asin || '').localeCompare(String(b.asin || ''));
  }
  function sortItemList(arr, sort) {
    if (sort === 'intake_desc') arr.sort((a, b) => {
      const da = String(a.first_seen_date || ''), db = String(b.first_seen_date || '');
      if (da !== db) return db.localeCompare(da);
      const ta = String(a.added_at || ''), tb = String(b.added_at || '');
      if (ta !== tb) return tb.localeCompare(ta);
      return recommendedCompare(a, b);
    });
    else if (sort === 'price_asc') arr.sort((a, b) => (a.price == null ? 1e9 : a.price) - (b.price == null ? 1e9 : b.price));
    else if (sort === 'price_desc') arr.sort((a, b) => (b.price || 0) - (a.price || 0));
    else if (sort === 'rating_desc') arr.sort((a, b) => (b.rating || 0) - (a.rating || 0) || recommendedCompare(a, b));
    else if (sort === 'ratings_desc') arr.sort((a, b) => (b.ratings_count || 0) - (a.ratings_count || 0));
    else if (sort === 'sales_desc') arr.sort((a, b) => (b.monthly_sales || 0) - (a.monthly_sales || 0));
    else if (sort === 'neg_desc') arr.sort((a, b) => ((b.reviews && b.reviews.neg_total) || 0) - ((a.reviews && a.reviews.neg_total) || 0));
    else arr.sort(recommendedCompare);
    return arr;
  }
  function baseItemsRaw() {
    if (state.activeTab === 'clusters') return [];
    return sortItemList(ITEMS.filter((it) => matchesAuxFilters(it)), state.filters.sort);
  }
  function filteredItemsRaw() {
    if (state.activeTab === 'clusters') return [];
    return baseItemsRaw().filter((it) => matchesDecisionState(it));
  }
  function visibleItems() {
    if (state.activeTab === 'clusters') return [];
    let arr = filteredItemsRaw();
    if (state.activeTab === 'picks') {
      arr = arr.filter((it) => !((it.commercial ? it.commercial.verdict : '') === 'NoGo'));
    }
    return arr;
  }
  function buildUnits(raw, decisionState) {
    const stateFiltered = (decisionState || 'all') !== 'all';
    const buckets = {};
    const order = [];
    raw.forEach((it) => {
      const og = it.opportunity_group;
      if (og && og.group_id && GROUP_BY_ID[og.group_id]) {
        if (!buckets[og.group_id]) {
          buckets[og.group_id] = { type: 'group', groupId: og.group_id, group: GROUP_BY_ID[og.group_id], members: [], rep: null };
          order.push(buckets[og.group_id]);
        }
        buckets[og.group_id].members.push(it);
      } else {
        order.push({ type: 'single', item: it, rep: it, members: [it] });
      }
    });
    let units = [];
    order.forEach((u) => {
      if (u.type === 'group') {
        if (stateFiltered) {
          // 拍板状态筛选下：组内任意成员命中即展示整组（含全部成员以便秒切对比），并自动定位到首个命中成员
          const g = u.group;
          const allMembers = groupMembersVisible(g);
          const hitSet = new Set(u.members.filter((m) => {
            const d = getDecision(m.asin) || 'pending';
            return decisionState === 'pending' ? !getDecision(m.asin) : d === decisionState;
          }).map((m) => m.asin));
          const hitMembers = allMembers.filter((m) => hitSet.has(m.asin));
          if (!hitMembers.length) return;
          u.members = allMembers;
          u.hitMembers = hitMembers;
          u.hitAsins = hitMembers.map((m) => m.asin);
          u.hitCount = hitMembers.length;
          u.rep = hitMembers[0];
          units.push(u);
          return;
        }
        if (u.members.length < 2) {
          u.members.forEach((it) => units.push({ type: 'single', item: it, rep: it, members: [it], hitAsins: [it.asin], hitCount: 1 }));
          return;
        }
        u.members = u.members.slice().sort(recommendedCompare);
        u.rep = u.members[0];
        u.hitAsins = u.members.map((m) => m.asin);
        u.hitCount = u.members.length;
        units.push(u);
      } else {
        if (stateFiltered) {
          const dec = getDecision(u.item.asin);
          const hit = decisionState === 'pending' ? !dec : (dec === decisionState);
          if (!hit) return;
        }
        u.hitAsins = [u.item.asin];
        u.hitCount = 1;
        units.push(u);
      }
    });
    const sort = state.filters.sort;
    units.sort((a, b) => {
      if (sort === 'recommended') return recommendedCompare(a.rep, b.rep);
      if (sort === 'intake_desc') {
        const latestOf = (u) => u.members.reduce((best, m) => {
          const d = String(m.first_seen_date || ''), t = String(m.added_at || '');
          return (d > best.d || (d === best.d && t > best.t)) ? { d, t } : best;
        }, { d: '', t: '' });
        const la = latestOf(a), lb = latestOf(b);
        if (la.d !== lb.d) return lb.d.localeCompare(la.d);
        if (la.t !== lb.t) return lb.t.localeCompare(la.t);
        return recommendedCompare(a.rep, b.rep);
      }
      const av = sort === 'price_asc' || sort === 'price_desc' ? (a.rep.price == null ? 1e9 : a.rep.price) : 0;
      const bv = sort === 'price_asc' || sort === 'price_desc' ? (b.rep.price == null ? 1e9 : b.rep.price) : 0;
      if (sort === 'price_asc') return av - bv || recommendedCompare(a.rep, b.rep);
      if (sort === 'price_desc') return (b.rep.price || 0) - (a.rep.price || 0) || recommendedCompare(a.rep, b.rep);
      if (sort === 'rating_desc') return (b.rep.rating || 0) - (a.rep.rating || 0) || recommendedCompare(a.rep, b.rep);
      if (sort === 'ratings_desc') return (b.rep.ratings_count || 0) - (a.rep.ratings_count || 0);
      if (sort === 'sales_desc') return (b.rep.monthly_sales || 0) - (a.rep.monthly_sales || 0);
      if (sort === 'neg_desc') return ((b.rep.reviews && b.rep.reviews.neg_total) || 0) - ((a.rep.reviews && a.rep.reviews.neg_total) || 0);
      return recommendedCompare(a.rep, b.rep);
    });
    if (state.activeTab === 'picks') {
      units = units.filter((u) => u.type === 'single'
        ? ((u.item.commercial ? u.item.commercial.verdict : '') !== 'NoGo')
        : (stateFiltered ? (u.hitMembers || []).some((m) => ((m.commercial ? m.commercial.verdict : '') !== 'NoGo'))
          : u.members.some((m) => ((m.commercial ? m.commercial.verdict : '') !== 'NoGo'))));
    }
    return units;
  }
  function visibleUnits() {
    if (state.activeTab === 'clusters') return [];
    return buildUnits(baseItemsRaw(), state.filters.decisionState || 'all');
  }
  function visibleClusters() {
    const q = (state.filters.search || '').trim().toLowerCase();
    let arr = CLUSTERS.filter((c) => {
      if (state.siteFilter !== 'ALL' && String(c.site || 'US').toUpperCase() !== state.siteFilter) return false;
      if (!q) return true;
      const hay = [c.title, c.category_path, c.cluster_id, (c.brands || []).join(' '), (c.representative_asins || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
    arr = arr.slice().sort((a, b) => {
      const sa = a.status === 'pushed' ? 0 : 1;
      const sb = b.status === 'pushed' ? 0 : 1;
      if (sa !== sb) return sa - sb;
      const sca = Number(a.score || 0);
      const scb = Number(b.score || 0);
      if (scb !== sca) return scb - sca;
      return String(a.cluster_id || '').localeCompare(String(b.cluster_id || ''));
    });
    return arr;
  }
  function ensureSelection(list) {
    if (state.activeTab === 'clusters') {
      const cl = list || visibleClusters();
      if (!cl.length) { state.selectedClusterId = null; return; }
      if (!state.selectedClusterId || !cl.some((c) => c.cluster_id === state.selectedClusterId)) {
        state.selectedClusterId = cl[0].cluster_id;
      }
      return;
    }
    const arr = list || visibleItems();
    if (!arr.length) { state.selectedAsin = null; return; }
    if (!state.selectedAsin || !arr.some((x) => x.asin === state.selectedAsin)) {
      state.selectedAsin = arr[0].asin;
      state.galleryIndex = 0;
      state.chartMode = 'product';
    }
  }
  function ensureSelectionUnits(units) {
    if (!units.length) { state.selectedAsin = null; state.selectedGroupId = null; return; }
    const current = units.find((u) => u.members.some((m) => m.asin === state.selectedAsin));
    if (!current) {
      const u = units[0];
      state.selectedAsin = u.rep.asin;
      state.selectedGroupId = u.type === 'group' ? u.groupId : null;
      state.galleryIndex = 0;
      state.chartMode = 'product';
      return;
    }
    state.selectedGroupId = current.type === 'group' ? current.groupId : null;
    if (current.type === 'group') {
      const hits = current.hitAsins || current.members.map((m) => m.asin);
      const st = state.filters.decisionState || 'all';
      if ((st !== 'all' && !hits.includes(state.selectedAsin)) || !current.members.some((m) => m.asin === state.selectedAsin)) {
        state.selectedAsin = current.rep.asin;
        state.galleryIndex = 0;
        state.chartMode = 'product';
      }
    }
  }
  function selectedItem() {
    if (state.activeTab === 'clusters') return null;
    if (state.selectedAsin) {
      const it = ITEMS.find((x) => x.asin === state.selectedAsin);
      if (it) return it;
    }
    const list = visibleItems();
    return list.length ? list[0] : null;
  }
  function selectedCluster() {
    return CLUSTERS.find((c) => c.cluster_id === state.selectedClusterId) || null;
  }

  /* ---------- Header / filter strip ---------- */
  function renderHeader() {
    $$('#siteSeg label').forEach((lab) => {
      const inp = lab.querySelector('input');
      if (inp) inp.checked = lab.getAttribute('data-site') === state.siteFilter;
    });
    $$('.main-tab').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tab') === state.activeTab));
    const f = state.filters;
    const counts = decisionStateCounts();
    $$('#decisionSeg .dec-seg-btn').forEach((b) => {
      const st = b.getAttribute('data-dec-state') || 'all';
      const on = st === (f.decisionState || 'all');
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      const cnt = b.querySelector('.ds-count');
      if (cnt) cnt.textContent = '(' + (counts[st] || 0) + ')';
    });
    const moreBtn = $('#btnMoreFilters'); if (moreBtn) moreBtn.classList.toggle('active', !!state.moreOpen || moreFilterActive());
    const expBtn = $('#btnExportMenu'); if (expBtn) expBtn.setAttribute('aria-expanded', state.exportOpen ? 'true' : 'false');
    const expMenu = $('#exportMenu'); if (expMenu) expMenu.hidden = !state.exportOpen;
    const morePop = $('#moreFilters'); if (morePop) morePop.hidden = !state.moreOpen;
    let decided = 0;
    ITEMS.forEach((it) => { if (getDecision(it.asin)) decided++; });
    const p = $('#progressInline');
    if (p) p.textContent = '已拍板 ' + decided + ' / ' + ITEMS.length;
  }
  function renderFilters() {
    const f = state.filters;
    const setVal = (id, val) => { const el = $('#' + id); if (el && document.activeElement !== el) el.value = val == null ? '' : val; };
    setVal('searchInput', f.search);
    setVal('priceMin', f.priceMin); setVal('priceMax', f.priceMax);
    setVal('reviewsMin', f.reviewsMin); setVal('ratingMin', f.ratingMin);
    setVal('sortSelect', f.sort); setVal('radarMode', f.radarMode);
    setVal('aiFilter', f.aiFilter || '');
    const dateSel = $('#intakeDateFilter');
    if (dateSel) {
      const counts = {};
      ITEMS.forEach((it) => { if (it.first_seen_date) counts[it.first_seen_date] = (counts[it.first_seen_date] || 0) + 1; });
      const dates = intakeDatesDescAll();
      const sig = dates.map((d) => d + ':' + (counts[d] || 0)).join('|');
      if (dateSel.getAttribute('data-sig') !== sig) {
        dateSel.innerHTML = '<option value="">📅 全部入池日期</option>' +
          dates.map((d) => '<option value="' + esc(d) + '">' + esc(d) + ' (' + (counts[d] || 0) + '款)</option>').join('');
        dateSel.setAttribute('data-sig', sig);
      }
      setVal('intakeDateFilter', f.intakeDate || '');
    }
    const ep = $('#evergreenProofFilter'); if (ep) ep.checked = !!f.evergreenProof;
    const host = $('#monthChips');
    if (host) {
      const active = new Set(f.targetMonths);
      host.innerHTML = Array.from({ length: 12 }, (_, i) => i + 1).map((m) =>
        '<span class="mchip' + (active.has(m) ? ' active' : '') + '" data-month="' + m + '">' + m + '月</span>'
      ).join('');
    }
  }

  /* ---------- Sidebar list ---------- */
  function productCardHtml(item) {
    const c = item.commercial || {};
    const v = c.verdict || '';
    const score = Math.round(Number(c.total_score || 0));
    const pending = !!c.pending_deep_verification;
    const img = item.images && item.images.length ? '<img src="' + item.images[0].data_url + '" alt="' + esc(item.asin) + '" loading="lazy">' : '无图';
    const badges = [];
    badges.push('<span class="vbadge ' + verdictClass(v) + '" title="' + esc(c.verdict_label || verdictText(v)) + '">' + verdictIcon(v) + ' ' + esc(v) + ' ' + score + (pending ? '·待深挖' : '') + '</span>');
    if (c.classic_old_follower) {
      badges.push('<span class="sbadge warn" title="' + esc(c.classic_old_badge || '⏳ 经典老品类跟卖（审慎）') + '">⏳ 经典老品类跟卖</span>');
    } else if (item.is_new) {
      badges.push('<span class="sbadge new">NEW</span>');
    } else {
      badges.push('<span class="sbadge">' + siteFlag(item.site) + ' ' + esc(String(item.site || 'US').toUpperCase()) + '</span>');
    }
    const dec = getDecision(item.asin);
    if (dec) badges.push('<span class="dbadge ' + dec + '" data-decision-badge="1">' + esc(decisionText(dec)) + '</span>');
    const dataLine = cardDataLine(item);
    const cnName = item.cn_short_name || '';
    const cnHook = item.selection_reason || item.cn_intro || '';
    return '<button type="button" class="product-card' + (item.asin === state.selectedAsin ? ' selected' : '') + '" data-asin="' + esc(item.asin) + '" data-site="' + esc(item.site || 'US') + '" data-comm-verdict="' + esc(v) + '" data-decision="' + esc(dec || '') + '"' + (c.classic_old_follower ? ' data-classic-old="1"' : '') + '>' +
      '<div class="pc-thumb">' + img + '</div>' +
      '<div class="pc-body">' +
        (cnName ? '<div class="pc-cn-name" data-cn-short-name="1">' + esc(cnName) + '</div>' : '') +
        '<div class="pc-title">' + esc(item.title || '') + '</div>' +
        (cnHook ? '<div class="pc-cn-hook" data-cn-hook="1" title="' + esc(cnHook) + '">💡 ' + esc(cnHook) + '</div>' : '') +
        '<div class="pc-intake" data-intake-date="' + esc(item.first_seen_date || '') + '">📅 ' + esc(item.first_seen_date || '—') + ' 入池 ' + intakeBadgeHtml(item) + '</div>' +
        '<div class="pc-data">' + esc(dataLine) + '</div>' +
        '<div class="pc-badges">' + badges.join('') + '</div>' +
      '</div></button>';
  }
  function groupCardHtml(u) {
    const g = u.group;
    const rep = u.rep;
    const c = rep.commercial || {};
    const score = Math.round(Number(c.total_score || 0));
    const members = u.members;
    const imgs = members.slice(0, 3).map((m, i) => (m.images && m.images[0])
      ? '<img class="gstack-img gstack-' + i + '" src="' + m.images[0].data_url + '" alt="">' : '').join('');
    const dataLine = cardDataLine(rep);
    const selected = state.selectedGroupId === g.group_id;
    const groupCn = g.group_summary_cn || '';
    const groupDates = Array.from(new Set(members.map((m) => m.first_seen_date).filter(Boolean))).sort();
    const groupLatestDate = groupDates.length ? groupDates[groupDates.length - 1] : '';
    const memberDecs = members.map((m) => getDecision(m.asin));
    const commonDec = memberDecs.length && memberDecs.every((x) => x === memberDecs[0]) ? memberDecs[0] : null;
    const stateFiltered = (state.filters.decisionState || 'all') !== 'all';
    const isHit = stateFiltered && (u.hitCount || 0) > 0;
    const hitHtml = isHit ? ' <span class="hit-badge" data-group-hit="' + esc(String(u.hitCount)) + '">🎯 命中 ' + u.hitCount + ' 款 · ' + esc(DECISION_STATE_LABEL[state.filters.decisionState]) + '</span>' : '';
    return '<button type="button" class="product-card group-card' + (selected ? ' selected' : '') + (isHit ? ' hit' : '') + '" data-group-id="' + esc(g.group_id) + '" data-site="' + esc(g.site) + '"' + (isHit ? ' data-group-hit="' + esc(String(u.hitCount)) + '"' : '') + '>' +
      '<div class="pc-thumb gstack">' + (imgs || '无图') + '</div>' +
      '<div class="pc-body">' +
        '<div class="pc-group-tag">📦 合并讨论 · 共 ' + members.length + ' 款' + hitHtml + '</div>' +
        '<div class="pc-title">' + esc((g.label || '同类机会组') + ' · ' + (rep.title || '')) + '</div>' +
        (groupCn ? '<div class="pc-cn-hook" data-group-summary-cn="1" title="' + esc(groupCn) + '">💡 ' + esc(groupCn) + '</div>' : '') +
        (groupLatestDate ? '<div class="pc-intake" data-intake-date="' + esc(groupLatestDate) + '">📅 ' + esc(groupLatestDate) + ' 入池 ' + intakeBadgeHtml({ first_seen_date: groupLatestDate }) + '</div>' : '') +
        '<div class="pc-data">' + esc(dataLine) + '</div>' +
        '<div class="pc-badges"><span class="vbadge ' + verdictClass(c.verdict) + '" title="' + esc(c.verdict_label || '') + '">' + verdictIcon(c.verdict) + ' ' + esc(c.verdict) + ' ' + score + '</span>' +
        '<span class="sbadge">' + siteFlag(g.site) + ' ' + esc(String(g.site || 'US').toUpperCase()) + '</span>' +
        (commonDec ? '<span class="dbadge ' + commonDec + '" data-decision-badge="1">' + esc(decisionText(commonDec)) + '</span>' : '') + '</div>' +
      '</div></button>';
  }
  function clusterCardHtml(c) {
    const selected = c.cluster_id === state.selectedClusterId;
    const reps = c.representatives || [];
    const img = reps.map((r) => r.image).filter(Boolean)[0];
    const thumb = img ? '<img src="' + img + '" alt="' + esc(c.cluster_id) + '">' : '🔥';
    const tags = [];
    tags.push(c.status === 'pushed' ? '<span class="mini-tag good">已深评估</span>' : '<span class="mini-tag warn">待深挖</span>');
    if (c.verdict) tags.push('<span class="mini-tag ' + (c.verdict === 'Go' ? 'good' : c.verdict === 'Watch' ? 'warn' : 'bad') + '">' + esc(c.verdict_label || c.verdict) + '</span>');
    if (c.pending_deep_verification) tags.push('<span class="mini-tag warn pending-deep-tag">待补评论/属性复核 · 封顶 Watch</span>');
    const bl = state.categoryBlacklist[c.category_key] || (c.category_blacklisted ? { category_blacklisted: true } : null);
    if (bl) tags.push('<span class="mini-tag bad">已整品类拉黑</span>');
    const brands = (c.brands || []).filter((b) => b && b !== 'N/A').slice(0, 4).map((b) => '<span class="cluster-brand-chip">' + esc(b) + '</span>').join('');
    const clusterBs = safeHttpUrl(c.bestseller_url);
    return '<div class="cluster-card' + (selected ? ' selected' : '') + '" role="button" tabindex="0" data-cluster-id="' + esc(c.cluster_id) + '" data-site="' + esc(c.site || 'US') + '">' +
      '<div class="cluster-thumb">' + thumb + '</div>' +
      '<div class="cluster-card-body">' +
        '<div class="cluster-card-head"><div class="cluster-card-title">' + esc(c.title || '') + '</div>' +
        (clusterBs ? '<a class="cluster-bs-link" data-ext-link="cluster-bs" href="' + esc(clusterBs) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达该专题对应 Amazon BS 榜单页">🏆 对应 BS 榜</a>' : '') +
        '</div>' +
        '<div class="cluster-meta">' + siteFlag(c.site) + ' ' + (c.brand_count || 0) + ' 个品牌 · ' + esc((c.category_path || '').split(':').slice(-2).join(' › ')) + '</div>' +
        '<div class="mini-badge-row">' + tags.join('') + '</div>' +
        '<div class="cluster-brands">' + brands + '</div>' +
      '</div></div>';
  }
  function renderProductList() {
    const host = $('#productList');
    if (!host) return;
    if (state.activeTab === 'clusters') {
      const list = visibleClusters();
      host.innerHTML = (list.length ? list.map(clusterCardHtml).join('') : '<div class="sidebar-empty">当前没有赛道专题。</div>') + leafNavHtml();
      return;
    }
    const units = visibleUnits();
    if (!units.length) {
      const st = state.filters.decisionState || 'all';
      const tabName = state.activeTab === 'picks' ? '⭐ 精选推荐' : '📋 全部产品';
      const stTxt = st === 'all' ? '' : (' · 我的拍板「' + DECISION_STATE_ICON[st] + ' ' + DECISION_STATE_LABEL[st] + '」');
      const ops = [];
      if (st !== 'all') ops.push('<button type="button" class="btn primary" id="btnEmptyShowAll" data-dec-state="all">↩️ 一键查看「全部」拍板状态</button>');
      if (state.activeTab === 'picks') ops.push('<button type="button" class="btn" id="btnEmptySwitchAllTab" data-switch-tab="all">📋 切到全部产品</button>');
      host.innerHTML = '<div class="sidebar-empty" id="emptyListState" data-empty-tab="' + esc(state.activeTab) + '" data-empty-decision="' + esc(st) + '">' +
        '当前「' + tabName + '」' + (stTxt ? '<br>+ 我的拍板' + stTxt : '') + ' 下没有产品。' +
        (ops.length ? '<div class="empty-ops">' + ops.join('') + '</div>' : '') +
        '<div class="empty-hint">可清空搜索或「更多筛选 → 重置全部筛选」</div></div>';
      return;
    }
    host.innerHTML = units.map((u) => u.type === 'group' ? groupCardHtml(u) : productCardHtml(u.item)).join('');
  }
  function selectItem(asin) {
    if (!asin) return;
    const item = ITEMS.find((x) => x.asin === asin);
    const gid = (item && item.opportunity_group) ? item.opportunity_group.group_id : null;
    if (state.selectedAsin === asin && state.selectedGroupId === gid) return;
    state.selectedAsin = asin;
    state.selectedGroupId = gid;
    state.galleryIndex = 0;
    state.chartMode = 'product';
    renderAll();
    const sel = $('#productList .product-card.selected, #productList .group-card.selected');
    if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
  }
  function selectGroup(groupId, asin) {
    const g = GROUP_BY_ID[groupId];
    if (!g) return;
    const members = (g.member_asins || []).map((a) => ITEMS.find((x) => x.asin === a && String(x.site || 'US').toUpperCase() === g.site)).filter(Boolean);
    const sorted = members.slice().sort(recommendedCompare);
    let targetAsin = asin || null;
    if (!targetAsin) {
      const stateFiltered = (state.filters.decisionState || 'all') !== 'all';
      const cur = sorted.find((m) => m.asin === state.selectedAsin);
      if (stateFiltered) {
        const hits = sorted.filter((m) => matchesDecisionState(m));
        targetAsin = (cur && hits.some((m) => m.asin === cur.asin)) ? cur.asin : (hits[0] ? hits[0].asin : (sorted[0] ? sorted[0].asin : state.selectedAsin));
      } else {
        targetAsin = cur ? cur.asin : (sorted[0] ? sorted[0].asin : state.selectedAsin);
      }
    }
    state.selectedGroupId = groupId;
    state.selectedAsin = targetAsin;
    state.galleryIndex = 0;
    state.chartMode = 'product';
    renderAll();
  }
  function groupMembersVisible(g) {
    return (g.member_asins || []).map((a) => ITEMS.find((x) => x.asin === a && String(x.site || 'US').toUpperCase() === g.site)).filter(Boolean).sort(recommendedCompare);
  }
  function setGroupDecision(groupId, dec) {
    const g = GROUP_BY_ID[groupId];
    if (!g) return;
    const members = g.member_asins || [];
    const allSame = members.length > 0 && members.every((a) => getDecision(a) === dec);
    const target = allSame ? null : dec;
    members.forEach((a) => {
      const prev = state.decisions[a] || {};
      state.decisions[a] = { decision: target, note: prev.note || '', updatedAt: new Date().toISOString() };
    });
    saveState();
    toast(target ? ('整组已标记 ' + decisionText(target) + '（' + members.length + ' 款）') : '已取消整组拍板标记');
    renderAll();
  }
  function selectCluster(cid) {
    if (!cid) return;
    state.selectedClusterId = cid;
    renderProductList();
    renderWorkspace();
  }

  /* ---------- Trend SVG ---------- */
  function renderTrendSvg(chart, profile) {
    if (!chart || !chart.length) {
      return '<div class="empty-state">无趋势数据（本地未找到该 ASIN 的月度趋势文件，绝不编造曲线）</div>';
    }
    const W = 560, H = 200, L = 44, R = 12, T = 14, B = 28;
    const iw = W - L - R, ih = H - T - B;
    const vals = chart.map((p) => (p.value == null ? 0 : Number(p.value)));
    const maxVal = Math.max(1, ...vals);
    const step = iw / chart.length;
    const parts = [];
    for (let g = 0; g <= 3; g++) {
      const y = T + ih - ih * g / 3;
      parts.push('<line x1="' + L + '" y1="' + y.toFixed(1) + '" x2="' + (W - R) + '" y2="' + y.toFixed(1) + '" stroke="#EEF2F6" stroke-width="1"/>');
      parts.push('<text x="' + (L - 6) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end" font-size="9" fill="#94A3B8">' + Math.round(maxVal * g / 3).toLocaleString('en-US') + '</text>');
    }
    chart.forEach((p, i) => {
      const x = L + i * step + Math.max(1.5, step * 0.14);
      const w = Math.max(2, step * 0.72);
      if (p.missing || p.value == null) return;
      const h = Math.max(1.5, (Number(p.value) / maxVal) * ih);
      const y = T + ih - h;
      const cls = p.partial ? 'bar-partial' : 'bar-complete';
      const fill = p.partial ? '#CBD5E1' : (p.peak ? '#0E9F6E' : '#94A3B8');
      parts.push('<rect class="' + cls + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2" fill="' + fill + '"><title>' + esc(String(p.month || '')) + ' · ' + esc(String(p.value == null ? '—' : p.value)) + (p.partial ? '（未完整月）' : '') + '</title></rect>');
    });
    const first = chart[0] && chart[0].month ? String(chart[0].month) : '';
    const last = chart[chart.length - 1] && chart[chart.length - 1].month ? String(chart[chart.length - 1].month) : '';
    parts.push('<text x="' + L + '" y="' + (H - 8) + '" font-size="9" fill="#94A3B8">' + esc(first) + '</text>');
    parts.push('<text x="' + (W - R) + '" y="' + (H - 8) + '" text-anchor="end" font-size="9" fill="#94A3B8">' + esc(last) + '</text>');
    return '<svg class="trend-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="24 个月销量趋势">' + parts.join('') + '</svg>';
  }

  /* ---------- Product detail (right workspace) ---------- */
  function estimateMargin(item) {
    const pf = item.profit_prefill || {};
    const price = Number(pf.price || item.price || 0);
    const f = Number(pf.fx_eur_usd || 1) || 1;
    if (!price) return { text: '—', sub: '缺少售价' };
    const returnPct = Number(pf.returnRatePct || 8) / 100;
    const rev = price * (1 - returnPct);
    const fx = Number(pf.fx || 7.2) || 7.2;
    const cost = Number(pf.fbaFee || 0) + Number(pf.storageFee || 0) +
      (Number(pf.purchaseRmb || 0) + Number(pf.firstLegRmb || 0) + Number(pf.packagingRmb || 0)) / fx +
      Number(pf.returnExtraLoss || 0) * returnPct +
      rev * (Number(pf.commissionPct || 15) + Number(pf.adRatePct || 12)) / 100;
    const margin = rev - cost;
    const cur = itemCurrency(item);
    const factor = (cur === 'EUR') ? f : 1;
    const marginDisp = margin / factor;
    const pct = margin / price * 100;
    return {
      text: (margin >= 0 ? '≈ ' : '≈ -') + fmtMoney(Math.abs(marginDisp), 2, cur) + ' / 件',
      sub: '毛利率 ' + (pct >= 0 ? '+' : '') + pct.toFixed(1) + '%（沙盘测算）',
    };
  }
  function heroGalleryHtml(item) {
    const imgs = item.images || [];
    const gi = Math.min(state.galleryIndex, Math.max(0, imgs.length - 1));
    if (!imgs.length) {
      return '<div class="gallery-main"><div class="gallery-empty">暂无本地实拍图<br>（如实占位，不编造）</div></div>';
    }
    return '<div class="gallery-main">' +
      '<img id="galleryMain" src="' + imgs[gi].data_url + '" alt="' + esc(item.asin) + ' 实拍主图">' +
      (imgs.length > 1 ? '<button type="button" class="gallery-nav prev" data-gallery="-1" aria-label="上一张">‹</button><button type="button" class="gallery-nav next" data-gallery="1" aria-label="下一张">›</button>' : '') +
      '<span class="gallery-counter" id="galleryCounter">' + (gi + 1) + ' / ' + imgs.length + '</span></div>' +
      '<div class="gallery-thumbs" id="galleryThumbs">' + imgs.map((im, i) =>
        '<button type="button" class="thumb-btn' + (i === gi ? ' active' : '') + '" data-thumb="' + i + '" title="' + esc(im.filename || '') + '"><img src="' + im.data_url + '" alt="图 ' + (i + 1) + '"></button>'
      ).join('') + '</div>';
  }
  function renderJudgeSection(item) {
    const c = item.commercial || {};
    const dims = c.dimensions || {};
    const defs = [
      ['market_size', '① 市场体量够'], ['competition', '② 竞争不过于激烈'], ['differentiation', '③ 有差异化空间'],
    ];
    const cols = defs.map(([key, label]) => {
      const d = dims[key] || {};
      const sc = Number(d.score || 0);
      const cls = sc >= 68 ? 'good' : sc >= 45 ? 'mid' : 'low';
      const fillCls = sc >= 68 ? '' : sc >= 45 ? ' warn' : ' bad';
      const ev = (d.evidence || []).slice(0, 2).map((e) => '<li>' + esc(e.text || '') + '</li>').join('');
      return '<div class="judge-col ' + cls + '" data-dim="' + key + '">' +
        '<div class="jc-head"><div class="jc-title">' + label + '</div><span class="mini-tag ' + (sc >= 68 ? 'good' : sc >= 45 ? 'warn' : 'bad') + '">' + esc(d.grade || '—') + '</span></div>' +
        '<div class="jc-score">' + sc.toFixed(1) + ' <small>/ 100</small></div>' +
        '<div class="bar-track"><div class="bar-fill' + fillCls + '" style="width:' + Math.max(2, Math.min(100, sc)) + '%"></div></div>' +
        '<div class="jc-grade">' + esc(d.summary || '') + '</div>' +
        (ev ? '<ul class="jc-evidence">' + ev + '</ul>' : '') +
        '</div>';
    }).join('');

    const hooks = (c.action_hooks && c.action_hooks.length ? c.action_hooks : [c.hook_1688 || {
      label: '待补评论证据', suggestion: '暂无差评抓手，先补采评论或夜战痛点结论', search_1688: '同款 改进款 源头工厂 打样',
    }]).slice(0, 4);
    const hooksHtml = hooks.map((h) => '<li><strong>' + esc(h.label || '改款抓手') + (h.count ? ' ×' + h.count : '') + '：</strong>' +
      esc(h.suggestion || '') + (h.search_1688 ? '<span class="hook-search">1688: ' + esc(h.search_1688) + '</span>' : '') + '</li>').join('');

    const reviews = (item.reviews && item.reviews.items) || [];
    const reviewHtml = reviews.length ? reviews.map((r) => {
      const star = r.star != null ? Number(r.star) : null;
      const stars = star != null ? '★'.repeat(Math.max(1, Math.round(star))) : '';
      return '<div class="review-card" data-star="' + esc(star == null ? '' : String(star)) + '">' +
        '<div class="review-head">' + (stars ? '<span class="review-stars">' + stars + '</span>' : '') +
        '<span>' + esc(r.date || '') + '</span>' + (r.source ? '<span>· ' + esc(r.source) + '</span>' : '') + '</div>' +
        (r.title ? '<div class="review-title">' + esc(r.title) + '</div>' : '') +
        '<div class="review-text">' + esc(r.content || '') + '</div></div>';
    }).join('') : '<div class="empty-note">' + esc((item.reviews && item.reviews.honesty_line) || '暂无真实差评原声（total=0），不编造') + '</div>';

    return '<section class="card section-card" id="judgeSection">' +
      '<div class="card-head"><div><div class="eyebrow">Commercial Judge · 3 Dimensions</div>' +
      '<h2>三大商业判断 + 1688 改款抓手</h2>' +
      '<div class="sub">' + esc((c.verdict_label || verdictText(c.verdict)) + ' · 综合 ' + Number(c.total_score || 0).toFixed(1) + ' / 100') + '</div></div></div>' +
      '<div class="judge-grid">' + cols + '</div>' +
      '<div class="hooks-reviews">' +
        '<div class="sub-box hooks-box"><h3>🔧 1688 改款抓手</h3><ul class="hook-list">' + hooksHtml + '</ul></div>' +
        '<div class="sub-box reviews-box"><h3>💬 真实买家差评原声（' + ((item.reviews && item.reviews.neg_total) || 0) + ' 条负评）</h3>' +
          '<div class="review-list">' + reviewHtml + '</div></div>' +
      '</div>' +
      '</section>';
  }
  function renderTrendSection(item) {
    const has24 = !!(item.trend && item.trend.has_24m);
    const fullMonths = (item.trend && item.trend.product_profile && item.trend.product_profile.full_months) || 0;
    const p = (item.trend && item.trend.product_profile) || {};
    const c = (item.trend && item.trend.category_profile) || {};
    const chartProfile = state.chartMode === 'category' ? c : p;
    const chartData = state.chartMode === 'category' ? (item.trend && item.trend.category_chart) || [] : (item.trend && item.trend.chart) || [];
    const badgeHtml = has24
      ? '<span class="trend-badge full">24 个月趋势完整</span>'
      : '<span class="trend-badge pending">趋势待补 · 趋势数据不足（仅 ' + fullMonths + ' 个完整月）</span>';
    const stats = [
      ['峰谷比', chartProfile.peak_trough_ratio != null ? Number(chartProfile.peak_trough_ratio).toFixed(2) : '—'],
      ['Q4 占比', chartProfile.q4_share_pct != null ? fmtPct(chartProfile.q4_share_pct) : '—'],
      ['同比 YoY', chartProfile.yoy_growth_pct == null ? '无（<24月）' : fmtSignedPct(chartProfile.yoy_growth_pct)],
      ['完整月数', fullMonths + ' 个月'],
    ].map(([l, v]) => '<span class="mini-metric">' + esc(l) + ' <strong>' + esc(v) + '</strong></span>').join('');
    const bat = item.battery || {};
    const safeTags = (item.season && item.season.tags || []).filter((t) => !(has24 && /趋势待补/.test(t)));
    const tech = [
      ['ASIN / 品牌', item.asin + ' · ' + (item.brand || '—')],
      ['站点 / 币种', siteLabel(item.site) + ' · ' + itemCurrency(item)],
      ['叶子类目', (item.leaf_node_id || '—') + ' · ' + (item.category_path || item.category_root || '—')],
      ['上架日期 / 卖家', (item.launch_date || '—') + ' · ' + (item.seller || '—')],
      ['FBA 费 / 来源', (item.fba_fee != null ? fmtSiteMoney(item, item.fba_fee) : '—') + ' · ' + (item.fba_source || '—')],
      ['月销口径', (item.monthly_sales_source || '—') + (item.monthly_sales ? ' · ' + fmtNum(item.monthly_sales) + ' 件' : '')],
      ['BSR / 子类', (item.bsr_rank != null ? '#' + item.bsr_rank : '—') + (item.sub_rank ? ' · 子类 #' + item.sub_rank : '')],
      ['退货率 / 来源', (item.return_rate_pct != null ? fmtPct(item.return_rate_pct) : '—') + ' · ' + (item.return_rate_source || '—')],
      ['零电池二筛', (bat.badge || '零电池·二筛通过') + (bat.reason ? ' · ' + bat.reason : '')],
      ['来源批次', (item.discovered_in || []).join(' / ') || item.origin || '—'],
      ['季节标签', safeTags.join(' · ') || '—'],
      ['人工复核', item.manual_review || '—'],
    ].map(([k, v]) => '<div class="tech-item"><strong>' + esc(k) + '</strong>' + esc(v) + '</div>').join('');
    const curated = item.curated ? '<div class="curated-box"><strong>03 终审参考：</strong>' + esc(item.curated.headline || '') +
      (item.curated.differentiation ? ' · 差异化：' + esc(item.curated.differentiation) : '') + '</div>' : '';
    return '<section class="card section-card" id="trendSection">' +
      '<div class="trend-head"><div><div class="eyebrow">24-Month Trend</div><h2 style="font-size:16px">24 个月销量趋势与季节画像</h2></div>' + badgeHtml + '</div>' +
      '<div class="trend-stats">' + stats + '</div>' +
      '<div class="trend-toggle"><button type="button" class="' + (state.chartMode === 'product' ? 'active' : '') + '" data-trend-mode="product">单品趋势</button>' +
      '<button type="button" class="' + (state.chartMode === 'category' ? 'active' : '') + '" data-trend-mode="category">类目 24 个月参考</button></div>' +
      '<div class="trend-box" id="trendChart">' + renderTrendSvg(chartData, chartProfile) + '</div>' +
      '<details class="tech-details"><summary>详细技术参数与排雷证据</summary>' +
      '<div class="tech-grid">' + tech + '</div>' + curated + '</details>' +
      '</section>';
  }
  function renderCnBriefCard(item) {
    const pmRaw = item['🧭 PM定性推演'] || item.pm_qualitative || item.pm_qualitative_reasoning || item.pm_deduction || item.pm_analysis || '';
    const pm = (pmRaw && typeof pmRaw === 'object') ? pmRaw : {};
    const pick = (...vals) => {
      for (const v of vals) {
        if (v && String(v).trim()) return String(v).trim();
      }
      return '';
    };
    const cnName = pick(item.cn_short_name, pm.cn_short_name, pm.short_name, pm.name);
    const cnIntro = pick(item.cn_intro, pm.cn_intro, pm.intro, pm.description, typeof pmRaw === 'string' ? pmRaw : '');
    const usage = pick(item.usage_context, pm.usage_context, pm.usage, pm.background);
    const reason = pick(item.selection_reason, pm.selection_reason, pm.reason, pm.why, typeof pmRaw === 'string' ? pmRaw : '');
    if (!cnName && !cnIntro && !usage && !reason) return '';
    const row = (cls, label, text) => text
      ? '<div class="cn-brief-row ' + cls + '"><span class="cn-brief-label">' + label + '</span><span class="cn-brief-text">' + esc(text) + '</span></div>'
      : '';
    return '<section class="cn-brief-card" id="cnBriefCard" data-cn-brief="1" aria-label="一句话看懂为什么选它">' +
      '<div class="cn-brief-head"><span class="cn-brief-title">💡 一句话看懂为什么选它</span>' +
      (cnName ? '<span class="cn-brief-name">' + esc(cnName) + '</span>' : '') + '</div>' +
      row('cn-brief-why', '🔥 为什么选它', reason) +
      row('cn-brief-intro', '📦 产品介绍', cnIntro) +
      row('cn-brief-usage', '🎯 购买背景', usage) +
      '</section>';
  }
  /* ---------- V4.4 Leaf Demand Insight (6 Questions) ---------- */
  const leafKey = (site, node) => String(site || 'US').toUpperCase() + '|' + String(node == null ? '' : node).trim();
  const LEAF_BY_KEY = {};
  LEAF_INSIGHTS.forEach((rec) => {
    if (!rec || typeof rec !== 'object') return;
    LEAF_BY_KEY[leafKey(rec.site, rec.node_id)] = rec;
  });
  function visibleLeafInsights() {
    return LEAF_INSIGHTS.filter((rec) => {
      if (!rec || typeof rec !== 'object') return false;
      const site = String(rec.site || 'US').toUpperCase();
      return state.siteFilter === 'ALL' || state.siteFilter === site;
    });
  }
  function leafInsightData(rec) {
    const ins = (rec && (rec.leaf_demand_insight || rec.insight || rec.demand_insight)) || rec || {};
    const pick = (...xs) => { for (const x of xs) { if (x !== undefined && x !== null && x !== '') return x; } return null; };
    return {
      job: pick(ins.job, ins.what_it_is, ins.what_it_is_zh, ins.job_to_be_done),
      regional: pick(ins.regional_culture, ins.regional_consumption_culture, ins.regional),
      seasonality: pick(ins.seasonality, ins.season),
      matrix: pick(ins.top100_matrix, ins.top100_segments) || [],
      notable: pick(ins.notable_new, ins.obvious_new_opportunities) || [],
      opportunities: pick(ins.opportunities, ins.inferred_demand_opportunities) || [],
    };
  }
  function leafCoverage(rec) {
    const cov = (rec && rec.coverage) || {};
    const scope = (rec && rec.scope) || {};
    const pages = cov.pages_seen != null ? cov.pages_seen : scope.pages;
    const ranks = cov.ranks_seen != null ? cov.ranks_seen : scope.ranks_seen;
    const complete = cov.top100_complete != null ? !!cov.top100_complete : (pages != null && ranks != null && Number(pages) >= 2 && Number(ranks) >= 100);
    let label = cov.label || (complete ? 'Top 100 已覆盖' : (ranks != null ? ('已观测位次 ' + ranks) : 'Top 100 覆盖未验证'));
    return { complete, label, pages, ranks };
  }
  function leafRichHtml(v) {
    if (v == null || v === '') return '<span class="muted">—</span>';
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return esc(String(v));
    if (Array.isArray(v)) {
      if (!v.length) return '<span class="muted">—</span>';
      return '<ul class="leaf-rich-list">' + v.map((x) => '<li>' + leafRichHtml(x) + '</li>').join('') + '</ul>';
    }
    if (typeof v === 'object') {
      const ks = Object.keys(v);
      if (!ks.length) return '<span class="muted">—</span>';
      return '<div class="leaf-kv">' + ks.map((k) => '<div class="leaf-kv-row"><span class="leaf-kv-k">' + esc(k) + '</span><span class="leaf-kv-v">' + leafRichHtml(v[k]) + '</span></div>').join('') + '</div>';
    }
    return esc(String(v));
  }
  function leafMatrixHtml(matrix) {
    let rows = [];
    if (Array.isArray(matrix)) rows = matrix.slice();
    else if (matrix && typeof matrix === 'object') rows = Object.keys(matrix).map((k) => ({ segment: k, detail: matrix[k] }));
    else if (matrix) rows = [{ segment: String(matrix) }];
    if (!rows.length) return '<span class="muted">—</span>';
    return '<div class="leaf-matrix">' + rows.map((r) => {
      if (r == null) return '';
      if (typeof r === 'string' || typeof r === 'number') return '<div class="leaf-matrix-row"><span class="leaf-matrix-seg">' + esc(String(r)) + '</span></div>';
      const seg = r.segment || r.label || r.name || r.title || r.band || '—';
      const parts = [];
      if (r.count != null) parts.push('<span class="leaf-matrix-count">' + esc(String(r.count)) + ' 款</span>');
      if (r.share_pct != null) parts.push('<span class="leaf-matrix-count">' + esc(String(r.share_pct)) + '%</span>');
      const detailVal = r.detail != null ? r.detail : (r.note != null ? r.note : (r.description != null ? r.description : r.desc));
      const detailHtml = detailVal != null ? '<span class="leaf-matrix-detail">' + leafRichHtml(detailVal) + '</span>' : '';
      return '<div class="leaf-matrix-row"><span class="leaf-matrix-seg">' + esc(String(seg)) + '</span>' + parts.join('') + detailHtml + '</div>';
    }).join('') + '</div>';
  }
  function leafNotableHtml(notable, rec) {
    const rows = Array.isArray(notable) ? notable : (notable && typeof notable === 'object' ? [notable] : []);
    if (!rows.length) return '<span class="muted">—</span>';
    return '<div class="leaf-notable-list">' + rows.map((r) => {
      if (!r || typeof r !== 'object') return '';
      const asin = String(r.asin || '').trim().toUpperCase();
      const title = r.title || r.name || '';
      const why = r.why || r.why_notable || r.note || r.reason || '';
      const site = String((rec && rec.site) || 'US').toUpperCase();
      const rawUrl = r.url || r.listing_url || (asin ? ('https://www.amazon.' + (site === 'DE' ? 'de' : 'com') + '/dp/' + asin) : '');
      const url = safeHttpUrl(rawUrl);
      const linkLabel = (title ? esc(title) : esc(asin || 'Amazon 参考')) + (url ? ' ↗' : '');
      const linkHtml = url
        ? '<a class="leaf-new-link" data-ext-link="leaf-notable" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" title="新标签页打开 Amazon 明显新品参考链接">' + linkLabel + '</a>'
        : '<strong>' + esc(title || asin || '—') + '</strong>';
      const meta = [];
      if (asin) meta.push('<code>' + esc(asin) + '</code>');
      if (r.price != null || r.price_usd != null) meta.push('$' + Number(r.price != null ? r.price : r.price_usd).toFixed(2));
      if (r.monthly_sales != null) meta.push('月销 ' + fmtNum(r.monthly_sales));
      if (r.age_days != null) meta.push('上架 ' + esc(String(r.age_days)) + ' 天');
      return '<div class="leaf-notable-item"><div class="leaf-notable-head">' + linkHtml + '</div>' +
        (meta.length ? '<div class="leaf-notable-meta">' + meta.join(' · ') + '</div>' : '') +
        (why ? '<div class="leaf-notable-why">' + esc(why) + '</div>' : '') + '</div>';
    }).join('') + '</div>';
  }
  function leafOpportunitiesHtml(opps) {
    const rows = Array.isArray(opps) ? opps : (opps && typeof opps === 'object' ? [opps] : []);
    if (!rows.length) return '<span class="muted">—</span>';
    return '<div class="leaf-opp-list">' + rows.map((r) => {
      if (!r || typeof r !== 'object') return '';
      const concept = r.concept || r.idea || r.title || r.name || '待立项概念';
      const track = strTrack(r.track);
      const pain = r.pain_point || r.pain || '';
      const rationale = r.rationale || '';
      const price = r.target_price_usd != null ? r.target_price_usd : r.target_price;
      const design = r.differentiation_design || r.design || '';
      const feas = r.feasibility_note || r.feasibility || '';
      return '<div class="leaf-opp-item" data-pm-track="PM定性推演">' +
        '<div class="leaf-opp-head"><strong>' + esc(String(concept)) + '</strong>' +
        '<span class="leaf-pm-badge">PM定性推演</span>' +
        (track && track !== 'PM定性推演' ? '<span class="leaf-track-extra">' + esc(track) + '</span>' : '') + '</div>' +
        (pain ? '<div class="leaf-opp-row"><span>痛点</span>' + esc(String(pain)) + '</div>' : '') +
        (rationale && rationale !== pain ? '<div class="leaf-opp-row"><span>依据</span>' + esc(String(rationale)) + '</div>' : '') +
        (price != null ? '<div class="leaf-opp-row"><span>目标价</span>$' + Number(price).toFixed(2) + '</div>' : '') +
        (design ? '<div class="leaf-opp-row"><span>差异化设计</span>' + esc(String(design)) + '</div>' : '') +
        (feas ? '<div class="leaf-opp-row"><span>落地备注</span>' + esc(String(feas)) + '</div>' : '') +
        '</div>';
    }).join('') + '</div>';
  }
  function strTrack(t) { return t == null ? '' : String(t).trim(); }
  function renderLeafInsightCard(rec, opts = {}) {
    if (!rec || typeof rec !== 'object') return '';
    const site = String(rec.site || 'US').toUpperCase();
    const node = String(rec.node_id || rec.leaf_node_id || '').trim();
    const ins = leafInsightData(rec);
    const cov = leafCoverage(rec);
    const linked = ITEMS.filter((it) => String(it.site || 'US').toUpperCase() === site && String(it.leaf_node_id || '').trim() === node);
    const zeroGo = linked.length === 0;
    const cardId = opts.id || ('leafInsight-' + site + '-' + node + (opts.suffix ? '-' + opts.suffix : ''));
    const bsUrl = safeHttpUrl(rec.bs_url);
    const runId = rec.run_id || '';
    const observed = rec.observed_at || '';
    const scopeTxt = [];
    if (cov.pages != null) scopeTxt.push(cov.pages + ' 页');
    if (cov.ranks != null) scopeTxt.push(cov.ranks + ' 位次');
    return '<details class="leaf-insight-card' + (opts.inline ? ' in-detail' : '') + '" id="' + esc(cardId) + '" data-leaf-insight="1" data-leaf-card="1" data-site="' + esc(site) + '" data-node="' + esc(node) + '"' + (opts.open === false ? '' : ' open') + '>' +
      '<summary class="leaf-insight-summary">' +
        '<span class="leaf-insight-title">🧠 叶节点需求洞察（6 问）</span>' +
        '<span class="leaf-node-chips"><code>' + esc(node || '—') + '</code> <span class="mini-tag navy">' + siteFlag(site) + ' ' + esc(site) + '</span>' +
        '<span class="leaf-coverage-badge ' + (cov.complete ? 'complete' : 'incomplete') + '" data-leaf-coverage="' + (cov.complete ? 'complete' : 'incomplete') + '">' + esc(cov.label) + '</span>' +
        (zeroGo ? '<span class="leaf-zero-badge" data-zero-go-leaf="1">0-Go 叶报告</span>' : '<span class="leaf-linked-badge">关联 ' + linked.length + ' 款</span>') +
        '</span></summary>' +
      '<div class="leaf-insight-body">' +
        '<div class="leaf-insight-meta">叶子 <code>' + esc(node || '—') + '</code> · ' + siteFlag(site) + ' ' + esc(site) + ' · 观测 ' + esc(observed || '—') + (runId ? ' · run ' + esc(runId) : '') + (scopeTxt.length ? ' · ' + esc(scopeTxt.join(' · ')) : '') +
          (bsUrl ? ' · <a class="meta-link" data-ext-link="leaf-bs" href="' + esc(bsUrl) + '" target="_blank" rel="noopener noreferrer" title="新标签页打开对应 BS 榜单">🏆 对应 BS 榜</a>' : '') +
        '</div>' +
        '<div class="leaf-q-grid">' +
          '<div class="leaf-q-card" data-leaf-q="job"><div class="leaf-q-title">① 这类产品是做啥的</div><div class="leaf-q-body">' + leafRichHtml(ins.job) + '</div></div>' +
          '<div class="leaf-q-card" data-leaf-q="regional_culture"><div class="leaf-q-title">② 区域消费文化</div><div class="leaf-q-body">' + leafRichHtml(ins.regional) + '</div></div>' +
          '<div class="leaf-q-card" data-leaf-q="seasonality"><div class="leaf-q-title">③ 季节性</div><div class="leaf-q-body">' + leafRichHtml(ins.seasonality) + '</div></div>' +
          '<div class="leaf-q-card" data-leaf-q="top100_matrix"><div class="leaf-q-title">④ Top 100 细分矩阵</div><div class="leaf-q-body">' + leafMatrixHtml(ins.matrix) + '</div></div>' +
          '<div class="leaf-q-card" data-leaf-q="notable_new"><div class="leaf-q-title">⑤ 明显新品机会</div><div class="leaf-q-body">' + leafNotableHtml(ins.notable, rec) + '</div></div>' +
          '<div class="leaf-q-card leaf-q-wide" data-leaf-q="opportunities"><div class="leaf-q-title">⑥ 🧭 需求视角推演出的潜在商业开发机会</div><div class="leaf-q-body">' + leafOpportunitiesHtml(ins.opportunities) + '</div></div>' +
        '</div>' +
      '</div></details>';
  }
  function renderLeafInsightsSection() {
    const recs = visibleLeafInsights();
    if (!recs.length) return '';
    return '<section class="card section-card leaf-insights-section" id="leafInsightsSection" data-leaf-section="1">' +
      '<div class="card-head"><div><div class="eyebrow">Leaf Demand Insight · 6 Questions</div><h2>🧠 叶节点需求洞察（6 问）</h2>' +
      '<div class="sub">已入库叶节点 ' + recs.length + ' 个（含 0-Go 仅有叶报告叶节点）· 点击每张卡片可折叠/展开</div></div>' +
      '<span class="mini-tag navy">Top 100 覆盖度已标注</span></div>' +
      recs.map((rec) => renderLeafInsightCard(rec)).join('') + '</section>';
  }
  function leafNavHtml() {
    const recs = visibleLeafInsights();
    if (!recs.length) return '';
    return '<div class="leaf-nav-wrap" data-leaf-nav="1"><div class="leaf-nav-title">🧠 叶节点需求洞察（6 问）<span>' + recs.length + '</span></div>' +
      recs.map((rec) => {
        const site = String(rec.site || 'US').toUpperCase();
        const node = String(rec.node_id || '').trim();
        const cov = leafCoverage(rec);
        const ins = leafInsightData(rec);
        const linked = ITEMS.filter((it) => String(it.site || 'US').toUpperCase() === site && String(it.leaf_node_id || '').trim() === node).length;
        return '<button type="button" class="leaf-nav-card" data-leaf-jump="' + esc(site + '|' + node) + '" data-leaf-node="' + esc(node) + '">' +
          '<span class="leaf-nav-top">🧠 <code>' + esc(node) + '</code> ' + siteFlag(site) + (linked === 0 ? ' <span class="leaf-zero-badge">0-Go 叶</span>' : '') + '</span>' +
          '<span class="leaf-nav-job">' + esc(String(ins.job || '查看 6 问推理卡').slice(0, 60)) + '</span>' +
          '<span class="leaf-nav-cov">' + esc(cov.label) + '</span></button>';
      }).join('') + '</div>';
  }
  function leafInsightForItem(item) {
    if (!item) return null;
    const node = String(item.leaf_node_id || '').trim();
    if (!node) return null;
    const site = String(item.site || 'US').toUpperCase();
    return LEAF_BY_KEY[leafKey(site, node)] || null;
  }
  function jumpToLeafInsight(key) {
    const parts = String(key || '').split('|');
    const site = String(parts[0] || 'US').toUpperCase();
    const node = String(parts[1] || '').trim();
    let el = document.getElementById('leafInsight-' + site + '-' + node);
    if (!el) {
      el = Array.from(document.querySelectorAll('[data-leaf-card="1"]')).find((x) => x.getAttribute('data-site') === site && x.getAttribute('data-node') === node) || null;
    }
    if (el) {
      if (el.tagName === 'DETAILS') el.open = true;
      if (el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }
  function openItemLeafInsight() {
    const el = document.getElementById('itemLeafInsight');
    if (!el) return;
    if (el.tagName === 'DETAILS') el.open = true;
    if (el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    const sm = el.querySelector('summary');
    if (sm) { try { sm.focus(); } catch (e) {} }
  }

  /* ---------- V4.4 L2 Deep Dive cards (review_mine + extension_visual_read) ---------- */
  const safeImgSrc = (u) => {
    const s = String(u == null ? '' : u).trim();
    if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) return s;
    if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
    if (/^file:\/\/\/[^\s"'<>]+$/i.test(s)) return s;
    return '';
  };
  function l2BatchDir(item) {
    if (!item) return '';
    const sup = item.patrol07_supplement;
    if (sup && sup.batch_dir) return String(sup.batch_dir);
    if (item.batch_dir) return String(item.batch_dir);
    const bridge = META.patrol07_bridge || {};
    const batches = Array.isArray(bridge.batches) ? bridge.batches : [];
    const runId = String(item.run_id || '').trim();
    const origin = String(item.origin || '');
    const originRun = origin.indexOf('patrol07/') === 0 ? origin.slice('patrol07/'.length) : '';
    const discovered = Array.isArray(item.discovered_in) ? item.discovered_in : [];
    const runs = [];
    if (runId) runs.push(runId);
    if (originRun) runs.push(originRun);
    discovered.forEach((x) => { const sx = String(x || ''); if (sx.indexOf('patrol07:') === 0) runs.push(sx.slice('patrol07:'.length)); });
    for (const rid of runs) {
      if (!rid) continue;
      const hit = batches.find((b) => b && String(b.run_id || '') === rid && b.batch_dir);
      if (hit) return String(hit.batch_dir);
    }
    const rid = runs[0];
    if (rid && bridge.root) return String(bridge.root).replace(/[\\/]+$/, '') + '/' + rid;
    return '';
  }
  function l2EvidenceSrc(item, ev) {
    if (!ev || typeof ev !== 'object') return '';
    for (const k of ['data_url', 'thumbnail_data_url', 'dataUrl', 'image_url', 'url', 'src']) {
      const v = safeImgSrc(ev[k]);
      if (v) return v;
    }
    const ref = String(ev.artifact_ref || '').trim();
    if (!ref) return '';
    const direct = safeImgSrc(ref);
    if (direct) return direct;
    if (ref.indexOf('..') >= 0) return '';
    const bd = l2BatchDir(item);
    if (!bd) return '';
    let full = String(bd).replace(/\\/g, '/').replace(/\/+$/, '') + '/' + ref.replace(/\\/g, '/').replace(/^\/+/, '');
    if (/^[A-Za-z]:\//.test(full)) return 'file:///' + encodeURI(full);
    return 'file:///' + encodeURI(full);
  }
  function l2StatusLabel(status) {
    const s = String(status || '').trim();
    if (s === 'ok') return '✅ ok · 证据齐全';
    if (s === 'insufficient') return '⚠️ insufficient · 证据不足';
    if (s === 'unavailable') return '⛔ unavailable · 不可用';
    if (s === 'paused') return '⏸️ paused · 已暂停';
    if (s === 'not_run') return '⚪ not_run · 未执行';
    return esc(s || '—');
  }
  function l2StatusClass(status) {
    const s = String(status || '').trim();
    return s === 'ok' ? 'good' : s === 'insufficient' ? 'warn' : (s === 'paused' ? 'paused' : 'bad');
  }
  function isHighRiskPain(pp) {
    if (!pp || typeof pp !== 'object') return false;
    if (pp.high_risk === true || pp.is_high_risk === true) return true;
    const sev = String(pp.severity || pp.risk || pp.risk_level || pp.priority || '').toLowerCase();
    if (/(high|critical|severe|高|严重)/.test(sev)) return true;
    const txt = [pp.issue, pp.hypothesis, pp.design_change].join(' ');
    return /(crack|break|leak|mold|mould|fire|shock|injur|unsafe|safety|开裂|断裂|破损|漏水|漏电|发霉|安全|烫伤)/i.test(txt);
  }
  function l2EvidenceThumbsHtml(item, evidence, kind) {
    const evs = Array.isArray(evidence) ? evidence.filter((x) => x && typeof x === 'object') : [];
    if (!evs.length) return '<div class="l2-empty-ev">无有效图证（证据不足）</div>';
    return '<div class="l2-ev-row">' + evs.map((ev, i) => {
      const src = l2EvidenceSrc(item, ev);
      const srcUrl = safeHttpUrl(ev.source_url);
      const cap = (kind === 'review' ? '买家实拍证据' : '趋势图证据') + ' ' + (i + 1) +
        (ev.captured_at ? ' · ' + ev.captured_at : '') + (ev.artifact_ref ? ' · ' + String(ev.artifact_ref).split('/').pop() : '');
      return '<div class="l2-ev-item">' +
        (src ? '<button type="button" class="l2-ev-thumb" data-lightbox-src="' + esc(src) + '" data-lightbox-caption="' + esc(cap) + '" title="点击查看大图" aria-label="查看大图：' + esc(cap) + '"><img src="' + esc(src) + '" alt="' + esc(cap) + '" loading="lazy"></button>'
             : '<div class="l2-ev-broken">图证不可用</div>') +
        '<div class="l2-ev-cap">' +
          (srcUrl ? '<a class="l2-ev-src" href="' + esc(srcUrl) + '" target="_blank" rel="noopener noreferrer" title="新标签页打开图证出处">🔗 图证出处</a>' : '') +
          '<span class="l2-ev-ref">' + esc(String(ev.artifact_ref || '').split('/').pop() || '') + '</span>' +
        '</div></div>';
    }).join('') + '</div>';
  }
  function renderReviewMineCard(item, rm) {
    if (!rm || typeof rm !== 'object' || rm.status === 'not_run') return '';
    const sample = rm.sample || {};
    const kws = Array.isArray(rm.keywords) ? rm.keywords : [];
    const pps = Array.isArray(rm.pain_points) ? rm.pain_points : [];
    const status = String(rm.status || '');
    const sampleTxt = '样本：1–' + (sample.star_max != null ? sample.star_max : 3) + ' 星评论 ' +
      fmtCountPlain(sample.reviews_seen) + ' 条 · 带图评论 ' + fmtCountPlain(sample.photo_reviews_used) +
      ' 条 · 图证 ' + fmtCountPlain(sample.images_used) + ' 张';
    const kwHtml = kws.length
      ? '<div class="l2-kw-row">' + kws.map((kw) => '<span class="l2-kw-chip"><strong>' + esc(String((kw && kw.term) || '—')) + '</strong> ' +
          esc(String(kw && kw.count != null ? kw.count : '—')) + '/' + esc(String(kw && kw.denominator != null ? kw.denominator : '—')) + '</span>').join('') + '</div>'
      : '<div class="l2-empty-line">暂无样本内高频词</div>';
    const painHtml = pps.length
      ? '<div class="l2-pain-list">' + pps.map((pp) => {
          if (!pp || typeof pp !== 'object') return '';
          const hi = isHighRiskPain(pp);
          const st = String(pp.signal_type || '');
          const stLabel = st === 'photo_observed' ? '📷 实拍可见' : (st === 'review_reported' ? '💬 评论自述' : (st || '—'));
          return '<div class="l2-pain' + (hi ? ' high-risk' : '') + '" data-pain-signal="' + esc(st) + '"' + (hi ? ' data-high-risk="1"' : '') + '>' +
            '<div class="l2-pain-head"><span class="l2-pain-issue">' + esc(String(pp.issue || '—')) + '</span>' +
            '<span class="l2-signal ' + (st === 'photo_observed' ? 'photo' : 'reported') + '">' + esc(stLabel) + '</span>' +
            (hi ? '<span class="l2-high-risk-badge">⚠️ 高风险痛点</span>' : '') + '</div>' +
            '<div class="l2-pain-row"><span class="l2-pain-k">可能原因</span><span>' + esc(String(pp.hypothesis || '—')) + '</span></div>' +
            '<div class="l2-pain-row"><span class="l2-pain-k">可改规格/结构</span><span>' + esc(String(pp.design_change || '—')) + '</span></div>' +
            '<div class="l2-pain-row"><span class="l2-pain-k">建议验证</span><span>' + esc(String(pp.validation || '—')) + '</span></div>' +
            (Array.isArray(pp.evidence_refs) && pp.evidence_refs.length ? '<div class="l2-pain-refs">证据：' + pp.evidence_refs.map((r) => '<code>' + esc(String(r)) + '</code>').join(' ') + '</div>' : '') +
            '</div>';
        }).join('') + '</div>'
      : '<div class="l2-empty-line">暂无验证通过的痛点（证据不足或样本未覆盖）</div>';
    return '<details class="l2-card review-mine-card" id="reviewMineCard" data-l2-card="review_mine" data-l2-status="' + esc(status) + '" open>' +
      '<summary class="l2-card-summary">' +
        '<span class="l2-card-title">🔍 差评与买家秀排雷</span>' +
        '<span class="l2-kind-chip">review_mine</span>' +
        '<span class="l2-status-badge ' + l2StatusClass(status) + '">' + l2StatusLabel(status) + '</span>' +
      '</summary>' +
      '<div class="l2-card-body">' +
        '<div class="l2-sample-line">' + sampleTxt + '</div>' +
        (rm.reason ? '<div class="l2-reason">原因：' + esc(String(rm.reason)) + '</div>' : '') +
        '<div class="l2-sub-title">高频词（样本内计数 / 分母）</div>' + kwHtml +
        '<div class="l2-sub-title">差评痛点与 1688 改款抓手</div>' + painHtml +
        '<div class="l2-sub-title">买家实拍证据图（点击看大图）</div>' + l2EvidenceThumbsHtml(item, rm.evidence, 'review') +
        '<div class="l2-limit">可见局限：仅覆盖 1–3 星且带图的去重评论样本；词频为样本内频次，不外推总体缺陷率；图证已裁去头像/姓名等可识别信息，无法看清损坏时按证据不足处理。</div>' +
      '</div></details>';
  }
  function fmtPeakMonthTag(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number' || /^\d+$/.test(String(v))) {
      const n = Number(v);
      return (n >= 1 && n <= 12) ? (n + '月') : String(v);
    }
    const s = String(v).trim();
    const m = s.match(/^(?:\d{4}-)?(\d{1,2})$/);
    if (m) return Number(m[1]) + '月';
    return s;
  }
  function renderExtensionVisualCard(item, ev) {
    if (!ev || typeof ev !== 'object' || ev.status === 'not_run') return '';
    const status = String(ev.status || '');
    const win = ev.window || {};
    const peaks = Array.isArray(ev.peak_months) ? ev.peak_months : [];
    const winTxt = (win.start || win.end || win.months != null)
      ? ((win.start || '—') + ' → ' + (win.end || '—') + (win.months != null ? ' · ' + win.months + ' 个月' : ''))
      : '—';
    const peakHtml = peaks.length
      ? peaks.map((m) => '<span class="l2-peak-chip">' + esc(fmtPeakMonthTag(m)) + '</span>').join('')
      : '<span class="muted">—</span>';
    const conf = ev.confidence != null ? String(ev.confidence) : '—';
    return '<details class="l2-card extension-visual-card" id="extensionVisualCard" data-l2-card="extension_visual_read" data-l2-status="' + esc(status) + '" open>' +
      '<summary class="l2-card-summary">' +
        '<span class="l2-card-title">📈 卖家精灵趋势与季节性视觉</span>' +
        '<span class="l2-kind-chip">extension_visual_read</span>' +
        '<span class="l2-status-badge ' + l2StatusClass(status) + '">' + l2StatusLabel(status) + '</span>' +
        '<span class="l2-conf-badge">置信度 ' + esc(conf) + '</span>' +
      '</summary>' +
      '<div class="l2-card-body">' +
        '<div class="l2-meta-grid">' +
          '<div><span>指标</span><strong>' + esc(ev.metric != null ? String(ev.metric) : '—') + '</strong></div>' +
          '<div><span>时间窗</span><strong>' + esc(winTxt) + '</strong></div>' +
          '<div><span>可见峰值月</span><strong>' + peakHtml + '</strong></div>' +
          '<div><span>置信度</span><strong>' + esc(conf) + '</strong></div>' +
        '</div>' +
        '<div class="l2-trend-grid">' +
          '<div class="l2-trend-box"><div class="l2-trend-label">全年需求走势</div><div>' + esc(ev.demand_trend != null ? String(ev.demand_trend) : '—') + '</div></div>' +
          '<div class="l2-trend-box"><div class="l2-trend-label">价格走势 / 竞争风险</div><div>' + esc(ev.price_trend != null ? String(ev.price_trend) : '—') + '</div></div>' +
          '<div class="l2-trend-box"><div class="l2-trend-label">真实季节性结论</div><div>' + esc(ev.seasonality != null ? String(ev.seasonality) : '—') + '</div></div>' +
        '</div>' +
        (ev.reason ? '<div class="l2-reason">原因：' + esc(String(ev.reason)) + '</div>' : '') +
        '<div class="l2-sub-title">趋势图证据（点击看大图）</div>' + l2EvidenceThumbsHtml(item, ev.evidence, 'chart') +
        '<div class="l2-limit">可见局限：单年度峰值仅作季节性线索，重复峰值结论须存在跨年数据；缺价格轴时价格走势未知；缺失/模糊/部分时间窗/曲线不可区分按原因降级，置信度由证据完整性决定。</div>' +
      '</div></details>';
  }
  function renderL2DeepDiveCards(item) {
    const dd = item && item.l2_deep_dive;
    if (!dd || typeof dd !== 'object') return '';
    const parts = [renderReviewMineCard(item, dd.review_mine), renderExtensionVisualCard(item, dd.extension_visual_read)].filter(Boolean);
    if (!parts.length) return '';
    return '<section class="l2-deep-dive-section" id="l2DeepDiveSection" data-l2-section="1">' +
      '<div class="l2-section-head"><span class="eyebrow">L2 Deep Dive · Computer Use</span><h2>🔬 L2 深度核验双卡</h2>' +
      '<span class="muted">状态 / 样本量 / 图证出处 / 可见局限</span></div>' + parts.join('') + '</section>';
  }

  function renderProductDetail(item) {
    const c = item.commercial || {};
    const dec = getDecision(item.asin);
    const note = getNote(item.asin);
    const mg = estimateMargin(item);
    const priceTxt = item.price != null ? fmtSiteMoney(item, item.price) : '—';
    const ratingTxt = item.rating != null ? Number(item.rating).toFixed(1) + '★' : '—';
    const pendingHtml = c.pending_deep_verification ? '<div class="pending-gate">🛡️ <strong>诚实终裁硬门禁：' +
      esc(c.pending_badge || '待补评论/属性复核 · 封顶 Watch') + '</strong> · 缺少真实 product_content 属性核验或真实买家差评原声，综合裁定最高仅 🟡 Watch（待深挖复核），不误标 Go。' +
      ((c.deep_verification && c.deep_verification.missing && c.deep_verification.missing.length) ? ' 待补：' + esc(c.deep_verification.missing.join(' / ')) : '') + '</div>' : '';
    const legacyHtml = c.legacy_downgraded ? '<div class="pending-gate">🛡️ <strong>V4 精选降级：</strong>' + esc((c.legacy_moat_guard && c.legacy_moat_guard.reason) || '老品/高评/App-Connected 降级 NoGo') + '</div>' : '';
    const classicHtml = c.classic_old_follower ? '<div class="pending-gate classic-gate"><strong>' + esc(c.classic_old_badge || '⏳ 经典老品类跟卖（审慎）') + '：</strong>' +
      esc(((c.classic_old_rule || {}).label || '经典老品类')) + ' · 上架 ' + esc(((c.classic_old_rule || {}).launch_date) || '—') +
      '（' + esc(String(((c.classic_old_rule || {}).listing_age_days != null ? ((c.classic_old_rule || {}).listing_age_days) : '—'))) + ' 天 ≤ ' +
      esc(String(((c.classic_old_rule || {}).max_listing_age_days || 730))) + ' 天）→ 新跟卖同款降级 🟡 Watch 审慎评估（老品类不追高）</div>' : '';
    const listingUrl = safeHttpUrl(item.listing_url);
    const bsUrl = safeHttpUrl(item.bestseller_url);
    const asinHtml = listingUrl
      ? '<a class="meta-link" data-ext-link="asin" href="' + esc(listingUrl) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达 Amazon Listing 页"><code>' + esc(item.asin) + '</code> 🔗</a>'
      : '<code>' + esc(item.asin) + '</code>';
    const leafHtml = (bsUrl && item.leaf_node_id)
      ? '<a class="meta-link" data-ext-link="leaf" href="' + esc(bsUrl) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达对应 Amazon BS 榜单页"><code>' + esc(item.leaf_node_id) + '</code> 🏆</a>'
      : '<code>' + esc(item.leaf_node_id || '—') + '</code>';
    const leafRec = leafInsightForItem(item);
    const heroLinksHtml = (listingUrl || bsUrl || leafRec) ? '<div class="hero-links" id="heroLinks">' +
      (listingUrl ? '<a class="ext-link-btn listing" data-ext-link="listing" href="' + esc(listingUrl) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达 Amazon 产品详情页">🔗 查看 Listing</a>' : '') +
      (bsUrl ? '<a class="ext-link-btn bs" data-ext-link="bestseller" href="' + esc(bsUrl) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达该产品所属末端节点 Best Sellers 榜单">🏆 查看对应 BS 榜</a>' : '') +
      (leafRec ? '<button type="button" class="ext-link-btn leaf-insight-btn" data-item-leaf-jump="1" title="一键查看/展开该单品所属叶节点的 6 问需求洞察">🧠 叶节点 6 问洞察</button>' : '') +
      (item.bestseller_url_note ? '<span class="ext-link-note">' + esc(item.bestseller_url_note) + '</span>' : '') +
      '</div>' : '';
    const intakeLine = '<span class="hero-intake" data-intake-date="' + esc(item.first_seen_date || '') + '">📅 ' + esc(item.first_seen_date || '—') + ' 入池 ' + intakeBadgeHtml(item) + '</span>';
    const stickyBarHtml = '<div class="decision-bar sticky-decision-bar" id="stickyDecisionBar" data-sticky-asin="' + esc(item.asin) + '">' +
      '<span class="sdb-name" title="' + esc(item.cn_short_name || item.title || '') + '">📌 ' + esc(item.cn_short_name || item.asin) + '</span>' +
      '<button type="button" class="dec-btn go' + (dec === 'go' ? ' active' : '') + '" data-dec="go">🟢 立项 Go</button>' +
      '<button type="button" class="dec-btn watch' + (dec === 'watch' ? ' active' : '') + '" data-dec="watch">🟡 观望</button>' +
      '<button type="button" class="dec-btn kill' + (dec === 'kill' ? ' active' : '') + '" data-dec="kill">🔴 淘汰</button>' +
      '<button type="button" class="sandbox-btn sdb-quick" id="btnOpenSandbox" data-open-sandbox="' + esc(item.asin) + '">💰 算利润</button>' +
      (listingUrl ? '<a class="ext-link-btn listing sdb-link" data-ext-link="sticky-listing" href="' + esc(listingUrl) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达 Amazon Listing 页">🔗 Listing</a>' : '') +
      (bsUrl ? '<a class="ext-link-btn bs sdb-link" data-ext-link="sticky-bs" href="' + esc(bsUrl) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达对应 BS 榜单页">🏆 BS榜</a>' : '') +
      '</div>';
    return '<div class="product-stack" id="heroCard">' +
      stickyBarHtml +
      '<div class="card hero-card">' +
      '<div class="hero-media">' + heroGalleryHtml(item) + '</div>' +
      '<div class="hero-info">' +
        '<h1 class="hero-title" id="heroTitle">' + esc(item.title || '') + '</h1>' +
        '<div class="hero-meta">' + siteFlag(item.site) + ' ' + esc(item.brand || '—') + ' · ' + asinHtml + ' · ' +
          esc(item.category_path || item.category_root || '—') + ' · 叶子 ' + leafHtml + ' · ' + esc(itemCurrency(item)) + ' · ' +
          '上架 ' + (item.listing_age_days != null ? esc(String(item.listing_age_days)) + ' 天' : '—') + ' · ' + intakeLine + '</div>' +
        heroLinksHtml +
        renderCnBriefCard(item) +
        '<div class="hero-stats">' +
          '<div class="stat-tile"><div class="l">售价</div><div class="v">' + priceTxt + '</div><div class="s">' + esc(itemCurrency(item)) + ' · 当前售价</div></div>' +
          '<div class="stat-tile"><div class="l">月销估算</div><div class="v">' + (item.monthly_sales ? fmtSalesCn(item.monthly_sales) : '—') + '</div><div class="s">' + esc(item.monthly_sales_source || '第三方估算') + ' · ' + fmtNum(item.monthly_sales) + ' 件</div></div>' +
          ratingCountTileHtml(item) +
          '<div class="stat-tile"><div class="l">预估毛利空间</div><div class="v">' + esc(mg.text) + '</div><div class="s">' + esc(mg.sub) + '</div></div>' +
        '</div>' +
        pendingHtml + legacyHtml + classicHtml +
        '<input id="decisionNote" class="note-input" type="text" value="' + esc(note) + '" placeholder="随手批注：打样要求 / 供应商 / 风险（自动保存）">' +
      '</div></div>' +
      renderJudgeSection(item) +
      renderTrendSection(item) +
      renderL2DeepDiveCards(item) +
      (leafRec ? renderLeafInsightCard(leafRec, { inline: true, id: 'itemLeafInsight', suffix: 'item' }) : '') +
      '</div>';
  }
  function renderClusterDetail(c) {
    if (!c) return '<div class="card empty-state">当前没有可展示的赛道专题。</div>';
    const reps = c.representatives || [];
    const bl = state.categoryBlacklist[c.category_key] || (c.category_blacklisted ? { category_key: c.category_key, category_blacklisted: true } : null);
    const repsImg = reps.map((r) => r.image).filter(Boolean);
    const img = repsImg.length ? repsImg[0] : null;
    const currency = c.currency || ((c.site || 'US') === 'DE' ? 'EUR' : 'USD');
    const rows = reps.map((r) => {
      const i = r.image ? '<img src="' + r.image + '" alt="' + esc(r.asin || '') + '">' : '—';
      const repListing = safeHttpUrl(r.listing_url || ((String(r.asin || '').length === 10) ? ('https://www.amazon.' + (String(c.site || 'US').toUpperCase() === 'DE' ? 'de' : 'com') + '/dp/' + String(r.asin)) : ''));
      return '<tr>' +
        '<td>' + i + '</td>' +
        '<td><strong>' + esc(r.brand || '—') + '</strong></td>' +
        '<td class="ct-title">' + esc(r.title || '') + '<div class="muted" style="font-size:10px">' + esc(r.asin || '') +
          (repListing ? ' <a class="row-ext-link" data-ext-link="cluster-listing" href="' + esc(repListing) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达 Amazon Listing 页">🔗 Listing</a>' : '') +
        '</div></td>' +
        '<td>' + (r.price != null ? fmtMoney(r.price, 2, currency) : '—') + '</td>' +
        '<td>' + (r.rating != null ? Number(r.rating).toFixed(1) + '★' : '—') + '</td>' +
        '<td>' + fmtNum(r.ratings) + '</td>' +
        '<td>' + fmtNum(r.units) + '</td>' +
        '<td>' + esc(r.verdict || (r.pending_deep_verification ? 'Watch' : '—')) + '</td>' +
        '</tr>';
    }).join('');
    const pendingGate = c.pending_deep_verification
      ? '<div class="pending-gate">🛡️ <strong>诚实终裁硬门禁：' + esc(c.pending_badge || '待补评论/属性复核 · 封顶 Watch') + '</strong> · 专题成员含未深挖线索，专题裁定最高封顶 🟡 Watch（待深挖复核）' + (c.raw_verdict ? '（原始夜战裁定 ' + esc(c.raw_verdict) + '）' : '') + '。</div>' : '';
    const badges = [
      '<span class="mini-tag navy">' + siteLabel(c.site || 'US') + '</span>',
      c.verdict ? '<span class="mini-tag ' + (c.verdict === 'Go' ? 'good' : c.verdict === 'Watch' ? 'warn' : 'bad') + '">' + esc(c.verdict_label || c.verdict) + '</span>' : '',
      c.pending_deep_verification ? '<span class="mini-tag warn pending-deep-tag">待补评论/属性复核 · 封顶 Watch</span>' : '',
      '<span class="mini-tag neutral">' + (c.brand_count || 0) + ' 个品牌 · ' + reps.length + ' 款代表新品</span>',
      bl ? '<span class="mini-tag bad">已整品类拉黑 · ' + (c.cooldown_days || 60) + ' 天冷却</span>' : '',
    ].join('');
    const commonPain = (c.common_pain && c.common_pain.length)
      ? '<div class="mini-badge-row" style="margin-top:6px">' + c.common_pain.map((x) => '<span class="mini-tag purple">' + esc(x.label) + ' × ' + x.count + '</span>').join('') + '</div>' : '';
    const clusterBs = safeHttpUrl(c.bestseller_url);
    const clusterListing = safeHttpUrl(c.listing_url);
    return '<div class="card hero-card">' +
      '<div class="hero-media"><div class="gallery-main">' + (img ? '<img src="' + img + '" alt="' + esc(c.cluster_id) + '">' : '<div class="gallery-empty">🔥 品类机会专题</div>') + '</div>' +
        '<div class="cluster-brands" style="margin-top:8px">' + (c.brands || []).slice(0, 8).map((b) => '<span class="cluster-brand-chip">' + esc(b) + '</span>').join('') + '</div></div>' +
      '<div class="hero-info">' +
        '<div class="mini-badge-row">' + badges + '</div>' +
        '<h1 class="hero-title" id="heroTitle">' + esc(c.title || '') + '</h1>' +
        '<div class="hero-meta">专题 <code>' + esc(c.cluster_id) + '</code> · 叶子 <code>' + esc(c.leaf_node_id || '—') + '</code> · ' + esc(c.category_path || '—') + '</div>' +
        '<div class="hero-meta">' + esc(c.why_cluster || c.cluster_rule || '') + '</div>' +
        pendingGate +
        (bl ? '<div class="blacklisted-banner">🔴 已整品类拉黑：该叶子节点进入 60 天冷却（可在状态机手动解冻）。</div>' : '') +
        '<div class="cluster-actions">' +
          (clusterListing ? '<a class="ext-link-btn listing" data-ext-link="cluster-hero-listing" href="' + esc(clusterListing) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达代表款 Amazon Listing 页">🔗 查看 Listing</a>' : '') +
          (clusterBs ? '<a class="ext-link-btn bs" data-ext-link="cluster-hero-bs" href="' + esc(clusterBs) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达该专题对应 Amazon BS 榜单页">🏆 查看对应 BS 榜</a>' : '') +
          '<button type="button" class="btn blacklist' + (bl ? ' done' : '') + '" id="btnBlacklistCategory" data-blacklist-category="' + esc(c.category_key) + '" data-leaf="' + esc(c.leaf_node_id || '') + '" data-label="' + esc(c.title || '') + '"' + (bl ? ' disabled' : '') + '>' + (bl ? '已整品类拉黑' : '🔴 整品类拉黑（60天冷却）') + '</button>' +
        '</div>' +
      '</div></div>' +
      '<section class="card section-card"><div class="card-head"><div><div class="eyebrow">Multi-brand Comparison</div><h2>多品牌代表新品对比</h2></div></div>' +
      '<details class="cluster-compare" open><summary>多品牌对比表（' + (c.brand_count || 0) + ' 品牌 · ' + reps.length + ' 款代表新品）</summary>' +
      '<div class="cluster-wrap"><table class="cluster-table"><thead><tr><th>图</th><th>品牌</th><th>标题 / ASIN</th><th>售价</th><th>评分</th><th>评数</th><th>月销</th><th>裁定</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div></details>' + commonPain + '</section>';
  }
  function buildSrcdoc(prefill) {
    const payload = { scenarios: [prefill], activeId: prefill.id };
    const safe = JSON.stringify(payload).replace(/</g, '\\u003c');
    const inject = '<' + 'script>window.__WB_PREFILL__=' + safe + ';' + '<' + '/script>';
    return T1_HTML.replace('<head>', '<head>' + inject);
  }
  function renderProfitWorkspace(item) {
    if (!item) return '<div class="card empty-state">请选择一款产品查看利润与现金流沙盘。</div>';
    const pf = item.profit_prefill || {};
    return '<div class="card profit-workspace" id="profitWorkspace">' +
      '<div class="card-head"><div><div class="eyebrow">T1 Embedded Sandbox · Offline</div>' +
      '<h2>💰 利润与现金流沙盘 · ' + esc(item.asin) + '</h2>' +
      '<div class="sub">' + esc(item.title || '') + ' · ' + esc(siteLabel(item.site)) + ' · ' + fmtSiteMoney(item, item.price) + '</div></div>' +
      '<button type="button" class="btn primary" data-open-sandbox="' + esc(item.asin) + '">在弹窗中打开</button></div>' +
      '<iframe id="profitFrame" class="profit-frame" title="利润与现金流沙盘"></iframe></div>';
  }
  function renderGroupPanel(g, members, activeAsin) {
    const ms = members.slice().sort(recommendedCompare);
    const activeItem = ITEMS.find((x) => x.asin === activeAsin) || ms[0];
    const c = activeItem.commercial || {};
    const decs = ms.map((m) => getDecision(m.asin));
    const allDec = decs.length && decs.every((d) => d === decs[0]) ? decs[0] : null;
    const stateFiltered = (state.filters.decisionState || 'all') !== 'all';
    const hitSet = new Set(stateFiltered ? ms.filter(matchesDecisionState).map((m) => m.asin) : []);
    const metaByAsin = {};
    (g.members || []).forEach((s) => { if (s && s.asin) metaByAsin[s.asin] = s; });
    const styleOf = (m) => { const s = metaByAsin[m.asin] || {}; return s.style_label || m.brand || m.asin; };
    const diffOf = (m) => { const s = metaByAsin[m.asin] || {}; return s.appearance_diff || ''; };
    const launchOf = (m) => { const s = metaByAsin[m.asin] || {}; return s.launch_date || ''; };
    const listingOf = (m) => safeHttpUrl(m.listing_url) || ((String(m.asin || '').length === 10) ? ('https://www.amazon.' + (String(m.site || g.site || 'US').toUpperCase() === 'DE' ? 'de' : 'com') + '/dp/' + String(m.asin)) : '');
    const painOf = (m) => ((m.reviews && m.reviews.pain && m.reviews.pain.clusters) || []).map((x) => x.label).filter(Boolean).slice(0, 2).join('、') || '—';
    const decDotCls = (d) => d === 'go' ? 'go' : d === 'watch' ? 'watch' : d === 'kill' ? 'kill' : 'none';
    const btns = [['go', '🟢 整组 Go'], ['watch', '🟡 整组 观望'], ['kill', '🔴 整组 淘汰']].map(([dec, label]) =>
      '<button type="button" class="dec-btn ' + dec + (allDec === dec ? ' active' : '') + '" data-group-dec="' + dec + '" data-group-id="' + esc(g.group_id) + '">' + label + '</button>'
    ).join('');
    const hitBadge = stateFiltered ? '<span class="hit-badge" data-group-hit="' + hitSet.size + '">🎯 命中 ' + hitSet.size + ' 款 · ' + esc(DECISION_STATE_LABEL[state.filters.decisionState]) + '</span>' : '';
    const variantCards = ms.map((m) => {
      const dec = getDecision(m.asin);
      const isHit = hitSet.has(m.asin);
      const img = (m.images && m.images[0] && m.images[0].data_url) ? '<img src="' + esc(m.images[0].data_url) + '" alt="' + esc(m.asin) + ' 实拍缩略图" loading="lazy">' : '无图';
      return '<button type="button" class="variant-card' + (m.asin === activeAsin ? ' active' : '') + (isHit ? ' hit' : '') + '" data-variant-switch="' + esc(m.asin) + '" data-style-label="' + esc(styleOf(m)) + '" title="点按秒切到该造型详情">' +
        '<div class="vc-thumb">' + img + '</div>' +
        '<div class="variant-label">' + esc(styleOf(m)) + (isHit ? ' 🎯' : '') + '</div>' +
        '<div class="variant-sub">' + esc(m.cn_short_name || m.brand || m.asin) + '</div>' +
        '<div class="variant-meta">' + esc(fmtSiteMoney(m, m.price)) + ' · ' + esc(fmtSalesCn(m.monthly_sales)) + ' · ' + esc(fmtReviewsCn(m.ratings_count)) + ' · ' + (m.rating != null ? Number(m.rating).toFixed(1) + '★' : '—') + '</div>' +
        '<div class="variant-meta"><span class="vdot ' + decDotCls(dec) + '"></span>' + esc(decisionText(dec)) + '</div></button>';
    }).join('');
    const compareCards = state.variantCompare ? ms.map((m) => {
      const mc = m.commercial || {};
      const dec = getDecision(m.asin);
      const isHit = hitSet.has(m.asin);
      const rl = listingOf(m);
      const img = (m.images && m.images[0] && m.images[0].data_url) ? '<img data-variant-img="' + esc(m.asin) + '" src="' + esc(m.images[0].data_url) + '" alt="' + esc(m.asin) + ' 实拍对比图">' : '无实拍图';
      const actBtns = [['go', '🟢 立项'], ['watch', '🟡 观望'], ['kill', '🔴 淘汰']].map(([d, label]) =>
        '<button type="button" class="dec-btn ' + d + (dec === d ? ' active' : '') + '" data-variant-dec="' + d + '" data-variant-asin="' + esc(m.asin) + '">' + label + '</button>'
      ).join('');
      return '<div class="vc-card' + (m.asin === activeAsin ? ' active' : '') + (isHit ? ' hit' : '') + '" data-vc-asin="' + esc(m.asin) + '">' +
        '<div class="vc-img">' + img + '</div>' +
        '<div class="vc-name">' + esc(m.cn_short_name || m.title || m.asin) + ' <code>' + esc(m.asin) + '</code></div>' +
        '<div><span class="vc-style">' + esc(styleOf(m)) + (isHit ? ' 🎯' : '') + '</span></div>' +
        (diffOf(m) ? '<div class="vc-diff">' + esc(diffOf(m)) + '</div>' : '') +
        '<div class="vc-stats">' +
          '<div class="vc-stat">售价<strong>' + esc(fmtSiteMoney(m, m.price)) + '</strong></div>' +
          '<div class="vc-stat">月销<strong>' + esc(fmtSalesCn(m.monthly_sales)) + '</strong>' + esc(fmtNum(m.monthly_sales)) + ' 件</div>' +
          '<div class="vc-stat">评数 · 评分<strong>' + esc(fmtReviewsCn(m.ratings_count)) + ' · ' + (m.rating != null ? Number(m.rating).toFixed(1) + '★' : '—') + '</strong></div>' +
          '<div class="vc-stat">上架日期<strong>' + esc(launchOf(m) || '—') + '</strong></div>' +
        '</div>' +
        '<div class="vc-stat">AI 裁定<strong>' + verdictIcon(mc.verdict) + ' ' + esc(mc.verdict) + ' ' + Math.round(Number(mc.total_score || 0)) + '</strong></div>' +
        '<div class="vc-pains"><strong>差评痛点：</strong>' + esc(painOf(m)) + '</div>' +
        '<div class="vc-links">' +
          (rl ? '<a class="row-ext-link" data-ext-link="variant-listing" href="' + esc(rl) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达该款 Amazon Listing 页">🔗 Listing</a>' : '') +
          '<button type="button" class="row-ext-link" data-variant-switch="' + esc(m.asin) + '">👁 看详情</button>' +
        '</div>' +
        '<div class="vc-stat">我的拍板：<code data-variant-cur>' + esc(decisionText(dec)) + '</code></div>' +
        '<div class="vc-actions">' + actBtns + '</div></div>';
    }).join('') : '';
    const variantPanel = '<div class="variant-panel" id="variantPanel" data-variant-panel="1">' +
      '<div class="variant-head"><div><div class="eyebrow">Variant Compare · 同类不同造型</div>' +
        '<div class="variant-title">🎨 同类不同造型 · 看图秒切与并排对比</div>' +
        '<div class="variant-sub">同一购买动机、只是外观/工艺不同：点缩略图右侧详情秒切，或展开并排对比表</div></div>' +
        '<button type="button" class="variant-toggle-btn' + (state.variantCompare ? ' active' : '') + '" data-variant-toggle="1" aria-pressed="' + (state.variantCompare ? 'true' : 'false') + '">⚖️ ' + (state.variantCompare ? '收起并排对比' : '并排造型对比') + '</button></div>' +
      '<div class="variant-strip" id="variantStrip">' + variantCards + '</div>' +
      (state.variantCompare ? '<div class="variant-compare" id="variantCompare" data-variant-compare="1">' + compareCards + '</div>' : '') +
      '</div>';
    const tabs = ms.map((m, i) => {
      const mc = m.commercial || {};
      const dec = getDecision(m.asin);
      const isHit = hitSet.has(m.asin);
      return '<button type="button" class="gmember-tab' + (m.asin === activeAsin ? ' active' : '') + (isHit ? ' hit' : '') + '" data-group-member="' + esc(m.asin) + '">' +
        '<span class="gm-no">款' + (i + 1) + '</span> ' + (isHit ? '🎯 ' : '') + esc(m.brand || m.asin) + ' · ' + esc(m.asin) +
        '<span class="gm-verdict">' + verdictIcon(mc.verdict) + ' ' + Math.round(Number(mc.total_score || 0)) + '</span>' +
        (dec ? '<span class="gm-dec">' + decisionText(dec) + '</span>' : '') + '</button>';
    }).join('');
    const rows = ms.map((m, i) => {
      const mc = m.commercial || {};
      const pain = painOf(m);
      const rowListing = listingOf(m);
      const isHit = hitSet.has(m.asin);
      return '<tr class="gcompare-row' + (m.asin === activeAsin ? ' active' : '') + (isHit ? ' hit' : '') + '" data-group-member="' + esc(m.asin) + '">' +
        '<td><span class="gm-no">款' + (i + 1) + '</span> ' + (isHit ? '🎯 ' : '') + esc(m.brand || '—') + '</td>' +
        '<td class="gc-asin"><code>' + esc(m.asin) + '</code>' +
          (rowListing ? '<a class="row-ext-link" data-ext-link="group-listing" href="' + esc(rowListing) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达该款 Amazon Listing 页">🔗 Listing</a>' : '') +
        '</td>' +
        '<td>' + esc(fmtSiteMoney(m, m.price)) + '</td>' +
        '<td>' + esc(fmtSalesCn(m.monthly_sales)) + '</td>' +
        '<td>' + esc(fmtReviewsCn(m.ratings_count)) + '</td>' +
        '<td>' + (m.rating != null ? Number(m.rating).toFixed(1) + '★' : '—') + '</td>' +
        '<td><span class="vbadge ' + verdictClass(mc.verdict) + '">' + verdictIcon(mc.verdict) + ' ' + esc(mc.verdict) + ' ' + Math.round(Number(mc.total_score || 0)) + '</span></td>' +
        '<td class="gc-pain">' + esc(pain) + '</td>' +
        '<td>' + esc(decisionText(getDecision(m.asin))) + '</td></tr>';
    }).join('');
    const common = (g.common_pains || []).map((x) => '<span class="mini-tag purple">' + esc(x.label) + ' × ' + x.count + '</span>').join('');
    const activeListing = safeHttpUrl(activeItem.listing_url);
    const activeBs = safeHttpUrl(activeItem.bestseller_url);
    const groupLinks = (activeListing || activeBs) ? '<div class="hero-links gp-links">' +
      (activeListing ? '<a class="ext-link-btn listing" data-ext-link="group-hero-listing" href="' + esc(activeListing) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达当前款 Amazon Listing 页">🔗 查看 Listing</a>' : '') +
      (activeBs ? '<a class="ext-link-btn bs" data-ext-link="group-hero-bs" href="' + esc(activeBs) + '" target="_blank" rel="noopener noreferrer" title="新标签页直达当前款对应 BS 榜单页">🏆 查看对应 BS 榜</a>' : '') +
      '</div>' : '';
    return '<section class="card group-panel" id="groupPanel" data-group-id="' + esc(g.group_id) + '">' +
      '<div class="gp-head"><div><div class="eyebrow">Opportunity Group · 合并讨论</div>' +
        '<h2>📦 ' + esc(g.label || '同类机会组') + ' · 共 ' + ms.length + ' 款 <span class="gp-score">' + verdictIcon(c.verdict) + ' ' + esc(c.verdict) + ' ' + Number(c.total_score || 0).toFixed(1) + '</span> ' + hitBadge + '</h2>' +
        (g.group_summary_cn ? '<div class="group-cn-summary" id="groupCnSummary" data-group-summary-cn="1">💡 ' + esc(g.group_summary_cn) + '</div>' : '') +
        '<div class="gp-reason">' + esc(g.merge_reason || '') + ' · 当前款：' + esc(activeItem.brand || '') + ' ' + esc(activeAsin) + '</div>' + groupLinks + '</div>' +
        '<div class="gp-actions"><div class="decision-bar">' + btns +
          '<button type="button" class="sandbox-btn" data-open-sandbox="' + esc(activeAsin) + '">💰 当前款带入 T1 沙盘</button></div></div></div>' +
      variantPanel +
      '<div class="gmember-tabs">' + tabs + '</div>' +
      '<div class="gp-compare"><div class="gp-compare-head"><strong>一眼横向对比</strong><span>售价 / 月销 / 评数 / 评分 / 差评共性</span></div>' +
        '<div class="gcompare-wrap"><table class="gcompare-table"><thead><tr><th>款 / 品牌</th><th>ASIN</th><th>售价</th><th>月销</th><th>评数</th><th>评分</th><th>商业裁定</th><th>差评共性</th><th>拍板</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
        (common ? '<div class="gp-common"><span class="gp-common-label">组内差评共性：</span>' + common + '</div>' : '') +
      '</div></section>';
  }
  function renderWorkspace() {
    const host = $('#workspace');
    if (!host) return;
    if (state.activeTab === 'clusters') {
      host.innerHTML = renderClusterDetail(selectedCluster()) + renderLeafInsightsSection();
      return;
    }
    const item = selectedItem();
    if (!item) {
      const st = state.filters.decisionState || 'all';
      const ops = [];
      if (st !== 'all') ops.push('<button type="button" class="btn primary" id="btnEmptyWorkspaceShowAll" data-dec-state="all">↩️ 一键查看「全部」拍板状态</button>');
      if (state.activeTab === 'picks') ops.push('<button type="button" class="btn" data-switch-tab="all">📋 切到全部产品</button>');
      host.innerHTML = '<div class="card empty-state" id="emptyWorkspaceState">当前没有可展示的产品' +
        (st !== 'all' ? '（我的拍板：' + esc(DECISION_STATE_ICON[st] + ' ' + DECISION_STATE_LABEL[st]) + '）' : '') +
        '。' + (ops.length ? '<div class="empty-ops">' + ops.join('') + '</div>' : '') +
        '<div class="empty-hint">可清空搜索或「更多筛选 → 重置全部筛选」</div></div>';
      return;
    }
    if (state.activeTab === 'profit') {
      host.innerHTML = renderProfitWorkspace(item);
      const frame = $('#profitFrame');
      if (frame && T1_HTML) frame.srcdoc = buildSrcdoc(item.profit_prefill || {});
      return;
    }
    let groupHtml = '';
    const og = item.opportunity_group;
    if (og && GROUP_BY_ID[og.group_id] && state.selectedGroupId === og.group_id) {
      const g = GROUP_BY_ID[og.group_id];
      const members = groupMembersVisible(g);
      if (members.length >= 2) groupHtml = renderGroupPanel(g, members, item.asin);
    }
    host.innerHTML = groupHtml + renderProductDetail(item);
  }
  function renderAll() {
    renderHeader();
    renderFilters();
    if (state.activeTab === 'clusters') {
      ensureSelection(visibleClusters());
    } else {
      ensureSelectionUnits(visibleUnits());
    }
    renderProductList();
    renderWorkspace();
    if (state.drawerOpen) renderDrawer();
  }

  /* ---------- Drawer: audit / cruise / recursive ---------- */
  function openDrawer(tab) {
    if (tab) state.drawerTab = tab;
    state.drawerOpen = true;
    const d = $('#drawer'); const b = $('#drawerBackdrop');
    if (d) d.hidden = false;
    if (b) b.hidden = false;
    renderDrawer();
  }
  function closeDrawer() {
    state.drawerOpen = false;
    const d = $('#drawer'); const b = $('#drawerBackdrop');
    if (d) d.hidden = true;
    if (b) b.hidden = true;
  }
  function renderDrawer() {
    $$('.drawer-tab').forEach((b) => b.classList.toggle('active', b.getAttribute('data-drawer-tab') === state.drawerTab));
    const host = $('#drawerBody');
    if (!host) return;
    if (state.drawerTab === 'audit') {
      const hitsTotal = REJECTED.reduce((s, r) => s + (((r.hit_counts || {}).total) || 0), 0);
      const redlineRejected = REJECTED.filter((r) => (r.redline_categories || []).length).length;
      const list = REJECTED.map((r) => {
        const hits = (r.hits || []).map((h) => {
          const layer = h.layer === 'layer1' ? '初筛 标题/类目' : h.layer === 'layer2_detail' ? '二筛 详情/卖点'
            : (h.layer && String(h.layer).indexOf('redline') >= 0) ? (h.redline_category || (h.layer === 'redline_de' ? '德站红线' : '非电硬红线'))
            : '二筛 评论原声';
          return '<div class="audit-hit"><div class="ah-meta">' + esc(layer) + ' · ' + esc(h.source || '') + ' · ' + esc(h.field || '') + ' · ' + esc(h.pattern || '') +
            (h.match ? '<span class="ah-match">' + esc(h.match) + '</span>' : '') + '</div>' +
            (h.evidence ? '<div>' + esc(h.evidence) + '</div>' : '') + '</div>';
        }).join('') || '<div class="audit-hit">无明细证据（仅黑名单拦截）</div>';
        const hc = r.hit_counts || {};
        const rcHtml = (r.redline_categories || []).map((x) => '<span class="mini-tag bad audit-redline-tag">红线：' + esc(x) + '</span>').join(' ');
        return '<details class="audit-item" data-audit-asin="' + esc(r.asin) + '"><summary><div><span>' + esc(r.asin) + '</span> · ' + esc(r.title || '') +
          '<div class="audit-meta">' + esc(r.brand || '—') + ' · ' + esc(r.category || '—') + ' · ' + esc((r.rejected_reasons || []).join(', ') || '双层排雷命中') + '</div>' +
          (rcHtml ? '<div class="audit-redline-row">' + rcHtml + '</div>' : '') + '</div>' +
          '<span class="mini-tag bad">' + (hc.total || 0) + ' 证据</span></summary>' + hits + '</details>';
      }).join('');
      host.innerHTML = '<div class="drawer-section"><div class="d-chips"><span class="d-chip bad">🛡️ 已拦截 ' + REJECTED.length + ' 款</span>' +
        '<span class="d-chip bad">红线/老品净化 ' + redlineRejected + ' 款</span>' +
        '<span class="d-chip">证据合计 ' + hitsTotal + ' 条</span><span class="d-chip good">主池带电漏网 0</span></div>' +
        '<div class="muted" style="font-size:11px;margin-bottom:8px">黑名单永不放行、绝不混入可用池；V4.2 新增非电硬红线（医疗诊断/香薰蜡块化学品/食品）与经典老爆款品类排除，逐条标注命中红线类别；点击任一拦截项展开原始证据句。</div>' +
        list + '</div>';
      return;
    }
    if (state.drawerTab === 'cruise') {
      const live = (META.overnight && META.overnight.live) || {};
      const ov = META.overnight || {};
      const w = CRUISE.rolling_window || {};
      const mp = CRUISE.month_progress || {};
      const quota = CRUISE.quota || {};
      const sites = META.sites || [];
      const siteTxt = sites.map((s) => s.label + ' ' + s.count).join(' · ');
      host.innerHTML = '<div class="drawer-section"><h3>🌙 夜战实时入库</h3>' +
        '<div class="d-chips"><span class="d-chip bad">🔴 夜战实时入库中</span>' +
        '<span class="d-chip">最后刷新时间 ' + esc(live.last_refresh || '--:--:--') + '</span>' +
        '<span class="d-chip">当前总款数（US ' + Number((live.by_site || {}).US || 0) + ' / DE ' + Number((live.by_site || {}).DE || 0) + '）</span>' +
        '<span class="d-chip good">manifest ' + Number(ov.files || 0) + ' 份 · 已吸收 ' + Number(ov.items_loaded || 0) + ' 款</span></div>' +
        (live.progress_summary ? '<div class="d-kv"><span>实时进度</span><b>' + esc(live.progress_summary) + '</b></div>' : '') +
        (live.changelog_summary ? '<div class="d-kv"><span>递归迭代记录</span><b>' + esc(live.changelog_summary) + '</b></div>' : '') +
        '</div>' +
        '<div class="drawer-section"><h3>⚙️ 永动机状态</h3>' +
        '<div class="d-chips"><span class="d-chip">T0+T-1 ' + esc(w.t0 || '—') + ' + ' + esc(w.t_minus_1 || '—') + '</span>' +
        '<span class="d-chip">' + esc(w.business_label || '') + '</span></div>' +
        '<div class="d-kv"><span>本月 4 周进度</span><b>' + Number(mp.weeks_done || 0) + ' / 4 周' + (mp.next_group ? ' · 下周第' + mp.next_group + '组' : '') + '</b></div>' +
        '<div class="d-kv"><span>蓄水池待挖</span><b>' + Number(CRUISE.queue_depth || 0) + '（单品 ' + Number(CRUISE.queue_singles || 0) + ' / 专题 ' + Number(CRUISE.queue_clusters || 0) + '）</b></div>' +
        '<div class="d-kv"><span>未审阅 NEW / 休眠线</span><b>' + Number(CRUISE.unreviewed_new || 0) + ' / ' + Number(CRUISE.backpressure_limit || 30) + (CRUISE.backpressure_asleep ? ' · 已休眠' : '') + '</b></div>' +
        '<div class="d-kv"><span>冷却品类</span><b>' + (Number(CRUISE.cooldown_count || 0) + Object.keys(state.categoryBlacklist || {}).length) + '</b></div>' +
        '<div class="d-kv"><span>今日额度</span><b>' + Number(quota.mcp_calls_used || 0) + ' / ' + Number(quota.daily_max_mcp_calls || 50) + '</b></div>' +
        '<div class="d-kv"><span>赛道专题</span><b>' + Number(CRUISE.clusters_total || 0) + '（已深评估 ' + Number(CRUISE.clusters_pushed || 0) + ' / 待深挖 ' + Number(CRUISE.clusters_queued || 0) + '）</b></div>' +
        '<div class="d-kv"><span>站点分布</span><b>' + esc(siteTxt || '—') + '</b></div>' +
        '<div class="d-kv"><span>跨月常青 / NEW</span><b>' + Number(CRUISE.evergreen_cross_month_count || 0) + ' 款 / ' + Number(CRUISE.new_count || 0) + ' 款</b></div>' +
        '</div>';
      return;
    }
    const audit = META.recursive_audit || {};
    const summary = audit.summary || {};
    const diag = audit.diagnostics || {};
    const rej = diag.rejected || {};
    const dist = diag.distribution || {};
    const miss = diag.missing_data || {};
    const cov = audit.coverage || {};
    const vc = summary.verdict_counts || {};
    const evo = audit.rule_evolution || {};
    const statsHtml = '<div class="rec-stats">' +
      '<div class="rec-stat"><span>主池</span><strong>' + Number(summary.total_items || ITEMS.length) + '</strong><em>US ' + Number((summary.by_site || {}).US || 0) + ' · DE ' + Number((summary.by_site || {}).DE || 0) + '</em></div>' +
      '<div class="rec-stat"><span>商业裁定</span><strong>🟢 ' + Number(vc.Go || 0) + ' · 🟡 ' + Number(vc.Watch || 0) + ' · 🔴 ' + Number(vc.NoGo || 0) + '</strong><em>待深挖 ' + Number(summary.pending_deep_verification_count || 0) + ' 款</em></div>' +
      '<div class="rec-stat"><span>误杀率（仅评论命中）</span><strong>' + fmtPct(rej.false_kill_rate_pct) + '</strong><em>' + Number(rej.review_only_rejects || 0) + ' 款待复核</em></div>' +
      '<div class="rec-stat"><span>带电漏网率</span><strong>' + fmtPct(rej.battery_leak_rate_pct) + '</strong><em>主池漏网 ' + Number(rej.battery_leaks_in_pool || 0) + ' 款</em></div>' +
      '<div class="rec-stat"><span>淘汰审计</span><strong>' + Number(rej.battery_rejected_total || REJECTED.length) + ' 款</strong><em>永久拒绝 ' + Number(rej.rejected_giant_ledger_count || 0) + ' 款</em></div>' +
      '<div class="rec-stat"><span>数据缺失率</span><strong>' + fmtPct(miss.missing_cell_rate_pct) + '</strong><em>' + Number(miss.items_with_missing_any || 0) + ' 款缺字段</em></div>' +
      '</div>';
    const coverageHtml = ['US', 'DE'].map((code) => {
      const c = cov[code] || {};
      const pct = Number(c.progress_pct || 0);
      return '<div class="rec-cov"><div class="rec-cov-head"><strong>' + esc(c.label || code) + '</strong><span>' + Number(c.scanned_count || 0) + ' / ' + Number(c.total_categories || 16) + ' 大类已盘透（' + pct.toFixed(1) + '%）</span></div>' +
        '<div class="bar-track"><div class="bar-fill' + (pct >= 100 ? '' : pct > 0 ? ' warn' : ' bad') + '" style="width:' + Math.max(2, Math.min(100, pct)) + '%"></div></div>' +
        '<div class="rec-cov-meta">已盘：' + esc((c.scanned_categories || []).join(', ') || '—') + ' · 待盘：' + esc((c.pending_categories || []).join(', ') || '无') + '</div></div>';
    }).join('');
    const timeline = (evo.timeline || []).map((st) => '<div class="rec-stage"><div class="rec-stage-phase">' + esc(st.phase || '') + '<span>' + esc(st.version || '') + '</span></div>' +
      '<ul class="rec-stage-items">' + (st.items || []).map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul></div>').join('');
    const siteCal = (evo.site_calibrations || []).map((cal) => '<div class="rec-change"><div class="rec-change-title">' + esc(cal.site || '') + ' · ' + esc(cal.root || '') + '（' + esc(cal.from_version || 'v1') + ' → ' + esc(cal.to_version || 'v2') + '）</div>' +
      '<div class="rec-change-scope">' + esc(cal.scope || '') + '</div>' +
      '<div class="rec-change-detail">' + (cal.changes || []).map((x) => '• ' + esc(x)).join('<br>') + '</div></div>').join('');
    const r2List = (evo.r2_improvements || []).map((imp, i) => '<div class="rec-r2-item"><span class="rec-r2-no">' + (i + 1) + '</span><div>' +
      '<div class="rec-change-title">' + esc(imp.title || '') + '</div><div class="rec-change-scope">' + esc(imp.scope || '') + '</div>' +
      '<div class="rec-change-detail">' + esc(imp.detail || '') + '</div></div></div>').join('');
    const changes = (evo.changes || []).map((ch) => '<div class="rec-change"><div class="rec-change-title">' + esc(ch.title) + '</div>' +
      '<div class="rec-change-scope">' + esc(ch.scope || '') + '</div><div class="rec-change-detail">' + esc(ch.detail || '') + '</div></div>').join('');
    const suggestions = (audit.suggestions || []).map((s) => '<div class="rec-suggestion"><span class="rec-pri">' + esc(String(s.priority || 'info').toUpperCase()) + '</span>' +
      '<div><div class="rs-target">' + esc(s.target || '') + ' → ' + esc(s.action || '') + '</div>' +
      '<div class="rs-evidence">建议参数 <code>' + esc(s.suggested_value || '—') + '</code> · 证据：' + esc(s.evidence || '') + '</div></div></div>').join('');
    host.innerHTML = statsHtml +
      '<div class="rec-block"><div class="eyebrow">Coverage · US / DE</div><h3>全大类盘点进度</h3>' + coverageHtml + '</div>' +
      '<div class="rec-block"><div class="eyebrow">Evolution Timeline</div><h3>R1 架构升级 → US/DE v1→v2 业务校准 → R2 9项程序与标准自改进</h3>' +
      '<div class="rec-timeline">' + (timeline || '<div class="muted">暂无时间轴</div>') + '</div>' +
      (siteCal ? '<div class="rec-changes" style="margin-top:8px">' + siteCal + '</div>' : '') +
      (r2List ? '<div class="rec-r2-list"><div class="eyebrow" style="margin-top:8px">R2 9 项递归改进落地清单</div>' + r2List + '</div>' : '') +
      '</div>' +
      '<div class="rec-block"><div class="eyebrow">Rejected Audit</div><h3>淘汰审计统计</h3>' +
      '<div class="d-kv"><span>排雷拦截</span><b>' + Number(rej.battery_rejected_total || 0) + ' 款</b></div>' +
      '<div class="d-kv"><span>仅评论命中（待复核误杀）</span><b>' + Number(rej.review_only_rejects || 0) + ' 款</b></div>' +
      '<div class="d-kv"><span>三维均值</span><b>体量 ' + Number((dist.averages || {}).market_size || 0).toFixed(1) + ' · 竞争 ' + Number((dist.averages || {}).competition || 0).toFixed(1) + ' · 差异化 ' + Number((dist.averages || {}).differentiation || 0).toFixed(1) + '</b></div>' +
      '</div>' +
      '<div class="rec-block"><div class="eyebrow">Rule Evolution · v1 → v2</div><h3>规则迭代变更</h3><div class="rec-changes">' + (changes || '<div class="muted">暂无</div>') + '</div></div>' +
      '<div class="rec-block"><div class="eyebrow">Calibration Suggestions</div><h3>可执行参数校准建议</h3><div class="rec-suggestions">' + (suggestions || '<div class="muted">暂无</div>') + '</div></div>';
  }

  /* ---------- Sandbox modal ---------- */
  function openSandbox() {
    const item = selectedItem();
    if (!item || !item.profit_prefill) return;
    const prefill = item.profit_prefill;
    const frame = $('#sandboxFrame');
    frame.srcdoc = buildSrcdoc(prefill);
    $('#sandboxTitle').textContent = '利润与现金流沙盘 · ' + item.asin + (item.site === 'DE' ? ' · 德国站 DE' : '');
    const srcPrice = prefill.source_price != null ? prefill.source_price : prefill.price;
    const srcFba = prefill.source_fba_fee != null ? prefill.source_fba_fee : prefill.fbaFee;
    const dispCur = prefill.display_currency || itemCurrency(item);
    $('#sandboxSub').textContent = '已预填售价 ' + fmtMoney(srcPrice, 2, dispCur) + ' / FBA ' + fmtMoney(srcFba, 2, dispCur) +
      ' / 退货率 ' + prefill.returnRatePct + '% / 佣金 ' + prefill.commissionPct + '% · 采购价 ¥' + prefill.purchaseRmb +
      ' 为按售价 22% 倒推参考，请按真实报价修改' +
      (item.site === 'DE' ? '；德国站 EUR 已按 1 EUR=' + Number(prefill.fx_eur_usd || 1.08).toFixed(2) + ' USD 折算入 T1 沙盘（内部 USD 计算）' : '') +
      '；全部计算在本地离线完成。';
    $('#sandboxModal').hidden = false;
    document.body.classList.add('modal-open');
    window.__lastSandboxPrefill = prefill;
    window.__lastSandboxItem = item;
  }
  function closeSandbox() {
    const modal = $('#sandboxModal');
    if (modal) modal.hidden = true;
    document.body.classList.remove('modal-open');
    const frame = $('#sandboxFrame'); if (frame) frame.srcdoc = '';
  }

  /* ---------- Exports / print ---------- */
  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }
  function toast(msg) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2300);
  }
  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function decidedItems() {
    return ITEMS.filter((it) => getDecision(it.asin) === 'go' || getDecision(it.asin) === 'watch' || getDecision(it.asin) === 'kill')
      .sort(recommendedCompare);
  }
  function itemPainSummary(item) {
    const pain = (item.reviews && item.reviews.pain) || { clusters: [] };
    return (pain.clusters || []).map((c) => c.label + '(' + c.count + ')').join('；') || '暂无差评样本';
  }
  function itemSuggestion(item) {
    const c = item.commercial || {};
    if (c.action_hooks && c.action_hooks.length) {
      const h = c.action_hooks[0];
      return (h.label || '改款抓手') + ' → ' + (h.suggestion || '');
    }
    const pain = (item.reviews && item.reviews.pain) || { clusters: [] };
    const top = (pain.clusters || [])[0];
    if (top) return top.label + ' → ' + top.suggestion;
    if (item.curated && item.curated.differentiation) return item.curated.differentiation;
    return '暂无差评抓手，先补采评论';
  }
  function itemSearchKeywords(item) {
    const c = item.commercial || {};
    const seen = [];
    (c.action_hooks || []).forEach((h) => { if (h.search_1688 && seen.indexOf(h.search_1688) < 0) seen.push(h.search_1688); });
    const pain = (item.reviews && item.reviews.pain) || { clusters: [] };
    (pain.clusters || []).forEach((cl) => { if (cl.search_1688 && seen.indexOf(cl.search_1688) < 0) seen.push(cl.search_1688); });
    return seen.join(' | ') || '同款 改进款 源头工厂 打样';
  }
  function buildMarkdownPack() {
    const dstr = new Date().toLocaleString('zh-CN', { hour12: false });
    const items = decidedItems();
    const lines = [];
    lines.push('# 今日拍板立项与1688打样单');
    lines.push('');
    lines.push('> 生成时间：' + dstr);
    lines.push('> 目标旺季月份：' + monthsLabel(state.filters.targetMonths) + ' · 立项节奏：' + RHYTHM);
    lines.push('> 数据来源：本地 03 / 04 / 05 落盘数据（离线生成）；售价/销量/评分为第三方估算，非平台官方账单。');
    lines.push('');
    const counts = { go: 0, watch: 0, kill: 0 };
    items.forEach((it) => { const d = getDecision(it.asin); if (counts[d] != null) counts[d]++; });
    lines.push('## 一、拍板总览（Go ' + counts.go + ' / 观望 ' + counts.watch + ' / 淘汰 ' + counts.kill + '）');
    lines.push('');
    if (!items.length) lines.push('_当前尚无拍板记录。_');
    else {
      lines.push('| 决策 | ASIN | 站点 | 标题 | 售价 | 商业分 | 批注 |');
      lines.push('|---|---|---|---|---:|---:|---|');
      items.forEach((it) => {
        const c = it.commercial || {};
        lines.push('| ' + decisionText(getDecision(it.asin)) + ' | ' + it.asin + ' | ' + String(it.site || 'US') + ' | ' +
          String(it.title || '').replace(/\|/g, '\\|').slice(0, 70) + ' | ' + (it.price != null ? fmtSiteMoney(it, it.price) : '—') +
          ' | ' + Number(c.total_score || 0).toFixed(1) + ' | ' + String(getNote(it.asin) || '').replace(/\|/g, '\\|').replace(/\n/g, ' ') + ' |');
      });
      lines.push('');
      lines.push('## 二、逐款拍板与 1688 改款抓手');
      items.forEach((it) => {
        const c = it.commercial || {};
        lines.push('');
        lines.push('### ' + decisionText(getDecision(it.asin)) + ' · `' + it.asin + '` — ' + (it.title || ''));
        lines.push('- 品牌 / 类目：' + (it.brand || '—') + ' / ' + (it.category_path || it.category_root || '—'));
        lines.push('- 售价：' + (it.price != null ? fmtSiteMoney(it, it.price) : '—') + ' · 评分：' + (it.rating != null ? Number(it.rating).toFixed(1) + '★' : '—') +
          ' (' + fmtNum(it.ratings_count) + ') · 月销估算：' + (it.monthly_sales ? fmtNum(it.monthly_sales) : '—'));
        lines.push('- 商业裁定：' + (c.verdict_label || c.verdict || '—') + ' · 综合 ' + Number(c.total_score || 0).toFixed(1) + ' / 100');
        lines.push('- 零电池防线：' + ((it.battery && it.battery.badge) || '') + ' — ' + ((it.battery && it.battery.reason) || ''));
        lines.push('- 差评痛点：' + itemPainSummary(it) + '（负评 total=' + ((it.reviews && it.reviews.neg_total) || 0) + '）');
        lines.push('- 1688 改款抓手：' + itemSuggestion(it));
        lines.push('- 老板批注：' + (getNote(it.asin) || '（无）'));
      });
    }
    lines.push('');
    lines.push('## 三、1688 打样询价清单');
    lines.push('');
    lines.push('| ASIN | 站点 | 决策 | 1688 搜索词 | 改款抓手 | 目标采购价参考(RMB) | 批注 |');
    lines.push('|---|---|---|---|---|---:|---|');
    items.forEach((it) => {
      const pf = it.profit_prefill || {};
      lines.push('| ' + it.asin + ' | ' + String(it.site || 'US') + ' | ' + decisionText(getDecision(it.asin)) + ' | ' +
        itemSearchKeywords(it).replace(/\|/g, '\\|') + ' | ' + itemSuggestion(it).replace(/\|/g, '\\|') + ' | ≤ ¥' + (pf.purchaseRmb || '—') + ' | ' +
        String(getNote(it.asin) || '').replace(/\|/g, '\\|').replace(/\n/g, ' ') + ' |');
    });
    lines.push('');
    lines.push('---');
    lines.push('生成器：05-亚马逊日常选品工作台 V4（离线单文件）。零电池主池 0 带电漏网；排雷拦截品在后台日志抽屉独立可查。');
    return lines.join('\n');
  }
  function buildSourcingCsv() {
    const rows = [];
    rows.push(['决策', 'ASIN', '标题', '品牌', '叶子类目', '售价', '币种', '评分', '评分数', '月销估算', '目标旺季月份',
      '峰谷比', '目标旺季占比%', 'Q4占比%', '同比%', '数据可信度', '差评总数', '差评痛点', '1688改款抓手', '1688搜索词',
      '目标采购价参考RMB', '批注', '站点', '商业裁定', '综合商业分', '来源']);
    decidedItems().forEach((it) => {
      const t = evalTarget(it);
      const p = (it.trend && it.trend.product_profile) || {};
      const c = it.commercial || {};
      rows.push([
        decisionText(getDecision(it.asin)), it.asin, it.title, it.brand, it.category_path || it.category_root,
        it.price != null ? Number(it.price).toFixed(2) : '', itemCurrency(it),
        it.rating != null ? Number(it.rating).toFixed(1) : '',
        it.ratings_count != null ? it.ratings_count : '', it.monthly_sales != null ? it.monthly_sales : '',
        monthsLabel(state.filters.targetMonths),
        p.peak_trough_ratio != null ? Number(p.peak_trough_ratio).toFixed(2) : '',
        t.heat != null ? Number(t.heat).toFixed(1) : '', p.q4_share_pct != null ? Number(p.q4_share_pct).toFixed(1) : '',
        t.yoy != null ? Number(t.yoy).toFixed(1) : '', p.reliable ? '24个月完整' : '趋势数据不足(' + (p.full_months || 0) + '月)',
        (it.reviews && it.reviews.neg_total) || 0, itemPainSummary(it), itemSuggestion(it), itemSearchKeywords(it),
        (it.profit_prefill && it.profit_prefill.purchaseRmb) || '', getNote(it.asin) || '',
        it.site || 'US', c.verdict || '', c.total_score != null ? Number(c.total_score).toFixed(1) : '',
        (it.discovered_in || []).join(' / ') || it.origin || '',
      ]);
    });
    return '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  }
  function exportDecisionsJson() {
    const payload = {
      schema_version: 'workbench-decisions-v1',
      exported_at: new Date().toISOString(),
      target_months: state.filters.targetMonths,
      hide_killed: state.filters.hideKilled,
      decisions: state.decisions,
      killed_asins: Object.keys(state.decisions).filter((a) => getDecision(a) === 'kill'),
      note: '把本文件保存为 05-亚马逊日常选品工作台/data/decisions.json，后续构建会永久排除已淘汰 ASIN。',
    };
    downloadFile('workbench-decisions-' + stamp() + '.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  }
  function buildDecisionsSyncPayload() {
    const payload = {
      schema_version: 'workbench-decisions-sync-v1',
      exported_at: new Date().toISOString(),
      today: new Date().toISOString().slice(0, 10),
      decisions: state.decisions,
      go_asins: Object.keys(state.decisions).filter((a) => getDecision(a) === 'go'),
      watch_asins: Object.keys(state.decisions).filter((a) => getDecision(a) === 'watch'),
      kill_asins: Object.keys(state.decisions).filter((a) => getDecision(a) === 'kill'),
      killed_asins: Object.keys(state.decisions).filter((a) => getDecision(a) === 'kill'),
      category_blacklist: Object.keys(state.categoryBlacklist || {}).map((k) => Object.assign({ category_key: k }, state.categoryBlacklist[k] || {})),
    };
    payload.go_count = payload.go_asins.length;
    payload.watch_count = payload.watch_asins.length;
    payload.kill_count = payload.kill_asins.length;
    return payload;
  }
  function exportDecisionsSync() {
    downloadFile('decisions_sync.json', JSON.stringify(buildDecisionsSyncPayload(), null, 2), 'application/json;charset=utf-8');
    toast('已导出 decisions_sync.json（Go/观望/淘汰 + 整品类拉黑）');
  }
  function exportMarkdown() {
    downloadFile('今日拍板立项与1688打样单-' + stamp() + '.md', buildMarkdownPack(), 'text/markdown;charset=utf-8');
  }
  function exportCsv() {
    downloadFile('1688打样单-' + stamp() + '.csv', buildSourcingCsv(), 'text/csv;charset=utf-8');
  }
  function exportPack() {
    exportMarkdown();
    setTimeout(exportCsv, 180);
  }
  function buildPrintSheet() {
    const items = decidedItems();
    const rows = items.map((it) => '<tr><td>' + esc(decisionText(getDecision(it.asin))) + '</td><td>' + esc(it.asin) + '</td><td>' + esc(it.site || 'US') +
      '</td><td>' + esc(it.title) + '</td><td>' + esc(it.price != null ? fmtSiteMoney(it, it.price) : '—') +
      '</td><td>' + esc(itemSuggestion(it)) + '</td><td>' + esc(itemSearchKeywords(it)) + '</td><td>' + esc(getNote(it.asin) || '') + '</td></tr>').join('');
    const sheet = $('#printSheet');
    if (!sheet) return;
    sheet.innerHTML = '<div class="pr-head"><div><h1>今日拍板立项与1688打样单</h1>' +
      '<div style="font-size:11px;color:#555;margin-top:4px">05 选品工作台 · 离线生成</div></div>' +
      '<div class="pr-meta">生成时间：' + esc(new Date().toLocaleString('zh-CN', { hour12: false })) +
      '<br>目标旺季月份：' + esc(monthsLabel(state.filters.targetMonths)) + '<br>立项节奏：' + esc(RHYTHM) + '</div></div>' +
      '<h2>拍板项目（' + items.length + ' 款）</h2>' +
      (items.length ? '<table><thead><tr><th>决策</th><th>ASIN</th><th>站点</th><th>标题</th><th>售价</th><th>1688 改款抓手</th><th>1688 搜索词</th><th>批注</th></tr></thead><tbody>' + rows + '</tbody></table>'
        : '<p style="font-size:12px;color:#666">当前尚无拍板记录。</p>') +
      '<div class="pr-foot">数据来自本地 03 / 04 / 05 落盘资产，售价/销量/评分为第三方估算；零电池主池 0 带电漏网。</div>';
  }
  function printPack() {
    buildPrintSheet();
    if (typeof window.print === 'function') window.print();
  }
  function importDecisionsFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || '{}'));
        let merged = 0;
        if (data && typeof data.decisions === 'object' && data.decisions) {
          Object.keys(data.decisions).forEach((asin) => {
            const rec = data.decisions[asin];
            if (!rec) return;
            const prev = state.decisions[asin] || {};
            const next = typeof rec === 'string' ? { decision: rec, note: prev.note || '' } : Object.assign({}, prev, rec);
            state.decisions[asin] = next;
            merged++;
          });
        }
        if (Array.isArray(data.target_months) && data.target_months.length) {
          const ms = data.target_months.map(Number).filter((m) => m >= 1 && m <= 12);
          if (ms.length) state.filters.targetMonths = Array.from(new Set(ms)).sort((a, b) => a - b);
        }
        if (typeof data.hide_killed === 'boolean') state.filters.hideKilled = data.hide_killed;
        saveState();
        renderAll();
        toast('已导入决策 JSON：合并 ' + merged + ' 条拍板记录');
      } catch (e) {
        toast('导入失败：JSON 解析错误');
      }
    };
    reader.readAsText(file, 'utf-8');
  }
  function markCategoryBlacklist(catKey, leaf, label) {
    if (!catKey) return;
    state.categoryBlacklist[catKey] = {
      category_key: catKey,
      leaf_node_id: leaf || (catKey.indexOf('leaf:') === 0 ? catKey.slice(5) : ''),
      label: label || catKey,
      category_blacklisted: true,
      at: new Date().toISOString(),
    };
    saveState();
    toast('已整品类拉黑：进入 60 天冷却');
    renderAll();
  }

  function openLightbox(src, caption) {
    const s = safeImgSrc(src);
    const ov = $('#imageLightbox');
    if (!s || !ov) return;
    const img = $('#lightboxImage');
    const cap = $('#lightboxCaption');
    if (img) { img.src = s; img.alt = caption || '证据图大图'; }
    if (cap) cap.textContent = caption || '';
    ov.hidden = false;
    state.lightbox = { src: s, caption: caption || '' };
    const closeBtn = $('#btnCloseLightbox');
    if (closeBtn) { try { closeBtn.focus(); } catch (e) {} }
  }
  function closeLightbox() {
    const ov = $('#imageLightbox');
    if (ov) ov.hidden = true;
    const img = $('#lightboxImage');
    if (img) { img.removeAttribute('src'); img.alt = ''; }
    const cap = $('#lightboxCaption'); if (cap) cap.textContent = '';
    state.lightbox = null;
  }

  /* ---------- Events ---------- */
  function bindEvents() {
    // 站点分段
    $$('#siteSeg input').forEach((inp) => {
      inp.addEventListener('change', () => {
        if (!inp.checked) return;
        state.siteFilter = inp.value;
        state.selectedAsin = null;
        state.selectedClusterId = null;
        renderAll();
      });
    });
    // 4 大 Tab
    $('#mainTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.main-tab');
      if (!btn) return;
      state.activeTab = btn.getAttribute('data-tab') || 'picks';
      state.moreOpen = false; state.exportOpen = false;
      if (state.activeTab !== 'picks' && state.activeTab !== 'all') state.variantCompare = false;
      if (state.activeTab === 'clusters') state.selectedClusterId = null;
      renderAll();
    });
    // 导出菜单 / 抽屉
    $('#btnExportMenu').addEventListener('click', (e) => {
      e.stopPropagation();
      state.exportOpen = !state.exportOpen;
      state.moreOpen = false;
      renderHeader();
    });
    $('#exportMenu').addEventListener('click', (e) => {
      const item = e.target.closest('.menu-item');
      if (!item) return;
      const action = item.getAttribute('data-action');
      state.exportOpen = false;
      renderHeader();
      if (action === 'export-pack') exportPack();
      else if (action === 'export-sync') exportDecisionsSync();
      else if (action === 'import-decisions') $('#importDecisionsFile').click();
      else if (action === 'print-pdf') printPack();
    });
    $('#importDecisionsFile').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importDecisionsFile(f);
      e.target.value = '';
    });
    $('#btnOpenDrawer').addEventListener('click', () => openDrawer());
    $('#btnCloseDrawer').addEventListener('click', closeDrawer);
    $('#drawerBackdrop').addEventListener('click', closeDrawer);
    $('#drawerTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.drawer-tab');
      if (!btn) return;
      state.drawerTab = btn.getAttribute('data-drawer-tab') || 'audit';
      renderDrawer();
    });
    // 第二行筛选
    $('#searchInput').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      renderHeader();
      const list = state.activeTab === 'clusters' ? visibleClusters() : visibleItems();
      ensureSelection(list);
      renderProductList();
      renderWorkspace();
    });
    $('#decisionSeg').addEventListener('click', (e) => {
      const btn = e.target.closest('.dec-seg-btn');
      if (!btn) return;
      const st = btn.getAttribute('data-dec-state') || 'all';
      if (state.filters.decisionState === st) return;
      state.filters.decisionState = st;
      state.moreOpen = false;
      state.variantCompare = false;
      state.selectedAsin = null;
      state.selectedGroupId = null;
      state.selectedClusterId = null;
      renderAll();
    });
    $('#btnMoreFilters').addEventListener('click', (e) => {
      e.stopPropagation();
      state.moreOpen = !state.moreOpen;
      state.exportOpen = false;
      renderHeader();
    });
    $('#moreFilters').addEventListener('click', (e) => e.stopPropagation());
    const onFilterChange = () => {
      renderHeader(); const list = state.activeTab === 'clusters' ? visibleClusters() : visibleItems();
      ensureSelection(list); renderProductList(); renderWorkspace();
    };
    ['priceMin', 'priceMax', 'reviewsMin'].forEach((id) => {
      $('#' + id).addEventListener('input', (e) => { state.filters[id] = e.target.value; onFilterChange(); });
    });
    $('#ratingMin').addEventListener('change', (e) => { state.filters.ratingMin = e.target.value; onFilterChange(); });
    $('#sortSelect').addEventListener('change', (e) => { state.filters.sort = e.target.value; onFilterChange(); });
    $('#intakeDateFilter').addEventListener('change', (e) => { state.filters.intakeDate = e.target.value || ''; onFilterChange(); });
    $('#radarMode').addEventListener('change', (e) => { state.filters.radarMode = e.target.value; onFilterChange(); });
    $('#evergreenProofFilter').addEventListener('change', (e) => { state.filters.evergreenProof = !!e.target.checked; onFilterChange(); });
    $('#aiFilter').addEventListener('change', (e) => { state.filters.aiFilter = e.target.value || ''; onFilterChange(); });
    $('#monthChips').addEventListener('click', (e) => {
      const chip = e.target.closest('.mchip');
      if (!chip) return;
      const m = Number(chip.getAttribute('data-month'));
      const set = new Set(state.filters.targetMonths);
      if (set.has(m)) { if (set.size === 1) { toast('至少保留 1 个目标旺季月份'); return; } set.delete(m); }
      else set.add(m);
      state.filters.targetMonths = Array.from(set).sort((a, b) => a - b);
      saveState(); renderFilters(); onFilterChange();
    });
    const resetAll = () => {
      state.filters = {
        search: '', decisionState: 'all', aiFilter: '', hideKilled: false,
        priceMin: '', priceMax: '', reviewsMin: '', ratingMin: '', intakeDate: '',
        sort: 'recommended', radarMode: 'none', targetMonths: DEFAULT_MONTHS.slice(),
        evergreenProof: false,
      };
      state.variantCompare = false;
      state.moreOpen = false;
      state.exportOpen = false;
      renderAll();
    };
    $('#btnResetFilters').addEventListener('click', resetAll);
    $('#btnResetFilters').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') resetAll(); });
    const applyDecisionState = (st) => {
      state.filters.decisionState = st || 'all';
      state.moreOpen = false;
      state.variantCompare = false;
      state.selectedAsin = null;
      state.selectedGroupId = null;
      state.selectedClusterId = null;
      renderAll();
    };
    const applySwitchTab = (tab) => {
      state.activeTab = tab || 'picks';
      state.moreOpen = false; state.exportOpen = false;
      state.variantCompare = false;
      renderAll();
    };
    // 左侧卡片选择
    $('#productList').addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const leafNav = e.target.closest('[data-leaf-jump]');
      if (leafNav) { jumpToLeafInsight(leafNav.getAttribute('data-leaf-jump')); return; }
      const segBtn = e.target.closest('[data-dec-state]');
      if (segBtn) { applyDecisionState(segBtn.getAttribute('data-dec-state')); return; }
      const tabBtn = e.target.closest('[data-switch-tab]');
      if (tabBtn) { applySwitchTab(tabBtn.getAttribute('data-switch-tab')); return; }
      const gcard = e.target.closest('.group-card');
      if (gcard) { selectGroup(gcard.getAttribute('data-group-id')); return; }
      const pcard = e.target.closest('.product-card');
      if (pcard) { selectItem(pcard.getAttribute('data-asin')); return; }
      const ccard = e.target.closest('.cluster-card');
      if (ccard) { selectCluster(ccard.getAttribute('data-cluster-id')); return; }
    });
    // 右侧工作区交互
    $('#workspace').addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const l2lb = e.target.closest('[data-lightbox-src]');
      if (l2lb) { openLightbox(l2lb.getAttribute('data-lightbox-src'), l2lb.getAttribute('data-lightbox-caption') || ''); return; }
      const leafJump = e.target.closest('[data-item-leaf-jump]');
      if (leafJump) { openItemLeafInsight(); return; }
      const leafNav = e.target.closest('[data-leaf-jump]');
      if (leafNav) { jumpToLeafInsight(leafNav.getAttribute('data-leaf-jump')); return; }
      const segBtn = e.target.closest('[data-dec-state]');
      if (segBtn) { applyDecisionState(segBtn.getAttribute('data-dec-state')); return; }
      const tabBtn = e.target.closest('[data-switch-tab]');
      if (tabBtn) { applySwitchTab(tabBtn.getAttribute('data-switch-tab')); return; }
      const gdec = e.target.closest('.dec-btn[data-group-dec]');
      if (gdec) {
        setGroupDecision(gdec.getAttribute('data-group-id'), gdec.getAttribute('data-group-dec'));
        return;
      }
      const vdec = e.target.closest('[data-variant-dec]');
      if (vdec) {
        state.exportOpen = false; state.moreOpen = false;
        const asin = vdec.getAttribute('data-variant-asin');
        if (!asin) return;
        const keepAsin = state.selectedAsin;
        state.selectedAsin = asin;
        setDecision(asin, vdec.getAttribute('data-variant-dec'));
        state.selectedAsin = keepAsin;
        return;
      }
      const vtog = e.target.closest('[data-variant-toggle]');
      if (vtog) {
        const host = $('#workspace');
        const top = host ? host.scrollTop : 0;
        const panel = $('#variantPanel');
        const pTop = panel ? panel.offsetTop : top;
        const rel = top - pTop;
        state.variantCompare = !state.variantCompare;
        renderWorkspace();
        if (host) host.scrollTop = Math.max(0, pTop + rel + Math.max(0, Math.min(rel, 400)));
        return;
      }
      const vsw = e.target.closest('[data-variant-switch]');
      if (vsw) {
        const asin = vsw.getAttribute('data-variant-switch');
        if (asin) selectItem(asin);
        return;
      }
      const gmember = e.target.closest('[data-group-member]');
      if (gmember) {
        const asin = gmember.getAttribute('data-group-member');
        if (asin) selectItem(asin);
        return;
      }
      const decBtn = e.target.closest('.dec-btn[data-dec]');
      if (decBtn) {
        state.exportOpen = false; state.moreOpen = false;
        const item = selectedItem();
        if (item) setDecision(item.asin, decBtn.getAttribute('data-dec'));
        return;
      }
      const sb = e.target.closest('[data-open-sandbox]');
      if (sb) { openSandbox(); return; }
      const gal = e.target.closest('[data-gallery]');
      if (gal) {
        const item = selectedItem();
        if (!item || !item.images || !item.images.length) return;
        state.galleryIndex = (state.galleryIndex + Number(gal.getAttribute('data-gallery')) + item.images.length) % item.images.length;
        renderWorkspace(); return;
      }
      const thumb = e.target.closest('[data-thumb]');
      if (thumb) {
        state.galleryIndex = Number(thumb.getAttribute('data-thumb')) || 0;
        renderWorkspace(); return;
      }
      const tm = e.target.closest('[data-trend-mode]');
      if (tm) { state.chartMode = tm.getAttribute('data-trend-mode'); renderWorkspace(); return; }
      const bl = e.target.closest('[data-blacklist-category]');
      if (bl) {
        markCategoryBlacklist(bl.getAttribute('data-blacklist-category'), bl.getAttribute('data-leaf'), bl.getAttribute('data-label'));
        return;
      }
    });
    $('#workspace').addEventListener('input', (e) => {
      if (e.target && e.target.id === 'decisionNote') {
        const item = selectedItem();
        if (!item) return;
        const prev = state.decisions[item.asin] || {};
        state.decisions[item.asin] = { decision: prev.decision || null, note: e.target.value, updatedAt: new Date().toISOString() };
        saveState();
      }
    });
    // 全局点击关闭浮层
    document.addEventListener('click', (e) => {
      let changed = false;
      if (state.exportOpen && !e.target.closest('#exportMenu') && !e.target.closest('#btnExportMenu')) { state.exportOpen = false; changed = true; }
      if (state.moreOpen && !e.target.closest('#moreFilters') && !e.target.closest('#btnMoreFilters')) { state.moreOpen = false; changed = true; }
      if (changed) renderHeader();
      if (e.target.closest && e.target.closest('#decisionSeg')) {
        state.selectedAsin = null;
        state.selectedGroupId = null;
        state.selectedClusterId = null;
        state.variantCompare = false;
        renderAll();
      }
    });
    // 沙盘弹窗
    $('#btnCloseSandbox').addEventListener('click', closeSandbox);
    $('#sandboxModal').addEventListener('click', (e) => { if (e.target === $('#sandboxModal')) closeSandbox(); });
    // 证据图大图 lightbox
    const lbClose = $('#btnCloseLightbox');
    if (lbClose) lbClose.addEventListener('click', closeLightbox);
    const lbOv = $('#imageLightbox');
    if (lbOv) lbOv.addEventListener('click', (e) => { if (e.target === lbOv) closeLightbox(); });
    // 键盘快捷
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const _lb = $('#imageLightbox'); if (_lb && !_lb.hidden) { closeLightbox(); return; }
        if (!$('#sandboxModal').hidden) { closeSandbox(); return; }
        if (state.drawerOpen) { closeDrawer(); return; }
        if (state.moreOpen) { state.moreOpen = false; renderHeader(); return; }
        if (state.exportOpen) { state.exportOpen = false; renderHeader(); return; }
      }
      if (!$('#sandboxModal').hidden || state.drawerOpen) return;
      const tag = (e.target && e.target.tagName ? e.target.tagName : '').toUpperCase();
      if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (state.activeTab === 'clusters') {
          const list = visibleClusters(); if (!list.length) return;
          const idx = list.findIndex((c) => c.cluster_id === state.selectedClusterId);
          const next = (idx + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
          selectCluster(list[next].cluster_id); e.preventDefault(); return;
        }
        const units = visibleUnits(); if (!units.length) return;
        const idx = units.findIndex((u) => u.members.some((m) => m.asin === state.selectedAsin));
        const next = (idx + (e.key === 'ArrowDown' ? 1 : -1) + units.length) % units.length;
        const u = units[next];
        if (u.type === 'group') selectGroup(u.groupId, u.rep.asin);
        else selectItem(u.rep.asin);
        e.preventDefault(); return;
      }
      if (state.activeTab !== 'clusters' && (e.key === '1' || e.key === '2' || e.key === '3')) {
        const item = selectedItem(); if (!item) return;
        const dec = e.key === '1' ? 'go' : e.key === '2' ? 'watch' : 'kill';
        setDecision(item.asin, dec);
        e.preventDefault();
      }
    });
  }

  /* ---------- Boot ---------- */
  function boot() {
    loadState();
    bindEvents();
    renderAll();
    window.__WORKBENCH__ = {
      state,
      data: DATA,
      evalTarget: (item, ms) => evalTarget(item, ms),
      evalMomentum: () => ({}),
      evalPainValue: (item) => evalPainValue(item),
      getRadarItems: (mode) => mode === 'clusters' ? visibleClusters() : visibleItems(),
      getVisibleItems: () => visibleItems(),
      getVisibleUnits: () => visibleUnits().map((u) => ({
        type: u.type, groupId: u.groupId || null, asin: u.rep ? u.rep.asin : null,
        member_asins: u.members.map((m) => m.asin), member_count: u.members.length,
        hit_asins: u.hitAsins || [], hit_count: u.hitCount || 0, rep_asin: u.rep ? u.rep.asin : null,
        label: u.type === 'group' ? (u.group.label || '') : '',
      })),
      getDecisionCounts: () => decisionStateCounts(),
      getDecisionState: () => state.filters.decisionState || 'all',
      getGroups: () => GROUPS,
      getVisibleClusters: () => visibleClusters(),
      selectGroup,
      setGroupDecision,
      openDrawer,
      closeDrawer,
      openSandbox,
      closeSandbox,
      buildDecisionsSyncPayload,
      buildMarkdownPack,
      buildSourcingCsv,
      fmtMoney,
      fmtSiteMoney,
    };
  }
  boot();
})();
