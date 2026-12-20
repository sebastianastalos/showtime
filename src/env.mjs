// Reading settings from the environment, refusing values that can't be used.

/**
 * A whole number from the environment, or `fallback` when the variable is unset or empty.
 * Anything else that isn't an integer within [min, max] throws, so a typo such as
 * CHECK_EVERY_MINUTES=5m stops the app at startup rather than becoming NaN.
 *
 * @param {string} name
 * @param {number} fallback
 * @param {{min?: number, max?: number}} [range]
 * @param {Record<string, string|undefined>} [env]
 */
export function intEnv(name, fallback, { min = -Infinity, max = Infinity } = {}, env = process.env) {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^-?\d+$/.test(raw)) throw new Error(`${name} must be a whole number, not "${env[name]}"`);
  const value = Number(raw);
  if (value < min || value > max) {
    const range = max === Infinity ? `at least ${min}` : min === -Infinity ? `at most ${max}` : `between ${min} and ${max}`;
    throw new Error(`${name} must be ${range}, not ${value}`);
  }
  return value;
}

/** A comma-separated list from the environment, trimmed, without empty entries. */
export const listEnv = (name, env = process.env) =>
  (env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
