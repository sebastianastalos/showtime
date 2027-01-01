// JSON files on disk: state, settings and caches.
//
// A write goes to a temporary file that is then renamed over the old one, so a crash
// mid-write never leaves half a file. The previous good copy is kept as `<file>.bak`,
// and a file that no longer parses is read from that backup instead of stopping the app.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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
  await writeFile(`${file}.tmp`, JSON.stringify(data, null, 2) + "\n");
  await backUp(file);
  await rename(`${file}.tmp`, file);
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
  await writeFile(`${file}.bak.tmp`, text);
  await rename(`${file}.bak.tmp`, `${file}.bak`);
}
