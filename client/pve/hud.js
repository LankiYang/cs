import { Vector3, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import { arenaLink } from '../match-runtime.js';

export function createDefenseHUD(hud, phase, world) {
  // The floor ring gives the objective a footprint without hiding targets or
  // introducing cover that doesn't exist in the server's collision model.
  const ring = new Mesh(new RingGeometry(0.95, 1.05, 48), new MeshBasicMaterial({
    color: 0x66e9c3, transparent: true, opacity: 0.85, depthWrite: false,
  }));
  ring.rotation.x = -Math.PI / 2;
  ring.visible = false;
  world.add(ring);
  const label = document.createElement('span');
  const bar = document.createElement('i');
  const marker = document.createElement('div');
  const point = new Vector3();
  marker.id = 'pve-marker';
  marker.hidden = true;
  phase.append(label, bar);
  hud.append(marker);
  let result, objective;
  return {
    update(status) {
      objective = status.objective;
      const progress = status.phase + '　余敌 ' + status.remaining + '　据点 ' + status.hp + '/' + objective.maxHp;
      ring.visible = !status.result;
      ring.position.set(objective.x, objective.y + 0.04, objective.z);
      ring.material.color.setHex(status.ratio <= 0.3 ? 0xff7868 : 0x66e9c3);
      if (label.textContent !== progress) label.textContent = progress;
      bar.style.transform = 'scaleX(' + status.ratio + ')';
      phase.classList.toggle('critical', status.ratio <= 0.3);
      result = status.result;
      return progress;
    },
    locate(camera, scoped) {
      marker.hidden = !objective || scoped || !!result;
      if (marker.hidden) return;
      camera.updateMatrixWorld();
      point.set(objective.x, objective.y + 1.6, objective.z).applyMatrix4(camera.matrixWorldInverse);
      const distance = Math.round(point.length());
      // Keep an offscreen target on the correct side, even behind the viewer.
      const behind = point.z >= -0.01;
      if (!behind) point.applyMatrix4(camera.projectionMatrix);
      const x = behind ? (point.x < 0 ? -1 : 1) : point.x;
      const y = behind ? 0 : point.y;
      marker.style.left = Math.max(12, Math.min(88, 50 + 50 * x)) + '%';
      marker.style.top = Math.max(26, Math.min(73, 50 - 50 * y)) + '%';
      const direction = x < -0.76 ? '◀' : x > 0.76 ? '▶' : '◆';
      const text = direction + ' 据点 ' + distance + ' m';
      if (marker.textContent !== text) marker.textContent = text;
    },
    dispose() {
      ring.removeFromParent();
      ring.geometry.dispose();
      ring.material.dispose();
      marker.remove();
    },
    finish(wins, mapId, lobby) {
      hud.hidden = true;
      document.body.classList.remove('playing');
      const dialog = document.createElement('dialog');
      dialog.id = 'pve-result';
      const title = document.createElement('h2');
      title.textContent = result || (wins?.survivors ? '守卫成功' : '守卫失败');
      const back = document.createElement('button');
      back.textContent = '返回大厅';
      back.onclick = () => location.replace(lobby);
      const retry = document.createElement('button');
      retry.textContent = '再来一局';
      retry.onclick = () => location.replace(arenaLink(location.href, 'pve', null, mapId).href);
      dialog.append(title, back, retry);
      dialog.oncancel = back.onclick;
      document.body.append(dialog);
      if (dialog.showModal) dialog.showModal();
      else dialog.setAttribute('open', '');
    },
  };
}
