import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { PROMPTS_DIR } from "../prompts.js";

const directory = join(PROMPTS_DIR, "skills");
// Only regular, locally installed Markdown files. Descriptions come from their headings.
const skills = Object.fromEntries(readdirSync(directory, {withFileTypes:true})
  .filter(f => f.isFile() && /^[a-z][a-z0-9_-]*\.md$/.test(f.name))
  .map(f => {
    const heading = readFileSync(join(directory, f.name), "utf8").split("\n", 1)[0];
    if (!heading.startsWith("# ")) throw Error("Missing skill heading: " + f.name);
    return [f.name.slice(0, -3), heading.slice(2).trim()];
  }));
export const skillName = z.enum(Object.keys(skills).sort());
export const skillDescription =
  "Load guidance for " +
  Object.entries(skills)
    .map(([name, summary]) => name + " (" + summary + ")")
    .join(", ") +
  ".";

export function readSkill(name: z.infer<typeof skillName>) {
  return readFileSync(join(PROMPTS_DIR, "skills", skillName.parse(name) + ".md"), "utf8");
}
