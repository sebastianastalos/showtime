// The owner's login: one password, and a signed cookie that remembers it. Nothing is stored.
// Everyone else is a guest, whose stars stay in their own browser (src/ui/guest.js).
//
// The signing key comes from the password, so changing it signs every device out.

import { createHmac, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const COOKIE = "showtime_owner";
const DAYS = 365;
const TRIES = 10; // wrong passwords allowed per window, from everyone together: a proxy hides who's asking
const WINDOW_MS = 15 * 60_000;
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

/**
 * @param {string|undefined} password  unset: no login, and everyone is the owner
 * @param {() => number} [now]
 */
export function createSessions(password, now = Date.now) {
  if (!password) return { enabled: false, isOwner: () => true };
  const key = scryptSync(password, SALT, 32);
  const sign = (expires) => createHmac("sha256", key).update(`owner.${expires}`).digest();
  let tries = []; // when each recent attempt was made
  const setCookie = (req, value, seconds) =>
    `${COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${overHttps(req) ? "; Secure" : ""}`;

  return {
    enabled: true,
    /** @param {import("node:http").IncomingMessage} req */
    isOwner(req) {
      const [, expires, mac] = /^(\d{1,15})\.([\w-]{43})$/.exec(cookie(req.headers.cookie, COOKIE) ?? "") ?? [];
      return Boolean(mac) && Number(expires) > now() && timingSafeEqual(Buffer.from(mac, "base64url"), sign(expires));
    },
    /**
     * Checks a password. Each attempt counts before it's checked, so many at once can't slip through.
     * @returns {Promise<{cookie: string} | {wait: number} | null>} null when it's wrong; wait in ms
     */
    async signIn(req, attempt) {
      const at = now();
      tries = tries.filter((t) => at - t < WINDOW_MS);
      if (tries.length >= TRIES) return { wait: tries[0] + WINDOW_MS - at };
      tries.push(at);
      const tried = /** @type {Buffer} */ (await derive(attempt, SALT, 32));
      if (!timingSafeEqual(tried, key)) return null;
      tries = [];
      const expires = at + DAYS * 864e5;
      return { cookie: setCookie(req, `${expires}.${sign(expires).toString("base64url")}`, DAYS * 86_400) };
    },
    signOut: (req) => setCookie(req, "", 0),
  };
}
