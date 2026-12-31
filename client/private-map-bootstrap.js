import {laddersForMap,PRIVATE_MOVEMENT_MODEL} from '../shared/ladder-movement.js';
import {configurePrivateMap} from '../shared/private-map-context.js';
import {MIRAGE_JUMP_LINKS} from '../shared/private-map-jump-links.js';
import {sha256Hex} from '../shared/sha256.js';
import { privateMapFetcher } from './private-map-download.js';

// Room IDs can differ from physical map IDs. Both runtimes must check the
// same metadata, navigation and movement identity before building the BVH.
export async function bootstrapPrivateMap(config, { offline = false, signal } = {}) {
  signal?.throwIfAborted();
  const mapFetch = privateMapFetcher(config);
  const jumpLinks = config.id === 'de_mirage' ? MIRAGE_JUMP_LINKS : [];
  if (config.jumpLinksSha256 !== await sha256Hex(JSON.stringify(jumpLinks)))
    throw Error('私有地图跳点与服务器版本不同');
  async function verifiedJSON(url, expected, label) {
    const response = await mapFetch(url, { cache: 'no-store', signal });
    if (!response.ok) throw Error(label + '暂不可用');
    const bytes = await response.arrayBuffer();
    if (await sha256Hex(bytes) !== expected) throw Error(label + '与服务器版本不同');
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  const [meta, nav, navAudit] = await Promise.all([
    verifiedJSON(config.metadataUrl, config.metadataSha256, '出生与包点信息'),
    verifiedJSON(config.navUrl, config.navigationSha256, '导航'),
    offline && config.navAudit?.url
      ? verifiedJSON(config.navAudit.url, config.navAudit.sha256, '导航校验数据').catch(() => null)
      : null,
  ]);
  if (meta.id !== config.id || meta.public !== false || meta.sourceSha256 !== config.sourceSha256)
    throw Error('原始地图版本与服务器不一致');
  if (config.movementModel === PRIVATE_MOVEMENT_MODEL) {
    const ladderHash = await sha256Hex(JSON.stringify(laddersForMap(meta)));
    if (ladderHash !== config.laddersSha256) throw Error('梯子数据与服务器版本不同');
  }
  signal?.throwIfAborted();
  return { map: configurePrivateMap(meta, nav, config), meta, nav, navAudit };
}

export function privatePhysicsOptions(result, config) {
  const { breakableCollision, sharedChannelMask, bulletPositions, grenadePositions } = result;
  return {
    map: config.movementModel === PRIVATE_MOVEMENT_MODEL ? result.mapData : null,
    collisionKey: () => breakableCollision.collisionKey(),
    triangleEnabled: (channel, index) => breakableCollision.triangleEnabled(channel, index),
    mapPatches: false, airMovement: 'source', copyPositions: false,
    sharedChannelMask: sharedChannelMask || null, bulletPositions, grenadePositions,
  };
}
