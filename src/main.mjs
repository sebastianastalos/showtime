// Entry point.
//
//   node src/main.mjs              one check
//   node src/main.mjs --dry-run    one check; print alerts, don't post or save
//   node src/main.mjs --loop       check every CHECK_EVERY_MINUTES (default 30), forever
//
// Settings come from the environment (a .env file is read if present), falling back
// to config.json:
//   CINEMAS              comma-separated ODEON site ids (find with src/cinemas.mjs)
//   WEBHOOK_URL          Discord or Slack incoming webhook; unset = print to console
//   STATE_FILE           where seen films are kept (default ./state.json)
//   CHECK_EVERY_MINUTES  loop interval
//   ALERT_AFTER_FAILURES consecutive failed checks before a warning is posted (default 6)

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { check } from "./check.mjs";
import { sendText } from "./notify.mjs";

try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {}

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const config = JSON.parse(await readFile(new URL("../config.json", import.meta.url), "utf8"));
const env = process.env;

const opts = {
  cinemas: (env.CINEMAS ?? config.cinemas.join(",")).split(",").map((s) => s.trim()).filter(Boolean),
  ignore: config.ignore ?? [],
  stateFile: env.STATE_FILE || fileURLToPath(new URL("../state.json", import.meta.url)),
  webhook: dryRun ? "" : env.WEBHOOK_URL?.trim() || "",
  dryRun,
  log: (m) => console.log(`[${new Date().toISOString()}] ${m}`),
};

if (!opts.cinemas.length) {
  console.error("No cinemas configured. Set CINEMAS (or config.json \"cinemas\"); find ids with `node src/cinemas.mjs <town>`.");
  process.exit(1);
}

if (!args.has("--loop")) {
  await check(opts);
} else {
  const every = Number(env.CHECK_EVERY_MINUTES || 30) * 60_000;
  const alertAfter = Number(env.ALERT_AFTER_FAILURES || 6);
  let failures = 0;
  // PID 1 in a container gets no default signal handlers, so exit explicitly.
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => process.exit(0));

  opts.log(`watching ${opts.cinemas.join(", ")} every ${every / 60_000} min`);
  for (;;) {
    try {
      await check(opts);
      if (failures >= alertAfter) await sendText(opts.webhook, "✅ Showtime checks are working again.").catch(() => {});
      failures = 0;
    } catch (err) {
      failures++;
      opts.log(`check failed (${failures} in a row): ${err.message}`);
      if (failures === alertAfter) {
        await sendText(opts.webhook, `⚠️ Showtime has failed ${failures} checks in a row, so new films may be missed. Last error: ${err.message}`).catch(() => {});
      }
    }
    await new Promise((r) => setTimeout(r, every));
  }
}
