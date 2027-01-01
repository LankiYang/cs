import { randomUUID } from 'node:crypto';
import { changeBodyForm } from './actor-physics.js';
import { entityForm } from '../../shared/entity-forms.js';
import { propOrder, propView } from './scene-props.js';

// One registry per simulation. Only the authoritative mode can change an
// entity's representation. A session, an actor and a projected object have
// separate identities, including when an observer holds a future seat.
export class EntityViews {
  #entries = new Map();
  #revision = 0;
  #atEmission = new WeakMap();
  get hasMasks() { return this.#entries.size > 0; }

  set(actor, { form = null, visibleTo = null } = {}, retiring = false) {
    if (form !== null && !entityForm(form)) throw Error('Unknown entity form');
    if (visibleTo !== null && typeof visibleTo !== 'function') throw TypeError('Invalid audience');
    const previous = this.#entries.get(actor.id);
    if (previous && previous.actor !== actor) throw Error('Entity id still in use');
    if ((previous?.form ?? null) === form && (previous?.visibleTo ?? null) === visibleTo) return true;
    if ((previous?.form ?? null) !== form && !changeBodyForm(actor, form, retiring)) return false;
    if (form || visibleTo) {
      this.#entries.set(actor.id, { actor, form, visibleTo, alias: form ? randomUUID() : null });
    } else this.#entries.delete(actor.id);
    // A different shape with the same unconditional object-only audience changes
    // the alias and hit history, not who can hear a shot. All access changes,
    // even a reversal between publishes, must still invalidate the old scope.
    if (!(previous?.form && form && !previous.visibleTo && !visibleTo)) this.#revision++;
    return true;
  }

  clear(actor) {
    if (this.#entries.has(actor.id)) this.set(actor, {}, true);
  }

  #representation(viewer, entry) {
    if (entry.actor === viewer) return 'player';
    if (viewer?.spec?.watchTeam && viewer.spec === entry.actor.spec) {
      if (viewer.state.status === 'out') return 'player';
      // A living spectator can follow allies only while the server holds its
      // disguise still. Unlocking changes the scope, retiring the old base.
      if (viewer.state.status === 'alive' && viewer.anchored && viewer.form &&
          entry.form && entry.actor.state.status === 'alive') return 'player';
    }
    if (entry.visibleTo && (!viewer || entry.visibleTo(viewer, entry.actor) !== true)) return 'hidden';
    return entry.form ? 'object' : 'player';
  }

  canIdentify(viewer, id) {
    const entry = this.#entries.get(id);
    return !entry || this.#representation(viewer, entry) === 'player';
  }

  // A dynamic audience (e.g. teams) can change and change back between
  // publishes. Never replay an event into a different audience. The weak
  // records expire with the simulation's bounded event queue.
  record(event, actors) {
    if (!this.#entries.size) return;
    const audiences = new Map([[null, this.scope(null).key]]);
    for (const actor of actors.values()) {
      if (!actor.bot) audiences.set(actor, this.scope(actor).key);
    }
    this.#atEmission.set(event, audiences);
  }

  eventsFor(events, viewer, key) {
    return events.filter(event => this.#atEmission.get(event)?.get(viewer) === key);
  }

  // A stable key identifies viewers who can share a projection this tick.
  // Never send this key, the actor mapping or the predicate to the client.
  scope(viewer) {
    if (!this.#entries.size) return { key: this.#revision, masked: null };
    const parts = [this.#revision];
    const masked = new Map();
    for (const [id, entry] of this.#entries) {
      const kind = this.#representation(viewer, entry);
      parts.push(kind);
      if (kind !== 'player') masked.set(id, kind === 'object' ? entry : null);
    }
    return { key: parts.join('/'), masked };
  }
}

// Anonymous geometry has no seat, role, team, inventory or reporting id.
export function projectEntities(players, masked, scenery = []) {
  const props = scenery.slice();
  const visible = players.filter(player => {
    if (!masked.has(player.id)) return true;
    const object = masked.get(player.id);
    if (object && player.status === 'alive') props.push(propView(object.alias, object.form, player));
    return false;
  });
  // Roster order is itself an identity hint.
  props.sort(propOrder);
  return { players: visible, props };
}
