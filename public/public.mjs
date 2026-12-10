import {
  angleEvidenceMarkup, evidenceFor, insightMarkup, loadMarketViews, marketOverviewMarkup,
  optionExpiryMarkup, optionRatiosMarkup,
} from './market-views.mjs?v=da6b287ca70b';

const $ = selector => document.querySelector(selector);
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
const timestamp = day => Date.parse(`${day}T00:00:00Z`);
const validDay = day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
  && Number.isFinite(timestamp(day)) && new Date(timestamp(day)).toISOString().slice(0, 10) === day;
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const allowedSources = new Set(['PUBLIC', 'TUSHARE']);

let views;
let snapshot;
let archiveIndex;
let activeEdition;
let accessPassword;
let loadingDate = false;
let readings = [];

export function validateArchiveIndex(index) {
  const dates = index?.dates;
  if (index?.version !== 2 || !Array.isArray(dates) || !dates.length
      || dates.some((day, position) => !validDay(day) || (position > 0 && dates[position - 1] >= day))
      || index.latest !== dates.at(-1)) {
    throw new Error('历史日期目录无效');
  }
  return index;
}

export function previousTradingDay(index, day) {
  return index.dates[index.dates.indexOf(day) - 1];
}

function validEdition(edition) {
  return Array.isArray(edition?.indicators) && edition.indicators.every(item => allowedSources.has(item?.source))
    && isObject(edition.insights) && Array.isArray(edition.expiry?.events);
}

export function validateSnapshot(result, day) {
  if (result?.schema_version !== 2 || result.reference_date !== day
      || typeof result.generated_at !== 'string' || !validEdition(result)
      || (result.close != null && !validEdition(result.close))) {
    throw new Error('公开快照内容或日期无效');
  }
  return result;
}

export function snapshotEdition(result, edition) {
  return edition === 'close' && result.close ? result.close : result;
}

const decodeBase64 = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));

async function decryptSnapshot(encrypted, password) {
  if (encrypted.version !== 1 || encrypted.kdf !== 'PBKDF2-SHA256' || encrypted.iterations !== 600000) {
    throw new Error('加密快照格式无效');
  }
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: decodeBase64(encrypted.salt), iterations: encrypted.iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decodeBase64(encrypted.nonce) }, key, decodeBase64(encrypted.ciphertext));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function readingState(item, reference) {
  if (['ERROR', 'PARTIAL'].includes(item.quality_state)) return item.quality_state;
  if (item.quality_state !== 'READY' || !validDay(item.observation_date)) return 'PENDING';
  if (item.valid_through) {
    if (!validDay(item.valid_through)) return 'PENDING';
    return item.observation_date <= reference && reference <= item.valid_through ? 'READY' : 'STALE';
  }
  const age = (timestamp(reference) - timestamp(item.observation_date)) / 86400000;
  return age < 0 || age > 4 ? 'STALE' : 'READY';
}

function viewDate() {
  const current = snapshot.reference_date === archiveIndex.latest && (!snapshot.close || activeEdition === 'backfill');
  return current ? today() : snapshot.reference_date;
}

function openAngle(id) {
  const view = views.find(entry => entry.id === id);
  if (!view) return;
  const edition = snapshotEdition(snapshot, activeEdition);
  const details = evidenceFor(view, readings);
  const derivatives = id === 'derivatives';
  $('#angle-title').textContent = view.title;
  $('#angle-description').textContent = view.question;
  $('#angle-insight').innerHTML = insightMarkup(edition.insights[id], snapshot.reference_date, today());
  $('#angle-metrics').innerHTML = angleEvidenceMarkup(derivatives ? details.filter(item => !item.option_ratio) : details);
  if (!details.length) $('#angle-metrics').textContent = '这个视角所需的指标在所选快照尚未接入。';
  $('#pressure').hidden = !derivatives;
  if (derivatives) {
    $('#pressure').open = true;
    $('#pressure-options').innerHTML = optionRatiosMarkup(readings);
    $('#pressure-expiry').innerHTML = optionExpiryMarkup(edition.expiry, viewDate());
  }
  $('#angle-dialog').showModal();
}

function updateNavigation() {
  const day = snapshot.reference_date;
  $('#snapshot-date').disabled = loadingDate;
  $('#previous-snapshot').disabled = loadingDate || !previousTradingDay(archiveIndex, day);
  $('#latest-snapshot').disabled = loadingDate || day === archiveIndex.latest;
  $('#close-edition').disabled = loadingDate;
  $('#backfill-edition').disabled = loadingDate;
}

function renderSnapshot() {
  const day = snapshot.reference_date;
  const edition = snapshotEdition(snapshot, activeEdition);
  const reference = viewDate();
  readings = edition.indicators.map(item => ({ ...item, data_state: readingState(item, reference) }));
  const latest = readings.filter(item => item.display_value).map(item => item.observation_date).filter(Boolean).sort().at(-1);
  $('#market-asof').textContent = latest ? `最新观测 ${latest} · 非实时行情` : '等待真实数据';
  $('#header-date').textContent = `快照 · ${day}`;
  const generated = edition.generated_at || snapshot.generated_at;
  $('#publish-time').textContent = `站点生成 ${generated.replace('T', ' ').replace(/\+08:00$/, '')}（北京时间）`;
  $('#snapshot-date').value = day;
  $('#snapshot-editions').hidden = !snapshot.close;
  $('#close-edition').setAttribute('aria-pressed', String(activeEdition === 'close'));
  $('#backfill-edition').setAttribute('aria-pressed', String(activeEdition === 'backfill'));
  $('#market-cards').innerHTML = marketOverviewMarkup(views, readings, id => edition.insights[id]);
  updateNavigation();
}

function showSnapshot(selected) {
  if ($('#angle-dialog').open) $('#angle-dialog').close();
  snapshot = selected;
  activeEdition = selected.close ? 'backfill' : 'close';
  renderSnapshot();
}

async function fetchJson(path) {
  const response = await fetch(path, { cache: 'no-store' });
  if (!response.ok) throw new Error(`数据下载失败：HTTP ${response.status}`);
  return response.json();
}

async function loadSnapshot(day, password) {
  if (!archiveIndex.dates.includes(day)) throw new Error('该日期未发布快照');
  const encrypted = await fetchJson(`./snapshots/${day}.enc.json`);
  return validateSnapshot(await decryptSnapshot(encrypted, password), day);
}

async function unlock(event) {
  event.preventDefault();
  const button = $('#unlock-form button');
  const input = $('#site-password');
  if (button.disabled) return;
  button.disabled = true;
  $('#unlock-status').textContent = '正在解锁…';
  try {
    const [index, catalog] = await Promise.all([
      fetchJson('./snapshots/index.json'),
      views ? Promise.resolve(views) : loadMarketViews(),
    ]);
    archiveIndex = validateArchiveIndex(index);
    views = catalog;
    const password = input.value;
    const decrypted = await loadSnapshot(archiveIndex.latest, password);
    $('#snapshot-date').replaceChildren(...archiveIndex.dates.slice().reverse().map(day =>
      new Option(day + (day === archiveIndex.latest ? ' · 最新' : ''), day)));
    showSnapshot(decrypted);
    accessPassword = password;
    input.value = '';
    $('#unlock-status').textContent = '';
    $('#unlock-section').hidden = true;
    $('#market-nav').hidden = false;
    $('#quality-banner').hidden = false;
    $('#market').hidden = false;
    $('#market-title').focus();
  } catch (error) {
    $('#unlock-status').textContent = error.name === 'OperationError' ? '密码错误或快照损坏' : error.message;
    input.select();
  } finally {
    button.disabled = false;
  }
}

async function selectSnapshot(day) {
  if (loadingDate || !day || day === snapshot.reference_date) return;
  loadingDate = true;
  updateNavigation();
  const status = $('#snapshot-status');
  status.textContent = `正在读取 ${day} 的快照…`;
  try {
    showSnapshot(await loadSnapshot(day, accessPassword));
    status.textContent = '';
  } catch (error) {
    $('#snapshot-date').value = snapshot.reference_date;
    status.textContent = `切换失败：${error.message}`;
  } finally {
    loadingDate = false;
    updateNavigation();
  }
}

function selectEdition(edition) {
  if (loadingDate || !snapshot.close || edition === activeEdition) return;
  activeEdition = edition;
  $('#snapshot-status').textContent = '';
  renderSnapshot();
}

if (typeof document !== 'undefined') {
  $('#close-angle').addEventListener('click', () => $('#angle-dialog').close());
  $('#market-cards').addEventListener('click', event => {
    const button = event.target.closest('[data-angle]');
    if (button) openAngle(button.dataset.angle);
  });
  $('#snapshot-date').addEventListener('change', event => selectSnapshot(event.currentTarget.value));
  $('#previous-snapshot').addEventListener('click', () => selectSnapshot(previousTradingDay(archiveIndex, snapshot.reference_date)));
  $('#latest-snapshot').addEventListener('click', () => selectSnapshot(archiveIndex.latest));
  $('#close-edition').addEventListener('click', () => selectEdition('close'));
  $('#backfill-edition').addEventListener('click', () => selectEdition('backfill'));
  $('#unlock-form').addEventListener('submit', unlock);
  if (!window.matchMedia('(max-width: 680px)').matches) $('#site-password').focus();
}
