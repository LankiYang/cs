import { ArenaWorld } from '../engine/arena-world.js';
import { propView } from '../engine/scene-props.js';
import { roomNavigation } from './bot-navigation.js';

// Each audience shares its own obstacle list and search trees. A disguise
// contributes only the geometry the observer can receive, never a target.
// Change audience immediately, but sample movement at 5 Hz to bound replans.
export function botWorlds(graph, world) {
  const common = { world, nav: roomNavigation(graph, world) };
  const contexts = new Map();
  function forViewer(viewer, frame) {
    if (!world.hasMasks) {
      if (contexts.size) contexts.clear();
      return common;
    }
    const { key, masked } = world.entityViews.scope(viewer);
    const objects = [];
    for (const entry of masked.values()) {
      if (entry && entry.actor.state.status === 'alive') objects.push(entry);
    }
    if (!objects.length) return common;
    let context = contexts.get(key);
    if (context && context.scenery === world.items && context.objects.length === objects.length &&
        objects.every((entry, i) => entry.alias === context.objects[i].id)) {
      if (frame < context.next) return context;
      if (objects.every(({ actor }, i) => {
        const p = context.objects[i], b = actor.body;
        return Math.hypot(p.x - b.x, p.y - b.y, p.z - b.z) < 0.05;
      })) {
        context.next = frame + 6;
        return context;
      }
    }
    const props = objects.map(e => propView(e.alias, e.form, e.actor.body));
    const scene = { items: Object.freeze([...world.items, ...props]) };
    const view = new ArenaWorld(scene, world.entityViews);
    context = { world: view, nav: roomNavigation(graph, view), objects: props, scenery: world.items, next: frame + 6 };
    if (contexts.size >= 16 && !contexts.has(key)) contexts.delete(contexts.keys().next().value);
    contexts.set(key, context);
    return context;
  }
  return { nav: common.nav, forViewer };
}
