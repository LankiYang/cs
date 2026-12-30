import { arenaMaps, matchModes } from '../shared/match-modes.js';

// Resolve before fetching assets or opening a socket. Never fall back to a
// standard match when a dedicated map or a new runtime was requested.
export function matchRuntime(mode = 'defuse', mapId, offline = false) {
  const descriptor = matchModes.modes[mode];
  const map = arenaMaps[mapId];
  if (!descriptor || !['standard', 'arena'].includes(descriptor.runtime))
    throw Error('暂不支持此玩法，请返回大厅重新选择');
  if (descriptor.runtime === 'arena' ? !map?.modes.includes(mode) : !!map)
    throw Error('地图与玩法不匹配，请返回大厅重新选择');
  if (offline && !descriptor.offline) throw Error(descriptor.label + '仅支持联机');
  return descriptor.runtime;
}

export function arenaLink(href, mode, room, staticMapId) {
  const url = new URL(href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('matchMode', mode);
  if (staticMapId) url.searchParams.set('map', staticMapId);
  if (room) {
    url.searchParams.set('room', room);
    url.searchParams.set('join', '1');
  } else url.searchParams.set('autostart', '1');
  return url;
}
