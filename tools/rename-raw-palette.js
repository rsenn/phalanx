/**
 * rename-raw-palette: renames the raw-group theme variables in lib/palette.js after the context they color,
 * not the hue they happen to be (a hue is modifiable in theme.json). Runs the replacements across the files
 * that use the names; delete this script after running it.
 *
 *   bun tools/rename-raw-palette.js
 *
 *   TEAL      -> RAW_KEY        keys in raw content
 *   LIME      -> RAW_STRING     strings in raw content
 *   AMBER     -> HIGHLIGHT      secondary highlight: numbers, inline code (filenames), H2, 4xx
 *   VIOLET    -> RAW_LITERAL    literals in raw content
 *   GREEN     -> DIFF_ADD       added diff lines
 *   RED       -> DIFF_DEL       removed diff lines
 *
 * the *_SGR locals in lib/tui/markdown.js and lib/tui/rawcolor.js rename with their base; word-boundary
 * replacements in the order below (longest first, so TEAL_SGR is not touched by TEAL).
 */
import { readFileSync, writeFileSync } from "node:fs";

const FILES = ["lib/palette.js", "lib/tui/markdown.js", "lib/tui/rawcolor.js", "tests/test-markdown.js", "tests/test-rawcolor.js"];

/* order matters: the *_SGR locals first, the base names second */
const RULES = [
  ["TEAL_SGR", "RAW_KEY_SGR"],
  ["LIME_SGR", "RAW_STRING_SGR"],
  ["AMBER_SGR", "HIGHLIGHT_SGR"],
  ["VIOLET_SGR", "RAW_LITERAL_SGR"],
  ["GREEN_SGR", "DIFF_ADD_SGR"],
  ["RED_SGR", "DIFF_DEL_SGR"],
  ["RAW_NUMBER_SGR", "HIGHLIGHT_SGR"],
  ["TEAL", "RAW_KEY"],
  ["LIME", "RAW_STRING"],
  ["AMBER", "HIGHLIGHT"],
  ["VIOLET", "RAW_LITERAL"],
  ["RAW_NUMBER", "HIGHLIGHT"],
  ["GREEN", "DIFF_ADD"],
  ["RED", "DIFF_DEL"],
];

let total = 0;
for(const file of FILES) {
  let text = readFileSync(file, "utf8");
  let n = 0;
  for(const [oldName, newName] of RULES) {
    const re = new RegExp(`\\b${oldName}\\b`, "g");
    n += text.match(re)?.length ?? 0;
    text = text.replace(re, newName);
  }
  if(n) writeFileSync(file, text);
  console.log(`${file}: ${n} replacement${n === 1 ? "" : "s"}`);
  total += n;
}

/* the palette's raw-group comment still names the hues; it now names the roles */
{
  const text = readFileSync("lib/palette.js", "utf8");
  const oldComment = "raw content: teal keys, lime strings, amber numbers, violet literals, green and red diff lines";
  const newComment = "raw content: keys, strings, numbers, literals; diff add and del lines";
  if(text.includes(oldComment)) writeFileSync("lib/palette.js", text.replace(oldComment, newComment));
}

const leftovers = FILES.map(f => [...readFileSync(f, "utf8").matchAll(/\b(?:TEAL|LIME|AMBER|VIOLET|GREEN|RED|RAW_NUMBER)\b/g)]).flatMap((m, i) => m.map(x => `${FILES[i]}:${x.index}`));
if(leftovers.length) {
  console.log(`leftover occurrences:\n${leftovers.join("\n")}`);
  process.exitCode = 1;
} else console.log(`done: ${total} replacements in ${FILES.length} files, no leftovers`);
