import { Color, Matrix4, Vector2 } from 'three';
import { huntForms } from '../../shared/entity-forms.js';
import { streetGeometry } from '../street-geometry.js';

// Read only the decoded albedo, capped to thumbnail resolution. Reuse the
// icon canvas as scratch space; resizing it also clears a failed/tainted read.
function mapSampler(asset, image, ctx) {
  const map = asset?.material.map;
  const source = map?.image;
  if (!source?.width || !source.height || !asset.geometry.attributes.uv) return null;
  const width = image.width = Math.min(256, source.width);
  const height = image.height = Math.min(256, source.height);
  let data;
  try {
    ctx.drawImage(source, 0, 0, width, height);
    data = ctx.getImageData(0, 0, width, height).data;
  } catch {
    return null;
  }
  // GLTFLoader sets repeat and offset for KHR_texture_transform. The
  // renderer may not have updated the shared texture's matrix yet.
  const sampler = Object.create(map);
  sampler.matrix = map.matrix.clone();
  if (map.matrixAutoUpdate) sampler.updateMatrix();
  const uv = new Vector2();
  return (paint, u, v) => {
    sampler.transformUv(uv.set(u, v));
    const x = Math.min(width - 1, Math.floor(uv.x * width));
    const y = Math.min(height - 1, Math.floor(uv.y * height));
    const i = (y * width + x) * 4;
    return paint.setRGB(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255)
      .convertSRGBToLinear().multiply(asset.material.color);
  };
}

// Draw once on demand. Project only a private copy of any shared map mesh.
function icon(form, asset) {
  const image = document.createElement('canvas');
  const ctx = image.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const sample = mapSampler(asset, image, ctx);
  const size = image.width = image.height = 160;
  const painted = asset?.material.vertexColors && asset.geometry.attributes.color;
  const mesh = sample || painted ? asset.geometry.clone() : streetGeometry(form);
  mesh.rotateY(-.47).rotateX(.25);
  const { position: p, color, normal, uv } = mesh.attributes;
  mesh.computeBoundingBox();
  const { min, max } = mesh.boundingBox;
  const scale = (size - 6) / Math.max(max.x - min.x, max.y - min.y);
  // A small depth buffer preserves overlapping details (handles, labels,
  // wooden braces) which would be obscured by sorting faces by centre.
  p.applyMatrix4(new Matrix4().makeScale(scale, scale, 1)
    .setPosition(size / 2 - (min.x + max.x) * scale / 2, size / 2 - (min.y + max.y) * scale / 2, 0));
  const pixels = ctx.createImageData(size, size);
  const depth = new Float32Array(size * size).fill(-Infinity);
  const paint = new Color();
  const index = mesh.index.array;
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2];
    const x0 = p.getX(a), y0 = p.getY(a), x1 = p.getX(b), y1 = p.getY(b), x2 = p.getX(c), y2 = p.getY(c);
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (area <= 0) continue;
    const lit = .68 + Math.max(0, normal.getY(a) * .88 - normal.getX(a) * .55 + normal.getZ(a) * .64);
    if (!sample) paint.fromBufferAttribute(color, a).multiplyScalar(lit).convertLinearToSRGB();
    for (let y = Math.ceil(Math.min(y0, y1, y2)); y <= Math.max(y0, y1, y2); y++) {
      for (let x = Math.ceil(Math.min(x0, x1, x2)); x <= Math.max(x0, x1, x2); x++) {
        const u = ((x - x0) * (y2 - y0) - (y - y0) * (x2 - x0)) / area;
        const v = ((y - y0) * (x1 - x0) - (x - x0) * (y1 - y0)) / area;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const w = 1 - u - v;
        const z = w * p.getZ(a) + u * p.getZ(b) + v * p.getZ(c);
        const pixel = (size - 1 - y) * size + x;
        if (depth[pixel] >= z) continue;
        depth[pixel] = z;
        if (sample) {
          const s = w * uv.getX(a) + u * uv.getX(b) + v * uv.getX(c);
          const t = w * uv.getY(a) + u * uv.getY(b) + v * uv.getY(c);
          sample(paint, s, t).multiplyScalar(lit).convertLinearToSRGB();
        }
        pixels.data[pixel * 4] = paint.r * 255;
        pixels.data[pixel * 4 + 1] = paint.g * 255;
        pixels.data[pixel * 4 + 2] = paint.b * 255;
        pixels.data[pixel * 4 + 3] = 255;
      }
    }
  }
  ctx.putImageData(pixels, 0, 0);
  mesh.dispose();
  return image;
}

// Form choices are independent of spawns, disguises and client match state.
function practiceQuestion(previous) {
  const pool = huntForms.filter(form => form !== previous);
  const draw = () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
  const choices = [draw(), draw(), draw()];
  return { choices, answer: Math.floor(Math.random() * choices.length) };
}

export function createHuntPractice(hud, getAsset) {
  // Most clients enter as hiders. Don't mount, allocate canvases, or bind
  // anything until this client is actually preparing to hunt.
  let practice;
  function dispose() {
    practice?.dispose();
    practice = null;
  }
  return {
    pick: index => practice?.pick(index) ?? false,
    update(state) {
      if (!state.active) return dispose();
      if (!state.paused) practice ??= mountPractice(hud, getAsset);
      practice?.update(state);
    },
    dispose,
  };
}

function mountPractice(hud, getAsset) {
  const panel = document.createElement('section');
  panel.id = 'hunt-practice';
  panel.hidden = true;
  panel.setAttribute('aria-label', '猎人识物热身');
  panel.innerHTML = '<div>找出 <strong class="practice-target"></strong>' +
    '<span class="practice-score"></span></div>';
  const target = panel.querySelector('.practice-target');
  const score = panel.querySelector('.practice-score');
  const icons = new Map();
  const cards = [0, 1, 2].map(i => {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = '<kbd></kbd><span></span>';
    button.onclick = () => { button.blur(); pick(i); };
    panel.append(button);
    return { button, key: button.firstChild, caption: button.lastChild };
  });
  // TouchControls owns the mobile aim surface above the HUD. Keep only these
  // buttons above that surface and below the scoreboard and pause menu.
  hud.after(panel);
  let current, round, nextAt, points, streak;

  function ask() {
    current = practiceQuestion(current?.choices[current.answer]);
    nextAt = 0;
    target.textContent = current.choices[current.answer].name;
    current.choices.forEach((form, i) => {
      const { button, caption, key } = cards[i];
      if (!icons.has(form)) icons.set(form, icon(form, getAsset?.(form.id)));
      const image = icons.get(form);
      button.className = '';
      button.setAttribute('aria-label', form.name);
      caption.textContent = image ? '' : form.name;
      button.replaceChildren(key, ...(image ? [image] : []), caption);
    });
  }

  function pick(i) {
    if (!current || panel.hidden || !Number.isInteger(i) || !cards[i]) return false;
    if (nextAt) return true;
    const hit = current.answer === i;
    streak = hit ? streak + 1 : 0;
    points += Math.min(5, streak);
    score.textContent = points + ' 分　' + streak + ' 连击';
    for (const [index, { button, caption }] of cards.entries()) {
      if (index !== i && index !== current.answer) continue;
      const correct = index === current.answer;
      button.className = correct ? 'correct' : 'missed';
      const form = current.choices[index];
      caption.textContent = (correct ? '✓' : '×') + (icons.get(form) ? '' : ' ' + form.name);
    }
    nextAt = performance.now() + (hit ? 380 : 950);
    return true;
  }

  return {
    pick,
    update({ round: id, paused, touch, bindings }) {
      if (panel.hidden !== !!paused) panel.hidden = !!paused;
      if (paused) return;
      if (!current || round !== id) {
        round = id;
        points = streak = 0;
        score.textContent = '0 分　0 连击';
        ask();
      } else if (nextAt && performance.now() >= nextAt) ask();
      cards.forEach(({ key }, i) => {
        const value = touch ? '' : bindings?.[i] ?? String(i + 1);
        if (key.textContent !== value) key.textContent = value;
      });
    },
    dispose() {
      panel.hidden = true;
      panel.remove();
    },
  };
}
