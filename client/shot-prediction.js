/**
 * Numbered shot commands predict every discharge. With server cadence the
 * input sequence predicts only the initial press, including for automatic guns.
 * Keep this choice across respawns and reconnects.
 */
export class ShotPrediction {
  constructor({ serverCadence = false } = {}) {
    this.serverCadence = serverCadence;
    this.reset();
  }
  reset() {
    this.pending = [];
    this.triggered = false;
    this.lastRejected = null;
  }
  triggerReady(fire, automatic = false) {
    if (!fire) this.triggered = false;
    if (this.serverCadence) {
      if (!fire || this.triggered) return false;
      // A blocked press is still sent. The server may later fire while held.
      this.triggered = true;
      return true;
    }
    return fire && (automatic || !this.triggered);
  }
  weaponReady(weapon, { ammo, reloading, locked, switching, melee = false }) {
    if (locked || switching) return false;
    if (reloading && !(weapon.reloadStyle === 'shell' && ammo > 0)) return false;
    if (this.serverCadence && this.pending.length) return false;
    return melee || ammo > this.pending.length;
  }
  reserve(id, at, weapon) {
    this.pending.push({ id, at, weapon });
    this.triggered = true;
  }
  // Call only after dispatch. A missed send must never kick, make a sound
  // or spend a round. The renderer owns the viewmodel and scope timers.
  predict(id, at, weapon, { melee = false, reloading, audio, sound, animate }) {
    if (melee) this.triggered = true;
    else this.reserve(id, at, weapon.id);
    animate?.(weapon.id);
    const interrupted = weapon.reloadStyle === 'shell' && reloading;
    if (interrupted) audio.cancelReload();
    audio.localShot(weapon.id, sound);
    return interrupted;
  }
  // Command acknowledgements can precede events. Every numbered discharge
  // was already played locally, except subsequent bullets in a burst.
  // Server-driven shots instead match an outstanding input before its ACK.
  predicted({ shotId, weapon, burstIndex }) {
    if (!this.serverCadence) return !(burstIndex > 1);
    return this.pending.some(shot => shot.id === shotId && shot.weapon === weapon);
  }
  reconcile(player, previous) {
    const acknowledged = Number.isSafeInteger(player.shotAck);
    if (previous && (previous.weapon !== player.weapon || !previous.alive || !player.alive)) {
      this.pending = [];
    } else if (acknowledged) {
      this.pending = this.pending.filter(shot => shot.id > player.shotAck);
    } else if (previous) {
      // Legacy snapshots have no shot acknowledgement.
      if (player.ammo > previous.ammo) this.pending = [];
      else if (player.ammo < previous.ammo) this.pending.splice(0, previous.ammo - player.ammo);
    }
    if (player.shotRejected) this.lastRejected = player.shotRejected;
  }
  expire(now, ping = 0) {
    const timeout = Math.max(1500, Math.min(4000, ping * 4));
    this.pending = this.pending.filter(shot => now - shot.at < timeout);
  }
  status() {
    return { pending: this.pending.length, lastRejected: this.lastRejected };
  }
}

export function shotKick(weapon, recoil, pitch) {
  return {recoil:Math.min(.10,recoil+weapon.recoil*.55),pitch:Math.min(1.48,pitch+weapon.recoil*.35)};
}
export const decayKick=(recoil,dt)=>Math.max(0,recoil-dt*.15);
