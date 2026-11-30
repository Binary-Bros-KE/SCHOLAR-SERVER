import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve, dirname, relative, join, sep, isAbsolute } from "node:path";
// Paths containing spaces must be decoded using URL utilities.
import { fileURLToPath } from "node:url";
test("runtime imports are internal to SERVER or declared server dependencies", () => {
  const appRoot = fileURLToPath(new URL("..", import.meta.url));
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  function scan(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, e.name);
      if (e.isDirectory()) {
        scan(file);
        continue;
      }
      if (!file.endsWith(".js")) continue;
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(
        /^\s*import\s+(?:[^"'`;]*?\s+from\s*)?(["'])([^"'\r\n]+)\1/gm,
      )) {
        const spec = m[2];
        if (spec.startsWith(".")) {
          const target = relative(appRoot, resolve(dirname(file), spec));
          assert.ok(
            target !== ".." &&
              !target.startsWith(".." + sep) &&
              !isAbsolute(target),
            "Import escapes SERVER: " + file,
          );
        } else if (!spec.startsWith("node:")) {
          const dep = spec.startsWith("@")
            ? spec.split("/").slice(0, 2).join("/")
            : spec.split("/")[0];
          assert.ok(
            pkg.dependencies?.[dep],
            "Undeclared production dependency: " + spec,
          );
        }
      }
    }
  }
  scan(join(appRoot, "src"));
});
