// Metres in Pyramid's collision world. Defenders face north across the courtyard.
export const pyramid = {
  objective: { x: -3, y: 0, z: -6, maxHp: 100 },
  defenderLine: { x: -3, y: 0.02, z: -4, yaw: 0, spacing: 1.1 },
  lanes: [
    { x: -2, y: 0.02, z: -25 },
    { x: -14, y: 0.02, z: -10 },
    { x: 12, y: 0.02, z: -10 },
  ],
  warmupSeconds: 12,
  supplyStart: 15,
  intermissionSeconds: 7,
  waveSeconds: 75,
  // Server-only tuning. Distances in metres, durations in simulation seconds.
  behavior: {
    meleeRange: 2, pursuitRange: 4.25, commitRange: 5,
    pursuitSeconds: 1.25, recoverySeconds: 2.5, switchMargin: 0.25,
    coordinate: true, breach: true,
  },
  objectiveAttack: { range: 2, height: 0.4, damage: 4, intervalSeconds: 1 },
  waves: [
    { count: 3, hp: 75, speed: 0.60, spawnSeconds: 2.5 },
    { count: 5, hp: 90, speed: 0.65, spawnSeconds: 2 },
    { count: 7, hp: 105, speed: 0.70, spawnSeconds: 1.5 },
  ],
};
