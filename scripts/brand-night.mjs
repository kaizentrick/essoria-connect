// Preserve the official paths, viewBox and spacing. Only the fill colors vary.
import { readFileSync, writeFileSync } from "node:fs";
const folder = new URL("../public/brand/essoria/v2/", import.meta.url);
const themes = {
  night: ["#cdd8ff", "#a4b6ff", "#8793f4", "#f6f7fc"],
  day: ["#858ff4", "#636fda", "#464dbb", "#171925"],
};
for (const asset of ["essoria", "mark"]) {
  const input = readFileSync(new URL(asset + "-mono.svg", folder), "utf8");
  for (const [mode, palette] of Object.entries(themes)) {
    let i = 0;
    const variant = input.replaceAll(
      'fill="currentColor"',
      () => 'fill="' + palette[i++] + '"',
    );
    if (i !== (asset === "mark" ? 3 : 4))
      throw Error("Check the original logo structure.");
    writeFileSync(new URL(asset + "-" + mode + ".svg", folder), variant);
  }
}
