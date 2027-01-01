// JSON files on disk: state, settings and caches.
//
// A write goes to a temporary file that is then renamed over the old one, so a crash
// mid-write never leaves half a file. The previous good copy is kept as `<file>.bak`,
// and a file that no longer parses is read from that backup instead of stopping the app.

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * @param {string} file
 * @param {any} [fallback]  returned when neither the file nor its backup exists
 * @param {(message: string) => void} [log]
 */
export async function readJson(file, fallback, log = console.log) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return fallback;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    let backup;
    try {
      backup = JSON.parse(await readFile(`${file}.bak`, "utf8"));
    } catch {
      throw new Error(`${file} is not valid JSON (${err.message}) and has no usable backup`, { cause: err });
    }
    log(`${file} is not valid JSON (${err.message}); using ${file}.bak`);
    return backup;
  }
}

/** @param {string} file  @param {any} data */
export async function writeJson(file, data) {
  await mkdir(dirname(file), { recursive: true });
  await replace(file, JSON.stringify(data, null, 2) + "\n", () => backUp(file));
}

// Each write has its own temporary file, so overlapping ones can't take each other's. The count
// starts again with the process, so one left by a crash is reused rather than piling up.
let writes = 0;

/** @param {string} file  @param {string} text  @param {() => Promise<void>} [beforeRename] */
async function replace(file, text, beforeRename) {
  const temp = `${file}.${process.pid}-${++writes}.tmp`;
  try {
    await writeFile(temp, text);
    await beforeRename?.();
    await rename(temp, file);
  } catch (err) {
    await rm(temp, { force: true }).catch(() => {});
    throw err;
  }
}

/** Keep the file as its backup, unless it's damaged: the older backup is then the only good copy. */
async function backUp(file) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  try {
    JSON.parse(text);
  } catch {
    return;
  }
  await replace(`${file}.bak`, text);
}
