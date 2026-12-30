// Server-owned rules. Resolve membership from the current life on every
// query, including the pure round simulator where there is no actor or bot.
const validId = id => typeof id === 'string' && id.trim().length > 0;

export function createFactions({
  factionOf = (_state, spec) => spec.team,
  fallback = 'hostile',
  relations = [],
} = {}) {
  if (typeof factionOf !== 'function' || !['hostile', 'neutral'].includes(fallback) || !Array.isArray(relations))
    throw new TypeError('Invalid faction rules');

  // Copy symmetric pairs once. No mutable registry is shared between rooms.
  const pairs = new Map();
  function put(a, b, kind) {
    if (!pairs.has(a)) pairs.set(a, new Map());
    pairs.get(a).set(b, kind);
  }
  for (const pair of relations) {
    if (!Array.isArray(pair) || pair.length !== 3) throw new TypeError('Invalid faction pair');
    const [a, b, kind] = pair;
    if (!validId(a) || !validId(b) || a === b || pairs.get(a)?.has(b) ||
        !['ally', 'neutral', 'hostile'].includes(kind)) throw new RangeError('Invalid faction relation');
    put(a, b, kind);
    put(b, a, kind);
  }

  function relation(a, b) {
    if (!validId(a) || !validId(b)) return 'neutral';
    if (a === b) return 'ally';
    return pairs.get(a)?.get(b) ?? fallback;
  }
  const ofActor = a => factionOf(a.state, a.spec);
  const between = (a, b) => relation(ofActor(a), ofActor(b));
  return Object.freeze({ factionOf, ofActor, relation, between });
}

export const defaultFactions = createFactions();
