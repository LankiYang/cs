export const arenaRules = Object.freeze({ grace: 12, startingMoney: 8000, throwRecovery: 0.7 });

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

// Keep the deployed wire identifier independent of the selected arena mode.
export const arenaProtocol = 'infection-v1';
export const arenaRadio = Object.freeze([
  '集合守高点', '一起突破', '附近有敌人', '需要队友支援', '撤退换点', '注意补给',
]);
