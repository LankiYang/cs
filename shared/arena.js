export const arenaRules = Object.freeze({ startingMoney: 8000, throwRecovery: 0.7 });

export const meleeProfiles = {
  claw: [
    { reach: 1.75, delay: 0.16, period: 0.55, arc: 0.69, targets: 1 },
    { reach: 2.1, delay: 0.37, period: 1.15, arc: 0.61, targets: 1 },
  ],
  blade: [
    { reach: 1.9, delay: 0.13, period: 0.55, arc: 0.72, targets: 1 },
    { reach: 2.4, delay: 0.35, period: 1.15, arc: 0.53, targets: 3 },
  ],
};

export const tickRate = 30, snapshotTicks = 2;
export const supplies = {
  first: 30,
  interval: 30,
  ttl: 25,
  range: 1.8,
  hold: 0.5,
  types: ['ammo', 'power', 'm249', 'grenade', 'bizon', 'negev'],
};
