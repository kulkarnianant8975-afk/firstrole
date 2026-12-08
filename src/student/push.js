// Browser (Web Push) notifications for this device. The server keeps only the
// push address and keys; turning it off removes them there and in the browser.
export function pushSupport() {
  if (typeof window === "undefined") return "unsupported";
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return "supported";
  // iPhone and iPad only allow it for sites added to the Home Screen.
  if (/iPhone|iPad|iPod/.test(navigator.userAgent)) return "ios-install";
  return "unsupported";
}

function keyBytes(base64url) {
  const padded = (base64url + "===".slice((base64url.length + 3) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export async function deviceSubscription() {
  if (pushSupport() !== "supported") return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return registration ? registration.pushManager.getSubscription() : null;
}

export async function enablePush(publicKey, api) {
  const permission = await Notification.requestPermission();
  if (permission !== "granted")
    throw new Error(permission === "denied"
      ? "Notifications are blocked for this site. Allow them in your browser's site settings, then try again."
      : "Notifications were not allowed.");
  const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  const subscription = (await registration.pushManager.getSubscription()) || await Promise.race([
    registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("Your browser's push service did not answer. Try again later.")), 20000)),
  ]);
  await api("/push/subscribe", subscription.toJSON());
}

export async function disablePush(api) {
  const subscription = await deviceSubscription();
  if (!subscription) return;
  await api("/push/unsubscribe", { endpoint: subscription.endpoint }).catch(() => null);
  await subscription.unsubscribe();
}
