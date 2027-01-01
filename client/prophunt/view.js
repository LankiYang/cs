import { entityForm } from '../../shared/entity-forms.js';
import { EntityViews } from '../entity-views.js';
import { raycastWorld } from '../../shared/physics.js';
import { huntRules as rules } from '../../shared/prophunt.js';

// Only stationary or eliminated viewers receive named allies. Draw them
// from the same interpolated poses as the camera, outside the scenery batch.
export function visibleDisguises(poses, me, target, pose, showTarget) {
  const items = [];
  for (const player of poses) {
    if (player.role !== 'hider' || player.status !== 'alive' || !player.form) continue;
    if (player.id === target.id) {
      if (showTarget) items.push({ id: player.id, form: player.form, x: pose.x, y: pose.y, z: pose.z });
    } else items.push(player.id === me.id ? me : player);
  }
  return items;
}

export function huntView({ world, camera, tone, T }) {
  const body = new EntityViews(world);
  const back = new T.Vector3();
  const mask = document.createElement('div');
  mask.id = 'hunt-blind';
  mask.hidden = true;
  document.getElementById('hud').append(mask);
  const markers = [];
  let showing = false, heard = -1, round;
  return {
    frame(state, me, data) {
      if (round !== state.round) { round = state.round; heard = -1; }
      const blind = Math.ceil(data?.blind || state.hunt?.concealed || 0);
      mask.hidden = !!state.winner || !blind;
      if (!mask.hidden) {
        const switching = state.time >= rules.switchAt && state.time < rules.switchAt + rules.blindSeconds;
        const message = (switching ? '躲藏者换形中' : '受到闪光影响') + '　' + blind + ' 秒后恢复视野';
        if (mask.textContent !== message) mask.textContent = message;
        mask.classList.toggle('switching', switching);
      }
      const points = data?.markers || [];
      for (let i = 0; i < Math.max(markers.length, points.length); i++) {
        let box = markers[i];
        if (!box) {
          box = new T.Box3Helper(new T.Box3(), 0xffbd45);
          box.material.depthTest = box.material.depthWrite = false;
          box.material.transparent = true;
          box.renderOrder = 100;
          markers.push(box);
          world.add(box);
        }
        box.visible = !!points[i];
        if (box.visible) {
          box.box.min.fromArray(points[i]).addScalar(-0.46);
          box.box.max.fromArray(points[i]).addScalar(0.46);
        }
      }
      for (const call of data?.calls || []) {
        if (call.at <= heard) continue;
        heard = call.at;
        tone(620, 0.24, 0.16);
      }
    },
    follow(pose, target, me, players) {
      if (!target.form || target.status !== 'alive') {
        if (showing) body.clear();
        showing = false;
        return;
      }
      camera.getWorldDirection(back).negate();
      back.y += 0.26;
      back.normalize();
      const length = (raycastWorld(camera.position, back, 3.2) ?? 3.2) - 0.18;
      if (length > 0.8) {
        camera.position.addScaledVector(back, length);
        // Frame the prop just below centre when a wall shortens the boom.
        // This changes only the third-person camera, never the input angles.
        const { x, y, z } = camera.position;
        const centre = pose.y + entityForm(target.form).height * .5;
        const pitch = Math.atan2(centre - y, Math.hypot(x - pose.x, z - pose.z));
        camera.rotation.x = Math.min(camera.rotation.x, pitch + .11);
      }
      const visible = visibleDisguises(players, me, target, pose, length > 0.8);
      if (visible.length) {
        body.sync(visible);
        showing = true;
      } else if (showing) {
        body.clear();
        showing = false;
      }
    },
    dispose() {
      body.dispose();
      mask.remove();
      for (const box of markers) { box.removeFromParent(); box.dispose(); }
    },
  };
}
