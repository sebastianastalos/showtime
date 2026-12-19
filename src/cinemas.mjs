// Lists ODEON cinemas and their ids:  node src/cinemas.mjs [search]
import { Odeon } from "./odeon.mjs";

const q = process.argv.slice(2).join(" ").toLowerCase();
const sites = await (await Odeon.connect()).sites();
const rows = sites
  .map((s) => ({ id: s.id, name: s.name.text, town: s.contactDetails?.address?.city ?? "" }))
  .filter((r) => !q || `${r.name} ${r.town}`.toLowerCase().includes(q))
  .sort((a, b) => a.name.localeCompare(b.name));
for (const r of rows) console.log(`${r.id}  ${r.name}${r.town && r.town !== r.name ? `  (${r.town})` : ""}`);
if (!rows.length) console.log(`No cinemas match "${q}".`);
