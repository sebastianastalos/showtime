// When the check loop warns that checks are failing, and says when they recover.
//
// It warns after a set number of failures if asked, else after three hours of them: the
// interval varies, so a fixed count would mean less time inside the fast window. Inside
// that window, when next week's times are expected, it warns after twenty minutes.

import { inWindow } from "./releases.mjs";

export const FAILING_MS = 180 * 60_000;
export const FAST_FAILING_MS = 20 * 60_000;

/**
 * @param {object} o
 * @param {(text: string) => Promise<unknown>} o.send  posts a message; a failure is ignored
 * @param {number} [o.alertAfter]  warn after this many failures in a row (0: go by time)
 * @param {ReturnType<import("./releases.mjs").parseWindow>} [o.fastWindow]
 * @param {() => number} [o.now]
 */
export function failureWarnings({ send, alertAfter = 0, fastWindow = null, now = Date.now }) {
  let failures = 0;
  let failingSince = 0;
  let warned = false;
  return {
    get failures() {
      return failures;
    },
    /** After a successful check. */
    async succeeded() {
      if (warned) await send("✅ Showtime checks are working again.").catch(() => {});
      failures = 0;
      failingSince = 0;
      warned = false;
    },
    /** After a failed check; returns how many have failed in a row. */
    async failed(err) {
      failures++;
      const t = now();
      failingSince ||= t;
      const limit = inWindow(fastWindow, t) ? FAST_FAILING_MS : FAILING_MS;
      const due = alertAfter ? failures >= alertAfter : t - failingSince >= limit;
      if (due && !warned) {
        warned = true;
        await send(`⚠️ Showtime has failed ${failures} checks in a row, so new films may be missed. Last error: ${err.message}`).catch(() => {});
      }
      return failures;
    },
  };
}
