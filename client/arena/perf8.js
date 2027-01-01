import { MAP } from '../../shared/map-data.js';
import { mapRegistry } from '../../shared/map-registry.js';
import { disposePhysics, initPhysics } from '../../shared/physics.js';
import { parseMatchRoute } from '../../shared/static-runtime.js';
import { getStoredVisualStyle } from '../arena-look-presets.js';
import { dustProps } from '../dust-props.js';
import { attachReceiver } from '../light-receivers.js';
import { mapLightingUniforms } from '../map-lighting.js';
import { resolvePrivateConfig } from '../private-game-config.js';
import { bootstrapPrivateMap, privatePhysicsOptions } from '../private-map-bootstrap.js';
import { createPrivateMapScene } from '../private-map-scene.js';
import { disposeModelSource } from '../resource-lifecycle.js';

// The room keeps its own socket and mode. Resolve the physical map from the
// registered room route, never from the worker's file names or URL parameters.
export function arenaMapConfig(map, href) {
  const route = parseMatchRoute(href);
  const record = mapRegistry.lookup(route?.mapId);
  if (record?.format !== 'perf8' || record.id === route.mapId || record.key !== map.key ||
      !map.perf8?.flatOnly || !map.perf8?.perf8Render?.url)
    throw Error('房间与地图版本不一致，请返回大厅重新选择');
  const config = resolvePrivateConfig(map.perf8, record.id, new URL('.', href));
  const root = new URL('../', config.renderUrl);
  for (const file of [config.perf8Render, config.compactRender, config.compactPhysics]) {
    if (!file) continue;
    const url = new URL(file.url);
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname) || url.username || url.password)
      throw Error('地图资源地址不在私有库中');
  }
  return config;
}

export async function mountPerf8Arena(scene, map, signal, onProgress) {
  const config = arenaMapConfig(map, location.href);
  const original = { ...MAP };
  await bootstrapPrivateMap(config, { signal });
  const navigation = MAP.nav;
  const { background, fog, userData } = scene;
  const { sky, attachReceiver: previousReceiver } = userData;
  let result, props, physics = false;
  function dispose() {
    signal?.removeEventListener('abort', dispose);
    // configurePrivateMap updates a shared object. A cancelled decode may
    // finish after a later load, whose navigation and BVH must stay intact.
    const current = MAP.nav === navigation;
    if (current) {
      if (physics) disposePhysics();
      for (const key of Object.keys(MAP)) delete MAP[key];
      Object.assign(MAP, original);
    }
    if (!result) return;
    if (props) {
      if (userData.streetAssets === props.assets) delete userData.streetAssets;
      props.dispose();
    }
    result.breakables?.dispose();
    result.sky.dispose();
    if (result.finishAtlas?.userData.mapTiles) result.finishAtlas.dispose();
    result.atelier?.dispose();
    disposeModelSource(result.group);
    for (const light of result.lights) light.removeFromParent();
    if (!current) return;
    scene.background = background;
    scene.fog = fog;
    if (sky === undefined) delete userData.sky;
    else userData.sky = sky;
    if (previousReceiver === undefined) delete userData.attachReceiver;
    else userData.attachReceiver = previousReceiver;
  }
  try {
    result = await createPrivateMapScene(scene, { config, signal, onProgress });
    signal?.throwIfAborted();
    physics = true;
    initPhysics(result.positions, null, privatePhysicsOptions(result, config));
    result.positions = result.sharedChannelMask = null;
    const { atelier, lighting } = result;
    if (lighting) {
      lighting.set(getStoredVisualStyle() === 'competitive' ? 'lite' : 'daylight');
      userData.attachReceiver = material => attachReceiver(material, atelier, mapLightingUniforms(atelier));
      if (config.id === 'de_dust2') {
        props = dustProps(result.group, userData.attachReceiver);
        userData.streetAssets = props.assets;
      }
    }
    signal?.addEventListener('abort', dispose, { once: true });
    return lighting;
  } catch (error) {
    dispose();
    throw error;
  }
}
