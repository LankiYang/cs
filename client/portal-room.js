import { initialArenaWeapon, arenaLoadingStep } from './arena/loading.js';
import { arenaPresentation } from './arena/modes.js';
import { arenaMaps, matchModes } from '../shared/match-modes.js';
import {PERFORMANCE_MAPS} from '../shared/performance-map-pool.js';
import {ToyIdentity} from '../scripts/maps/mode-ui/toy-identity.js';
import {getStaticRuntime,lobbyHref} from '../shared/static-runtime.js';
import '../scripts/maps/mode-ui/portal-theme.css';
import './portal-room.css';

export function mountPortalRoom(id, params) {
  const map = PERFORMANCE_MAPS.find(item => item.id === id);
  const rt = getStaticRuntime();
  const staticBase = rel => rt ? new URL('./' + rel.replace(/^\/+/, ''), document.baseURI).href : ('/perf/' + rel.replace(/^\/+/, ''));
  const library = lobbyHref();
  for (const link of document.querySelectorAll('[data-map-library]')) {
    link.href = library;
    link.textContent = '对战大厅';
  }

  // Set the first visible loading frame before importing the match and role assets.
  if (Object.hasOwn(arenaMaps, id)) {
    const arena = arenaMaps[id];
    const mode = matchModes.modes[arena.modes[0]];
    const { intro, loading: summary, weaponPrefix = '' } = arenaPresentation(mode.id);
    const weapon = initialArenaWeapon(mode, params);
    document.body.classList.add('arena-match', 'portal-room', mode.id);
    const loading = document.getElementById('loading-screen');
    loading.querySelector('.wordmark').href = library;
    document.title = mode.label + ' · ' + arena.nameZh + ' · 随时随地CS';
    loading.querySelector('#load-bytes').textContent = summary;
    arenaLoadingStep(0, '正在获取地图资源');
    loading.querySelector('.loading-tactical img')?.remove();
    loading.querySelector('h1').textContent = arena.name.toUpperCase();
    loading.querySelector('.loading-location').textContent = arena.nameZh;
    loading.querySelector('.loading-map-title p').textContent = intro.description;
    loading.querySelector('#loading-mode').textContent = mode.label + ' · ' + (intro.capacityPrefix ?? '') + mode.capacity + ' 人';
    loading.querySelector('#loading-team').textContent = intro.team;
    loading.querySelector('#loading-weapon').textContent = weaponPrefix + weapon.toUpperCase();
    loading.querySelector('#loading-tip').textContent = intro.tip;
    const cover = staticBase('mode-previews/' + (arena.cover || arena.preview));
    loading.style.setProperty('--loading-map-cover', 'url("' + cover + '")');
    return;
  }
  if (!map) return;
  document.body.classList.add('portal-room');
  document.documentElement.style.background = '#10191e';

  const brand = document.querySelector('#loading-screen .loading-header .wordmark');
  brand.className = 'portal-brand';
  brand.href = library;
  brand.setAttribute('aria-label', '随时随地CS，返回对战大厅');
  brand.innerHTML = '<span class="portal-mark" aria-hidden="true"><svg viewBox="0 0 64 64" fill="none" focusable="false"><path d="M16 3.5H48L60.5 16V48L48 60.5H16L3.5 48V16L16 3.5Z" fill="#12151a" stroke="#eef0f2" stroke-opacity="0.26" stroke-width="2"/><path d="M5.4 17.4L17.4 5.4H27" stroke="#d4a857" stroke-width="2.4"/><path d="M58.6 46.6L46.6 58.6H37" stroke="#d4a857" stroke-width="2.4"/><rect x="30.8" y="7" width="2.4" height="5.4" fill="#d4a857"/><rect x="30.8" y="51.6" width="2.4" height="5.4" fill="#d4a857"/><path d="M30 19.5H19L13.5 25V39L19 44.5H30V38.6H21.6L19.4 36.4V27.6L21.6 25.4H30V19.5Z" fill="#eef0f2"/><path d="M50.5 19.5H38.2L33.5 24.2V31.2L37.4 34.9H44.6V38.6H33.5V44.5H45.8L50.5 39.8V32.8L46.6 29.1H39.4V25.4H50.5V19.5Z" fill="#d4a857"/></svg></span><span class="portal-wordmark"><strong>随时随地<em>CS</em></strong><small>TACTICAL 5V5</small></span>';
  document.querySelector('#loading-screen .loading-map-title .eyebrow').textContent = 'DEPLOYMENT // 加载战局';
  const loadHeading = document.querySelector('#loading-screen .loading-map-title h1');
  if (loadHeading) loadHeading.textContent = map.name.toUpperCase();
  const loadLocation = document.querySelector('#loading-screen .loading-location');
  if (loadLocation) loadLocation.textContent = map.nameZh;
  const loadDesc = document.querySelector('#loading-screen .loading-map-title > p');
  if (loadDesc) loadDesc.textContent = map.nameZh + (params.get('offline') === '1' ? ' · 离线人机练习（纯本地运行）' : ' · 5v5 联网战术对战');
  const loadRadar = document.querySelector('#loading-screen .loading-tactical img');
  if (loadRadar) {
    loadRadar.src = staticBase('radars/' + map.id + '.png');
    loadRadar.alt = map.name + ' 战术地图';
  }
  const loadMode = document.getElementById('loading-mode');
  if (loadMode) {
    const modeParam = params.get('matchMode');
    loadMode.textContent = modeParam === 'deathmatch' ? '团队死斗' : '竞技爆破';
  }
  const cover = staticBase('mode-previews/' + map.id + '-performance.webp');
  document.documentElement.style.setProperty('--loading-map-cover', 'url("' + cover + '")');

  // Direct entries share the lobby identity, including on the Web template
  // where an editable nickname is reserved for standalone play.
  const nickname = document.getElementById('nickname');
  if (nickname) nickname.readOnly = true;
  const toyKey = Symbol.for('cs2.toyIdentity');
  const toy = globalThis[toyKey] ||= new ToyIdentity();
  toy.init();

  document.title = map.nameZh + ' · 随时随地CS';
}
