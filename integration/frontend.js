import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
// Browser tests drive a separate checkout of a frontend app (REACT or ADMIN).
// Point SCHOLAR_REACT_DIR / SCHOLAR_ADMIN_DIR at it; otherwise a sibling folder is used.
export function frontendDir(app) {
  const dir = process.env[`SCHOLAR_${app}_DIR`] || resolve("../" + app);
  if (!existsSync(join(dir, "node_modules/vite/bin/vite.js")))
    throw new Error(
      `Browser tests need an installed ${app} checkout. Set SCHOLAR_${app}_DIR to its folder.`,
    );
  return dir;
}
export const frontendVite = (app) =>
  join(frontendDir(app), "node_modules/vite/bin/vite.js");
