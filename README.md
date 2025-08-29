# Podman 3M Selkies

A tiny Svelte + TypeScript + Vite app using Trystero to create a single massively-multiplayer room of 8‑bit selkies you can move with WASD/Arrow keys (one pixel at a time). Built to celebrate Podman Desktop reaching 3,000,000 downloads.

## Run

- Install dependencies: `npm i`
- Start dev server: `npm run dev`
- Open the URL Vite prints (typically `http://localhost:5173`)
- Open the page in multiple tabs or share the URL; all players join the same room.

## Tech

- Svelte 4 + TypeScript + Vite
- Trystero (WebRTC P2P with public WebTorrent trackers)

## API (dev middleware)

- `GET /room/:room` → `{ seed:number, version:number }`
- `POST /room/:room` → `{ seed:number, prevVersion:number }` → `{ ok, version }`
- `GET /leaderboard/:room` → `[ { id, name, count } ]`
- `POST /leaderboard/:room` → `{ id, name, delta:1 }`

Persistence: data is saved to `server/data.json` automatically while running `npm run dev`.

## Notes

- Each peer has a random accent color; movement syncs via Trystero actions.
- If you want a custom room name, change `ROOM_NAME` in `src/App.svelte`.
- If corporate networks block public trackers, peers may fail to connect. In that case set up a custom provider per Trystero docs and pass its config to `joinRoom`.
