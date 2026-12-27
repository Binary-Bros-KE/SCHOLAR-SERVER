# School Desk system overview

School Desk (School Management by TANZ, formerly Scholar) is five independent applications, each in its own GitHub repository with its own
`package.json`, lockfile, `node_modules`, Node version and settings. None imports another's code.
The frontends reach the API only over HTTP.

| Repository | What it is | Local address | Deployed to |
| --- | --- | --- | --- |
| SCHOOL-DESK-SERVER | API, business rules, PostgreSQL migrations, operator scripts | http://localhost:3000 | VPS ([DEPLOY.md](../DEPLOY.md)) |
| SCHOOL-DESK-REACT | Institution app for admins, tutors and students | http://localhost:5173 | Cloudflare |
| SCHOOL-DESK-ADMIN | Platform control panel | http://localhost:5174 | Cloudflare |
| SCHOOL-DESK-WEBSITE | Public website (scaffold) | http://localhost:5175 | Cloudflare |
| SCHOOL-DESK-PRINT-BRIDGE | Local print service (scaffold) | none yet | installed on site |

## Running locally

Use Node.js 24. In each app folder, run `npm ci` once.

```powershell
# SERVER: database, then API
npm run dev:db      # first time: local PostgreSQL and .env
npm run dev         # http://localhost:3000

# REACT and ADMIN, each in its own terminal
npm run dev         # http://localhost:5173 and http://localhost:5174
```

The frontends call `http://localhost:3000` by default. To use another API, set `VITE_API_URL` in
the frontend's `.env`. The API only accepts calls from the addresses in its `WEB_ORIGIN` and
`ADMIN_ORIGIN` settings (plus school subdomains such as `http://greenfield.localhost:5173`).

Each school also has its own local address, as in production: `http://<school-slug>.localhost:5173` (the test school is `http://scholar-dev.localhost:5173`).

Accounts work as soon as they are created. There are no invitations or activation steps.
Students sign in with their email and phone number from admission.

The other files in this folder record how each phase was designed. Earlier phase documents
describe older folder layouts and the removed proxy; use the app READMEs and DEPLOY files for
current commands.
