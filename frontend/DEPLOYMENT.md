# SiliconAgent Frontend — Deployment

The frontend is a static single-page application built with React + Vite
(Requirement 17.1). `npm run build` produces static assets (HTML/CSS/JS) under
`dist/` that require no server-side runtime and can be deployed directly to
Vercel, Netlify, or any static host.

## Required build-time environment variables

Both variables are read at **build time** and baked into the static bundle
(Requirement 17.2). The build **fails with a clear message naming the missing
variable** if either is unset or empty (Requirement 17.3, enforced in
`vite.config.ts`).

| Variable       | Description                         | Example                          |
| -------------- | ----------------------------------- | -------------------------------- |
| `VITE_WS_URL`  | Backend WebSocket endpoint          | `wss://<agentbox-host>/ws`       |
| `VITE_API_URL` | Backend REST API base URL           | `https://<agentbox-host>/api`    |

For production, set these to the public GMI AgentBox URLs (Requirement 17.4).
See `.env.example` for the local development format.

## Local production build

```bash
# from frontend/
VITE_WS_URL=ws://localhost:8080/ws VITE_API_URL=http://localhost:8080/api npm run build
npm run preview   # serve the built dist/ locally
```

If you omit either variable, the build aborts:

```
Missing required environment variable(s) for the frontend build: VITE_WS_URL, VITE_API_URL. ...
```

## Vercel

`vercel.json` is preconfigured:

- Framework preset: `vite`, build command `npm run build`, output `dist`.
- SPA rewrite: all routes fall back to `/index.html`.

Set `VITE_WS_URL` and `VITE_API_URL` under **Project Settings → Environment
Variables** before deploying.

## Netlify

`netlify.toml` is preconfigured:

- `build.command = "npm run build"`, `build.publish = "dist"`.
- SPA redirect: `/*` → `/index.html` (status 200).

Set `VITE_WS_URL` and `VITE_API_URL` under **Site settings → Environment
variables** before deploying.

## Connection failure handling (Requirement 17.5)

On load, the frontend probes the backend REST health endpoint
(`${VITE_API_URL}/health`) with a **10-second** per-attempt timeout, retrying up
to **3 times** at **5-second** intervals (`src/connectionProbe.ts`). If it
cannot connect, a user-visible banner (`src/components/ConnectionBanner.tsx`)
appears with a message and a manual **Retry** action.

This is distinct from the ongoing WebSocket reconnection (exponential backoff,
Requirements 7.3 / 7.6) handled by `src/contexts/WebSocketProvider.tsx`.
