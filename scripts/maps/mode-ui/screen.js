import {matchModes, modeLabels, mountRoomDirectory, directoryJoinPath, formatBroadRegion, applyHuntTheme, huntPreset, roomRuleTag} from './room-directory.js';
import {ToyIdentity, seenVideos, videoNoticeKey} from './toy-identity.js';
import {bindCheckedText, bindRoomConfirm, checkToyText} from './toy-input-safety.js';
import {mountToyContainer} from './toy-container.js';
import {fetchGameApi} from './origin-failover.js';
import {
  REPORT_REASONS,
  MAX_REPORT_NOTE_LEN,
  MAX_REPORT_REASONS,
  readRecentPlayers,
  readReportedTargets,
  markTargetReported,
  formatRelativeEncounterTime,
  formatCombatSummary,
} from './recent-players.js';

const ROOM_PASSWORD_KEY = 'cs.room.password.v1';
const MAIL_CACHE_KEY = 'cs.mail.cache.v1';

const $ = (id) => document.getElementById(id);
applyHuntTheme(new URLSearchParams(location.search));
const RT = globalThis.__CS2_STATIC_RUNTIME__ && typeof globalThis.__CS2_STATIC_RUNTIME__ === 'object'
  ? globalThis.__CS2_STATIC_RUNTIME__
  : null;
const RT_BUNDLED_ASSETS = new Set(Array.isArray(RT?.bundledAssets) ? RT.bundledAssets : []);
const apiJson = async (p, timeoutMs = 3500) => {
  const { response } = await fetchGameApi(p, { cache: 'no-store', timeoutMs });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
};
const staticUrl = (rel) => {
  const clean = String(rel || '').replace(/^\/+/, '');
  return RT ? './' + clean : '/perf/' + clean;
};
const assetUrl = (assetRel) => {
  const clean = String(assetRel || '').replace(/^\/+/, '');
  if (!RT) return '/perf/' + clean;
  if (RT_BUNDLED_ASSETS.has(clean)) return './' + clean;
  if (RT.assetBaseURL && clean.startsWith('assets/')) return new URL(clean.slice('assets/'.length), RT.assetBaseURL).href;
  return './' + clean;
};
const toLocalMatchUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let u;
  try { u = new URL(rawUrl, location.href); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol)) return null;
  const local = u.origin === location.origin ? u.href : null;
  if (!RT) return local;
  const m = /^\/perf\/(quality\/)?play\/(de_[a-z0-9_]+)\/$/.exec(u.pathname);
  if (!m) return local;
  const q = new URLSearchParams(u.search);
  q.set('map', m[2]);
  if (m[1]) q.set('quality', '1');
  return (RT.staticPlayPath || './play.html') + '?' + q.toString();
};
const matchRouteUrl = (mapId, params) => {
  const qs = params instanceof URLSearchParams ? params.toString() : String(params || '');
  if (!RT) return '/perf/play/' + mapId + '/' + (qs ? '?' + qs : '');
  const q = new URLSearchParams(qs);
  q.set('map', mapId);
  return (RT.staticPlayPath || './play.html') + '?' + q.toString();
};

const storageKey = 'duskrain.map-graphics.v1';
const knownMode = mode => Object.hasOwn(modeLabels, mode) ? mode : 'defuse';
const rules = matchModes.modes;
const usesControlPlane = mode => controlPlaneEnabled && (mode === 'any' || rules[mode]?.runtime === 'standard');
const supportsMode = (map, mode) => mode === 'any'
  ? matchModes.ids.some(id => matchModes.supports(map,id))
  : matchModes.supports(map,knownMode(mode));
const mapPreferences = new Map();
function mapForMode(mode) {
  const preferred = mapPreferences.get(mode) || selected;
  return preferred && supportsMode(preferred, mode) ? preferred : maps.find(map => supportsMode(map, mode));
}
function quickRule() {
  const map = mapForMode(quickMode);
  return quickMode === 'any' && map?.modes?.length === 1 ? map.modes[0] : quickMode;
}
function quickParams(preferredMap) {
  const mode = quickRule();
  const params = new URLSearchParams({ mode, preferredMap });
  if (mode === 'any') params.set('availableModes', matchModes.available(maps).join(','));
  return params;
}
function selectMap(map) {
  if (!map.modes) mapPreferences.delete('any');
  else if (quickMode === 'any') mapPreferences.set('any', map);
  if (map.modes) {
    for (const mode of map.modes) mapPreferences.set(mode, map);
  } else selected = map;
  updateSelectedMap();
  remember();
}
let primary = 'ak47';
const teamLabels = { auto: '自动平衡', T: 'T · 恐怖分子', CT: 'CT · 反恐精英' };
const targetOptionFor = matchModes.target;
const ensureWinTargetParam = (urlStr, target) => {
  if (typeof urlStr !== 'string' || !urlStr || !target) return urlStr;
  const qIdx = urlStr.indexOf('?');
  const base = qIdx >= 0 ? urlStr.slice(0, qIdx) : urlStr;
  const qs = new URLSearchParams(qIdx >= 0 ? urlStr.slice(qIdx + 1) : '');
  if (!qs.has('winTarget')) qs.set('winTarget', String(target));
  return base + '?' + qs.toString();
};
const query = new URLSearchParams(location.search);

const AGENT_SHOWCASE = {
  'ct-sas': { team: 'CT', name: '默认反恐精英 · SAS', en: 'SAS', img: assetUrl('assets/characters-cs2/previews/ct-sas.webp') },
  't-phoenix': { team: 'T', name: '默认恐怖分子 · 凤凰战士', en: 'Phoenix', img: assetUrl('assets/characters-cs2/previews/t-phoenix.webp') },
  'ct-ava': { team: 'CT', name: '特别探员艾娃 · 联邦调查局', en: 'Special Agent Ava | FBI', img: assetUrl('assets/characters-cs2/previews/ct-ava.webp') },
  't-miami': { team: 'T', name: '迈阿密达里尔爵士 · 专业人士', en: 'Sir Bloody Miami Darryl', img: assetUrl('assets/characters-cs2/previews/t-miami.webp') },
  'ct-syfers': { team: 'CT', name: '迈克·赛弗斯 | FBI 狙击手', en: 'Michael Syfers | FBI Sniper', img: assetUrl('assets/characters-cs2/popular/ct-syfers/portrait-d31a4bb10887.webp') },
  'ct-ricksaw': { team: 'CT', name: '海军上尉里克索尔 | 海豹部队', en: 'Lt. Commander Ricksaw | SEAL', img: assetUrl('assets/characters-cs2/popular/ct-ricksaw/portrait-31b70d1a6dbf.webp') },
  'ct-operator': { team: 'CT', name: '特种兵 | FBI 特警', en: 'Operator | FBI SWAT', img: assetUrl('assets/characters-cs2/popular/ct-operator/portrait-c96d669698b2.webp') },
  't-number-k': { team: 'T', name: '老K | 专业人士', en: 'Number K | The Professionals', img: assetUrl('assets/characters-cs2/popular/t-number-k/portrait-2189df87326f.webp') },
  't-silent-darryl': { team: 'T', name: '残酷的达里尔爵士（沉默）', en: 'Sir Bloody Silent Darryl', img: assetUrl('assets/characters-cs2/popular/t-silent-darryl/portrait-a4685d65236d.webp') },
  't-enforcer': { team: 'T', name: '执行者 | 凤凰战士', en: 'Enforcer | Phoenix', img: assetUrl('assets/characters-cs2/popular/t-enforcer/portrait-909fe8d4460e.webp') },
};

let saved = {};
try { saved = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch {}
let quickMode = Object.hasOwn(modeLabels, saved.quickMode) ? saved.quickMode : 'any';
let customMatchType = saved.customMatchType === 'offline' ? 'offline' : 'online';
let customMode = knownMode(saved.customMode);
const customTargets = Object.fromEntries(matchModes.ids.filter(id=>rules[id].quickTarget).map(id=>[
  id, targetOptionFor(id, saved.customTargets?.[id] ?? saved[rules[id].savedTarget]).value
]));
let customTeam = ['auto', 'T', 'CT'].includes(saved.customTeam) ? saved.customTeam : 'auto';
const activeCustomTarget = () => customTargets[customMode];
let selectedHuntPreset = huntPreset(saved.hunterDifficulty);
let huntBots = Number.isInteger(saved.huntBots) && saved.huntBots >= 0 && saved.huntBots <= 7 ? saved.huntBots : 7;
const selectedBots = () => customMode === 'prophunt' ? huntBots : customBots;
function chooseBots(value) {
  if (customMode === 'prophunt') huntBots = Math.max(0, Math.min(7, value));
  else customBots = Math.max(0, Math.min(9, value));
  syncCustomUI();
  remember();
}
let customBots = Number.isInteger(saved.customBots) && saved.customBots >= 0 && saved.customBots <= 9 ? saved.customBots : 9;
let customDifficulty = ['easy', 'normal', 'hard', 'vitality'].includes(saved.customDifficulty) ? saved.customDifficulty : 'normal';
let previewFaction = saved.previewFaction === 'T' ? 'T' : 'CT';
const difficultyLabels = { easy: '轻松', normal: '普通', hard: '困难', vitality: 'Vitality 挑战' };
let maps = [];
let selected;
let images = {};
let stageTiles = [];
let modalMapCards = [];
let recommendationRequest = 0;
let controlPlaneEnabled = false;
let activeBackdropLayer = 'A';
let hasActiveBackdrop = false;
let backdropSwapSeq = 0;
let currentBackdropSrc = '';
let heroSwitchSeq = 0;
let heroSwitchTimer = 0;
let currentHeroSrc = '';
const failedFiles = new Set();

function stageJoinTicket(ticket) {
  if (!ticket?.workerWsUrl || !ticket?.joinToken) return;
  try {
    sessionStorage.setItem('cs.join.ticket.v1', JSON.stringify({
      action: ticket.action || 'join',
      roomCode: ticket.roomCode || '',
      mapId: ticket.mapId || '',
      mode: ticket.mode || 'defuse',
      workerId: ticket.workerId || '',
      workerWsUrl: ticket.workerWsUrl,
      joinToken: ticket.joinToken,
      expiresAt: ticket.expiresAt || 0,
    }));
  } catch {}
}

async function postApiJson(path, body) {
  const { response } = await fetchGameApi(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error || '请求失败');
  return data;
}

/* 1. Bilibili Toy SDK Identity & Cloud Progression (Zero-UGC) */
const TOY_ID_KEY = Symbol.for('cs2.toyIdentity');
const toyIdentity = globalThis[TOY_ID_KEY] || new ToyIdentity();
globalThis[TOY_ID_KEY] = toyIdentity;
const syncLobbyViewport = () => {
  const height = Math.max(1, Math.round(globalThis.visualViewport?.height || window.innerHeight || 0));
  if (height > 0) document.documentElement.style.setProperty('--app-height', `${height}px`);
};
syncLobbyViewport();
window.addEventListener('resize', syncLobbyViewport);
window.addEventListener('orientationchange', () => {
  syncLobbyViewport();
  setTimeout(syncLobbyViewport, 180);
});
globalThis.visualViewport?.addEventListener?.('resize', syncLobbyViewport);
const toyContainer = mountToyContainer({ autoLandscapeImmersive: true, onViewportRefresh: syncLobbyViewport });
let lobbyProgressSummary = '';

function readLocalProgressRecord(uid) {
  try {
    const clean = String(uid || 'guest').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    const raw = JSON.parse(localStorage.getItem('cs.progression.v1.' + clean) || 'null');
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function readLocalCareerSummary(uid) {
  try {
    const raw = readLocalProgressRecord(uid);
    if (!raw) return 'Lv.1 · 0 杀';
    const kills = Math.max(0, Math.floor(Number(raw.kills) || 0));
    const headshots = Math.max(0, Math.floor(Number(raw.headshots) || 0));
    const rounds = Math.max(0, Math.floor(Number(raw.rounds) || 0));
    const matches = Math.max(0, Math.floor(Number(raw.matches) || 0));
    const wins = Math.max(0, Math.floor(Number(raw.wins) || 0));
    const bonusXp = Math.max(0, Math.floor(Number(raw.bonusXp) || 0));
    const bio = raw.infection;
    const count = key => Math.max(0, Math.floor(Number(bio?.[key]) || 0));
    const infectionXp = (count('downs') + count('infections') + count('eliminations')) * 25
      + count('headshots') * 15 + count('rounds') * 20;
    const xp = infectionXp + kills * 25 + headshots * 15 + rounds * 20 + matches * 120 + wins * 80 + bonusXp;
    let level = 1, floorXp = 0, stepXp = 600;
    while (level < 30 && xp >= floorXp + stepXp) { floorXp += stepXp; level++; stepXp = Math.round(600 + (level - 1) * 260); }
    return `Lv.${level} · ${kills} 杀 · ${matches} 局`;
  } catch {
    return 'Lv.1 · 0 杀';
  }
}

let latestLobbyMails = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(MAIL_CACHE_KEY) || 'null');
    return Array.isArray(raw?.mails) ? raw.mails : [];
  } catch {
    return [];
  }
})();

let lobbyVideos = [];
let loadingVideos = false;
async function refreshVideoNotices() {
  if (document.hidden || loadingVideos) return;
  loadingVideos = true;
  try {
    const data = await apiJson('/perf/activities.json?self=1');
    if (data.ok && Array.isArray(data.activities)) {
      lobbyVideos = data.activities;
      updateProgressionRedDot();
      window.dispatchEvent(new CustomEvent('cs2-activities-updated', {detail:data.activities}));
    }
  } catch {
    // A temporary outage should not clear an existing notification.
  } finally {
    loadingVideos = false;
  }
}

function updateProgressionRedDot(progressOverride = null) {
  const dot = $('progRedDot');
  const p = progressOverride || readLocalProgressRecord(toyIdentity.uid);
  if (dot) {
    const followed = Boolean(p?.social?.followed);
    const tripled = Boolean(p?.social?.tripled || (p?.social?.liked && p?.social?.coined && p?.social?.favorited));
    const seen = seenVideos(toyIdentity.uid);
    const pending = lobbyVideos.filter(t => !p?.claimedVideoIds?.includes(t.bvid));
    const unread = pending.filter(t => !seen.has(t.bvid)).length;
    const promo = $('stagePromo');
    const task = pending.find(t => t.pinned) || pending.find(t => !seen.has(t.bvid)) || pending[0];
    promo.hidden = !task;
    if (task) {
      promo.dataset.bvid = task.bvid;
      promo.querySelector('[data-promo-label]').textContent =
        task.copy?.lobbyLabel ?? (task.verification === 'self' ? '视频福利' : '视频三连福利');
      promo.querySelector('strong').textContent = task.title;
      promo.querySelector('i').hidden = seen.has(task.bvid);
      const art = promo.querySelector('img');
      const url = task.preview?.startsWith('assets/') ? assetUrl(task.preview) : task.coverURL;
      if (url !== art.getAttribute('src')) {
        art.hidden = !url;
        art.onerror = () => { art.hidden = true; };
        if (url) art.src = url;
        else art.removeAttribute('src');
      }
    }
    dot.hidden = !unread && followed && tripled;
    dot.classList.toggle('video-notice', unread > 0);
    dot.textContent = unread ? (unread > 9 ? '9+' : String(unread)) : '';
    dot.setAttribute('aria-label', unread ? '有 ' + unread + ' 条新活动' : '有未领取福利');
  }
  const caseDot = $('caseRedDot');
  if (caseDot) {
    const casesMap = p?.economy?.cases;
    let total = 0;
    if (casesMap && typeof casesMap === 'object') {
      for (const qty of Object.values(casesMap)) total += Math.max(0, Math.floor(Number(qty) || 0));
    }
    // New accounts with no saved record yet receive 1 starter Pioneer Case on hub init
    const hasPendingStarter = !p || !(Number(p?.economy?.claimedLevel) >= 1);
    caseDot.hidden = total <= 0 && !hasPendingStarter;
  }
}

function computeMailAttentionCount(mails, progress) {
  const readSet = new Set(Array.isArray(progress?.readMailIds) ? progress.readMailIds : []);
  const claimedSet = new Set(Array.isArray(progress?.claimedMailIds) ? progress.claimedMailIds : []);
  let unclaimed = 0;
  let attention = 0;
  for (const mail of Array.isArray(mails) ? mails : []) {
    if (!mail?.id) continue;
    const isUnclaimed = Array.isArray(mail.rewards) && mail.rewards.length > 0 && !claimedSet.has(mail.id);
    const isUnread = !readSet.has(mail.id);
    if (isUnclaimed) unclaimed++;
    if (isUnclaimed || isUnread) attention++;
  }
  return { unclaimed, attention };
}

function updateMailRedDot(progressOverride = null, badgesOverride = null) {
  const badge = $('mailRedDot');
  if (!badge) return;
  const counts = badgesOverride || computeMailAttentionCount(
    latestLobbyMails,
    progressOverride || readLocalProgressRecord(toyIdentity.uid),
  );
  const n = Number(counts?.attention) || 0;
  badge.hidden = n <= 0;
  if (n > 0) {
    badge.classList.toggle('dot-only', false);
    badge.textContent = n > 9 ? '9+' : String(n);
  }
}

async function refreshLobbyMailBadge() {
  try {
    const uid = toyIdentity.uid || '';
    const q = uid ? '?uid=' + encodeURIComponent(uid) : '';
    const data = await apiJson('/perf/mail.json' + q, 3500);
    if (Array.isArray(data?.mails)) {
      latestLobbyMails = data.mails;
      try { localStorage.setItem(MAIL_CACHE_KEY, JSON.stringify({ updatedAt: Date.now(), mails: latestLobbyMails })); } catch {}
    }
  } catch {
    // Keep cached mails if offline.
  }
  updateMailRedDot();
}

function stageRoomPassword(payload) {
  try {
    if (!payload || !payload.password) {
      sessionStorage.removeItem(ROOM_PASSWORD_KEY);
      return;
    }
    const value = JSON.stringify({ ...payload, at: Date.now() });
    sessionStorage.setItem(ROOM_PASSWORD_KEY, value);
    return sessionStorage.getItem(ROOM_PASSWORD_KEY) === value;
  } catch { return false; }
}

function renderToyCard() {
  const s = toyIdentity.state;
  const nameEl = $('toyPlayerName');
  const idEl = $('toyPlayerId');
  const avatarEl = $('toyPlayerAvatar');
  const authBtn = $('toyAuthBtn');
  if (nameEl) nameEl.textContent = s.displayName;
  const careerTag = lobbyProgressSummary || readLocalCareerSummary(s.uid);
  if (idEl) idEl.textContent = s.source === 'toy' && s.authenticated
    ? `B站干员 · ${careerTag}`
    : `本地干员 · ${careerTag}`;
  if (avatarEl) {
    const avatarKey = s.avatar ? `img:${s.avatar}` : `txt:${(s.displayName || '').replace(/^干员#?/, '').trim().slice(0, 1) || 'OP'}`;
    if (avatarEl.dataset.avatarKey !== avatarKey) {
      avatarEl.dataset.avatarKey = avatarKey;
      if (s.avatar) {
        const img = new Image();
        img.src = s.avatar;
        img.alt = '';
        avatarEl.replaceChildren(img);
      } else {
        const span = document.createElement('span');
        span.textContent = (s.displayName || '').replace(/^干员#?/, '').trim().slice(0, 1) || 'OP';
        avatarEl.replaceChildren(span);
      }
    }
  }
  if (authBtn) {
    authBtn.hidden = !(s.inToy && !s.authenticated && !s.previewWithoutId);
    authBtn.disabled = s.status === 'authorizing';
    authBtn.textContent = s.status === 'authorizing' ? '授权中…' : '授权 Toy';
  }
}
toyIdentity.addEventListener('change', () => {
  renderToyCard();
  updateProgressionRedDot();
  void refreshLobbyMailBadge();
  if (toyIdentity.state.inToy && toyIdentity.state.authenticated) {
    void syncLobbyCloudProgression();
  }
});
$('toyAuthBtn')?.addEventListener('click', (e) => { e.stopPropagation(); toyIdentity.authorize(); });
$('toyPlayerCard')?.addEventListener('click', (e) => {
  if (e.target.closest('#toyAuthBtn')) return;
  void openHub('progression');
});
const playerCardEl = $('toyPlayerCard');
if (playerCardEl) { playerCardEl.style.cursor = 'pointer'; playerCardEl.title = '点击查看成长任务与 Toy 云存档'; }
window.addEventListener('cs2-progression-synced', (ev) => {
  lobbyProgressSummary = '';
  const progress = ev?.detail?.progress || null;
  renderToyCard();
  updateProgressionRedDot(progress);
  updateMailRedDot(progress);
  renderHeroAgent(false);
});
window.addEventListener('cs2-activities-seen', () => updateProgressionRedDot());
window.addEventListener('storage', event => {
  if (event.key === videoNoticeKey(toyIdentity.uid)) updateProgressionRedDot();
});
document.addEventListener('visibilitychange', refreshVideoNotices);
setInterval(refreshVideoNotices, 60000);
void refreshVideoNotices();
window.addEventListener('cs2-mail-updated', (ev) => {
  if (Array.isArray(ev?.detail?.mails)) latestLobbyMails = ev.detail.mails;
  updateMailRedDot(null, ev?.detail?.badges || null);
});
renderToyCard();
updateProgressionRedDot();
updateMailRedDot();
toyIdentity.init().then((s) => {
  updateProgressionRedDot();
  void refreshLobbyMailBadge();
  if (s?.inToy && s?.authenticated) void syncLobbyCloudProgression();
});

let lobbyCloudSyncPromise = null;
async function syncLobbyCloudProgression() {
  if (lobbyCloudSyncPromise) return lobbyCloudSyncPromise;
  lobbyCloudSyncPromise = (async () => {
    try {
      if (!hubLoader) hubLoader = import(new URL(staticUrl('assets/lobby-hub.js'), document.baseURI).href);
      const mod = await hubLoader;
      const initProg = mod?.initHubProgression || globalThis.__CS2_LOBBY_HUB__?.initHubProgression;
      if (typeof initProg === 'function') {
        const store = await initProg(toyContainer);
        const updateMeta = () => {
          const c = store.career;
          const p = store.progress;
          lobbyProgressSummary = `Lv.${c.level} · ${p.kills} 杀 · ${p.matches} 局`;
          renderToyCard();
          updateProgressionRedDot(p);
          updateMailRedDot(p);
          renderHeroAgent(false);
        };
        store.addEventListener('change', updateMeta);
        updateMeta();
      }
    } catch {
      lobbyCloudSyncPromise = null;
    }
  })();
  return lobbyCloudSyncPromise;
}

/* 2. Equipped Hero Agent Showcase (Synced Live with Agent Warehouse) */
function readEquippedAgents() {
  try {
    const raw = JSON.parse(localStorage.getItem('dust2.agents.v1') || '{}');
    return {
      CT: AGENT_SHOWCASE[raw?.CT]?.team === 'CT' ? raw.CT : 'ct-sas',
      T: AGENT_SHOWCASE[raw?.T]?.team === 'T' ? raw.T : 't-phoenix',
    };
  } catch {
    return { CT: 'ct-sas', T: 't-phoenix' };
  }
}

function renderHeroAgent(animate = false) {
  const loadout = readEquippedAgents();
  const agent = AGENT_SHOWCASE[loadout[previewFaction]] || AGENT_SHOWCASE['ct-sas'];
  document.body.dataset.faction = previewFaction;
  document.querySelectorAll('[data-preview-faction]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.previewFaction === previewFaction);
  });
  const img = $('heroAgentImg');
  const nameEl = $('heroAgentName');
  const enEl = $('heroAgentEn');
  if (nameEl) nameEl.textContent = agent.name;
  if (enEl) enEl.textContent = agent.en;
  if (!img || currentHeroSrc === agent.img) return;

  currentHeroSrc = agent.img;
  const seq = ++heroSwitchSeq;
  clearTimeout(heroSwitchTimer);

  const applyAndReveal = () => {
    if (seq !== heroSwitchSeq) return;
    let settled = false;
    const finish = () => {
      if (settled || seq !== heroSwitchSeq) return;
      settled = true;
      img.onload = null;
      img.onerror = null;
      const reveal = () => {
        if (seq !== heroSwitchSeq) return;
        img.classList.remove('is-loading', 'switching');
      };
      if (typeof img.decode === 'function') {
        img.decode().then(reveal, reveal);
      } else {
        reveal();
      }
    };
    img.onload = finish;
    img.onerror = finish;
    if (img.dataset.agentSrc !== agent.img) {
      img.dataset.agentSrc = agent.img;
      img.src = agent.img;
    }
    if (img.complete && img.naturalWidth > 0) finish();
  };

  if (animate) {
    img.classList.add('switching');
    heroSwitchTimer = setTimeout(applyAndReveal, 95);
  } else {
    applyAndReveal();
  }
}

document.querySelectorAll('[data-preview-faction]').forEach((btn) => {
  btn.addEventListener('click', () => {
    previewFaction = btn.dataset.previewFaction === 'T' ? 'T' : 'CT';
    renderHeroAgent(true);
    remember();
  });
});
window.addEventListener('cs2-agent-updated', (event) => {
  const team = event?.detail?.agent?.team;
  if (team === 'CT' || team === 'T') previewFaction = team;
  renderHeroAgent(true);
});
renderHeroAgent(false);

/* 3. Live Online Rooms Directory (Docked Full-Height Right Sidebar) */
let pendingLockedRoom = null;
const roomPasswordModal = $('roomPasswordModal');
const roomPasswordInput = $('roomPasswordInput');
const roomPasswordError = $('roomPasswordError');

function openRoomPasswordModal(room) {
  if (!roomPasswordModal || !room) return;
  pendingLockedRoom = room;
  roomPasswordModal.dataset.roomMode = room.mode;
  const mapLabel = room.mapNameZh || room.mapName || room.mapId;
  const modeLabel = modeLabels[room.mode] || '对战';
  const meta = $('pwModalRoomMeta');
  if (meta) meta.textContent = `${mapLabel} · ${modeLabel} · 房间 ${room.code}（已设密码，输入正确密码后进入）`;
  if (roomPasswordInput) roomPasswordInput.value = '';
  if (roomPasswordError) { roomPasswordError.hidden = true; roomPasswordError.textContent = ''; }
  roomPasswordModal.hidden = false;
  setTimeout(() => roomPasswordInput?.focus(), 20);
}

function closeRoomPasswordModal() {
  if (!roomPasswordModal || roomPasswordModal.hidden) return;
  roomPasswordModal.hidden = true;
  roomPasswordInput.value = '';
  pendingLockedRoom = null;
}

async function navigateToRoom(room) {
  if (usesControlPlane(room.mode)) {
    try {
      const ticket = await postApiJson('/perf/api/rooms/' + encodeURIComponent(room.code) + '/join', {
        playerName: toyIdentity.playerName,
        playerUid: toyIdentity.uid || '',
      });
      if (ticket.mode !== room.mode || ticket.mapId !== room.mapId) throw Error('Room changed');
      stageJoinTicket({ ...ticket, action: 'join' });
      location.assign(toLocalMatchUrl(ticket.joinUrl) || matchRouteUrl(room.mapId, new URLSearchParams({ room: room.code, join: '1', matchMode: room.mode })));
      return;
    } catch {}
  }
  const href = directoryJoinPath(room, 'performance')
    || matchRouteUrl(room.mapId, new URLSearchParams({ room: room.code, join: '1', matchMode: room.mode }));
  location.assign(href);
}

$('closeRoomPasswordModal')?.addEventListener('click', closeRoomPasswordModal);
$('cancelRoomPasswordBtn')?.addEventListener('click', closeRoomPasswordModal);
roomPasswordModal?.addEventListener('click', (event) => {
  if (event.target === roomPasswordModal) closeRoomPasswordModal();
});
bindRoomConfirm(roomPasswordInput, $('roomPasswordSubmit'), async () => {
  if (!pendingLockedRoom) return;
  const pw = (roomPasswordInput?.value || '').trim().slice(0, 24);
  if (!pw) {
    if (roomPasswordError) {
      roomPasswordError.textContent = '请输入房间密码。';
      roomPasswordError.hidden = false;
    }
    roomPasswordInput?.focus();
    return;
  }
  const targetRoom = pendingLockedRoom;
  if (!stageRoomPassword({ mode: 'join', mapId: targetRoom.mapId, room: targetRoom.code, password: pw })) {
    roomPasswordError.textContent = '临时存储不可用，请允许此页面存储后重试。';
    roomPasswordError.hidden = false;
    return;
  }
  closeRoomPasswordModal();
  await navigateToRoom(targetRoom);
});

const directory = mountRoomDirectory($('onlineRooms'), {
  visible: () => maps.length > 0,
  supports: room => matchModes.supports(maps.find(map => map.id === room.mapId), room.mode),
  thumbnail: id => images[id]?.thumbnail ? imageURL(images[id].thumbnail) : null,
  graphics: () => 'performance',
  onJoin: async (event, room) => {
    if (room?.locked) {
      event.preventDefault();
      openRoomPasswordModal(room);
      return;
    }
    stageRoomPassword(null);
    if (!controlPlaneEnabled) return;
    event.preventDefault();
    await navigateToRoom(room);
  },
  onCount: (rooms, humans, cluster) => {
    const statusText = $('serverStatusText');
    if (statusText) {
      // A valid list with no cluster metadata supplies null. Failed reads omit the third argument.
      if (cluster === undefined) {
        statusText.textContent = '';
      } else if (cluster?.full && cluster?.totalCapacity) {
        statusText.textContent = `全服满载 · ${humans}/${cluster.totalCapacity} 人在线`;
      } else if (rooms > 0) {
        const cap = cluster?.totalCapacity ? `/${cluster.totalCapacity}` : '';
        statusText.textContent = `${humans}${cap} 人在线 · ${rooms} 个活跃房间`;
      } else {
        statusText.textContent = '服务在线 · 实时联网';
      }
    }
    refreshQuickJoin();
    refreshMapActivity();
  },
});

/* 4. Custom room */
const customModal = $('customModal');
let lastFocusedBeforeModal = null;

function openCustomModal() {
  if (!customModal) return;
  closeReportModal();
  lastFocusedBeforeModal = document.activeElement;
  if (quickRule() !== 'any') customMode = quickRule();
  if (!rules[customMode].offline) customMatchType = 'online';
  syncCustomUI();
  customModal.hidden = false;
  $('closeCustomModal')?.focus();
}
function closeCustomModal() {
  if (!customModal || customModal.hidden) return;
  customModal.hidden = true;
  if (selected) setStageMapVisual(mapForMode(quickMode));
  if (lastFocusedBeforeModal?.isConnected) lastFocusedBeforeModal.focus?.({ preventScroll: true });
}

/* 4b. Recent Match Player Report Modal Controls */
const MAP_ZH_FALLBACK = {
  de_dust2: '炙热沙城 II',
  de_mirage: '荒漠迷城',
  de_inferno: '炼狱小镇',
  de_nuke: '核子危机',
  de_overpass: '死亡游乐园',
  de_ancient: '远古遗迹',
  de_anubis: '阿努比斯',
  de_train: '列车停放站',
  de_vertigo: '殒命大厦',
};
const reportModal = $('reportModal');
const reportPlayerListEl = $('reportPlayerList');
const reportEmptyStateEl = $('reportEmptyState');
const reportRecentCountEl = $('reportRecentCount');
const reportSearchInput = $('reportSearchInput');
// Older cached lobby markup only contains the input. Fill in missing controls only.
const reportSearchBtn = $('reportSearchBtn') || document.createElement('button');
const reportSearchStatus = $('reportSearchStatus') || document.createElement('div');
if (reportSearchInput && !reportSearchBtn.id) {
  reportSearchBtn.id = 'reportSearchBtn';
  reportSearchBtn.className = 'cs-chip';
  reportSearchBtn.type = 'button';
  reportSearchBtn.textContent = '搜索';
  reportSearchInput.after(reportSearchBtn);
}
if (reportSearchInput && !reportSearchStatus.id) {
  reportSearchStatus.id = 'reportSearchStatus';
  reportSearchStatus.setAttribute('role', 'status');
  reportSearchInput.setAttribute('aria-describedby', reportSearchStatus.id);
  reportSearchInput.parentElement.after(reportSearchStatus);
}
let reportFilter = '';
const reportSearch = reportSearchInput && bindCheckedText({
  scene: 'report_search', input: reportSearchInput, button: reportSearchBtn, status: reportSearchStatus,
  apply(text) {
    setReportFilter(text.toLowerCase());
  },
});
const reportSelectedCardEl = $('reportSelectedCard');
const reportReasonGridEl = $('reportReasonGrid');
const reportReasonCountEl = $('reportReasonCount');
const reportNoteInput = $('reportNoteInput');
const reportNoteCountEl = $('reportNoteCount');
const reportFeedbackEl = $('reportFeedback');
const reportSubmitBtn = $('reportSubmitBtn');

let reportRecentCache = [];
let reportReportedMap = {};
let reportSelectedKey = '';
let reportSelectedReasons = new Set();
let reportSubmission = null;

function mapNameZhFor(mapId) {
  const fromCatalog = maps.find((m) => m.id === mapId);
  return fromCatalog?.nameZh || MAP_ZH_FALLBACK[mapId] || mapId || '未知地图';
}

function setReportFeedback(text, kind = '') {
  if (!reportFeedbackEl) return;
  if (!text) {
    reportFeedbackEl.hidden = true;
    reportFeedbackEl.textContent = '';
    reportFeedbackEl.className = 'cs-report-feedback';
    return;
  }
  reportFeedbackEl.textContent = text;
  reportFeedbackEl.className = 'cs-report-feedback' + (kind ? ` is-${kind}` : '');
  reportFeedbackEl.hidden = false;
}

function matchesReportFilter(entry) {
  if (!reportFilter) return true;
  return [entry.name, entry.room, entry.mapId, mapNameZhFor(entry.mapId)]
    .some(value => value.toLowerCase().includes(reportFilter));
}

function setReportFilter(value) {
  reportFilter = value;
  setReportFeedback('');
  renderReportPlayerList();
  renderReportSelectedCard();
  renderReportReasonChips();
  syncReportSubmitState();
}

function getSelectedEncounter() {
  return reportRecentCache.find(e => e.key === reportSelectedKey && matchesReportFilter(e)) || null;
}

function syncReportSubmitState() {
  const target = getSelectedEncounter();
  const already = target ? Boolean(reportReportedMap[target.key]) : false;
  if (reportReasonCountEl) reportReasonCountEl.textContent = `已选 ${reportSelectedReasons.size} 项`;
  if (reportNoteInput) reportNoteInput.readOnly = !target || !!reportSubmission;
  if (reportSearchInput) reportSearchInput.readOnly = !!reportSubmission;
  if (reportNoteCountEl && reportNoteInput) {
    reportNoteCountEl.textContent = `${reportNoteInput.value.length} / ${MAX_REPORT_NOTE_LEN}`;
  }
  if (!reportSubmitBtn) return;
  if (reportSubmission) {
    reportSubmitBtn.disabled = true;
    reportSubmitBtn.textContent = '提交中…';
  } else if (already) {
    reportSubmitBtn.disabled = true;
    reportSubmitBtn.textContent = '已举报 ✓';
  } else {
    reportSubmitBtn.disabled = !target || reportSelectedReasons.size === 0;
    reportSubmitBtn.textContent = '提交举报 →';
  }
}

function renderReportReasonChips() {
  if (!reportReasonGridEl) return;
  const target = getSelectedEncounter();
  const already = target ? Boolean(reportReportedMap[target.key]) : false;
  const nodes = REPORT_REASONS.map((r) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cs-report-reason' + (reportSelectedReasons.has(r.id) ? ' active' : '');
    btn.dataset.reason = r.id;
    btn.setAttribute('aria-pressed', String(reportSelectedReasons.has(r.id)));
    btn.disabled = !target || already || !!reportSubmission;
    const title = document.createElement('strong');
    title.textContent = r.label;
    const desc = document.createElement('small');
    desc.textContent = r.desc;
    btn.append(title, desc);
    btn.addEventListener('click', () => {
      if (reportSelectedReasons.has(r.id)) {
        reportSelectedReasons.delete(r.id);
      } else if (reportSelectedReasons.size < MAX_REPORT_REASONS) {
        reportSelectedReasons.add(r.id);
      }
      renderReportReasonChips();
      syncReportSubmitState();
    });
    return btn;
  });
  reportReasonGridEl.replaceChildren(...nodes);
}

function renderReportSelectedCard() {
  if (!reportSelectedCardEl) return;
  const target = getSelectedEncounter();
  if (!target) {
    reportSelectedCardEl.className = 'cs-report-selected is-empty';
    const hint = document.createElement('span');
    hint.className = 'cs-report-selected-hint';
    hint.textContent = '请先选择一名最近遇到的玩家';
    reportSelectedCardEl.replaceChildren(hint);
    return;
  }
  const stats = formatCombatSummary(target);
  const already = reportReportedMap[target.key];
  reportSelectedCardEl.className = 'cs-report-selected';
  const head = document.createElement('div');
  head.className = 'cs-report-selected-head';
  const nm = document.createElement('strong');
  nm.textContent = target.name;
  head.append(nm);
  if (already) {
    const badge = document.createElement('span');
    badge.className = 'cs-rp-done';
    badge.textContent = already.reportId ? `已举报 · ${already.reportId}` : '已举报 ✓';
    head.append(badge);
  }
  const sub = document.createElement('div');
  sub.className = 'cs-report-selected-sub';
  const relLabel = target.team && target.myTeam ? (target.team === target.myTeam ? '同队' : '对手') : '';
  sub.textContent = [
    relLabel,
    mapNameZhFor(target.mapId),
    modeLabels[target.mode] || '对战',
    `房间 ${target.room}`,
    `K/D/A ${stats.kills}/${stats.deaths}/${stats.assists}`,
    `爆头 ${stats.hsPct}%`,
  ].filter(Boolean).join(' · ');
  reportSelectedCardEl.replaceChildren(head, sub);
}

function renderReportPlayerList() {
  if (!reportPlayerListEl || !reportEmptyStateEl) return;
  const q = reportFilter;
  const filtered = reportRecentCache.filter(matchesReportFilter);
  if (reportRecentCountEl) {
    reportRecentCountEl.textContent = q
      ? `${filtered.length} / ${reportRecentCache.length} 人`
      : `${reportRecentCache.length} 人`;
  }
  if (filtered.length === 0) {
    reportPlayerListEl.replaceChildren();
    reportPlayerListEl.hidden = true;
    reportEmptyStateEl.hidden = false;
    const titleEl = reportEmptyStateEl.querySelector('strong');
    const descEl = reportEmptyStateEl.querySelector('p');
    if (reportRecentCache.length > 0 && q) {
      if (titleEl) titleEl.textContent = '没有匹配的玩家记录';
      if (descEl) descEl.textContent = '请更换关键词，或清空搜索框查看最近 7 天内的全部对局遭遇。';
    } else {
      if (titleEl) titleEl.textContent = '暂无可举报的近期对局记录';
      if (descEl) descEl.textContent = '完成或参与一局在线联机对战后，同局遇到的真人队友和对手会自动记录在这里，方便返回大厅后随时举报异常玩家。';
    }
    return;
  }

  reportEmptyStateEl.hidden = true;
  reportPlayerListEl.hidden = false;
  const now = Date.now();
  const cards = filtered.map((entry) => {
    const isSelected = entry.key === reportSelectedKey;
    const reported = Boolean(reportReportedMap[entry.key]);
    const stats = formatCombatSummary(entry);
    const isEnemy = entry.team && entry.myTeam && entry.team !== entry.myTeam;
    const suspect = stats.kills >= 8 && (stats.hsPct >= 75 || stats.kd >= 5);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cs-report-player' + (isSelected ? ' active' : '') + (reported ? ' is-reported' : '');
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', String(isSelected));

    const top = document.createElement('div');
    top.className = 'cs-rp-top';
    const nameWrap = document.createElement('div');
    nameWrap.className = 'cs-rp-name-wrap';
    const nameEl = document.createElement('span');
    nameEl.className = 'cs-rp-name';
    nameEl.textContent = entry.name;
    nameWrap.append(nameEl);
    if (entry.team && entry.myTeam) {
      const rel = document.createElement('span');
      rel.className = 'cs-rp-rel' + (isEnemy ? ' is-enemy' : '');
      rel.textContent = isEnemy ? '对手' : '同队';
      nameWrap.append(rel);
    }
    top.append(nameWrap);
    if (reported) {
      const done = document.createElement('span');
      done.className = 'cs-rp-done';
      done.textContent = '已举报 ✓';
      top.append(done);
    } else {
      const timeEl = document.createElement('span');
      timeEl.className = 'cs-rp-time';
      timeEl.textContent = formatRelativeEncounterTime(entry.lastSeenAt, now);
      top.append(timeEl);
    }

    const meta = document.createElement('div');
    meta.className = 'cs-rp-meta';
    meta.textContent = `${mapNameZhFor(entry.mapId)} · ${modeLabels[entry.mode] || '对战'} · 房间 ${entry.room}`;

    const statsRow = document.createElement('div');
    statsRow.className = 'cs-rp-stats';
    const kdaPill = document.createElement('span');
    kdaPill.className = 'cs-rp-pill';
    kdaPill.textContent = `K/D/A ${stats.kills}/${stats.deaths}/${stats.assists}`;
    const kdPill = document.createElement('span');
    kdPill.className = 'cs-rp-pill' + (suspect && stats.kd >= 5 ? ' is-suspect' : '');
    kdPill.textContent = `KD ${stats.kd}`;
    const hsPill = document.createElement('span');
    hsPill.className = 'cs-rp-pill' + (suspect && stats.hsPct >= 75 ? ' is-suspect' : '');
    hsPill.textContent = `爆头 ${stats.hsPct}%`;
    statsRow.append(kdaPill, kdPill, hsPill);

    btn.append(top, meta, statsRow);
    btn.addEventListener('click', () => {
      if (reportSubmission) return;
      reportSelectedKey = entry.key;
      reportSelectedReasons = new Set();
      if (reportNoteInput) reportNoteInput.value = '';
      setReportFeedback('');
      renderReportPlayerList();
      renderReportSelectedCard();
      renderReportReasonChips();
      syncReportSubmitState();
    });
    return btn;
  });
  reportPlayerListEl.replaceChildren(...cards);
}

function openReportModal() {
  if (!reportModal || reportSubmission) return;
  closeCustomModal();
  closeRoomPasswordModal();
  lastFocusedBeforeModal = document.activeElement;
  reportRecentCache = readRecentPlayers();
  reportReportedMap = readReportedTargets();
  const firstUnreported = reportRecentCache.find((e) => !reportReportedMap[e.key]);
  reportSelectedKey = firstUnreported?.key || reportRecentCache[0]?.key || '';
  reportSelectedReasons = new Set();
  reportSearch?.cancel();
  reportFilter = '';
  reportSearchBtn.disabled = false;
  if (reportSearchInput) reportSearchInput.value = '';
  reportSearchStatus.textContent = '';
  if (reportNoteInput) reportNoteInput.value = '';
  setReportFeedback('');
  renderReportPlayerList();
  renderReportSelectedCard();
  renderReportReasonChips();
  syncReportSubmitState();
  reportModal.hidden = false;
  $('closeReportModal')?.focus();
}

function closeReportModal() {
  if (!reportModal || reportModal.hidden) return;
  reportSearch?.cancel();
  if (!reportSubmission?.sent) reportSubmission = null;
  reportModal.hidden = true;
  if (lastFocusedBeforeModal?.isConnected) lastFocusedBeforeModal.focus?.({ preventScroll: true });
}

async function checkReportNote(text, current) {
  if (!text) return '';
  const warning = await checkToyText('report_note', text, current);
  return warning ? warning + '也可清空补充说明后提交。' : '';
}

async function submitPlayerReport() {
  const target = getSelectedEncounter();
  if (!target || reportSelectedReasons.size === 0 || reportSubmission) return;
  if (reportSearchBtn.disabled) {
    setReportFeedback('请等待搜索完成，再确认举报对象。', 'warn');
    return;
  }
  const submission = {sent:false};
  reportSubmission = submission;
  reportSearchBtn.disabled = true;
  const current = () => reportSubmission === submission && !reportModal.hidden;
  setReportFeedback('');
  renderReportReasonChips();
  syncReportSubmitState();

  try {
    const note = (reportNoteInput?.value || '').trim().slice(0, MAX_REPORT_NOTE_LEN);
    if (note) setReportFeedback('正在检测补充说明…');
    const warning = await checkReportNote(note, current);
    if (!current()) return;
    if (warning) {
      setReportFeedback(warning, 'warn');
      return;
    }
    setReportFeedback('');
    const stats = formatCombatSummary(target);
    const identityToken = await toyIdentity.getIdentityToken({ timeoutMs: 1200 }).catch(() => null);
    if (!current()) return;
    submission.sent = true;
    const payload = {
      reporterUid: toyIdentity.uid || '',
      reporterName: toyIdentity.playerName || '',
      ...(identityToken ? { identityToken } : {}),
      targetPlayerId: target.playerId,
      targetName: target.name,
      room: target.room,
      mapId: target.mapId,
      mode: target.mode,
      reasons: [...reportSelectedReasons],
      note,
      stats: {
        kills: stats.kills,
        deaths: stats.deaths,
        assists: stats.assists,
        headshots: stats.headshots,
      },
    };
    let response = null;
    if (target.nodeOrigin) {
      try {
        response = await fetch(target.nodeOrigin + '/perf/api/reports', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          cache: 'no-store',
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        response = null;
      }
    }
    if (!response || response.status >= 500) {
      const res = await fetchGameApi('/perf/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        cache: 'no-store',
        timeoutMs: 5000,
      });
      response = res.response;
    }
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.ok) {
      reportReportedMap = markTargetReported(target.key, data.reportId || '');
      reportSelectedReasons = new Set();
      if (reportNoteInput) reportNoteInput.value = '';
      setReportFeedback(
        `举报已受理（编号 ${data.reportId || '已登记'}）。系统已关联该局战绩与服务端反作弊数据进行核查，感谢维护公平竞技！`,
        'success',
      );
      renderReportPlayerList();
      renderReportSelectedCard();
    } else if (response.status === 409 || data.code === 'ALREADY_REPORTED') {
      reportReportedMap = markTargetReported(target.key, data.reportId || '');
      setReportFeedback(data.message || '你近期已经举报过该玩家，系统已受理无需重复提交。', 'warn');
      renderReportPlayerList();
      renderReportSelectedCard();
    } else {
      setReportFeedback(data.message || '提交失败，请稍后重试。', 'error');
    }
  } catch {
    setReportFeedback('网络连接失败，请稍后重试。', 'error');
  } finally {
    if (reportSubmission === submission) {
      reportSubmission = null;
      reportSearchBtn.disabled = false;
      renderReportReasonChips();
      syncReportSubmitState();
    }
  }
}

$('reportNavBtn')?.addEventListener('click', () => {
  globalThis.__CS2_LOBBY_HUB__?.closeHub();
  openReportModal();
});
$('closeReportModal')?.addEventListener('click', closeReportModal);
reportModal?.addEventListener('click', (event) => {
  if (event.target === reportModal) closeReportModal();
});
reportSearchInput?.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.repeat) return;
  event.preventDefault();
  void reportSearch.submit();
});
reportSearchInput?.addEventListener('input', () => {
  if (reportFilter) setReportFilter('');
});
reportNoteInput?.addEventListener('input', syncReportSubmitState);
reportSubmitBtn?.addEventListener('click', () => { void submitPlayerReport(); });
window.addEventListener('pageshow', () => {
  if (reportModal && !reportModal.hidden) {
    reportRecentCache = readRecentPlayers();
    reportReportedMap = readReportedTargets();
    renderReportPlayerList();
    renderReportSelectedCard();
  }
});

$('openCustomModal')?.addEventListener('click', openCustomModal);
$('openCustomFromBar')?.addEventListener('click', openCustomModal);
$('closeCustomModal')?.addEventListener('click', closeCustomModal);
customModal?.addEventListener('click', (event) => {
  if (event.target === customModal) closeCustomModal();
});
document.addEventListener('keydown', (event) => {
  if (event.code === 'Escape') {
    if (roomPasswordModal && !roomPasswordModal.hidden) {
      event.preventDefault();
      closeRoomPasswordModal();
    } else if (reportModal && !reportModal.hidden) {
      event.preventDefault();
      closeReportModal();
    } else if (customModal && !customModal.hidden) {
      event.preventDefault();
      closeCustomModal();
    }
  }
});

/* 5. Lazy-Loaded Armory, Agents, Skins & Settings Modals right on Homepage */
let hubLoader = null;
async function openHub(panel, triggerBtn) {
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    closeCustomModal();
    closeReportModal();
    if (!hubLoader) {
      hubLoader = import(new URL(staticUrl('assets/lobby-hub.js'), document.baseURI).href);
    }
    const mod = await hubLoader;
    const opener = mod?.openHubPanel || globalThis.__CS2_LOBBY_HUB__?.openHubPanel;
    if (typeof opener !== 'function') throw new Error('lobby-hub entrypoint unavailable');
    await opener(panel, triggerBtn?.dataset.bvid, toyContainer);
  } catch (err) {
    console.error('Failed to open hub panel:', err);
    hubLoader = null;
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}
$('stagePromo').addEventListener('click', event => openHub('progression', event.currentTarget));
document.querySelectorAll('[data-hub]').forEach((btn) => {
  btn.addEventListener('click', () => openHub(btn.dataset.hub, btn));
});
document.querySelector('[data-tab-home]')?.addEventListener('click', () => {
  closeCustomModal();
  closeReportModal();
  globalThis.__CS2_LOBBY_HUB__?.closeHub();
});

async function json(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function remember() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      map: selected?.id || 'de_dust2',
      mode: 'performance',
      quickMode,
      primary,
      customMatchType,
      customMode,
      customTargets,
      ...Object.fromEntries(matchModes.ids.filter(id=>rules[id].savedTarget).map(id=>[rules[id].savedTarget,customTargets[id]])),
      customTeam,
      customBots, huntBots,
      hunterDifficulty: selectedHuntPreset.id,
      customDifficulty,
      previewFaction,
    }));
  } catch {}
}

function imageURL(file) {
  if (typeof file !== 'string' || !/^[a-z0-9][a-z0-9_.-]*\.(webp|avif|jpe?g|png)$/i.test(file) || failedFiles.has(file)) return null;
  const base = staticUrl('mode-previews/' + file);
  return RT ? base : base + '?v=pbr3';
}

// Arena maps ship their own cover and thumbnail, but have no radar file.
function mapArtwork(map, large) {
  const photo = images[map.id];
  const file = [large && photo?.performance, photo?.thumbnail].find(name => imageURL(name));
  if (file) return { file, url: imageURL(file) };
  return { url: map.preview ? null : staticUrl('radars/' + map.id + '.png') };
}

function mapThumbnail(map, large = false) {
  const img = new Image();
  img.alt = '';
  img.decoding = 'async';
  img.loading = 'lazy';
  function loadNext() {
    const { file, url } = mapArtwork(map, large);
    if (!url) { img.hidden = true; return; }
    img.classList.toggle('is-radar', !file);
    img.onerror = () => {
      if (!file) { img.hidden = true; return; }
      failedFiles.add(file);
      loadNext();
    };
    img.src = url;
  }
  loadNext();
  return img;
}

/* 6. Dual-Layer Crossfade Living Map Stage */
function setStageMapVisual(map) {
  if (!map) return;
  const hunt = map.modes?.[0] === 'prophunt';
  if ($('stageMapZh')) $('stageMapZh').textContent = hunt ? map.nameZh + ' · ' + modeLabels.prophunt : map.nameZh;
  if ($('stageMapEn')) $('stageMapEn').textContent = map.name;
  if ($('stageMapSize')) {
    $('stageMapSize').textContent = hunt ? '最多 8 人 · 两局轮换'
      : map.modes && rules[map.modes[0]] ? rules[map.modes[0]].info.label+' · '+modeLabels[map.modes[0]] : Number.isFinite(map.gzipBytes)
      ? `极速加载 · ${(map.gzipBytes / 1e6).toFixed(1)} MB`
      : '5v5 经典地图';
  }
  const { file, url } = mapArtwork(map, true);
  if (!url || url === currentBackdropSrc) return;
  currentBackdropSrc = url;

  const nextLayer = !hasActiveBackdrop ? 'A' : (activeBackdropLayer === 'A' ? 'B' : 'A');
  const incoming = nextLayer === 'A' ? $('backdropA') : $('backdropB');
  const outgoing = nextLayer === 'A' ? $('backdropB') : $('backdropA');
  if (!incoming || !outgoing) return;

  const seq = ++backdropSwapSeq;
  let settled = false;
  const commit = () => {
    if (settled || seq !== backdropSwapSeq) return;
    settled = true;
    incoming.onload = null;
    incoming.onerror = null;
    const reveal = () => {
      if (seq !== backdropSwapSeq) return;
      incoming.classList.add('active');
      outgoing.classList.remove('active');
      activeBackdropLayer = nextLayer;
      hasActiveBackdrop = true;
    };
    if (typeof incoming.decode === 'function') {
      incoming.decode().then(reveal, reveal);
    } else {
      reveal();
    }
  };

  incoming.onload = commit;
  incoming.onerror = () => {
    if (settled || seq !== backdropSwapSeq) return;
    settled = true;
    incoming.onload = null;
    incoming.onerror = null;
    if (file) {
      failedFiles.add(file);
      currentBackdropSrc = '';
      setStageMapVisual(map);
    }
  };

  if (incoming.dataset.backdropSrc === url && incoming.complete && incoming.naturalWidth > 0) {
    commit();
    return;
  }
  incoming.dataset.backdropSrc = url;
  incoming.src = url;
  if (incoming.complete && incoming.naturalWidth > 0) commit();
}

/* 7. Quick Join Recommendation */
// Older gateways can return a tactical fallback even for a dedicated arena request.
// Validate the result against this lobby's advertised maps before staging a ticket.
function quickMatchPath(rec, wanted) {
  const candidate = rec?.room || rec;
  const mode = candidate?.mode;
  const map = maps.find(item => item.id === candidate?.mapId);
  if (!matchModes.supports(map, mode) || !matchModes.compatible(wanted, mode)) return null;
  if (rec.action === 'create' && wanted !== 'any' && wanted !== mode) return null;
  const path = toLocalMatchUrl(rec.joinUrl);
  if (!path) return null;
  const url = new URL(path, location.href);
  const mapId = RT ? url.searchParams.get('map') : /^\/perf\/play\/(de_[a-z0-9_]+)\/$/.exec(url.pathname)?.[1];
  if (map.id !== mapId || url.searchParams.get('matchMode') !== mode) return null;
  return rec.action === 'create' ? ensureWinTargetParam(path, rules[mode].quickTarget) : path;
}

function renderQuickJoinUI(rec) {
  if ($("quickJoinBtn").disabled) return;
  const title = $('quickJoinTitle');
  const hint = $('quickJoinHint');
  if (!rec || !title || !hint) return;
  if (rec.action === 'full' || rec.clusterFull) {
    title.textContent = rec.unavailable ? '当前模式暂不可用' : '全服人数已满 · 暂缓进局';
    hint.textContent = rec.message || '所有战区节点已达上限，请稍后再试';
    return;
  }
  if (rec.action === 'join' && rec.room) {
    const r = rec.room;
    const mapLabel = r.mapNameZh || r.mapName || r.mapId;
    const modeLabel = modeLabels[r.mode] || '对战';
    const targetTag = roomRuleTag(r);
    const regionLabel = formatBroadRegion(r.nodeLabel, r.nodeId);
    const nodeTag = regionLabel ? `${regionLabel} · ` : '';
    title.textContent = `快速加入 · ${mapLabel}`;
    hint.textContent = `${nodeTag}${modeLabel}${targetTag} · ${r.humans}/${r.capacity} 真人 · 满员自动换房`;
  } else {
    const mapLabel = maps.find(m => m.id === rec.mapId)?.nameZh || rec.mapId;
    const modeKey = knownMode(rec.mode);
    const modeLabel = modeLabels[modeKey] || '竞技爆破';
    const opt = targetOptionFor(modeKey, rec.winTarget || rules[modeKey].quickTarget);
    const regionLabel = formatBroadRegion(rec.nodeLabel, rec.nodeId);
    const nodeTag = regionLabel ? `${regionLabel} · ` : '';
    title.textContent = mapLabel ? `快速开战 · ${mapLabel}` : '快速开战';
    hint.textContent = rules[modeKey].options.length
      ? `${nodeTag}秒开「${modeLabel} · ${opt.label}」新战局 · ${opt.sub}`
      : modeKey === 'prophunt' ? `${nodeTag}躲猫猫 · ${rules[modeKey].hideSeconds} 秒躲藏 · ${rules[modeKey].searchSeconds} 秒搜寻`
      : `${nodeTag}${rules[modeKey].summary}`;
  }
}

async function refreshQuickJoin() {
  const request = ++recommendationRequest;
  const preferredMap = mapForMode(quickMode)?.id || 'de_dust2';
  const params = quickParams(preferredMap);
  try {
    const rec = await apiJson('/perf/quick-join.json?' + params);
    if (request !== recommendationRequest) return;
    if (rec?.joinUrl && !quickMatchPath(rec, quickRule())) throw Error('Incompatible match');
    renderQuickJoinUI(rec);
  } catch {
    if (request !== recommendationRequest || $('quickJoinBtn').disabled) return;
    $('quickJoinTitle').textContent = '重试联机';
    $('quickJoinHint').textContent = '暂时无法连接，请稍后重试';
  }
}

async function refreshMapActivity() {
  try {
    const data = await apiJson('/perf/rooms.json');
    const counts = new Map();
    for (const room of data.rooms || []) {
      const prev = counts.get(room.mapId) || { rooms: 0, humans: 0 };
      prev.rooms += 1;
      prev.humans += room.humans || 0;
      counts.set(room.mapId, prev);
    }
    for (const tile of stageTiles) {
      const badge = tile.querySelector('.tile-live');
      if (!badge) continue;
      const info = counts.get(tile.dataset.map);
      badge.hidden = !info;
      if (info) badge.textContent = `${info.humans}人`;
    }
    for (const card of modalMapCards) {
      const badge = card.querySelector('.cs-map-live');
      if (!badge) continue;
      const info = counts.get(card.dataset.map);
      badge.hidden = !info;
      if (info) badge.textContent = `${info.humans} 人`;
    }
  } catch {}
}

/* 8. Custom room controls */
function renderCustomBotPips() {
  const container = $('customBotPips');
  for (let i = container.childElementCount + 1; i <= 9; i++) {
    const pip = document.createElement('button');
    pip.type = 'button';
    pip.setAttribute('aria-label', `${i} 名人机`);
    pip.onclick = () => {
      chooseBots(selectedBots() === i ? i - 1 : i);
    };
    container.append(pip);
  }
  Array.from(container.children).forEach((pip, index) => {
    pip.hidden = index >= (rules[customMode].botLimit ?? 9);
    pip.classList.toggle('filled', index < selectedBots());
    pip.setAttribute('aria-pressed', String(index + 1 === selectedBots()));
  });
}

function setChoice(button, active) {
  button.classList.toggle('active', active);
  button.setAttribute('aria-pressed', String(active));
}

function syncGroup(name, value) {
  const attribute = 'data-custom-' + name;
  customModal.querySelectorAll('[' + attribute + ']').forEach(button => {
    setChoice(button, button.getAttribute(attribute) === String(value));
  });
}

function weaponName(id) {
  return ({ak47:'AK-47', m4a1:'M4A1-S', mac10:'MAC-10', mag7:'MAG-7', sawedoff:'Sawed-Off',
    scar20:'SCAR-20', sg553:'SG 553', ssg08:'SSG 08', galilar:'Galil AR', bizon:'PP-Bizon'})[id] || id.toUpperCase();
}

function syncPrimaryChoices(weapons) {
  const row = $('primaryChoices');
  if (!weapons.includes(primary)) primary = weapons[0];
  // Retain the focused button and decoded images when changing a room setting.
  if (row.children.length !== weapons.length ||
      weapons.some((id, i) => row.children[i].dataset.primary !== id)) {
    row.replaceChildren(...weapons.map(id => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.primary = id;
      const label = document.createElement('span');
      label.textContent = weaponName(id);
      button.append(label);
      if (/^[a-z0-9]+$/.test(id)) {
        const image = new Image();
        image.alt = '';
        image.loading = 'lazy';
        image.onload = () => { label.className = 'sr'; };
        image.onerror = () => image.remove();
        image.src = assetUrl('assets/ui-cs2/' + id + '.svg');
        button.prepend(image);
      }
      button.onmouseenter = button.onfocus = () => { $('primaryName').textContent = label.textContent; };
      button.onmouseleave = button.onblur = () => { $('primaryName').textContent = weaponName(primary); };
      button.onclick = () => { primary = id; syncCustomUI(); remember(); };
      return button;
    }));
  }
  for (const button of row.children) setChoice(button, button.dataset.primary === primary);
  $('primaryName').textContent = weaponName(primary);
}

function syncCustomUI() {
  syncGroup('match-type', customMatchType);
  syncGroup('mode', customMode);
  syncGroup('team', customTeam);
  customModal.querySelectorAll('[data-custom-bots]').forEach((button, i) => {
    const limit = rules[customMode].botLimit;
    const count = (limit == null ? [0, 5, 9] : [0, 3, limit])[i];
    button.dataset.customBots = String(count);
    button.textContent = (limit == null ? ['1v1', '3v3', '5v5'] : ['纯真人', '3 名', '补满'])[i];
    button.setAttribute('aria-label', count + ' 名人机，' + button.textContent);
  });
  syncGroup('bots', selectedBots());
  syncGroup('difficulty', customDifficulty);
  const map = mapForMode(customMode);
  const rule = rules[customMode];
  const automatic = !!rule.autoRoster;
  customModal.classList.toggle('auto-roster', automatic);
  customModal.dataset.roomMode = customMode;
  customModal.querySelector('.hunt-guide').hidden = customMode !== 'prophunt';
  $('hunterDifficultyField').hidden = !rule.huntPresets;
  if (rule.huntPresets) {
    syncGroup('hunter', selectedHuntPreset.id);
    $('hunterDifficultyNote').textContent =
      `假物品 ${selectedHuntPreset.scenery} 件 · 打空扣 ${selectedHuntPreset.missDamage} 血`;
  }
  syncModeMaps(modalMapCards, customMode);
  const singleMap = modalMapCards.filter(card => !card.hidden).length === 1;
  $('customMapGrid').classList.toggle('single-map', singleMap);
  $('arenaCaption').hidden = !singleMap || !automatic;
  if (automatic && singleMap) {
    $('arenaCapacity').textContent = customMode === 'prophunt' ? '最多 8 人'
      : (customMode === 'pve' ? '1–' : '') + rule.capacity + ' 人';
    $('arenaRule').textContent = customMode === 'prophunt' ? `躲藏 ${rule.hideSeconds}s · 搜寻 ${rule.searchSeconds}s`
      : customMode === 'infection' ? '随机感染 · 人机补位'
      : customMode === 'pve' ? `${rule.waves} 波防守 · 波间可买枪` : rule.hint || '';
  }
  document.querySelector('[data-custom-match-type="offline"]').closest('.cs-field').hidden = !rule.offline;
  $('customWinTargetField').hidden = !rule.options.length;
  for (const field of [ $('customBotMinus').closest('.cs-field'), document.querySelector('[data-custom-team]').closest('.cs-field')]) field.hidden = automatic;
  if (rule.botLimit != null) $('customBotMinus').closest('.cs-field').hidden = false;
  $('primaryField').hidden = !!rule.fixedPrimary || !map?.primaryWeapons?.length;
  if (!rule.fixedPrimary && map?.primaryWeapons?.length) {
    $('primaryLabel').textContent = '初始武器';
    syncPrimaryChoices(map.primaryWeapons);
  }
  const targetOpts = rule.options;
  const curTarget = activeCustomTarget();
  const curOpt = targetOptionFor(customMode, curTarget);
  $('customWinTargetLabel').textContent = rule.fixedRounds ? '回合数'
    : customMode === 'defuse' ? '胜局数' : customMode === 'deathmatch' ? '击杀数' : rule.targetLabel || '';
  $('customTimeLimitNote').hidden = !curOpt.timeMinutes;
  $('customTimeLimitNote').textContent = curOpt.timeMinutes ? curOpt.timeMinutes + ' 分钟' : '';
  const targetRow = $('customWinTargetRow');
  if (targetRow.dataset.mode !== customMode) {
    targetRow.dataset.mode = customMode;
    targetRow.replaceChildren(...targetOpts.map(opt => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.customTarget = String(opt.value);
      btn.textContent = String(opt.value);
      btn.setAttribute('aria-label', opt.label + '，' + opt.sub);
      btn.title = opt.sub;
      btn.onclick = () => {
        customTargets[customMode] = opt.value;
        syncCustomUI();
        remember();
      };
      return btn;
    }));
  }
  syncGroup('target', curTarget);
  const diffField = $('customDifficultyField');
  if (diffField) diffField.hidden = customMatchType !== 'offline';
  const pwField = $('customPasswordField');
  if (pwField) pwField.hidden = customMatchType === 'offline';
  const minus = $('customBotMinus'), plus = $('customBotPlus');
  if (minus) minus.disabled = selectedBots() <= 0;
  if (plus) plus.disabled = selectedBots() >= (rule.botLimit ?? 9);
  renderCustomBotPips();
  $('customBotsReadout').textContent = selectedBots();
  $('customLaunchBtn').querySelector('span').textContent = customMatchType === 'offline' ? '开始练习' : '创建并进入';
  if (map) {
    const modeTag = customMatchType === 'offline'
      ? `离线人机 (${difficultyLabels[customDifficulty] || '普通'})`
      : '在线联机';
    const hasPw = customMatchType !== 'offline' && Boolean(($('customRoomPassword')?.value || '').trim());
    const pwTag = hasPw ? ' · 已设密码' : '';
    const summary=[modeTag,map.nameZh,modeLabels[customMode],curOpt.label+(curOpt.timeMinutes?' / '+curOpt.timeMinutes+'分钟':'')];
    if(!targetOpts.length && rule.hint) summary.push(rule.hint);
    if(rule.huntPresets) summary.push('猎人难度' + selectedHuntPreset.label, $('hunterDifficultyNote').textContent);
    if(!automatic) summary.push(teamLabels[customTeam],customBots+' 名人机');
    if(rule.botLimit != null) summary.push(selectedBots() ? selectedBots()+' 名人机' : '纯真人 · 至少 2 人');
    if(rule.fixedPrimary) summary.push('M4A1-S');
    else if(map.primaryWeapons?.length) summary.push(primary.toUpperCase());
    $('customLaunchSummary').textContent=summary.join(' · ')+pwTag;
  }
}

function syncModeMaps(cards, mode) {
  const map = mapForMode(mode);
  cards.forEach((card,i) => {
    card.hidden = !supportsMode(maps[i], mode);
    const active = card.dataset.map === map?.id;
    card.classList.toggle('active', active);
    card.setAttribute('aria-pressed', String(active));
    if (active && cards === stageTiles) card.scrollIntoView({inline:'nearest',block:'nearest'});
  });
}
function updateSelectedMap() {
  const map = mapForMode(quickMode);
  if (!map) return;
  document.body.dataset.lobbyMode = quickRule();
  document.querySelector('.hunt-clock').hidden = quickMode !== 'prophunt';
  setStageMapVisual(map);
  if ($('commandSelectedMap')) $('commandSelectedMap').textContent = '首选地图：' + map.nameZh;
  syncModeMaps(stageTiles,quickMode);
  syncMapPager();
  for (const id of ['quickOfflineBtn','quickOfflineMobile','offlineFromError']) if ($(id)) $(id).hidden = !rules[knownMode(quickRule())].offline;
  syncCustomUI();
  if (!$('quickJoinBtn').disabled) {
    $('quickJoinTitle').textContent = '快速开战';
    $('quickJoinHint').textContent = '正在扫描全服在线房间…';
  }
  refreshQuickJoin();
  $('announce').textContent = '已选择 ' + map.nameZh;
}

const mapStrip = $('stageMapStrip');
const nextPage = $('nextMapPage');
function syncMapPager() {
  // WebKit can observe the empty strip at 0 px with 1 px of phantom
  // overflow. Showing the pager then changes the observed row's height.
  if (!mapStrip.clientWidth) return;
  const hide = mapStrip.scrollWidth <= mapStrip.clientWidth + (nextPage.hidden ? 0 : nextPage.offsetWidth + 5);
  if (nextPage.hidden !== hide) nextPage.hidden = hide;
  const atEnd = mapStrip.scrollLeft + mapStrip.clientWidth >= mapStrip.scrollWidth - 2;
  const label = atEnd ? '‹' : '›';
  if (nextPage.textContent === label) return;
  nextPage.textContent = label;
  nextPage.setAttribute('aria-label', atEnd ? '返回首组地图' : '查看下一组地图');
}
let mapPagerFrame = 0;
function scheduleMapPager() {
  if (!mapPagerFrame) mapPagerFrame = requestAnimationFrame(() => {
    mapPagerFrame = 0;
    syncMapPager();
  });
}
mapStrip.addEventListener('scroll', scheduleMapPager, {passive:true});
new ResizeObserver(scheduleMapPager).observe(mapStrip);
nextPage.onclick = () => {
  const start = mapStrip.getBoundingClientRect().left;
  const next = stageTiles.find(tile => tile.getBoundingClientRect().right > start + mapStrip.clientWidth + 2);
  mapStrip.scrollTo({left: next ? mapStrip.scrollLeft + next.getBoundingClientRect().left - start : 0, behavior:'smooth'});
};

function buildMapUI() {
  stageTiles = maps.map(map => {
    const btn = document.createElement('button');
    btn.className = 'stage-map-tile';
    btn.type = 'button';
    btn.dataset.map = map.id;
    const img = mapThumbnail(map);
    const live = document.createElement('span');
    live.className = 'tile-live';
    live.hidden = true;
    const name = document.createElement('strong');
    const sharedTitle = map.modes?.length === 1 && maps.some(other => other !== map && other.nameZh === map.nameZh);
    const showMode = sharedTitle || map.modes?.[0] === 'prophunt';
    name.textContent = showMode ? modeLabels[map.modes[0]] : map.nameZh;
    if (showMode) {
      btn.title = map.nameZh + ' · ' + name.textContent;
      btn.setAttribute('aria-label', btn.title);
    }
    btn.append(img, live, name);
    btn.addEventListener('click', () => {
      selectMap(map);
    });
    return btn;
  });
  mapStrip.replaceChildren(...stageTiles);
  syncMapPager();

  modalMapCards = maps.map(map => {
    const btn = document.createElement('button');
    btn.className = 'cs-map-card';
    btn.type = 'button';
    btn.dataset.map = map.id;
    const img = mapThumbnail(map, Boolean(map.cover));
    const live = document.createElement('span');
    live.className = 'cs-map-live';
    live.hidden = true;
    const name = document.createElement('strong');
    name.textContent = map.nameZh;
    btn.append(img, live, name);
    btn.addEventListener('click', () => {
      selectMap(map);
    });
    return btn;
  });
  $('customMapGrid')?.replaceChildren(...modalMapCards);
}

/* 9. Event Bindings */
function syncQuickModePills() {
  document.querySelectorAll('[data-quick-mode]').forEach(btn => {
    const active = btn.dataset.quickMode === quickMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    if (active) btn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  });
}
function modeIcon(mode) {
  const paths = {
    defuse: 'M15 7a8 8 0 1 1-3-1l3-3 3 3-3 3M18 6l2-2M5 14a5 5 0 0 1 4-5M19 1v1m3 4h1',
    deathmatch: 'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0M12 1v5m0 12v5M1 12h5m12 0h5M12 11v2m-1-1h2',
    infection: 'M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2M9 11h1m4 3h1',
    pve: 'M12 2 3.5 5v6c0 5 3.9 9 8.5 11 4.6-2 8.5-6 8.5-11V5ZM8 13l4-4 4 4',
    prophunt: 'm12 2 9 5v10l-9 5-9-5V7ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[mode] || paths.deathmatch);
  svg.append(path);
  return svg;
}

function renderModes(available) {
  if (available.includes('prophunt')) {
    $('hunterDifficultyChoices').replaceChildren(...rules.prophunt.huntPresets.map(preset => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = preset.label;
      button.dataset.customHunter = preset.id;
      button.onclick = () => {
        selectedHuntPreset = preset;
        syncCustomUI();
        remember();
      };
      return button;
    }));
    const clock = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    $('hideDuration').textContent = clock(rules.prophunt.hideSeconds);
    $('searchDuration').textContent = clock(rules.prophunt.searchSeconds);
  }
  const quick = document.querySelector('.command-mode-pills');
  const custom = $('customModeChoices');
  const option = (mode, compact) => {
    const btn = mode === 'any' ? quick.querySelector('[data-quick-mode="any"]') : document.createElement('button');
    btn.type = 'button';
    if(compact){
      btn.hidden = false;
      btn.className = 'cmd-pill';
      btn.dataset.quickMode = mode;
      if (mode !== 'any') btn.textContent = modeLabels[mode];
      btn.onclick = () => {
        quickMode = mode;
        syncQuickModePills();
        remember();
        updateSelectedMap();
      };
    }else{
      btn.dataset.customMode = mode;
      btn.title = [rules[mode].summary, rules[mode].hint].filter(Boolean).join(' · ');
      btn.append(modeIcon(mode), modeLabels[mode]);
      btn.onclick = () => {
        customMode = mode;
        if (!rules[mode].offline) customMatchType = 'online';
        syncCustomUI();
        remember();
      };
    }
    return btn;
  };
  quick.replaceChildren(...['any',...available].map(id=>option(id,true)));
  custom.replaceChildren(...available.map(id=>option(id,false)));
  for(const row of [quick,custom]){
    row.classList.toggle('has-extra-mode',available.length>2);
    row.classList.toggle('many-modes',row.childElementCount >= 5);
    row.style.setProperty('--mode-count', String(row.childElementCount));
  }
  syncQuickModePills();
}

function launchQuickOffline() {
  if (!rules[knownMode(quickRule())].offline) return;
  const mode = knownMode(quickRule());
  const bots = customBots > 0 ? customBots : 9;
  const map=mapForMode(mode);
  if(!map)return;
  const params=matchModes.createParams(mode,map,{primary,bots,team:customTeam || 'auto'});
  params.set('offline','1');
  params.set('difficulty',customDifficulty || 'normal');
  location.assign(matchRouteUrl(map.id, params));
}

$('quickOfflineBtn')?.addEventListener('click', launchQuickOffline);
$('quickOfflineMobile')?.addEventListener('click', launchQuickOffline);
$('offlineFromError')?.addEventListener('click', launchQuickOffline);

document.querySelectorAll('[data-custom-match-type]').forEach(btn => {
  btn.addEventListener('click', () => {
    customMatchType = btn.dataset.customMatchType === 'offline' ? 'offline' : 'online';
    if (customMatchType === 'offline' && customBots === 0) customBots = 9;
    syncCustomUI();
    remember();
  });
});
document.querySelectorAll('[data-custom-difficulty]').forEach(btn => {
  btn.addEventListener('click', () => {
    customDifficulty = btn.dataset.customDifficulty;
    if (customDifficulty === 'vitality' && customBots < 5) customBots = 5;
    syncCustomUI();
    remember();
  });
});
document.querySelectorAll('[data-custom-team]').forEach(btn => {
  btn.addEventListener('click', () => { customTeam = btn.dataset.customTeam; syncCustomUI(); remember(); });
});
document.querySelectorAll('[data-custom-bots]').forEach(btn => {
  btn.addEventListener('click', () => { chooseBots(Number(btn.dataset.customBots)); });
});
$('customBotMinus')?.addEventListener('click', () => { chooseBots(selectedBots() - 1); });
$('customBotPlus')?.addEventListener('click', () => { chooseBots(selectedBots() + 1); });
$('customRoomPassword')?.addEventListener('input', () => syncCustomUI());

$('customLaunchBtn')?.addEventListener('click', async () => {
  const map = mapForMode(customMode);
  if (!map) return;
  const btn = $('customLaunchBtn');
  const winTarget = activeCustomTarget();
  const params = matchModes.createParams(customMode,map,{
    primary, target:winTarget, bots:selectedBots(), team:customTeam, hunterDifficulty:selectedHuntPreset.id,
  });
  if(!rules[customMode].offline) customMatchType='online';
  if (customMatchType === 'offline') {
    stageRoomPassword(null);
    params.set('offline', '1');
    params.set('difficulty', customDifficulty || 'normal');
    location.assign(matchRouteUrl(map.id, params));
    return;
  }
  const customPassword = ($('customRoomPassword')?.value || '').trim().slice(0, 24);
  if (customPassword) {
    if (!stageRoomPassword({ mode: 'create', mapId: map.id, password: customPassword })) {
      btn.querySelector('span').textContent = '临时存储不可用，未建房';
      return;
    }
    params.set('locked','1');
  } else {
    stageRoomPassword(null);
  }
  if (usesControlPlane(customMode)) {
    if (btn) btn.disabled = true;
    try {
      const ticket = await postApiJson('/perf/api/rooms', {
        mapId: map.id,
        mode: customMode,
        winTarget,
        visibility: 'public',
        playerName: toyIdentity.playerName,
        playerUid: toyIdentity.uid || '',
      });
      if (ticket.mode !== params.get('matchMode') || ticket.mapId !== map.id) throw Error('Room changed');
      stageJoinTicket({ ...ticket, action: 'create' });
      params.set('room', ticket.roomCode);
      location.assign(matchRouteUrl(map.id, params));
      return;
    } catch {
      // Fall through to local/gateway route if control plane rejected.
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  location.assign(matchRouteUrl(map.id, params));
});

$('quickJoinBtn')?.addEventListener('click', async () => {
  const btn = $('quickJoinBtn');
  const mode = quickMode;
  const preferredMap = mapForMode(quickMode)?.id || 'de_dust2';
  stageRoomPassword(null);
  const changed = () => mode !== quickMode || preferredMap !== (mapForMode(quickMode)?.id || 'de_dust2');
  btn.disabled = true;
  $('quickJoinTitle').textContent = '正在匹配…';
  $('quickJoinHint').textContent = '正在查询可用房间';
  try {
    if (usesControlPlane(quickRule())) {
      const ticket = await postApiJson('/perf/api/quick-join', {
        mode: quickRule(),
        preferredMap,
        playerName: toyIdentity.playerName,
        playerUid: toyIdentity.uid || '',
      }).catch(() => null);
      if (changed()) return;
      const ticketPath = quickMatchPath(ticket, quickRule());
      if (ticketPath) {
        stageJoinTicket(ticket);
        location.assign(ticketPath);
        return;
      }
    }
    const params = quickParams(preferredMap);
    const fresh = await apiJson('/perf/quick-join.json?' + params).catch(() => null);
    if (changed()) return;
    if (fresh?.action === 'full' || fresh?.clusterFull) {
      btn.disabled = false;
      renderQuickJoinUI(fresh);
      return;
    }
    const freshPath = quickMatchPath(fresh, quickRule());
    if (freshPath) {
      location.assign(freshPath);
      return;
    }
    $('quickJoinTitle').textContent = '连接失败 · 点击重试';
    $('quickJoinHint').textContent = '未能获取所选模式的房间，请稍后重试';
  } finally {
    btn.disabled = false;
    if (changed()) refreshQuickJoin();
  }
});

async function load() {
  $('loading').hidden = false;
  $('problem').hidden = true;
  try {
    const [catalog, entries, previews, health] = await Promise.all([
      json(staticUrl('catalog.json')),
      apiJson('/perf/graphics.json').catch(() => null),
      json(staticUrl('mode-previews/previews.json')).catch(() => ({ maps: {} })),
      apiJson('/perf/health').catch(() => ({})),
    ]);
    controlPlaneEnabled = health?.controlPlane === true;
    const routes = new Map((entries?.maps || []).map(route => [route.id, route]));
    images = previews.maps || {};
    maps = catalog.maps
      .filter(map => !map.modes || routes.has(map.id))
      .filter(map => /^de_[a-z0-9_]+$/.test(map.id) && (RT || routes.get(map.id)?.performanceURL))
      .map(map => ({
        ...map,
        performanceURL: matchRouteUrl(map.id, ''),
        ...(routes.get(map.id) || {}),
      }));
    maps = matchModes.lobbyOrder(maps, RT?.bundledMaps);
    if (!maps.length) throw new Error('empty');
    selected = [query.get('map'), saved.map, 'de_dust2'].map(id => maps.find(map => !map.modes && map.id === id)).find(Boolean) || maps[0];
    for (const map of maps) {
      if (map.preview) images[map.id] = { thumbnail:map.preview, performance:map.cover || map.preview };
      if (map.primaryWeapons?.includes(saved.primary)) primary = saved.primary;
    }
    const available = matchModes.available(maps);
    if (!available.length) throw Error('No playable modes');
    const requestedMap = maps.find(map => map.id === query.get('map') && map.modes?.length === 1);
    const requestedMode = query.get('mode') || requestedMap?.modes[0];
    if (available.includes(requestedMode)) {
      quickMode = requestedMode;
      if (requestedMap && supportsMode(requestedMap, quickMode)) mapPreferences.set(quickMode, requestedMap);
    }
    if (quickMode!=='any' && !available.includes(quickMode)) quickMode = 'any';
    if (!available.includes(customMode)) customMode = available[0];
    if (!rules[customMode].offline) customMatchType = 'online';
    renderModes(available);
    directory.syncVisibility();
    buildMapUI();
    for (const id of ['quickJoinBtn', 'quickOfflineBtn', 'quickOfflineMobile', 'openCustomModal', 'openCustomFromBar']) {
      $(id).disabled = false;
    }
    updateSelectedMap();
    if (location.hash === '#custom' || location.hash === '#maps') openCustomModal();
    refreshMapActivity();
  } catch {
    const mode = knownMode(quickRule());
    $('offlineFromError').hidden = !rules[mode].offline || !mapForMode(mode);
    $('problem').hidden = false;
  } finally {
    $('loading').hidden = true;
  }
}

$('retry')?.addEventListener('click', load);
load();
