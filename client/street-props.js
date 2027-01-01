import {
  BoxGeometry, CircleGeometry, CylinderGeometry, LatheGeometry, PlaneGeometry, SphereGeometry, TorusGeometry,
} from 'three';

const ochre = 0xb38a54, brass = 0x9c7449, rust = 0x794533, patina = 0x435856;
const steel = 0x555b59, iron = 0x303538, seam = 0x50392a, shade = 0x755337;
const halfTurn = Math.PI, quarter = Math.PI / 2;

// Unit-space courses are joined edge to edge. Only the top and bottom need
// caps. The completed mesh is scaled by the same dimensions as its hit box.
export function buildStreetProp(id, { part, box }) {
  function cap(radius, y, color, sides, bottom = false) {
    part(new CircleGeometry(radius, sides).rotateX(bottom ? quarter : -quarter), color, 0, y, 0);
  }
  function hollow(rim, base, depth, color, sides = 12) {
    // Face the wall into the vessel so the shared material stays single-sided.
    const g = new CylinderGeometry(rim, base, depth, sides, 1, true);
    const indices = g.index.array;
    for (let i = 0; i < indices.length; i += 3)
      [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
    const normals = g.attributes.normal.array;
    for (let i = 0; i < normals.length; i++) normals[i] *= -1;
    part(g, color, 0, 1 - depth / 2, 0);
  }
  // Share normals over soft curves, keeping hard folds and lips separate.
  function turned(sides, profile, color, surface) {
    const g = new LatheGeometry(profile.map(([y, x]) => ({ x, y })), sides);
    g.normalizeNormals();
    part(g, color, 0, 0, 0, surface);
  }
  function courses(sides, rings, top, bottom = shade) {
    if (bottom) cap(rings[0][1], rings[0][0], bottom, sides, true);
    for (let i = 1; i < rings.length; i++) {
      const [low, base] = rings[i - 1], [high, rim, color, surface] = rings[i];
      const g = new CylinderGeometry(rim, base, high - low, sides, 1, true);
      part(g, color, 0, (low + high) / 2, 0, surface);
    }
    if (top) cap(rings.at(-1)[1], rings.at(-1)[0], top, sides);
  }

  if (id === 'basket') {
    // A plump grass basket with two stitched cane bands and a bound lid.
    const straw = 0xd9cfb5, cane = 0xbfb298, dyed = 0x948368;
    courses(16, [[0, .307], [.045, .351, dyed], [.074, .346, cane]], null);
    turned(16, [
      [.074, .346], [.136, .362], [.246, .422], [.385, .481], [.493, .5], [.583, .49], [.666, .458],
    ], straw, 'reed');
    courses(16, [
      [.666, .458], [.703, .444, dyed], [.72, .437, straw], [.746, .423, 0x807765],
      [.795, .387, straw], [.81, .379, shade], [.827, .412, cane],
      [.868, .412, straw], [.893, .386, cane], [.914, .31, straw], [.917, .25, cane], [.922, .094, straw],
    ], dyed, null);
    part(new TorusGeometry(.099, .023, 5, 8, halfTurn).scale(1, .8, 1), dyed, 0, .9024, 0);
  } else if (id === 'clayPot') {
    // A hand-thrown water jug with a narrow foot, a slip line and pulled ears.
    const clay = 0xb77d63, slip = 0x995f4b;
    courses(16, [[0, .226], [.028, .25, slip], [.052, .231, clay]], null);
    turned(16, [
      [.052, .231], [.131, .327], [.262, .431], [.456, .5], [.565, .489],
    ], clay);
    courses(16, [[.565, .489], [.59, .481, slip], [.605, .475, 0xd6aa83], [.625, .466, slip]], null, null);
    turned(16, [[.625, .466], [.682, .428], [.743, .335], [.798, .208], [.931, .193]], clay);
    courses(16, [[.931, .193], [.951, .231, slip], [.985, .235, clay], [1, .202, 0xce916d]], null, null);
    hollow(.202, .176, .138, 0x724639, 16);
    cap(.176, .862, 0x392520, 16);
    for (const s of [-1, 1]) {
      const ear = new TorusGeometry(.109, .031, 4, 9).scale(1.05, 1.23, 1.2).rotateZ(s * .60);
      part(ear, 0xa96a50, .301 * s, .799, 0);
    }
  } else if (id === 'planter') {
    // Unglazed terracotta, a narrow foot and two raised rings below the lip.
    const clay = 0xb57859, rim = 0xd39a78, groove = 0x91523b;
    cap(.262, 0, shade, 20, true);
    courses(20, [[0, .262], [.03125, .288, groove], [.061, .285, clay]], null, null);
    turned(20, [[.061, .285], [.195, .354], [.478, .431], [.763, .466]], clay);
    courses(20, [
      [.763, .466], [.781, .485, groove], [.806, .487, rim], [.825, .473, clay],
      [.894, .479, clay], [.912, .5, groove], [.967, .5, clay], [1, .449, rim],
    ], null, null);
    hollow(.449, .245, .86, 0x86503f, 20);
    cap(.245, .14, 0x54352b, 20);
  } else if (id === 'trashBag') {
    // Pinched plastic folds converge into a knot with two loose ends.
    const plastic = 0x292d33;
    const bag = new LatheGeometry([
      [0, .319], [.071, .448], [.233, .5], [.428, .484],
      [.573, .424], [.739, .255], [.819, .083],
    ].map(([y, x]) => ({ x, y })), 24);
    const p = bag.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i), y = p.getY(i);
      if (y < .3) continue;
      const angle = Math.atan2(x, z);
      const fold = 1 - (.05 + .13 * y) * Math.sin(5 * angle + y) ** 2;
      const lean = (y - .3) * .15;
      p.setXYZ(i, x * fold + lean, y + .019 * Math.sin(3 * angle + y), z * fold);
    }
    bag.computeVertexNormals();
    part(bag, plastic, 0, 0, 0);
    cap(.319, 0, 0x17191e, 24, true);
    part(new SphereGeometry(.108, 10, 5).scale(1.23, .75, 1), 0x383c41, .078, .824, 0);
    for (const s of [-1, 1]) {
      const tie = new CylinderGeometry(.108, .038, .14, 7).scale(1, 1, .56).rotateZ(s * .69);
      tie.computeBoundingBox();
      part(tie, s > 0 ? plastic : 0x353a41, .078 - s * .081, 1 - tie.boundingBox.max.y, 0);
    }
  } else if (id === 'grainSack') {
    // Chalky canvas with a turned-back cuff and a low mound of grain.
    const canvas = 0xb7bfc5, cuff = 0xd4d6d4, wheat = 0xbca67a;
    cap(.407, 0, 0x747981, 16, true);
    turned(16, [
      [0, .407], [.052, .476], [.173, .5], [.355, .472],
      [.574, .487], [.788, .475], [.881, .493],
    ], canvas);
    courses(16, [
      [.881, .493], [.902, .493, 0x959ca1], [.928, .478, cuff], [.952, .421, canvas],
      [.975, .419, cuff], [1, .377, cuff],
    ], null, null);
    hollow(.377, .372, .048, 0x636773, 16);
    courses(16, [[.952, .372], [.973, .254, wheat]], wheat, null);
    for (let i = 0; i < 22; i++) {
      const a = i * 2.4, r = .068 * Math.sqrt(i);
      const seed = new SphereGeometry(.024, 5, 3).scale(1.55, .55, 1).rotateY(a);
      part(seed, i % 2 ? 0xd8c390 : 0x95815f, Math.cos(a) * r, .973 - Math.max(0, r - .254) * .18, Math.sin(a) * r);
    }
  } else if (id === 'supplyCrate') {
    // Recessed cedar boards, worn diagonal braces and two rope slings.
    box(.88, .865, .875, .48, seam);
    for (let i = 0; i < 5; i++) {
      box(.895, .154, .896, .167 + i * .16, [0x91613f, 0x9a6844, 0x8d5e3d, 0xa36d47, 0x996448][i]);
      box(.172, .048, .879, .929, i % 2 ? 0x8e5e39 : 0xa37246, (i - 2) * .178);
    }
    for (const h of [.058, .865]) box(.966, .116, .944, h, 0x65432e);
    for (const s of [-1, 1]) {
      const diagonal = new BoxGeometry(.074, 1.014, .029).rotateZ(s * .779);
      part(diagonal.clone(), 0x956444, 0, .478, s * .449);
      part(diagonal.rotateY(quarter), 0x865638, s * .449, .478, 0);
      for (const z of [-.422, .422]) {
        box(.094, .827, .093, .479, 0x73472e, s * .43, z);
        for (const y of [.065, .888]) box(.135, .082, .141, y, patina, s * .4325, z);
      }
      for (const z of [-.476, .476]) {
        box(.064, .936, .032, .485, 0x674a2d, s * .267, z);
        for (const offset of [-.016, .016])
          box(.029, .951, .048, .492, 0xb89560, s * .267 + offset, z);
      }
      box(.064, .038, 1, .962, 0x795331, s * .267);
      for (const offset of [-.016, .016])
        box(.029, .041, .994, .9795, 0xb19569, s * .267 + offset);
    }
  } else if (id === 'streetJar') {
    // A wide, open storage vessel with faded mineral paint at the shoulder.
    const earth = 0xc08969, lime = 0xd3b497, ash = 0x826652;
    courses(16, [[0, .31], [.036, .333, ash], [.052, .325, earth]], null);
    turned(16, [[.052, .325], [.21, .393], [.437, .476], [.568, .5], [.67, .495]], earth);
    courses(16, [
      [.67, .495], [.7, .488, lime], [.721, .482, 0x6a7d78], [.746, .474, lime],
      [.813, .445, earth], [.868, .399, earth], [.921, .391, ash],
      [.948, .428, earth], [.983, .431, earth], [1, .387, lime],
    ], null, null);
    hollow(.387, .332, .32, 0x80503e, 16);
    cap(.332, .68, 0x372622, 16);
  } else if (id === 'oilDrum') {
    // Rolled sheet steel, a pair of pressed beads and a shallow inset lid.
    const blue = 0x879da9, rubbed = 0x94a7ad, crease = 0x59686e;
    courses(16, [
      [0, .472], [.012, .496, iron], [.033, .496, crease], [.041, .482, steel],
      [.085, .482, crease], [.098, .49, crease], [.111, .482, blue],
      [.318, .482, blue, 'enamel'], [.328, .5, crease], [.338, .5, rubbed], [.349, .482, blue],
      [.642, .482, blue, 'enamel'], [.652, .5, crease], [.662, .5, rubbed], [.673, .482, blue],
      [.9, .482, blue, 'enamel'], [.913, .49, crease], [.923, .482, blue],
      [.974, .482, blue], [.981, .497, crease], [.995, .497, steel], [1, .471, 0x7a8181],
    ], null, iron);
    hollow(.471, .47, .019, crease, 16);
    cap(.47, .981, 0x778991, 16);
    for (const side of [-1, 1]) {
      const r = side > 0 ? .065 : .041;
      part(new CylinderGeometry(r, r * 1.19, .009, 8), crease, .344 * side, .985, 0);
      part(new CylinderGeometry(r * .76, r * .76, .009, 6), steel, .344 * side, .994, 0);
    }
  } else if (id === 'acUnit') {
    // Sun-bleached condenser, stand-off feet, perforated rear grille and fan.
    const panel = 0xb7b1a0, trim = 0xd3cbb6, grille = 0x787a74;
    for (const x of [-.362, .362]) {
      box(.086, .068, .875, .034, steel, x);
      box(.098, .038, .909, .074, grille, x);
    }
    box(.981, .864, .891, .514, panel);
    box(1, .062, .94, .969, trim);
    box(.99, .042, .92, .109, grille);
    box(.889, .703, .033, .529, iron, 0, -.449);
    for (let i = 0; i < 11; i++) box(.904, .03, .046, .208 + i * .064, grille, 0, -.477);
    for (const side of [-1, 1]) {
      box(.03, .62, .696, .533, grille, side * .479);
      for (let i = 0; i < 6; i++)
        box(.028, .06, .723, .285 + .098 * i, panel, side * .486);
    }
    box(.012, .787, .027, .511, steel, .202, .445);
    box(.196, .085, .02, .79, 0x446575, .349, .451);
    box(.112, .016, .021, .715, grille, .312, .451);
    // Counter the asymmetric housing scale so the fan stays circular.
    const fan = (r, z, color) =>
      part(new CircleGeometry(r, 20).scale(1, .94 / .64, 1), color, -.15, .539, z);
    fan(.282, .451, trim);
    fan(.266, .456, iron);
    for (let i = 0; i < 5; i++) {
      const blade = new BoxGeometry(.089, .19, .018).rotateZ(.45).translate(0, .132, 0);
      part(blade.rotateZ(i * 2 * Math.PI / 5).scale(1, .94 / .64, 1), steel, -.15, .539, .457);
    }
    fan(.073, .47, grille);
    for (let i = -6; i <= 6; i++) {
      const dy = i * .039;
      box(2 * Math.sqrt(.267 ** 2 - dy ** 2), .012, .014, .539 + dy * .94 / .64, grille, -.15, .479);
    }
    for (const x of [-.127, .127]) box(.013, .715, .013, .539, grille, x - .15, .4935);
  } else if (id === 'gasCylinder') {
    // Squat refillable bottle with a rolled foot, safety collar and handwheel.
    const red = 0xa95441, rubbed = 0xb7624b;
    courses(16, [[0, .363], [.019, .375, iron], [.095, .375, rust], [.125, .417, 0x833d2c]], null, iron);
    turned(16, [[.125, .417], [.204, .494], [.395, .494]], red);
    courses(16, [[.395, .494], [.405, .5, rust], [.424, .5, rubbed], [.43, .494, rust]], null, null);
    turned(16, [[.43, .494], [.593, .494], [.701, .421], [.79, .219]], red);
    courses(16, [[.79, .219], [.802, .099, iron]], iron, null);
    part(new CylinderGeometry(.064, .073, .114, 8), brass, 0, .853, 0);
    part(new CylinderGeometry(.089, .089, .029, 8), steel, 0, .919, 0);
    box(.06, .057, .183, .861, brass, 0, .063);
    for (const side of [-1, 1])
      box(.054, .219, .152, .864, red, .229 * side);
    part(new TorusGeometry(.231, .028, 5, 12).rotateX(quarter), red, 0, 1 - .028 * Math.sin(.4 * Math.PI), 0);
  } else if (id === 'tireStack') {
    // Compressed shoulders and a dusty scuff along the running surface.
    const rubber = 0x514f4d, edge = 0x434444, sidewall = 0x303132;
    for (let i = 0; i < 4; i++) {
      const h = i * .25;
      turned(16, [[h, .264], [h + .011, .462], [h + .033, .5]], sidewall);
      courses(16, [[h + .033, .5], [h + .217, .5, rubber, 'tread']], null, null);
      turned(16, [[h + .217, .5], [h + .239, .462], [h + .25, .264]],
        i === 3 ? edge : sidewall);
    }
    hollow(.264, .264, 1, 0x1f2021, 16);
  } else if (id === 'timberCrate') {
    // Vertical shipping crate with nailed slats, steel edging and a paper label.
    const pine = 0xb08b5e, tan = 0xa77e51, rail = 0x956b45;
    box(.86, .918, .852, .494, seam);
    for (let i = 0; i < 6; i++) {
      const pos = (i - 2.5) * .148;
      box(.142, .906, .902, .504, i % 2 ? pine : tan, pos);
      box(.901, .9, .142, .497, i % 2 ? tan : pine, 0, pos);
      box(.142, .045, .864, .9775, i % 2 ? tan : pine, pos);
    }
    for (const y of [.049, .946]) {
      box(.972, .098, .97, y, rail);
      box(1, .028, 1, y, steel);
    }
    for (const s of [-1, 1]) {
      for (const z of [-.417, .417])
        box(.117, .833, .12, .496, rail, s * .418, z);
      const brace = new BoxGeometry(.104, 1.073, .035).rotateZ(s * .699);
      part(brace.clone(), pine, 0, .5, s * .451);
      part(brace.rotateY(quarter), tan, s * .451, .5, 0);
      box(.196, .124, .021, .68, 0xd5c3a1, s * .228, s * .447);
      for (const y of [.693, .711])
        box(.142, .009, .016, y, 0x584b39, s * .229, s * .456);
      box(.078, .031, .016, .654, iron, s * .249, s * .456);
    }
  } else if (id === 'paintPail') {
    // Galvanized pail with a folded wire bail and an ochre paint dribble.
    const tin = 0x888b83, paint = 0xc58a35, paper = 0xd5c59f;
    courses(16, [
      [0, .401], [.022, .422, steel], [.053, .422, tin], [.068, .402, steel],
      [.20, .412, paper], [.26, .417, 0x406362], [.67, .442, paint],
      [.698, .444, brass], [.81, .453, paper], [.85, .457, tin],
      [.87, .478, steel], [.899, .478, tin], [.91, .46, iron],
      [.94, .5, tin], [.975, .5, steel], [1, .452, tin],
    ], null, steel);
    hollow(.452, .452, .036, 0x67665a, 16);
    cap(.452, .964, paper, 16);
    for (const s of [-1, 1]) box(.061, .102, .087, .77, steel, .4695 * s);
    const bail = new TorusGeometry(.48, .014, 4, 16, halfTurn).rotateX(1.94);
    part(bail, iron, 0, .77, 0);
    box(.27, .058, .061, .597, seam, 0, .452);
    for (const [x, length] of [[-.068, .16], [-.02, .265], [.049, .092]])
      box(.047, length, .054, .967 - length / 2, paint, x, -.473);
  } else if (id === 'marketFruit') {
    // The fruit sits in a shallow bed, with slats on all four sides.
    box(.91, .738, .91, .372, 0x664529);
    for (const s of [-1, 1]) {
      for (const t of [-1, 1]) box(.089, .795, .089, .3975, ochre, .445 * s, .445 * t);
      for (let i = 0; i < 4; i++) {
        const y = .095 + .186 * i, wood = i % 2 ? 0xad7848 : 0xa06d40;
        box(.967, .145, .048, y, wood, 0, s * .466);
        box(.056, .145, .956, y, wood, s * .472);
      }
      box(.26, .117, .022, .483, 0xdac79f, .15 * s, .484 * s);
      box(.172, .038, .02, .48, patina, .15 * s, .49 * s);
    }
    const rind = [0xc67e37, 0xd8903c, 0xb9b05a, 0xcb8235, 0xc6712f];
    for (let i = 0; i < 16; i++) {
      const x = (i % 4 - 1.5) * .22 + .015 * Math.sin(i * 7);
      const z = (Math.floor(i / 4) - 1.5) * .224 + .012 * Math.cos(i * 3);
      const y = .776 + (i * 3 % 5) * .023;
      const fruit = new SphereGeometry(.11, 6, 4).scale(1, 1.2, 1).rotateY(i);
      part(fruit, rind[(i + Math.floor(i / 3)) % rind.length], x, y, z);
      if (i % 3 === 0) box(.113, .029, .055, y + .102, 0x646f37, x + .025, z, i % 2 ? -.25 : .25);
    }
  } else if (id === 'campCooler') {
    const enamel = 0x497b83, rim = 0x365860, ivory = 0xd9ceaf;
    box(.872, .069, .87, .0345, rim);
    box(.897, .657, .924, .373, enamel);
    box(.93, .065, .952, .689, rim);
    box(.939, .032, .958, .733, iron);
    box(.955, .189, .981, .843, ivory);
    box(.934, .04, .945, .952, 0xcbbf9f);
    for (let i = -2; i <= 2; i++) box(.807, .035, .06, .9825, ivory, 0, i * .171);
    for (const s of [-1, 1]) {
      for (const z of [-.25, .25]) {
        box(.07, .116, .108, .583, patina, .464 * s, z);
        box(.041, .212, .037, .479, steel, .4795 * s, z);
      }
      box(.052, .065, .547, .369, ivory, .474 * s);
      box(.099, .19, .062, .719, steel, .269 * s, .469);
      box(.074, .077, .061, .671, iron, .269 * s, .461);
      box(.147, .092, .048, .737, steel, .276 * s, -.476);
    }
    box(.26, .139, .021, .389, ivory, 0, .461);
    box(.194, .048, .018, .391, 0x975037, 0, .469);
  } else if (id === 'cableReel') {
    // Twin timber flanges and insulated turns around the drum.
    const cable = 0x373c3e, pin = 0x67503a;
    courses(16, [[0, .5], [.055, .5, shade], [.087, .468, ochre]], ochre);
    const turns = [[.087, .351]];
    for (let i = 1; i <= 7; i++) {
      const h = .087 + .826 * i / 7;
      turns.push([h - .052, .399, i === 6 ? rust : cable], [h, .351, iron]);
    }
    courses(16, turns, null, null);
    courses(16, [[.913, .468], [.949, .5, shade], [.994, .5, brass]], null);
    // Annular top face, countersunk axle socket and six fastening bolts.
    part(new CylinderGeometry(.079, .5, .006, 16, 1, true), 0xad8253, 0, .997, 0);
    hollow(.079, .079, .08, seam, 16);
    cap(.079, .92, iron, 16);
    for (let i = 0; i < 6; i++) {
      const angle = i * Math.PI / 3;
      part(new CircleGeometry(.023, 6).rotateX(-quarter), pin,
        Math.cos(angle) * .25, 1, Math.sin(angle) * .25);
    }
  } else if (id === 'parcelStack') {
    // Mismatched cartons, brown tape, address slips and handholds.
    const cartons = [[0, .41, .994, .97, 0, 0x9e7042], [.41, .32, .88, .84, -.046, 0xc3996a],
      [.73, .27, .73, .72, .088, 0xb9844f]];
    for (const [base, h, w, d, x, paper] of cartons) {
      const center = base + h / 2;
      box(w, h - .009, d, center - .0045, paper, x);
      box(w * .135, h, d + .017, center, 0xd4ae72, x);
      for (const s of [-1, 1]) {
        box(.162, .111, .016, center, 0xd5c6a2, x + s * .208, s * (d / 2 + .005));
        for (const dy of [-.02, .01]) box(.122, .014, .014, center + dy, shade, x + s * .208, s * (d / 2 + .008));
        box(.014, .026, .166, center + .031, seam, x + s * (w / 2 - .004), 0);
      }
    }
  } else if (id === 'streetHydrant') {
    // Cast flanges and matching capped hose outlets.
    const red = 0xa84a31, edge = 0xbd5b3e;
    courses(12, [
      [0, .386], [.04, .397, iron], [.076, .397, rust], [.106, .31, red],
      [.229, .301, red], [.268, .33, edge], [.296, .33, rust], [.313, .297, red],
      [.725, .297, red], [.752, .352, rust], [.79, .352, edge], [.803, .321, iron],
      [.842, .32, red], [.908, .224, edge], [.941, .107, red],
    ], rust, iron);
    part(new CylinderGeometry(.086, .086, .067, 6), brass, 0, .9665, 0);
    for (const s of [-1, 1]) {
      for (const [r, length, pos, color] of [[.164, .16, .323, rust], [.198, .06, .414, brass], [.103, .069, .4655, steel]]) {
        part(new CylinderGeometry(r, r, length, 8).rotateZ(quarter).scale(1, .75, 1), color, s * pos, .565, 0);
      }
      part(new CylinderGeometry(.156, .156, .195, 12).rotateX(quarter).scale(1, .79, 1), red, 0, .491, s * .348);
      part(new CylinderGeometry(.14, .14, .066, 8).rotateX(quarter).scale(1, .79, 1), steel, 0, .491, s * .467);
    }
  } else if (id === 'wasteBin') {
    // Tapered bin, separate axle, moulded lid, hinges and tubular pull grip.
    const green = 0x596e57, lid = 0x6b8068;
    const bin = new BoxGeometry(.913, .82, .898);
    const p = bin.attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) < 0)
      p.setXYZ(i, p.getX(i) * .76, p.getY(i), .035 + p.getZ(i) * .79);
    bin.computeVertexNormals();
    part(bin, green, 0, .436, 0);
    box(.67, .05, .11, .025, patina, 0, .323);
    box(.81, .065, .103, .093, steel, 0, -.369);
    box(.967, .045, .931, .84, patina);
    box(1, .068, .958, .893, lid, 0, .021);
    box(.89, .031, .779, .942, green);
    for (const s of [-1, 1]) {
      box(.083, .048, .842, .957, lid, .306 * s);
      box(.078, .14, .075, .927, patina, .369 * s, -.413);
      part(new CylinderGeometry(.131, .131, .123, 12).rotateZ(quarter).scale(1, .71, 1),
        iron, s * .4, .131 * .71, -.369);
      part(new CylinderGeometry(.059, .059, .024, 8).rotateZ(quarter).scale(1, .71, 1),
        steel, s * .466, .131 * .71, -.369);
    }
    box(.906, .042, .061, .979, iron, 0, -.466);
    box(.361, .061, .066, .878, patina, 0, .457);
  } else if (id === 'cementBags') {
    // Compressed sacks with tucked corners and offset factory seals.
    const kraft = [
      [0xc8bba6, -.022, .018, .021], [0xb5aa94, .011, -.018, -.014],
      [0xcebea6, .022, .004, .012], [0xbeb6a5, -.013, .015, -.024], [0xcac3b0, .003, -.008, .018],
    ];
    for (let i = 0; i < kraft.length; i++) {
      const [paper, x, z, skew] = kraft[i];
      const height = i * .2 + .1;
      const bag = new CylinderGeometry(1, 1, .2, 12, 3);
      const p = bag.attributes.position;
      for (let j = 0; j < p.count; j++) {
        const u = p.getX(j), v = p.getZ(j), y = p.getY(j);
        const fold = Math.abs(y) > .08;
        // Flatten the seam and print panels. Leave a small clearance for
        // their ink, including on the exposed top of the last sack.
        const end = Math.abs(u) > .8 ? Math.sign(u) : u * 1.49;
        const side = Math.abs(v) > .8 ? Math.sign(v) : v * 1.52;
        const exposed = i === kraft.length - 1 && y > .08;
        p.setXYZ(j,
          end * (fold ? .428 : .475) - (Math.abs(u) > .8 ? 0 : v * skew),
          exposed ? .097 : fold ? y : y + .01 * Math.sin(u * 6 + i),
          side * (fold ? .425 : .479) + (Math.abs(v) > .8 ? 0 : u * skew));
      }
      bag.computeVertexNormals();
      part(bag, paper, x, height, z);
      for (const s of [-1, 1]) {
        const seal = new PlaneGeometry(.56, .032).rotateY(s * quarter);
        part(seal, 0x948875, x + s * .478, height, z + s * skew);
        const stamp = new PlaneGeometry(.183, .046).rotateY(s > 0 ? 0 : halfTurn);
        part(stamp, 0x8f5d4b, x - s * .07, height, z + s * .482);
      }
    }
    // Two faded ink bars on the flat top of the last sack.
    for (const x of [-.216, .216])
      part(new PlaneGeometry(.043, .55).rotateX(-quarter).rotateY(-.035), 0x986851, x, 1, 0);
  } else if (id === 'waterTank') {
    // Ribbed blue polyethylene cistern with a charcoal screw lid.
    const blue = 0x3d636f, lip = 0x537b83;
    const ribs = [[0, .401], [.033, .464, patina]];
    for (let i = 0; i < 4; i++) {
      const start = .033 + i * .184;
      ribs.push([start + .022, .5, blue], [start + .145, .5, blue],
        [start + .16, .491, lip], [start + .184, .464, patina]);
    }
    courses(16, [...ribs, [.825, .431, blue], [.881, .356, lip], [.902, .239, blue],
      [.929, .239, patina], [.946, .269, iron], [.988, .269, 0x434744], [1, .245, iron]], steel, patina);
    for (let i = 0; i < 10; i++) {
      const angle = i * Math.PI / 5;
      part(new BoxGeometry(.033, .04, .025).translate(0, 0, .27).rotateY(angle), iron, 0, .967, 0);
    }
  } else throw Error('Unknown street prop');
}
