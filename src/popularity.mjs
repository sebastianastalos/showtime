// How popular each film is right now, from TMDB's own score (people looking a film up, rating
// it and adding it to lists worldwide). It moves daily, so it's kept apart from the lookup
// cache and only in memory: a restart costs one small request per film. The same answer names
// the film's backdrop, for the film page.

const DAY = 24 * 3600_000;
const RETRY_MS = 3600_000;
const AT_ONCE = 4;
const GIVE_UP_AFTER = 3; // failures in one refresh, before leaving the rest for later

export function createPopularity(tmdb, { log = console.log, now = Date.now } = {}) {
  const scores = new Map(); // TMDB id -> {value, backdrop, next}
  let running = null;

  async function read(ids) {
    const due = [...new Set(ids)].filter((id) => id && now() >= (scores.get(id)?.next ?? 0));
    for (const id of scores.keys()) if (!ids.includes(id)) scores.delete(id);
    let failures = 0;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (due.length && failures < GIVE_UP_AFTER) {
        const id = due.shift();
        try {
          const { popularity, backdrop_path: backdrop } = await tmdb.get(`movie/${id}`, {});
          scores.set(id, { value: Number.isFinite(popularity) ? popularity : null, backdrop: backdrop ?? null, next: now() + DAY });
        } catch (err) {
          failures++;
          scores.set(id, { value: null, backdrop: null, ...scores.get(id), next: now() + RETRY_MS }); // yesterday's still ranks it
          if (failures === 1) log(`popularity: ${err.message}`);
        }
      }
    }));
  }

  return {
    get: (id) => scores.get(id)?.value ?? null,
    backdrop: (id) => scores.get(id)?.backdrop ?? null,
    /** Reads whichever scores are due. Never throws; a second call joins the one under way. */
    refresh: (ids) => (running ??= read(ids).finally(() => { running = null; })),
  };
}
