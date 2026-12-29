export async function loadMarketViews() {
  const response = await fetch(new URL('./market-views.json?v=a92a9ec7f16a', import.meta.url), { cache: 'no-store' });
  if (!response.ok) throw new Error('市场视角目录读取失败');
  return response.json();
}

export function evidenceFor(view, metrics) {
  return view.metric_ids.flatMap(id => metrics.filter(item => item.id === id));
}

const timestamp = day => Date.parse(`${day}T00:00:00Z`);

export function dailyFreshnessDate(snapshotDate, now = new Date()) {
  const cutoff = new Date(now.getTime() - (18 * 60 + 30) * 60 * 1000)
    .toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const date = new Date(timestamp(cutoff));
  const weekday = date.getUTCDay();
  if (weekday === 6 || weekday === 0) date.setUTCDate(date.getUTCDate() - (weekday === 6 ? 1 : 2));
  const session = date.toISOString().slice(0, 10);
  return session > snapshotDate ? session : snapshotDate;
}

export function isMarketDate(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const time = timestamp(day);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}

function metricState(item, reference, snapshotDate) {
  const { data_state: state, quality_state: quality, observation_date: observed, valid_through: expiry } = item;
  if (quality === 'ERROR' || quality === 'PARTIAL') return quality;
  const cutoff = snapshotDate < reference ? snapshotDate : reference;
  if (state === 'PENDING' || quality !== 'READY' || !isMarketDate(observed) || observed > cutoff) return 'PENDING';
  if ([item.published_date, item.release_date].some(day => isMarketDate(day) && day > cutoff)) return 'PENDING';
  if (expiry && !isMarketDate(expiry)) return 'PENDING';
  if (expiry && reference > expiry) return 'STALE';
  if (state === 'REFERENCE' || item.id === 'liquidity.pboc.repo_rate') {
    return observed === reference ? 'READY' : 'REFERENCE';
  }
  if (expiry) return 'READY';
  return state === 'STALE' || timestamp(reference) - timestamp(observed) > 4 * 86400000 ? 'STALE' : 'READY';
}

export function metricForDate(item, reference, snapshotDate = reference) {
  const data_state = metricState(item, reference, snapshotDate);
  if (data_state !== 'PENDING') return { ...item, data_state };
  return {
    ...item, data_state, value: null, display_value: null, observation_date: null, period_month: null, report_period: null,
    history: [], observations: [], ranking: null, change_display: null, change_basis: null, percentile: null,
    percentile_window: null, percentile_quality_state: 'NOT_APPLICABLE', percentile_error_message: null,
    is_anomalous: false, fetched_at: null, available_at: null,
  };
}

function numericReading(items, id) {
  const value = items.find(item => item.id === id)?.value;
  return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
}

function observedHeadline(view, ready) {
  const read = id => numericReading(ready, id);
  const metric = id => ready.find(item => item.id === id);
  if (view.id === 'activity') {
    const comparison = numericReading(ready, 'market.turnover.vs_20d');
    if (comparison !== null) {
      const movement = comparison > 1 ? '成交比近期更活跃' : comparison < -1 ? '成交较近期降温' : '成交接近近期水平';
      const position = read('market.turnover.top10_position');
      const spread = position === null ? '交易集中程度仍需历史对照'
        : position >= 80 ? '成交比平时更集中于少数股票'
        : position <= 20 ? '成交比平时更分散' : '成交集中程度接近近期常态';
      return `${movement}，${spread}。`;
    }
  }
  if (view.id === 'breadth') {
    const up = numericReading(ready, 'market.breadth.advance_count');
    const down = numericReading(ready, 'market.breadth.decline_count');
    const flat = numericReading(ready, 'market.breadth.flat_count');
    if ([up, down, flat].every(value => value !== null)) {
      const total = up + down + flat;
      const movement = up > total / 2 ? '上涨覆盖多数股票' : down > total / 2 ? '下跌覆盖多数股票' : '涨跌范围都没有超过一半';
      const week = read('market.breadth.advance_avg_5d');
      const month = read('market.breadth.advance_avg_20d');
      const recent = week === null || month === null ? '持续性仍待观察'
        : week > month + 3 ? '近一周上涨覆盖面比前一个月更广'
        : week < month - 3 ? '近一周上涨覆盖面比前一个月更窄' : '近一周上涨覆盖面接近月内水平';
      return `${movement}，${recent}。`;
    }
  }
  if (view.id === 'sentiment') {
    const rate = read('sentiment.limit_open_ratio');
    const follow = read('sentiment.previous_limit_return');
    if (rate !== null && follow !== null) {
      const leg = follow > 0 ? '前一日涨停股多数仍有延续' : follow < 0 ? '前一日涨停股次日整体回落' : '前一日涨停股次日表现分化';
      const pressure = rate >= 50 ? '过半触及涨停的股票未能封住' : '多数触及涨停的股票封住了涨停';
      return `${pressure}，${leg}。`;
    }
  }
  if (view.id === 'rotation') {
    const indices = ['hs300','csi500','csi1000','csi2000'].map(
      key => ready.find(item => item.id === `index.${key}.pct_change`),
    );
    if (indices.every(item => Number.isFinite(item?.period_return_20d))
        && new Set(indices.map(item => item.observation_date)).size === 1) {
      const [large, mid, small, micro] = indices.map(item => item.period_return_20d);
      const leader = Math.max(large, mid, small, micro);
      const spread = leader - Math.min(large, mid, small, micro);
      if (spread < 1) return '近期宽基的表现接近，大小盘风格差异有限。';
      const size = leader === large ? '大盘' : leader === mid ? '中盘' : '较小市值';
      return `近期${size}指数相对领先，不同规模的行情出现分化。`;
    }
  }
  if (view.id === 'global-tech') {
    const tech = read('overseas.nasdaq_vs_sp500.20d');
    const chips = read('overseas.sox_vs_sp500.20d');
    if (tech !== null && chips !== null) {
      return `近一个交易月科技股${tech >= 0 ? '跑赢' : '落后于'}大盘，半导体相对大盘${chips >= 0 ? '占优' : '落后'}。`;
    }
    const sox = numericReading(ready, 'overseas.sox.daily_change');
    if (sox !== null) {
      const direction = sox > 0 ? '上涨' : sox < 0 ? '下跌' : '持平';
      return `海外半导体最近一个交易日${direction}，科技股整体趋势仍待确认。`;
    }
  }
  if (view.id === 'global-risk') {
    const spx = metric('overseas.sp500.daily_change')?.change_20;
    const vix = metric('overseas.fred.vix')?.change_20;
    const credit = metric('overseas.fred.high_yield_spread')?.change_20;
    if ([spx,vix,credit].every(Number.isFinite)) {
      const asia = ['hsi','nikkei','kospi','taiwan'].map(key => metric(`overseas.${key}.daily_change`)?.change_20).filter(Number.isFinite);
      if (spx < 0 && vix > 0 && credit > 0) {
        return asia.filter(value => value < 0).length >= 3
          ? '美股与多数已覆盖的亚太市场走弱，美国波动和信用压力也上升，避险有扩散迹象。'
          : '近一个月美股走弱，波动和信用压力同时上升，美股风险偏好降温。';
      }
      if (spx > 0 && vix < 0 && credit < 0) {
        return asia.filter(value => value > 0).length >= 3
          ? '美股与多数已覆盖的亚太市场走强，美国波动和信用压力也下降，风险偏好有回升迹象。'
          : '近一个月美股走强，波动和信用压力同时下降，美股风险偏好回升。';
      }
      return '近一个月美股、波动率和信用利差的信号不同，整体风险偏好仍分化。';
    }
    return '个别市场或板块的表现不足以判断全球风险偏好。';
  }
  if (view.id === 'external-funding') {
    const dollar = metric('overseas.fred.broad_dollar')?.change_20;
    const real = metric('overseas.fred.us_real_10y')?.change_20;
    if (Number.isFinite(dollar) && Number.isFinite(real)) {
      if (dollar > 0 && real > 0) return '近一个月美元走强、美债实际利率上行，美元融资条件偏紧。';
      if (dollar < 0 && real < 0) return '近一个月美元走弱、美债实际利率下降，美元融资条件有所放松。';
      return '美元与美债实际利率方向不一致，外部融资条件没有显示一致变化。';
    }
  }
  if (view.id === 'flows') {
    const shares = numericReading(ready, 'liquidity.sse.510300.share_change');
    const margin = read('margin.net_buy');
    if (margin !== null && shares !== null &&
        metric('margin.net_buy')?.observation_date === metric('liquidity.sse.510300.share_change')?.observation_date) {
      const alignment = Math.sign(margin) === Math.sign(shares) ? '方向一致' : '方向有所分化';
      return `沪深融资${margin >= 0 ? '买入高于偿还' : '偿还高于买入'}，与所观察的沪深 300 ETF 份额变化${alignment}。`;
    }
    if (shares !== null) {
      const direction = shares > 0 ? '增加' : shares < 0 ? '减少' : '持平';
      return `已观察到单只宽基基金份额${direction}，整体资金与杠杆动向仍待确认。`;
    }
  }
  if (view.id === 'domestic-funding') {
    const current = metric('liquidity.dr007');
    if (Number.isFinite(current?.vs_20d_bp)) {
      const change = current.vs_20d_bp;
      return change > 2 ? '银行间一周资金较近一个月更贵，短期融资条件有所收紧。'
        : change < -2 ? '银行间一周资金较近一个月更便宜，短期融资条件有所放松。'
        : '银行间一周资金价格接近近期水平，暂未见明显松紧变化。';
    }
    if (!current) return '已有长端利率观察，短期资金松紧仍待确认。';
  }
  if (view.id === 'supply') {
    const rank = read('supply.unlock.position');
    const change = read('supply.unlock.monthly_change');
    if (rank !== null) return rank >= 80 ? '当前月已公告的解禁规模高于多数同进度历史月份。'
      : rank <= 20 ? '当前月已公告的解禁规模低于多数同进度历史月份。'
      : '当前月已公告解禁规模处于同进度历史常见区间。';
    if (change !== null) return `已公告解禁规模较上月同进度${change > 0 ? '增加' : change < 0 ? '减少' : '持平'}。详情可看何时新增可卖股票。`;
    if (read('supply.unlock.shares') !== null) return '已取得当月公告的解禁股数，估算市值和历史位置仍待核对。';
  }
  if (view.id === 'ownership' && read('ownership.fund.concentration') !== null) {
    return '已观察跟踪基金的季度持股集中度，跨季度是否继续集中仍需可比披露。';
  }
  if (view.id === 'macro') {
    const pmi = read('macro.cn_pmi');
    const orders = read('macro.cn_pmi_orders');
    if (pmi !== null && orders !== null && metric('macro.cn_pmi').period_month === metric('macro.cn_pmi_orders').period_month) {
      const pattern = pmi >= 50 && orders >= 50 ? '制造业与新订单同步处于扩张区间'
        : pmi < 50 && orders < 50 ? '制造业与新订单同步偏弱' : '制造业整体与新订单表现分化';
      return `${pattern}。货币和信用数据按各自发布的统计月对照。`;
    }
  }
  if (view.id === 'earnings') {
    const profit = read('earnings.profit_growth');
    const breadth = read('earnings.improving_share');
    if (profit !== null && breadth !== null) return `可比样本的总利润同比${profit >= 0 ? '提高' : '下降'}，改善覆盖${breadth >= 50 ? '多数' : '不足一半的'}公司。`;
  }
  if (view.id === 'valuation' && Number.isFinite(metric('valuation.market.pe')?.historical_position)) {
    const rank = metric('valuation.market.pe').historical_position;
    const place = rank >= 80 ? '偏高' : rank <= 20 ? '偏低' : '处于历史常见区间';
    return `沪深 300 估值${place}，详情可对照其他宽基、A/H 定价与盈利预期样本。`;
  }
  if (view.id === 'derivatives') {
    if (read('derivatives.iv30') !== null && read('derivatives.put_skew') !== null) {
      const skew = read('derivatives.put_skew');
      return `在已覆盖的沪深 300 ETF 期权中，下行保护的相对定价${skew > 0 ? '更高' : '较低或接近'}，趋势仍需历史对照。`;
    }
    const volume = ready.filter(item => item.option_ratio === 'put_call_volume'
      && item.value != null && Number.isFinite(Number(item.value)));
    if (volume.length >= 2 && new Set(volume.map(item => item.observation_date)).size === 1) {
      if (volume.every(item => Number(item.value) < 100)) {
        return '在已覆盖的宽基期权中，认购成交比认沽活跃。';
      }
      if (volume.every(item => Number(item.value) > 100)) {
        return '在已覆盖的宽基期权中，认沽成交比认购活跃。';
      }
    }
    return '已有部分期权交易观察，暂无法判断下行保护的价格是否变化。';
  }
  return '已有部分读数，暂不足以判断这个视角。';
}

export function viewOverview(view, evidence, insight) {
  const realItems = evidence.filter(item => item.source === 'PUBLIC' || item.source === 'TUSHARE');
  const ready = realItems.filter(item => item.data_state === 'READY');
  const primaryIds = view.primary_ids || view.metric_ids;
  const connected = realItems.some(item => primaryIds.includes(item.id));
  const statuses = ['ERROR', 'STALE', 'PARTIAL', 'PENDING'].filter(
    state => realItems.some(item => item.data_state === state),
  );
  let headline = '数据未齐，暂无法判断。';
  if (ready.length) {
    headline = insight?.state === 'READY' && !insight.evidence_updated && insight.summary?.opinion
      ? insight.summary.opinion : observedHeadline(view, ready);
  } else if (statuses.includes('ERROR')) {
    headline = '数据取数失败，暂无法判断。';
  } else if (statuses.includes('STALE')) {
    headline = '已有读数已过期，暂无法判断当前情况。';
  }
  return { connected, headline, statuses };
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
}[char]));
const statusLabels = { ERROR: '取数失败', STALE: '有过期数据', PARTIAL: '数据未齐', PENDING: '待取数' };
export const stateLabels = {DEMO:'待接入', ERROR:'取数失败', PARTIAL:'数据未齐', STALE:'已过期', PENDING:'待取数', READY:'已取得', REFERENCE:'最近公告'};

function metricBadge(item) {
  return `<span class="quality-badge ${escapeHtml(item.data_state || 'PENDING')}">${stateLabels[item.data_state] || '待取数'}</span>`;
}

export function angleEvidenceMarkup(items) {
  return items.map(item => {
    const observation = item.data_state === 'REFERENCE' ? `公告 ${item.observation_date}`
      : item.source === 'DEMO' ? '真实数据尚未接入'
      : item.period_month || item.report_period || item.observation_date || '无有效观测日期';
    return `<article class="angle-metric">
      <div><h3>${escapeHtml(item.name)}</h3>${metricBadge(item)}</div><strong class="angle-value">${escapeHtml(item.display_value || (item.data_state === 'DEMO' ? '待接入' : '—'))}</strong>
      <p>${escapeHtml(observation)}${item.change_display ? ` · ${escapeHtml(item.change_display)}` : ''}</p>
      <p>${escapeHtml(item.description)}</p>${item.error_message && ['ERROR','PARTIAL','PENDING'].includes(item.data_state) ? `<p class="${item.data_state === 'ERROR' ? 'error-copy' : 'stale-copy'}">${escapeHtml(item.error_message)}</p>` : ''}
      ${item.data_state === 'STALE' && item.expected_observation_date && item.expected_observation_date !== item.observation_date ? `<p class="stale-copy">此快照预期取得 ${escapeHtml(item.expected_observation_date)} 的观测。</p>` : ''}
      ${item.data_state === 'STALE' ? '<p class="stale-copy">此读数已过期，不能代表当前市场。</p>' : ''}
      ${(item.observations || []).map(row => `<p>${escapeHtml(row.label)} · ${escapeHtml(row.value)}</p>`).join('')}
      ${(item.ranking || []).map(row => `<p>${escapeHtml(row.rank)}. ${escapeHtml(row.name)} · ${escapeHtml(row.pct_change)}</p>`).join('')}
      ${item.history?.length >= 2 ? `<p>历史观测 ${item.history.length} 个点 · ${escapeHtml(item.history[0])} → ${escapeHtml(item.history.at(-1))}</p>` : ''}
      ${item.source !== 'DEMO' ? `<a href="${escapeHtml(item.source_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.source_name)} ↗</a>` : ''}
    </article>`;
  }).join('');
}

export function optionRatiosMarkup(metrics) {
  const groups = new Map();
  for (const item of metrics.filter(metric => metric.option_ratio)) {
    if (!groups.has(item.underlying_code)) groups.set(item.underlying_code, []);
    groups.get(item.underlying_code).push(item);
  }
  return [...groups].map(([code, items]) => `<article class="surface pressure-card">
    <div class="side-heading"><h3>${escapeHtml(items[0].underlying_name)}</h3><span class="source-tag">${escapeHtml(code)}</span></div>
    ${items.map(item => {
      const label = item.option_ratio === 'put_call_volume' ? '成交认沽/认购比' : '持仓认沽/认购比';
      const error = item.quality_state === 'ERROR';
      const inputs = (item.observations || []).map(row => `${escapeHtml(row.label)} ${escapeHtml(row.value)}`).join('　·　');
      const note = error ? escapeHtml(item.error_message) : item.observation_date
        ? `${escapeHtml(item.observation_date)} · ${stateLabels[item.data_state] || '待取数'}<br>${inputs}` : '刷新公开数据后显示';
      return `<div class="pressure-ratio">
        <div><span>${label}</span><strong${error ? ' class="pressure-error"' : ''}>${error ? '数据错误' : escapeHtml(item.display_value ?? '待取数')}</strong>${metricBadge(item)}</div>
        <p>${note}</p>
      </div>`;
    }).join('')}
  </article>`).join('');
}

export function optionExpiryMarkup(calendar, referenceDate) {
  if (calendar.quality_state === 'ERROR') {
    return `<div class="error-detail" role="alert"><strong>数据错误</strong><p>${escapeHtml(calendar.error_message)}</p></div>`;
  }
  if (calendar.quality_state === 'PENDING') {
    return '<p class="pressure-copy">待取数。刷新公开数据后读取最近一份已确认的到期公告。</p>';
  }
  return calendar.events.map(event => `<div class="expiry-event">
    <div><span>最后交易日 / 行权日 / 到期日</span><time datetime="${escapeHtml(event.expiry_date)}">${escapeHtml(event.expiry_date)}</time></div>
    <div><span>${event.underlyings.map(({ name }) => escapeHtml(name)).join(' · ')}</span><p>公告发布 ${escapeHtml(event.published_date)} · 查询截至 ${escapeHtml(calendar.reference_date)}${event.expiry_date < referenceDate ? ' · 已到期（旧公告）' : ''}</p></div>
    <a class="pressure-link" href="${escapeHtml(event.source_url)}" target="_blank" rel="noopener noreferrer">公告原文 ↗</a>
  </div>`).join('');
}

export function insightMarkup(item, referenceDate, today) {
  if (item?.state !== 'READY') {
    return `<p class="insight-empty">${escapeHtml(item?.message || '此快照尚未生成 AI 解读。')}</p>`;
  }
  const labels = [['current', '当前情况'], ['trend', '趋势'], ['opinion', '观点'], ['risks', '需关注']];
  const historical = referenceDate && referenceDate !== today
    ? `<p class="stale-copy">这份观点对应 ${escapeHtml(referenceDate)} 的行情快照。</p>` : '';
  const revised = item.evidence_updated
    ? '<p class="stale-copy">这份解读生成后，相关指标已有补录。下方指标显示补录后的读数。</p>' : '';
  const sections = labels.map(([key, title]) =>
    `<div><strong>${title}</strong><p>${escapeHtml(item.summary[key])}</p></div>`).join('');
  const metadata = [item.provider, item.model, item.generated_at?.replace('T', ' ')]
    .filter(Boolean).map(escapeHtml).join(' · ');
  return `${historical}${revised}<div class="insight-sections">${sections}</div><p class="insight-meta">${metadata}</p>`;
}

export function marketBriefMarkup(item) {
  const { headline, session, trend, watch } = item?.summary ?? {};
  const usable = item?.state === 'READY' && !item.evidence_updated && [headline, session, trend, watch].every(Boolean);
  const message = item?.evidence_updated ? '该版本的数据已更新，AI 市场总结待刷新。'
    : item?.message || '该版本暂无 AI 市场总结。';
  return `<section class="surface market-brief" aria-labelledby="market-brief-title">
    <h2 id="market-brief-title">AI 市场总结</h2>
    ${usable ? `<div class="market-brief-body">
      <div class="market-brief-lead"><h3>${escapeHtml(headline)}</h3><p>${escapeHtml(session)}</p></div>
      <dl><div><dt>趋势</dt><dd>${escapeHtml(trend)}</dd></div>
      <div><dt>异常与观察</dt><dd>${escapeHtml(watch)}</dd></div></dl>
    </div>` : `<p class="insight-empty">${escapeHtml(message)}</p>`}
  </section>`;
}

function breadthReading(metrics) {
  const zbt = metrics.find(item => item.id === 'market.breadth.zbt');
  if (!zbt || zbt.source === 'DEMO') return '';
  if (zbt.data_state !== 'READY' || !Number.isFinite(zbt.value)) {
    return '<p class="muted-trend">ZBT · 暂无有效读数</p>';
  }
  const status = zbt.observations?.find(row => row.label === '宽度状态')?.value;
  const tag = status ? ' · ' + escapeHtml(status) : '';
  const historical = zbt.observations?.some(row => row.label === '来源') ? ' · 重算' : '';
  return `<p class="muted-trend">ZBT <strong>${zbt.value.toFixed(2)}%</strong>${tag}${historical}</p>`;
}

export function marketOverviewMarkup(views, metrics, insightFor) {
  const cards = [];
  const pending = [];
  for (const view of views) {
    if (view.conditional && !evidenceFor(view, metrics).some(item => item.is_anomalous && item.data_state === 'READY')) continue;
    const { connected, headline, statuses } = viewOverview(
      view, evidenceFor(view, metrics), insightFor(view.id),
    );
    const id = escapeHtml(view.id);
    const title = escapeHtml(view.title);
    if (!connected) {
      pending.push(`<li><button type="button" data-angle="${id}">${title}</button></li>`);
      continue;
    }
    const badges = statuses.map(state =>
      `<span class="quality-badge ${state}">${statusLabels[state]}</span>`,
    ).join('');
    const alertClass = statuses.includes('ERROR') ? ' has-error'
      : statuses.some(state => state === 'PARTIAL' || state === 'STALE') ? ' has-warning' : '';
    cards.push(`<article class="surface dimension-card${alertClass}">
      <div class="dimension-head"><h2>${title}</h2></div>
      ${badges ? `<div class="quality-row">${badges}</div>` : ''}
      <p class="dimension-summary">${escapeHtml(view.conditional ? '已达交易异常提示条件，详情可查看触发依据。' : headline)}</p>
      ${view.id === 'breadth' ? breadthReading(metrics) : ''}
      <div class="dimension-actions"><button type="button" data-angle="${id}">查看详情 ↗</button></div>
    </article>`);
  }
  if (pending.length) {
    cards.push(`<details class="surface market-views-waiting">
      <summary>待接入的视角（${pending.length}）</summary><ul>${pending.join('')}</ul>
    </details>`);
  }
  return cards.join('');
}
