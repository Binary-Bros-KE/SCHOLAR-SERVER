import { spawn } from "node:child_process";
const child = spawn(
  process.execPath,
  ["--test", "integration/grading.test.js"],
  {
    env: { ...process.env, SCHOLAR_GRADING_E2E: "1" },
    stdio: "inherit",
    windowsHide: true,
  },
);
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
