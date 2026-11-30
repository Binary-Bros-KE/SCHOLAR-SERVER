import { spawn } from "node:child_process";
const child = spawn(
  process.execPath,
  ["--test", "integration/account-security.test.js"],
  {
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, SCHOLAR_SECURITY_E2E: "1" },
  },
);
child.on("exit", (code) => (process.exitCode = code ?? 1));
