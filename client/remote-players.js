import { PlayerTimeline, INTERPOLATION_DELAY_MS } from '../shared/player-timeline.js';
import { sampledView, tickTime } from '../shared/snapshot-view.js';

function sameVisibleLife(player, pose) {
  return pose?.alive && pose.visible !== false && player.lifeId === pose.lifeId &&
    player.team === pose.team && player.role === pose.role;
}

export class RemotePlayers {
  constructor({ tickRate, snapshotTicks } = {}) {
    if (
      (tickRate != null || snapshotTicks != null) &&
      !(Number.isFinite(tickRate) && tickRate > 0 && Number.isSafeInteger(snapshotTicks) && snapshotTicks > 0)
    )
      throw new RangeError('Expected a positive tick rate and snapshot stride');
    this.timeline = new PlayerTimeline(8);
    this.tickRate = tickRate;
    this.stride = snapshotTicks;
    this.clear();
  }
  clear() {
    this.timeline.clear();
    this.time = this.receivedAt = this.viewTime = 0;
    this.tick = this.reference = this.latest = null;
  }
  push(snapshot, now) {
    const { tick, players } = snapshot;
    if (this.tickRate) {
      if (!Number.isSafeInteger(tick) || tick < 0 || this.tick === tick) return;
      // Do not invent a path through a lost baseline or an unsent pose.
      if (this.tick !== null && tick !== this.tick + this.stride) this.clear();
      this.tick = tick;
    } else if (!Number.isFinite(snapshot.time) || (this.latest && snapshot.time < this.time)) {
      return;
    }
    this.latest = players;
    this.time = this.tickRate ? tickTime(tick, this.tickRate) : snapshot.time;
    this.timeline.push(this.time, players);
    this.receivedAt = now;
  }
  sample(now) {
    return this.samplePoses(now, this.latest);
  }
  // Only interpolate geometry. Visibility, health and equipment always come
  // from the latest snapshot, including for aim assist and actor shadows.
  samplePoses(now, current) {
    const frames = this.timeline.frames;
    if (!frames.length) return current ?? [];
    const target = Math.min(
      this.time,
      this.time + Math.max(0, now - this.receivedAt) - INTERPOLATION_DELAY_MS
    );
    // Never play the same motion backwards after a gap in arrival times.
    const time = Math.max(frames[0].time, this.viewTime, target);
    if (this.tick === null) {
      this.viewTime = time;
    } else {
      const view = sampledView(this.tick, this.tickRate, this.stride, time);
      this.viewTime = view.time;
      this.reference = view.reference;
    }
    const samples = this.timeline.sample(this.viewTime);
    // The common timeline already retains the later frame's non-pose fields
    // between two frames. Only need a merge when rendering an older pair.
    const previous = frames.at(-2);
    if (current === this.latest && (!previous || this.viewTime > previous.time)) return samples;
    const poses = new Map(samples.map((p) => [p.id, p]));
    const checkGap = frames.length >= 3 && this.viewTime <= frames.at(-3).time;
    return current.map((p) => {
      if (!p.alive || p.visible === false) return p;
      let pose = poses.get(p.id);
      // Bursts can contain an entire hide/reveal between two rendered frames.
      // Hold the first visible pose after that gap until the timeline catches up.
      if (checkGap) {
        let anchor = p;
        for (let i = frames.length - 2; i >= 0 && frames[i].time >= this.viewTime; i--) {
          const prior = frames[i].players.find((q) => q.id === p.id);
          if (!sameVisibleLife(p, prior)) {
            pose = anchor;
            break;
          }
          anchor = prior;
        }
      }
      if (pose === p || !sameVisibleLife(p, pose)) return p;
      const { x, y, z, yaw, pitch, crouch, height } = pose;
      return { ...p, x, y, z, yaw, pitch, crouch, height };
    });
  }
}
