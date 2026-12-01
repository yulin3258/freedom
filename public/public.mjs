const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const angles = [
  ['市场走势与广度','指数强弱 · 上涨覆盖范围',['指数表现','市场宽度']],
  ['流动性','资金价格 · 成交活跃度 · ETF 份额',['流动性']],
  ['交易情绪','融资参与 · 涨跌停 · 炸板情况',['交易情绪']],
  ['行业轮动','领涨方向 · 行业参与度',['行业轮动']],
  ['期权结构与到期','成交与持仓结构 · 到期日历',['衍生品']],
  ['宏观','货币供给 · 经济景气 · 长期利率',['宏观']],
  ['海外半导体','SOX 表现 · 海外行业线索',['海外联动']],
];
const labels = {READY:'已取得',STALE:'已过期',ERROR:'取数失败',PENDING:'待取数',EXPIRED:'已到期'};
const today = new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Shanghai'});
let snapshot;
let archiveIndex;
let activeDate;
let accessPassword;
const viewDate = () => activeDate===archiveIndex?.latest ? today : snapshot?.reference_date || today;
const decodeBase64 = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
async function decryptSnapshot(encrypted, password) {
  if (encrypted.version !== 1 || encrypted.kdf !== 'PBKDF2-SHA256' || encrypted.iterations !== 600000) throw new Error('加密快照格式无效');
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:decodeBase64(encrypted.salt),iterations:encrypted.iterations},material,{name:'AES-GCM',length:256},false,['decrypt']);
  const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:decodeBase64(encrypted.nonce)},key,decodeBase64(encrypted.ciphertext));
  return JSON.parse(new TextDecoder().decode(bytes));
}
function state(item) {
  if (item.quality_state === 'ERROR') return 'ERROR';
  if (item.quality_state !== 'READY' || !item.observation_date) return 'PENDING';
  const reference = viewDate();
  const age = (Date.parse(reference + 'T00:00:00Z') - Date.parse(item.observation_date + 'T00:00:00Z')) / 86400000;
  return age < 0 || age > 4 ? 'STALE' : 'READY';
}
function badge(value) { return `<span class="quality-badge ${value}">${labels[value] || '待取数'}</span>`; }
function insight(name, detailed=false) {
  const item = snapshot.insights?.[name];
  if (!item) return detailed
    ? '<p class="insight-empty">AI 解读尚未生成。需在本地配置百炼密钥并重新发布。</p>'
    : '<p class="insight-empty">AI 解读待生成</p>';
  if (item.state !== 'READY') return `<p class="insight-empty">${esc(item.message || 'AI 解读未生成')}</p>`;
  const date = item.generated_at?.slice(0,10);
  const archived = date && date !== today;
  if (!detailed) return `<strong>${archived ? `历史观点 · ${esc(date)}` : 'AI 观点'}</strong><p>${esc(item.summary.opinion)}</p>`;
  return `${archived ? `<p class="stale-copy">这份解读生成于 ${esc(date)}，是历史观点；请核对最新观测日。</p>` : ''}<div class="insight-sections">${[['current','当前情况'],['trend','趋势'],['opinion','观点'],['risks','需关注']].map(([key,title]) => `<div><strong>${title}</strong><p>${esc(item.summary[key])}</p></div>`).join('')}</div><p class="insight-meta">${esc(item.model)} · ${esc(item.generated_at?.replace('T',' '))}</p>`;
}
function card([name,desc,categories], index) {
  const items = snapshot.indicators.filter(x=>categories.includes(x.category));
  const summaries = ['ERROR','STALE','PENDING'].map(key=>{
    const n=items.filter(x=>state(x)===key).length;
    return n ? `<span class="quality-badge ${key}">${n} 项${labels[key]}</span>` : '';
  }).join('');
  const shown = items.filter(x=>x.display_value || state(x)==='ERROR').slice(0, name==='期权结构与到期' ? 3 : 2);
  const statement = snapshot.insights?.[name]?.state === 'READY' ? '本地生成的 AI 解读' :
    shown.some(x=>x.display_value) ? '仅供核对历史观测；当前情况需结合日期判断' : '暂无有效公开读数，暂不判断市场方向';
  return `<article class="surface dimension-card ${items.some(x=>state(x)==='ERROR')?'has-error':''}">
    <div class="dimension-head"><h2>${esc(name)}</h2><span class="dimension-number">${String(index+1).padStart(2,'0')}</span></div>
    <p class="dimension-context">${esc(desc)}</p><div class="quality-row">${summaries || badge(items.length ? 'READY' : 'PENDING')}</div>
    <p class="dimension-summary">${statement}</p>
    ${shown.length ? `<ul>${shown.map(x=>`<li><span>${esc(x.name)}<small>${esc(x.observation_date || (state(x)==='ERROR' ? x.error_message || '来源失败' : '无观测日'))}</small></span><strong>${esc(x.display_value || '—')} ${badge(state(x))}</strong></li>`).join('')}</ul>` : ''}
    <div class="card-ai">${insight(name)}</div><div class="dimension-actions"><button type="button" data-angle="${esc(name)}">查看详情 ↗</button></div>
  </article>`;
}
function expiryMarkup() {
  const data=snapshot.expiry;
  if(data.quality_state==='ERROR') return `<p class="error-copy">公告取数失败：${esc(data.error_message)}</p>`;
  if(!data.events?.length) return '<p>暂无已确认的到期公告。</p>';
  return data.events.map(event=>{
    const expired=event.expiry_date < viewDate();
    return `<div class="expiry-event"><div><span>最后交易日 / 行权日 / 到期日</span><time>${esc(event.expiry_date)}</time> ${badge(expired?'EXPIRED':'READY')}</div><div>${(event.underlyings||[]).map(x=>esc(x.name)).join(' · ')}<p>公告 ${esc(event.published_date)} · 快照查询截至 ${esc(data.reference_date || '未知')}</p></div><a class="pressure-link" href="${esc(event.source_url)}" target="_blank" rel="noopener noreferrer">公告原文 ↗</a></div>`;
  }).join('');
}
function openAngle(name) {
  const angle=angles.find(x=>x[0]===name);
  if(!angle) return;
  $('#angle-title').textContent=name;
  $('#angle-description').textContent=angle[1];
  $('#angle-insight').innerHTML=insight(name,true);
  $('#angle-ai-date').textContent=snapshot.insights?.[name]?.generated_at?.slice(0,10) || '';
  $('#angle-metrics').innerHTML=snapshot.indicators.filter(x=>angle[2].includes(x.category)).map(x=>{
    const quality=state(x);
    return `<article class="angle-metric"><div><h3>${esc(x.name)}</h3>${badge(quality)}</div>
      <strong class="angle-value">${esc(x.display_value || '—')}</strong><p>观测日 ${esc(x.observation_date || '未知')}</p>
      ${quality==='ERROR'?`<p class="error-copy">${esc(x.error_message || '来源失败')}</p>`:''}
      ${quality==='STALE'?'<p class="stale-copy">旧读数，不能代表当前情况。</p>':''}
      <p>${esc(x.description)}</p><p>${x.history?.length>=2 ? `近期 ${x.history.length} 个观测值；趋势请结合日期核验` : '连续历史不足，无法判断趋势'}</p>
      <a href="${esc(x.source_url)}" target="_blank" rel="noopener noreferrer">${esc(x.source_name)} ↗</a></article>`;
  }).join('');
  $('#public-expiry').hidden=name!=='期权结构与到期';
  if(name==='期权结构与到期') $('#expiry-content').innerHTML=expiryMarkup();
  $('#angle-dialog').showModal();
}
function renderSnapshot() {
  if(snapshot.schema_version!==1 || !Array.isArray(snapshot.indicators) || snapshot.indicators.some(x=>x.source!=='PUBLIC')) throw new Error('公开数据格式无效');
  $('#unlock-section').hidden=true;
  $('#public-banner').hidden=false;
  $('#market').hidden=false;
  $('#publish-time').textContent=`本机生成 ${snapshot.generated_at?.replace('T',' ') || '未知'}（北京时间）`;
  const last=snapshot.indicators.filter(x=>x.display_value).map(x=>x.observation_date).filter(Boolean).sort().at(-1);
  $('#market-asof').textContent=last?`快照日期 ${snapshot.reference_date} · 最近观测 ${last} · 各指标日期独立`:`快照日期 ${snapshot.reference_date} · 暂无有效公开观测`;
  $('#snapshot-date').value=activeDate;
  $('#snapshot-note').textContent=activeDate===archiveIndex.latest ? '当前最新发布' : `历史快照 · 最新发布 ${archiveIndex.latest}`;
  $('#market-cards').innerHTML=angles.map(card).join('');
}
async function fetchJson(path) {
  const response=await fetch(path,{cache:'no-store'});
  if(!response.ok) throw new Error(`数据下载失败：HTTP ${response.status}`);
  return response.json();
}
function validateArchiveIndex(index) {
  const validDay=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value+'T00:00:00Z'));
  if(index?.version!==1 || !Array.isArray(index.dates) || !index.dates.length ||
     index.dates.some(day=>!validDay(day)) ||
     index.dates.some((day,i)=>i>0 && index.dates[i-1]>=day) ||
     index.latest!==index.dates.at(-1)) throw new Error('历史日期目录无效');
  return index;
}
async function loadSnapshot(day,password) {
  if(!archiveIndex.dates.includes(day)) throw new Error('该日期未发布快照');
  const encrypted=await fetchJson(`./snapshots/${day}.enc.json`);
  const result=await decryptSnapshot(encrypted,password);
  if(result.schema_version!==1 || result.reference_date!==day || !Array.isArray(result.indicators) ||
     result.indicators.some(item=>item.source!=='PUBLIC')) throw new Error('公开快照内容与日期不符');
  return result;
}
async function unlock(event) {
  event.preventDefault();
  const button=$('#unlock-form button');
  const input=$('#site-password');
  button.disabled=true;
  $('#unlock-status').textContent='正在解锁…';
  try {
    archiveIndex=validateArchiveIndex(await fetchJson('./snapshots/index.json'));
    const decrypted=await loadSnapshot(archiveIndex.latest,input.value);
    accessPassword=input.value;
    snapshot=decrypted;
    activeDate=archiveIndex.latest;
    $('#snapshot-date').replaceChildren(...archiveIndex.dates.slice().reverse().map(day=>new Option(day+(day===archiveIndex.latest?' · 最新':''),day)));
    input.value='';
    input.blur();
    $('#unlock-status').textContent='';
    renderSnapshot();
  }catch(error){
    $('#unlock-status').textContent=error.name==='OperationError'?'密码错误或快照损坏':error.message;
    input.select();
  }finally{
    button.disabled=false;
  }
}
async function selectSnapshot(event) {
  const selector=event.currentTarget;
  const previous=activeDate;
  selector.disabled=true;
  $('#snapshot-status').textContent='正在读取该日快照…';
  try {
    const selected=await loadSnapshot(selector.value,accessPassword);
    if($('#angle-dialog').open) $('#angle-dialog').close();
    snapshot=selected;
    activeDate=selector.value;
    renderSnapshot();
    $('#snapshot-status').textContent='';
  }catch(error){
    selector.value=previous;
    $('#snapshot-status').textContent=`切换失败：${error.message}`;
  }finally{
    selector.disabled=false;
  }
}
$('#close-angle').addEventListener('click',()=>$('#angle-dialog').close());
$('#market-cards').addEventListener('click',e=>{const button=e.target.closest('[data-angle]');if(button) openAngle(button.dataset.angle);});
$('#snapshot-date').addEventListener('change',selectSnapshot);
$('#unlock-form').addEventListener('submit',unlock);
if (!window.matchMedia('(max-width: 680px)').matches) $('#site-password').focus();
