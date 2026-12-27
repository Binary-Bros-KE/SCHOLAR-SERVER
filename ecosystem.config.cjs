// PM2 process for the School Desk API on the VPS. Settings come from .env in this folder
// (see .env.example and DEPLOY.md). Start with: pm2 start ecosystem.config.cjs
module.exports = {
  apps: [
    {
      name: "school-desk-api",
      script: "src/web-index.js",
      cwd: __dirname,
      instances: 1,
      exec_mode: "fork",
      env: { NODE_ENV: "production" },
      max_memory_restart: "1G",
      kill_timeout: 12000,
      time: true,
    },
  ],
};
