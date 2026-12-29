/**
 * A short tick under the finger, where the browser can: Android, in practice. Safari has no
 * vibrate(). All iOS gives a web page is the tick of a native switch being tapped, which is why
 * SwipeToDelete's button is one.
 */
export function tick(ms = 10) {
  // Chrome logs an error for one that comes before the page has been touched.
  if (navigator.userActivation?.hasBeenActive === false) return;
  navigator.vibrate?.(ms);
}
