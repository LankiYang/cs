import { BoxGeometry, CircleGeometry, CylinderGeometry, SphereGeometry, TorusGeometry } from 'three';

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
  function courses(sides, rings, top, bottom = shade) {
    if (bottom) cap(rings[0][1], rings[0][0], bottom, sides, true);
    for (let i = 1; i < rings.length; i++) {
      const [low, base] = rings[i - 1], [high, rim, color] = rings[i];
      const g = new CylinderGeometry(rim, base, high - low, sides, 1, true);
      part(g, color, 0, (low + high) / 2, 0);
    }
    if (top) cap(rings.at(-1)[1], rings.at(-1)[0], top, sides);
  }

  if (id === 'basket') {
    // Stagger each row by half a reed. The top and bottom rings stay flush
    // against the stout binding hoops and the lid lifts by a braided loop.
    const reeds = new CylinderGeometry(.477, .373, .65, 16, 7, true);
    const p = reeds.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const row = Math.floor(i / 17), strand = i % 17;
      if (row === 0 || row === 7) continue;
      const factor = (row + strand) % 2 ? .968 : 1.028;
      p.setXYZ(i, p.getX(i) * factor, p.getY(i), p.getZ(i) * factor);
    }
    reeds.computeVertexNormals();
    part(reeds, 0x9c794c, 0, .398, 0);
    courses(16, [[0, .352], [.046, .39, shade], [.073, .373, 0x82623f]], null);
    courses(16, [
      [.723, .477], [.75, .5, shade], [.80, .5, ochre], [.814, .468, seam],
      [.848, .482, 0x88643f], [.914, .25, 0xa3875a], [.923, .14, shade],
    ], ochre, null);
    part(new TorusGeometry(.099, .023, 5, 8, halfTurn).scale(1, .8, 1), 0x775332, 0, .9024, 0);
  } else if (id === 'clayPot') {
    // Tall, narrow-necked amphora with a recessed mouth and pulled handles.
    const clay = 0x945336, slip = 0x723e2a;
    courses(12, [
      [0, .26], [.045, .30, slip], [.08, .284, clay], [.247, .405, 0x87462f],
      [.454, .5, clay], [.527, .494, 0xa06242], [.552, .485, 0x62382a],
      [.574, .477, 0xb08257], [.62, .455, slip], [.724, .32, clay],
      [.769, .202, 0xa4613b], [.922, .191, clay], [.942, .239, slip],
      [.988, .239, 0x885038], [1, .203, 0xaf714c],
    ], null);
    hollow(.203, .185, .089, slip);
    cap(.185, .911, 0x281915, 12);
    for (const s of [-1, 1]) {
      const ear = new TorusGeometry(.109, .033, 5, 10).scale(1.05, 1.23, 1.2).rotateZ(s * .60);
      part(ear, 0x87452d, .313 * s, .792, 0);
    }
  } else if (id === 'supplyCrate') {
    // Recessed cedar boards, worn diagonal braces and two rope slings.
    box(.88, .865, .875, .48, seam);
    for (let i = 0; i < 5; i++) {
      box(.895, .154, .896, .167 + i * .16, [0x865132, 0x925d39, 0x804e31, 0x9b623c, 0x895435][i]);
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
    // Broad earthenware storage jar with whitewash and blue slip bands.
    const earth = 0xc4885c, lime = 0xcfaf84, blue = 0x456b71;
    courses(16, [
      [0, .31], [.052, .338, 0x805033], [.074, .315, earth],
      [.322, .463, 0xb0784e], [.527, .5, earth], [.615, .496, lime],
      [.65, .481, blue], [.678, .47, lime], [.754, .431, blue],
      [.794, .407, lime], [.864, .309, earth], [.915, .31, 0x956342],
      [.939, .35, 0xb2754b], [.978, .35, earth], [1, .303, lime],
    ], null);
    hollow(.303, .286, .215, 0x6a4230, 16);
    cap(.286, .785, 0x2b1f1a, 16);
  } else if (id === 'oilDrum') {
    // Rolled rims, weathered blue enamel, twin reinforcing ribs and bung plugs.
    const blue = 0x476875, worn = 0x64818a, pale = 0xb8ab8f;
    courses(16, [
      [0, .48], [.012, .5, iron], [.035, .5, rust], [.044, .476, steel],
      [.29, .476, blue], [.302, .499, iron], [.324, .499, worn], [.337, .476, steel],
      [.43, .476, blue], [.565, .476, pale], [.662, .476, blue],
      [.674, .499, iron], [.695, .499, worn], [.707, .476, steel],
      [.955, .476, blue], [.972, .5, rust], [.993, .5, steel], [1, .456, 0x86786a],
    ], null, iron);
    hollow(.456, .456, .036, iron, 16);
    cap(.456, .964, blue, 16);
    for (const side of [-1, 1]) {
      const r = side > 0 ? .071 : .05;
      part(new CylinderGeometry(r, r * 1.23, .018, 8), rust, .331 * side, .972, 0);
      part(new CylinderGeometry(r * .73, r * .73, .009, 6), steel, .331 * side, .985, 0);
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
    const red = 0xa84f39, rubbed = 0xbd6448;
    courses(16, [
      [0, .363], [.019, .375, iron], [.095, .375, rust], [.125, .417, 0x833d2c],
      [.183, .475, red], [.265, .494, red], [.395, .494, red],
      [.405, .5, rust], [.424, .5, rubbed], [.43, .494, rust], [.593, .494, red],
      [.676, .451, rubbed], [.735, .375, red], [.79, .219, red], [.802, .099, iron],
    ], iron, iron);
    part(new CylinderGeometry(.064, .073, .114, 8), brass, 0, .853, 0);
    part(new CylinderGeometry(.089, .089, .029, 8), steel, 0, .919, 0);
    box(.06, .057, .183, .861, brass, 0, .063);
    for (const side of [-1, 1])
      box(.054, .219, .152, .864, red, .229 * side);
    part(new TorusGeometry(.231, .028, 5, 12).rotateX(quarter), red, 0, 1 - .028 * Math.sin(.4 * Math.PI), 0);
  } else if (id === 'tireStack') {
    // Four sidewalls and rounded treads, sharing a single dark inner casing.
    const rubber = 0x393a39, edge = 0x494945, groove = 0x222423;
    for (let i = 0; i < 4; i++) {
      const h = i * .25;
      courses(12, [
        [h, .278], [h + .012, .428, groove], [h + .046, .5, edge],
        [h + .11, .5, rubber], [h + .126, .493, groove], [h + .194, .5, rubber],
        [h + .236, .439, edge], [h + .25, .278, rubber],
      ], null, null);
    }
    hollow(.278, .278, 1, 0x171919);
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
    const rind = [0xc97525, 0xd78a2d, 0xbec05a, 0xd28027];
    for (let i = 0; i < 16; i++) {
      const x = (i % 4 - 1.5) * .22, z = (Math.floor(i / 4) - 1.5) * .225;
      const y = .776 + (i * 3 % 5) * .023;
      part(new SphereGeometry(.11, 6, 4).scale(1, 1.2, 1), rind[(i + Math.floor(i / 4)) % 4], x, y, z);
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
    for (let i = 1; i <= 8; i++) {
      const h = .087 + .826 * i / 8;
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
    const green = 0x396557, lid = 0x4b7b65;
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
    // Bulging paper sacks with pinched ends, skewed on alternate courses.
    const stripe = 0x915441;
    for (let i = 0; i < 5; i++) {
      const paper = i % 2 ? 0xbda784 : 0xc7b696;
      const height = i * .2, x = (i % 2 ? 1 : -1) * .022;
      const bag = new CylinderGeometry(1, 1, .2, 12, 4);
      const p = bag.attributes.position;
      for (let j = 0; j < p.count; j++) {
        const u = p.getX(j), v = p.getZ(j), y = p.getY(j);
        const swell = 1 - (y / .1) ** 4 * .202;
        const end = .478 * Math.sign(u) * Math.sqrt(Math.abs(u));
        const side = .5 * Math.sign(v) * Math.sqrt(Math.abs(v));
        p.setXYZ(j, end * swell, y, side * swell);
      }
      bag.computeVertexNormals();
      part(bag, paper, x, height + .1, 0);
      for (const s of [-1, 1]) {
        box(.195, .065, .032, height + .095, stripe, x + s * .026, s * .484);
        box(.041, .068, .032, height + .095, patina, x - s * .114, s * .484);
      }
    }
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
