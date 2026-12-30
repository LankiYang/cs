// Both clients share the WeaponShop and its queue. The match supplies the
// current inventory and input hooks. Closing normally keeps pending orders;
// invalidating the round cancels them before restoring control.
export function shopControls(shop, pauseMenu, { canOpen, snapshot, enter, opened, resume }) {
  const panel = shop.container;
  const refresh = () => {
    if (!panel.hidden) shop.update(snapshot(false));
  };
  function close(cancel = false) {
    if (panel.hidden) return;
    if (cancel) shop.cancel();
    panel.hidden = true;
    resume();
  }
  function toggle() {
    if (!panel.hidden) return close();
    if (!canOpen()) return;
    panel.hidden = false;
    pauseMenu.hidden = true;
    enter();
    shop.update(snapshot(true));
    opened?.();
    panel.querySelector('#close-buy').focus();
  }
  return { toggle, refresh, invalidate: () => close(true) };
}
