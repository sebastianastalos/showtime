import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { readJson, writeJson } from "../src/store.mjs";
import * as check from "../src/check.mjs";

async function tempFile(t) {
  const dir = await mkdtemp(join(tmpdir(), "showtime-store-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "nested", "state.json");
}

test("a missing file returns the fallback, and writes keep the previous copy as a backup", async (t) => {
  const file = await tempFile(t);
  assert.deepEqual(await readJson(file, { empty: true }), { empty: true });
  await writeJson(file, { n: 1 });
  await writeJson(file, { n: 2 });
  assert.deepEqual(await readJson(file), { n: 2 });
  assert.deepEqual(JSON.parse(await readFile(`${file}.bak`, "utf8")), { n: 1 });
});

test("a corrupt file is read from its backup and the fallback is logged", async (t) => {
  const file = await tempFile(t);
  await writeJson(file, { n: 1 });
  await writeJson(file, { n: 2 });
  await writeFile(file, '{"n": 3,');
  const lines = [];
  assert.deepEqual(await readJson(file, {}, (m) => lines.push(m)), { n: 1 });
  assert.match(lines[0], /not valid JSON.*\.bak/);
});

test("a corrupt file with no usable backup is an error, not an empty store", async (t) => {
  const file = await tempFile(t);
  await writeJson(file, { n: 1 });
  await writeFile(file, "nonsense");
  await assert.rejects(readJson(file, {}, () => {}), /not valid JSON.*no usable backup/);
});

test("a corrupt file never replaces a good backup", async (t) => {
  for (const damaged of ['{"n": 3,', "", "\0\0\0\0"]) {
    const file = await tempFile(t);
    await writeJson(file, { n: 1 });
    await writeJson(file, { n: 2 });
    await writeFile(file, damaged);
    await writeJson(file, { n: 4 });
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { n: 4 });
    assert.deepEqual(JSON.parse(await readFile(`${file}.bak`, "utf8")), { n: 1 });
    await writeJson(file, { n: 5 }); // the file is good again, so backups carry on
    assert.deepEqual(JSON.parse(await readFile(`${file}.bak`, "utf8")), { n: 4 });
  }
});

test("a corrupt file isn't kept as a first backup, and no temporary files are left", async (t) => {
  const file = await tempFile(t);
  await writeJson(file, { n: 1 });
  await writeFile(file, "nonsense");
  await writeJson(file, { n: 2 });
  assert.deepEqual(await readdir(dirname(file)), ["state.json"]);
  await writeJson(file, { n: 3 });
  assert.deepEqual((await readdir(dirname(file))).sort(), ["state.json", "state.json.bak"]);
});

test("a backup that can't be finished leaves the file and its old backup alone", async (t) => {
  const file = await tempFile(t);
  await writeJson(file, { n: 1 });
  await writeJson(file, { n: 2 });
  await mkdir(`${file}.bak.tmp`); // stands in for a failed write
  await assert.rejects(writeJson(file, { n: 3 }));
  assert.deepEqual(await readJson(file), { n: 2 });
  assert.deepEqual(JSON.parse(await readFile(`${file}.bak`, "utf8")), { n: 1 });
});

test("check.mjs still exports the store helpers", () => {
  assert.equal(check.readJson, readJson);
  assert.equal(check.writeJson, writeJson);
});
