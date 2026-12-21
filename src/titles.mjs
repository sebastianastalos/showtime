// Film titles and the keys derived from them.
//
// `filmKey` is a persisted identity (state.json, settings.watch): never change its output.
// `baseKey` is a looser key for matching, with event and format suffixes removed, so a
// starred "Big Film" also matches "Big Film - Early Access" or "Big Film (2D)".

// ODEON lists most films twice under different ids (e.g. standard and accessible
// versions), so a film is identified by its normalised title.
export const filmKey = (title) => title.trim().replace(/\s+/g, " ").toLowerCase();

// Event and format labels ODEON adds to a film's own title.
const TAG = String.raw`(?:early\s+access|(?:exclusive\s+|special\s+|fan\s+)?previews?(?:\s+screenings?)?|advance\s+screenings?|sneak\s+peek|sing[\s-]*a[\s-]*long|fan\s+(?:events?|screenings?|first)|(?:live\s+)?q\s*&\s*a|2d|3d|imax(?:\s+3d)?|4dx|screenx|dolby(?:\s+cinema)?|subbed|dubbed|subtitled|relaxed\s+screenings?|special\s+event)`;
// Labels that also appear bare at the end of a title: "Big Film 3D", "Big Film Sing-Along".
const BARE = String.raw`(?:2d|3d|imax(?:\s+3d)?|4dx|screenx|sing[\s-]*a[\s-]*long|early\s+access)`;
const SUFFIXES = [
  new RegExp(String.raw`\s*[([]\s*${TAG}(?:\s*[,/&+]\s*${TAG})*\s*[)\]]\s*$`, "i"), // "(2D)", "[IMAX 3D]"
  new RegExp(String.raw`\s*(?:\s[-–—|]|:)\s*(?:the\s+)?${TAG}(?:\s+${TAG})*\s*$`, "i"), // " - Early Access", ": Preview"
  /\s+\+\s+.*$/, // "+ Q&A", "+ Live Show"
  new RegExp(String.raw`\s+${BARE}\s*$`, "i"),
];

/** The film's own title: "Big Film: Preview Screening (2D)" -> "Big Film". */
export function baseTitle(title) {
  let base = title.trim().replace(/\s+/g, " ");
  for (let changed = true; changed; ) {
    changed = false;
    for (const re of SUFFIXES) {
      const next = base.replace(re, "").trim();
      if (next && next !== base) {
        base = next;
        changed = true;
      }
    }
  }
  return base;
}

// India's film languages, by TMDB code, and as ODEON names them in a title: "King (Hindi)".
const INDIAN_CODES = new Set(["hi", "te", "ta", "ml", "kn", "pa", "mr", "bn", "gu", "as", "or"]);
const INDIAN_LABEL = /[([][^)\]]*\b(?:hindi|telugu|tamil|malayalam|kannada|punjabi|marathi|bengali|gujarati|assamese|odia)\b|\s[-–]\s*(?:hindi|telugu|tamil|malayalam|kannada|punjabi|marathi|bengali|gujarati|assamese|odia)\s*$/i;

/** Whether a film is in an Indian language, from TMDB's original language or the title's own label. */
export const isIndian = ({ title = "", language = null }) => INDIAN_CODES.has(language) || INDIAN_LABEL.test(title);

export const baseKey = (title) => filmKey(baseTitle(title));

// Separators after which a starred title may carry an unknown label. A colon is left
// out: "Dune" must not match "Dune: Part Two".
const PREFIX_SEPARATORS = [" - ", " – ", " — ", " (", " [", " + ", " | "];

/** Whether `key` is the starred key `watched` plus a separator and a label. */
export const extendsKey = (key, watched) => key.length > watched.length && key.startsWith(watched) && PREFIX_SEPARATORS.some((sep) => key.startsWith(sep, watched.length));
