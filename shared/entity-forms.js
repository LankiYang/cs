// Scenery and temporary decoys share this pool. Player forms are additional.
export const maxSceneProps = 96;

// World metres, centred on the bottom face. Size, HP and geometry share one key.
function disguise(id, name, width, height, depth, hp) {
  return Object.freeze({ id, name, width, height, depth, hp });
}

export const huntForms = Object.freeze([
  disguise('streetJar', '街巷陶罐', 0.62, 0.86, 0.62, 25),
  disguise('oilDrum', '旧铁油桶', 0.76, 1.04, 0.76, 100),
  disguise('acUnit', '空调外机', 0.94, 0.64, 0.68, 50),
  disguise('basket', '芦苇编筐', 0.66, 0.56, 0.66, 25),
  disguise('clayPot', '细口陶壶', 0.54, 0.71, 0.54, 25),
  disguise('supplyCrate', '补给木箱', 0.82, 0.76, 0.72, 50),
  disguise('gasCylinder', '煤气罐', 0.74, 0.78, 0.74, 50),
  disguise('tireStack', '轮胎堆', 0.82, 0.96, 0.82, 100),
  disguise('timberCrate', '板条货箱', 0.80, 1.12, 0.68, 100),
  disguise('paintPail', '油漆桶', 0.54, 0.58, 0.54, 25),
  disguise('marketFruit', '柑橘筐', 0.68, 0.56, 0.64, 25),
  disguise('campCooler', '保温箱', 0.72, 0.57, 0.56, 25),
  disguise('cableReel', '电缆盘', 0.76, 0.68, 0.76, 50),
  disguise('parcelStack', '包裹堆', 0.68, 0.83, 0.60, 50),
  disguise('streetHydrant', '消防栓', 0.68, 0.86, 0.54, 50),
  disguise('wasteBin', '带轮垃圾桶', 0.66, 1.10, 0.78, 100),
  disguise('cementBags', '水泥袋堆', 0.90, 0.80, 0.68, 100),
  disguise('waterTank', '储水罐', 0.80, 1.09, 0.80, 100),
  disguise('planter', '赤陶花盆', 0.58, 0.55, 0.58, 25),
  disguise('trashBag', '打结垃圾袋', 0.80, 0.77, 0.62, 50),
  disguise('grainSack', '敞口粮袋', 0.81, 1.12, 0.78, 100),
]);

const forms = new Map([
  ['crate', Object.freeze({ id: 'crate', width: 0.64, height: 0.8, depth: 0.64 })],
  ...huntForms.map(form => [form.id, form]),
]);

export function entityForm(id) {
  return forms.get(id) ?? null;
}
