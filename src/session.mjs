// The owner's login: one password, and a signed cookie that remembers it. Nothing is stored.
// Everyone else is a guest, whose stars stay in their own browser (src/ui/guest.js).
//
// The signing key comes from the password, so changing it signs every device out.
//
// Wrong passwords are counted for each client, so a stranger's don't lock the owner out. An
// address alone can't tell clients apart: behind a proxy or Docker everyone can share one. So a
// device that has signed in before keeps a second signed cookie, which only gives it a count of
// its own. Forwarded addresses are ignored, as anyone reaching the port directly can make them up.

import { createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { isIPv6 } from "node:net";
import { promisify } from "node:util";

const COOKIE = "showtime_owner";
const DAYS = 365;
const DEVICE_COOKIE = "showtime_device";
const DEVICE_DAYS = 400; // the longest browsers keep a cookie, so it outlives the login
const TRIES = 10; // wrong passwords allowed per window, for each client
const WINDOW_MS = 15 * 60_000;
const MAX_CLIENTS = 1000; // counted at once; past that, the one quiet longest is forgotten
export const SHORT_PASSWORD = 8;

const derive = promisify(scrypt);
const SALT = "showtime owner login";

function cookie(header, name) {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** Whether a proxy in front took the request over HTTPS, so the cookie can insist on it. */
const overHttps = (req) => /^https\b/i.test(String(req.headers["x-forwarded-proto"] ?? ""));

/** The address a request came from. An IPv6 host picks its own last 64 bits, so its network stands for it. */
export function clientAddress(req) {
  const address = (req.socket?.remoteAddress ?? "").replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*/, "");
  if (!isIPv6(address)) return address || "unknown";
  const [head, tail] = address.split("::").map((part) => part.split(":").filter(Boolean));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail] : head;
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

/**
 * @param {string|undefined} password  unset: no login, and everyone is the owner
 * @param {() => number} [now]
 * @param {number} [maxClients]
 */
export function createSessions(password, now = Date.now, maxClients = MAX_CLIENTS) {
  if (!password) return { enabled: false, isOwner: () => true };
  const key = scryptSync(password, SALT, 32);
  const mac = (text) => createHmac("sha256", key).update(text).digest();
  const signed = (given, text) => timingSafeEqual(Buffer.from(given, "base64url"), mac(text));
  const tries = new Map(); // client -> when each of its recent attempts was made, the quietest client first
  const setCookie = (req, name, value, seconds) =>
    `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${overHttps(req) ? "; Secure" : ""}`;

  /** @param {import("node:http").IncomingMessage} req */
  const isOwner = (req) => {
    const [, expires, given] = /^(\d{1,15})\.([\w-]{43})$/.exec(cookie(req.headers.cookie, COOKIE) ?? "") ?? [];
    return Boolean(given) && Number(expires) > now() && signed(given, `owner.${expires}`);
  };
  /** The id of a device that has signed in before, or null. */
  const knownDevice = (req) => {
    const [, id, given] = /^([\w-]{22})\.([\w-]{43})$/.exec(cookie(req.headers.cookie, DEVICE_COOKIE) ?? "") ?? [];
    return given && signed(given, `device.${id}`) ? id : null;
  };
  const rememberDevice = (req) => {
    const id = knownDevice(req) ?? randomBytes(16).toString("base64url");
    return setCookie(req, DEVICE_COOKIE, `${id}.${mac(`device.${id}`).toString("base64url")}`, DEVICE_DAYS * 86_400);
  };

  return {
    enabled: true,
    isOwner,
    /**
     * Checks a password. Each attempt counts before it's checked, so many at once can't slip through.
     * @returns {Promise<{cookies: string[]} | {wait: number} | null>} null when it's wrong; wait in ms
     */
    async signIn(req, attempt) {
      const at = now();
      for (const [id, times] of tries) if (at - times.at(-1) >= WINDOW_MS) tries.delete(id);
      const device = knownDevice(req);
      const client = device ? `device ${device}` : clientAddress(req);
      const recent = (tries.get(client) ?? []).filter((t) => at - t < WINDOW_MS);
      if (recent.length >= TRIES) return { wait: recent[0] + WINDOW_MS - at };
      tries.delete(client); // and back in at the end, as the latest
      if (tries.size >= maxClients) tries.delete(tries.keys().next().value);
      tries.set(client, [...recent, at]);
      const tried = /** @type {Buffer} */ (await derive(attempt, SALT, 32));
      if (!timingSafeEqual(tried, key)) return null;
      tries.delete(client);
      const expires = at + DAYS * 864e5;
      return { cookies: [setCookie(req, COOKIE, `${expires}.${mac(`owner.${expires}`).toString("base64url")}`, DAYS * 86_400), rememberDevice(req)] };
    },
    /** Signing out forgets the login, not the device. @returns {string[]} */
    signOut: (req) => [setCookie(req, COOKIE, "", 0), ...(isOwner(req) ? [rememberDevice(req)] : [])],
  };
}
