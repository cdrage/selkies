import { defineConfig } from 'vite';
import fs from 'fs';
import path from 'path';
import { svelte } from '@sveltejs/vite-plugin-svelte';

function fileApiPlugin() {
  const DATA_PATH = path.resolve(process.cwd(), 'server', 'data.json');
  function loadDB() {
    try { return JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')); } catch { return { rooms: {} }; }
  }
  function saveDB(db: any) {
    fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
    fs.writeFileSync(DATA_PATH, JSON.stringify(db, null, 2));
  }
  function send(res: any, code: number, data: any) {
    res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data));
  }
  return {
    name: 'file-backed-api',
    configureServer(server: any) {
      server.middlewares.use((req: any, res: any, next: any) => {
        const url = req.url || '';
        const mRoom = url.match(/^\/room\/([^/?#]+)/);
        const mLB = url.match(/^\/leaderboard\/([^/?#]+)/);
        if (mRoom && req.method === 'GET') {
          const room = decodeURIComponent(mRoom[1]);
          const db = loadDB();
          const r = db.rooms?.[room] || { seed: (Math.floor(Math.random()*1e9)>>>0), version: 0, leaderboard: {} };
          db.rooms = db.rooms || {}; db.rooms[room] = r; saveDB(db);
          return send(res, 200, { seed: r.seed>>>0, version: r.version|0 });
        }
        if (mRoom && req.method === 'POST') {
          let body = '';
          req.on('data', (c: any) => body += c);
          req.on('end', () => {
            try {
              const room = decodeURIComponent(mRoom[1]);
              const p = JSON.parse(body || '{}');
              const newSeed = (typeof p.seed === 'number') ? (p.seed>>>0) : null;
              const prevVersion = (typeof p.prevVersion === 'number') ? (p.prevVersion|0) : null;
              if (newSeed === null || prevVersion === null) return send(res, 400, { ok:false });
              const db = loadDB();
              const r = db.rooms?.[room] || { seed: (Math.floor(Math.random()*1e9)>>>0), version: 0, leaderboard: {} };
              if ((r.version|0) !== (prevVersion|0)) return send(res, 409, { ok:false, version: r.version|0, seed: r.seed>>>0 });
              r.seed = newSeed>>>0; r.version = (r.version|0) + 1; db.rooms[room] = r; saveDB(db);
              return send(res, 200, { ok:true, version: r.version|0 });
            } catch { return send(res, 500, { ok:false }); }
          });
          return;
        }
        if (mLB && (req.method === 'GET' || req.method === 'POST')) {
          const room = decodeURIComponent(mLB[1]);
          if (req.method === 'GET') {
            const db = loadDB();
            const r = db.rooms?.[room] || { seed: (Math.floor(Math.random()*1e9)>>>0), version: 0, leaderboard: {} };
            const list = Object.values(r.leaderboard || {}).map((e: any) => ({ id:e.id, name:e.name, count:e.count|0, cc: (typeof e.cc==='string'? e.cc : undefined) }));
            list.sort((a:any,b:any)=> (b.count|0)-(a.count|0) || a.name.localeCompare(b.name));
            return send(res, 200, list);
          }
          let body = '';
          req.on('data', (c: any) => body += c);
          req.on('end', () => {
            try {
              const p = JSON.parse(body || '{}');
              const id = typeof p.id === 'string' ? p.id.slice(0,128) : '';
              let name = typeof p.name === 'string' ? p.name : '';
              const delta = Number.isFinite(p.delta) ? (p.delta|0) : 0;
              const rawCc = typeof p.cc === 'string' ? p.cc : '';
              if (!id || !delta) return send(res, 400, { ok:false });
              if (!name) name = `selkie-${id.replace(/[^a-z0-9]/gi,'').slice(-6).toLowerCase()}`;
              const db = loadDB(); db.rooms = db.rooms || {};
              const r = db.rooms[room] || { seed: (Math.floor(Math.random()*1e9)>>>0), version: 0, leaderboard: {} };
              const cur = r.leaderboard[id] || { id, name, count: 0 };
              cur.name = name; cur.count = Math.max(0, (cur.count|0) + delta);
              const cc = (rawCc || '').toUpperCase().slice(0,2);
              if (cc) (cur as any).cc = cc;
              r.leaderboard[id] = cur; db.rooms[room] = r; saveDB(db);
              return send(res, 200, { ok:true });
            } catch { return send(res, 500, { ok:false }); }
          });
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [svelte(), fileApiPlugin()],
  publicDir: 'static',
  server: {
    // Allow requests when accessed via this host (e.g., through a proxy)
    allowedHosts: ['selkies.k8s.land'],
  },
  resolve: {
    alias: {
      stream: 'readable-stream',
      events: 'events',
    },
  },
  build: {
    commonjsOptions: {
      transformMixedEsModules: true,
      requireReturnsDefault: 'auto'
    }
  },
  define: {
    global: 'window',
    'process.env': {},
  },
});
