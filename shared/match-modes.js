// A room sends only the preset ID. Both rounds resolve it against this list.
const huntPresets = Object.freeze([
  Object.freeze({ id: 'easy', label: '轻松', scenery: 72, missDamage: 8 }),
  Object.freeze({ id: 'standard', label: '标准', scenery: 90, missDamage: 10 }),
  Object.freeze({ id: 'challenge', label: '挑战', scenery: 90, missDamage: 15 }),
]);
export function huntPreset(id) {
  return huntPresets.find(p => p.id === id) ?? huntPresets.find(p => p.id === 'standard');
}

// Browser-safe descriptors. Only maps that advertise a mode can enable it.
// A shared pool permits fallback between compatible rules. New modes are isolated by default.
export const modeDefinitions = [
  {
    id: 'defuse',
    label: '竞技爆破',
    summary: '可选 5 / 10 / 16 回合制',
    runtime: 'standard',
    standard: true,
    pool: 'tactical',
    offline: true,
    targetLabel: '胜利回合数',
    unit: '回合胜',
    shortUnit: '胜',
    savedTarget: 'customDefuseTarget',
    targets: [
      [5, 15],
      [10, 25],
      [16, 35],
    ],
  },
  {
    id: 'deathmatch',
    label: '团队死斗',
    summary: '自由重生 · 40 / 70 / 100 击杀',
    runtime: 'standard',
    standard: true,
    pool: 'tactical',
    offline: true,
    targetLabel: '目标击杀数',
    unit: '击杀',
    shortUnit: '杀',
    savedTarget: 'customDeathmatchTarget',
    targets: [
      [40, 10],
      [70, 15],
      [100, 20],
    ],
  },
  {
    id: 'infection',
    runtime: 'arena',
    label: '生化对抗',
    summary: '16 人 · 打满 5 / 9 / 13 回合',
    fixedRounds: true,
    quickTarget: 9,
    targetLabel: '总回合数',
    unit: '回合',
    shortUnit: '回合',
    savedTarget: 'customInfectionTarget',
    targets: [[5], [9], [13]],
    autoRoster: true,
    capacity: 16,
    hint: '人机自动补位',
  },
  {
    id: 'pve',
    runtime: 'arena',
    label: 'PvE 守点',
    summary: '1–4 人合作 · 守住据点',
    capacity: 4,
    waves: 3,
    autoRoster: true,
    hint: '波间可买枪 · 不补人机队友',
  },
  {
    id: 'prophunt',
    runtime: 'arena',
    label: '躲猫猫',
    summary: '最多 8 人 · 伪装与搜寻',
    autoRoster: true,
    capacity: 8,
    hideSeconds: 30,
    searchSeconds: 300,
    botLimit: 7,
    huntPresets,
    fixedPrimary: 'm4a1',
    hint: '两局轮换 · 空位可补人机',
  },
];

export function createModeRegistry(definitions) {
  const modes = Object.create(null);
  for (const def of definitions) {
    const { id, label, targets = [] } = def;
    if (!/^[a-z][a-z0-9_]*$/.test(id) || id === 'any' || modes[id] || !label)
      throw Error('Invalid or duplicate mode ' + id);
    const options = targets.map(([value, timeMinutes]) => {
      if (
        !Number.isSafeInteger(value) ||
        value <= 0 ||
        (!def.fixedRounds && (!Number.isSafeInteger(timeMinutes) || timeMinutes <= 0))
      )
        throw Error('Invalid target in ' + id);
      return Object.freeze({
        value,
        timeMinutes,
        label: value + ' ' + def.unit,
        sub: def.fixedRounds ? '打满全部回合' : '限时 ' + timeMinutes + ' 分钟',
      });
    });
    if (new Set(options.map((o) => o.value)).size !== options.length)
      throw Error('Duplicate target in ' + id);
    if (!options.length && !(Number.isInteger(def.capacity) && def.capacity > 0))
      throw Error('Missing capacity in ' + id);
    const preferred = options.find(o => o.value === def.quickTarget) || options[0];
    modes[id] = Object.freeze({
      ...def,
      offline: !!def.offline,
      pool: def.pool ?? id,
      options: Object.freeze(options),
      quickTarget: preferred?.value,
      info: preferred || Object.freeze({ label: def.capacity + ' 人', sub: def.hint || def.summary }),
    });
  }
  const ids = Object.freeze(Object.keys(modes));
  const standard = ids.filter((id) => modes[id].standard);
  const supports = (map, id) =>
    !!modes[id] && !!map && (Array.isArray(map.modes) ? map.modes : standard).includes(id);
  const targetFor = (id, value) => modes[id].options.find((o) => o.value === Number(value)) || modes[id].info;
  return Object.freeze({
    modes: Object.freeze(modes),
    ids,
    supports,
    lobbyOrder(maps, bundledMaps) {
      const local = [], downloads = [];
      const bundled = Array.isArray(bundledMaps) ? new Set(bundledMaps) : null;
      for (const map of maps) {
        if (Object.hasOwn(arenaMaps, map.id)) continue;
        (bundled && !bundled.has(map.id) ? downloads : local).push(map);
      }
      const arenas = Object.keys(arenaMaps).map(id => maps.find(map => map.id === id)).filter(Boolean);
      local.splice(2, 0, ...arenas);
      return local.concat(downloads);
    },
    labels: Object.freeze(Object.fromEntries(ids.map((id) => [id, modes[id].label]))),
    available: (maps) => ids.filter((id) => maps.some((map) => supports(map, id))),
    compatible: (id, other) => !!modes[other] && (id === 'any' || modes[id]?.pool === modes[other].pool),
    target: targetFor,
    targetTag: (id, value) =>
      modes[id]?.shortUnit && Number.isInteger(value) && value > 0 ? ' · ' + value + modes[id].shortUnit : '',
    // Look for an exact mode when creating. A compatible sibling is a valid
    // alternative only when joining a room already in progress.
    quickCreate(maps, { mode = 'any', preferredMap, sameMap = false, availableModes } = {}) {
      const preferred = maps.find((map) => map.id === preferredMap);
      const choose = (map) => {
        if (!map) return null;
        const id = mode === 'any' ? ids.find(candidate => (!availableModes || availableModes.has(candidate)) && supports(map, candidate)) : mode;
        if (availableModes && !availableModes.has(id)) return null;
        if (!supports(map, id)) return null;
        const winTarget = modes[id].quickTarget;
        return { mapId: map.id, mode: id, ...(winTarget ? { winTarget } : {}) };
      };
      const first = choose(preferred);
      if (first || sameMap) return first;
      for (const map of maps) {
        const next = choose(map);
        if (next) return next;
      }
      return null;
    },
    createParams(id, map, { primary, target, bots, team, hunterDifficulty } = {}) {
      if (!supports(map, id)) throw Error('Unsupported map for ' + id);
      const mode = modes[id];
      const params = new URLSearchParams({ autostart: '1', matchMode: id });
      if (mode.huntPresets && huntPreset(hunterDifficulty) !== huntPreset())
        params.set('hunterDifficulty', hunterDifficulty);
      if (mode.options.length) params.set('winTarget', String(targetFor(id, target).value));
      if (mode.botLimit != null && Number.isInteger(bots)) params.set('bots', String(Math.max(0, Math.min(mode.botLimit, bots))));
      if (!mode.autoRoster) {
        if (bots != null) params.set('bots', String(bots));
        if (team) params.set('team', team);
      }
      if (!mode.fixedPrimary && map.primaryWeapons?.length)
        params.set('primary', map.primaryWeapons.includes(primary) ? primary : map.primaryWeapons[0]);
      return params;
    },
  });
}
export const matchModes = createModeRegistry(modeDefinitions);

// One physical map can have several room routes. Routes remain stable for
// invitations, reconnects, old Toy clients and independently isolated workers.
export const arenaScenes = Object.freeze([
  Object.freeze({
    id: 'de_pyramid', key: 'pyramid', name: 'Pyramid', nameZh: '日轮石室',
    preview: 'de_pyramid-tile.webp', cover: 'de_pyramid-sun.webp',
    routes: Object.freeze({ infection: 'de_pyramid', pve: 'de_pvepyramid' }),
  }),
  Object.freeze({
    id: 'de_dust2', key: 'dust2', format: 'perf8', name: 'Dust II', nameZh: '炙热沙城 II',
    preview: 'de_dust2-thumb.webp', cover: 'de_dust2-performance.webp',
    routes: Object.freeze({ prophunt: 'de_hidedust2' }),
  }),
]);

const routes = Object.create(null);
for (const { name, nameZh, preview, cover, routes: bindings } of arenaScenes) {
  for (const [mode, id] of Object.entries(bindings)) {
    if (routes[id] || matchModes.modes[mode]?.runtime !== 'arena') throw Error('Invalid arena route ' + id);
    routes[id] = Object.freeze({ name, nameZh, preview, cover, id, modes: Object.freeze([mode]) });
  }
}
export const arenaMaps = Object.freeze(routes);
const { modes: unusedModes, ...infectionMap } = arenaMaps.de_pyramid;
export const infectionMaps = Object.freeze({ de_pyramid: Object.freeze(infectionMap) });
