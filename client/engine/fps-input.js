import { aimPitch } from '../../shared/aim.js';
import { movementInput } from '../controls.js';
import { cycleScope, holdScope } from '../desktop-mouse.js';

// Sample once per command. Movement, weapons and equipment can be enabled in
// different phases. The caller owns press buffering and protocol-specific IDs.
export function fpsInput(keys, touch, {
  yaw, pitch, recoil, moving, combat, equipment,
  primary = keys.down('fire'), secondary = true, pendingAlt = false,
}) {
  return {
    yaw, pitch: aimPitch(pitch, recoil),
    ...movementInput(keys, touch, moving),
    fire: combat && primary,
    fire2: combat && secondary && (keys.down('altFire') || pendingAlt),
    reload: combat && keys.down('reload'),
    interact: equipment && keys.down('interact'),
  };
}

// Consume both edges while observing, but only advance the camera on press.
export function spectatorAction(action, pressed, cycle) {
  if (action !== 'fire' && action !== 'altFire') return false;
  if (pressed) cycle(action === 'fire' ? 1 : -1);
  return true;
}

// Physical hold, touch toggle and drag tap share a gesture. Each weapon
// controller still decides when a requested level may take effect.
export function scopeGesture(weapon, level, holdToZoom, source, pressed) {
  if (!(weapon?.zoomFovs?.length > 1)) return null;
  const hold = holdScope(holdToZoom, source);
  return { hold, level: hold ? (pressed ? 1 : 0) : (pressed ? cycleScope(weapon, level) : level) };
}
