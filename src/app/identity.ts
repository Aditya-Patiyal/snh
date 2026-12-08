// Who is this, and which physical device is it?

export interface SavedIdentity {
  user: string;
  ws: string;
  deviceName: string;
}

const ID_KEY = 'statesync:identity';
const DEV_KEY = 'statesync:device';

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** Stable per-browser device id (survives reloads and crashes). */
export function deviceId(): string {
  let id = safe(() => localStorage.getItem(DEV_KEY), null);
  if (!id) {
    id = 'dv' + Math.random().toString(36).slice(2, 10);
    safe(() => localStorage.setItem(DEV_KEY, id!), undefined);
  }
  return id;
}

/** Fresh per page load — a reload is a new tab instance, which is what we want. */
export const tabId = 't' + Math.random().toString(36).slice(2, 8);

export function guessDeviceName(): string {
  const ua = navigator.userAgent;
  const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  const os = /iPad/.test(ua) || touchMac
    ? 'iPad'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /Android/.test(ua)
        ? /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
        : /Mac/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows PC'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Device';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua) || /CriOS/.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  return `${os} · ${browser}`;
}

export function loadIdentity(): SavedIdentity | null {
  // Join links (e.g. from a QR code on the demo laptop): /?user=Aditya&ws=demo
  const q = new URLSearchParams(location.search);
  const user = q.get('user')?.trim().slice(0, 40);
  if (user) {
    const id = { user, ws: q.get('ws')?.trim().slice(0, 40) || 'demo', deviceName: q.get('device')?.trim().slice(0, 60) || guessDeviceName() };
    saveIdentity(id);
    history.replaceState(null, '', location.pathname);
    return id;
  }
  return safe(() => JSON.parse(localStorage.getItem(ID_KEY) || 'null'), null);
}

export function saveIdentity(i: SavedIdentity | null) {
  safe(() => (i ? localStorage.setItem(ID_KEY, JSON.stringify(i)) : localStorage.removeItem(ID_KEY)), undefined);
}
