// World metres, centred on the bottom face. Size, HP and geometry share one key.
function disguise(id, name, width, height, depth, hp) {
  return Object.freeze({ id, name, width, height, depth, hp });
}

export const huntForms = Object.freeze([
  disguise('streetJar', '街巷陶罐', 0.62, 0.86, 0.62, 25),
  disguise('oilDrum', '旧铁油桶', 0.76, 1.04, 0.76, 100),
  disguise('acUnit', '空调外机', 0.94, 0.64, 0.68, 50),
  disguise('basket', '芦苇编筐', 0.66, 0.56, 0.66, 25),
  disguise('clayPot', '双耳陶壶', 0.54, 0.71, 0.54, 25),
  disguise('supplyCrate', '绳捆木箱', 0.82, 0.76, 0.72, 50),
  disguise('gasCylinder', '煤气罐', 0.74, 0.78, 0.74, 50),
  disguise('tireStack', '轮胎堆', 0.82, 0.96, 0.82, 100),
  disguise('timberCrate', '板条货箱', 0.80, 1.12, 0.68, 100),
]);

const forms = new Map([
  ['crate', Object.freeze({ id: 'crate', width: 0.64, height: 0.8, depth: 0.64 })],
  ...huntForms.map(form => [form.id, form]),
]);

export function entityForm(id) {
  return forms.get(id) ?? null;
}
