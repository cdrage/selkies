export type Tile = '#' | '.' | '~' | ',';

export type WorldItemKind =
  | 'tree' | 'rock' | 'flower' | 'table' | 'barrel' | 'plant' | 'bed' | 'crate' | 'torch' | 'sign'
  | 'shell' | 'starfish' | 'driftwood' | 'pebble' | 'bush' | 'lantern' | 'bench' | 'log'
  | 'pool' | 'umbrella' | 'towel' | 'floaty'
  | 'mountain' | 'palm' | 'snowcap'
  | 'debris' | 'panel' | 'booster';

export type Dungeon = {
  tiles: Tile[];
  width: number;
  height: number;
  // Optional suggested rocket site within a valid, reachable maze or road
  rocketX?: number;
  rocketY?: number;
  // Optional suggested spawn point on a good floor tile
  spawnX?: number;
  spawnY?: number;
  // Optional metadata for debugging/visualization
  rooms?: { x: number; y: number; w: number; h: number; cx: number; cy: number }[];
  buildings?: { x: number; y: number; w: number; h: number; cx: number; cy: number; kind: 'maze'|'hall'|'divided' }[];
  // Embedded dungeon entrance in overworld (if present)
  entranceX?: number;
  entranceY?: number;
  // Lightweight decorative items (trees, rocks, furniture, torches, etc.)
  items?: { x:number; y:number; kind: WorldItemKind }[];
};

function mulberry32(a: number) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// New biome-style generator
function generateBiomeWorld(width: number, height: number, seed: number): Dungeon {
  const rng = mulberry32(seed >>> 0);
  const tiles: Tile[] = new Array(width * height).fill('~');
  const items: { x:number; y:number; kind: WorldItemKind }[] = [];
  const idx = (x:number,y:number)=> y*width + x;
  const inB = (x:number,y:number)=> x>=0 && y>=0 && x<width && y<height;
  const set = (x:number,y:number,t:Tile)=>{ if (inB(x,y)) tiles[idx(x,y)] = t; };
  const get = (x:number,y:number)=> tiles[idx(x,y)];

  // 1) Multiple interconnecting islands: main island + smaller islands with bridges
  const landSeed = (seed ^ 0x9e3779b9) >>> 0;
  
  // Main central island
  const cx = Math.floor(width*0.5), cy = Math.floor(height*0.55);
  const maxR = Math.min(width, height) * 0.32; // smaller main island
  for (let y=0;y<height;y++){
    for (let x=0;x<width;x++){
      const dx=x-cx, dy=y-cy; const r = Math.hypot(dx,dy);
      const fall = 1 - (r/maxR);
      const n = fbm2D(x, y, landSeed, 4, 34, 0.5, 2.0);
      const v = n*0.75 + fall*0.95; // weight to center
      if (v > 0.58) set(x,y,'.');
    }
  }
  
  // Additional smaller islands around the main one
  const islands = [
    { cx: Math.floor(width*0.25), cy: Math.floor(height*0.3), r: Math.min(width, height) * 0.12 },
    { cx: Math.floor(width*0.75), cy: Math.floor(height*0.35), r: Math.min(width, height) * 0.15 },
    { cx: Math.floor(width*0.4), cy: Math.floor(height*0.8), r: Math.min(width, height) * 0.10 },
    { cx: Math.floor(width*0.7), cy: Math.floor(height*0.75), r: Math.min(width, height) * 0.13 }
  ];
  
  for (const island of islands) {
    for (let y=0;y<height;y++){
      for (let x=0;x<width;x++){
        const dx=x-island.cx, dy=y-island.cy; 
        const r = Math.hypot(dx,dy);
        const fall = 1 - (r/island.r);
        const n = fbm2D(x, y, landSeed + island.cx, 3, 20, 0.4, 1.8);
        const v = n*0.6 + fall*1.1;
        if (v > 0.65) set(x,y,'.');
      }
    }
  }
  
  // Create realistic bridges/causeways connecting islands
  const connectIslands = (x1: number, y1: number, x2: number, y2: number, width_: number = 3) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    const steps = Math.ceil(dist * 2); // More steps for smoother paths
    
    // Ensure minimum width of 3 for walkability
    const minWidth = Math.max(3, width_);
    
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      let x = Math.round(x1 + dx * t);
      let y = Math.round(y1 + dy * t);
      
      // Add slight natural curve to make bridges more realistic
      const curveFactor = 0.15;
      const curveOffset = Math.sin(t * Math.PI) * curveFactor * dist * 0.1;
      const perpX = -dy / dist;
      const perpY = dx / dist;
      x += Math.round(curveOffset * perpX);
      y += Math.round(curveOffset * perpY);
      
      // Create causeway ensuring minimum 3-pixel width
      const halfWidth = Math.floor(minWidth / 2);
      for (let w = -halfWidth; w <= halfWidth; w++) {
        for (let h = -halfWidth; h <= halfWidth; h++) {
          const px = x + w;
          const py = y + h;
          if (inB(px, py)) {
            set(px, py, '.');
            
            // Add extra reinforcement around the path center
            if (Math.abs(w) <= 1 && Math.abs(h) <= 1) {
              // Ensure the critical walkable area is definitely land
              set(px, py, '.');
            }
          }
        }
      }
      
      // Add wider sections at regular intervals for more realistic appearance
      if (i % Math.max(1, Math.floor(steps / 4)) === 0) {
        const wideRadius = Math.floor(minWidth * 1.5);
        for (let wy = -wideRadius; wy <= wideRadius; wy++) {
          for (let wx = -wideRadius; wx <= wideRadius; wx++) {
            const wideDist = Math.hypot(wx, wy);
            if (wideDist <= wideRadius && inB(x + wx, y + wy)) {
              set(x + wx, y + wy, '.');
            }
          }
        }
      }
    }
  };
  
  // Connect islands more realistically - avoid crossing other islands
  // Connect main island to nearby smaller islands
  connectIslands(cx, cy, islands[0].cx, islands[0].cy, 4); // wider main connection
  connectIslands(cx, cy, islands[1].cx, islands[1].cy, 3);
  
  // Connect some smaller islands to each other (but not all)
  const eastIslands = islands.filter(i => i.cx > cx);
  const westIslands = islands.filter(i => i.cx <= cx);
  
  if (eastIslands.length >= 2) {
    // Connect eastern islands
    connectIslands(eastIslands[0].cx, eastIslands[0].cy, eastIslands[1].cx, eastIslands[1].cy, 3);
  }
  
  // Sometimes connect west to south
  if (rng() > 0.3 && westIslands.length > 0 && islands[2]) {
    connectIslands(westIslands[0].cx, westIslands[0].cy, islands[2].cx, islands[2].cy, 3);
  }
  
  // Rarely create additional connections for variety
  if (rng() > 0.7 && islands.length >= 4) {
    const i1 = Math.floor(rng() * islands.length);
    const i2 = Math.floor(rng() * islands.length);
    if (i1 !== i2) {
      connectIslands(islands[i1].cx, islands[i1].cy, islands[i2].cx, islands[i2].cy, 2);
    }
  }
  // 2) Coastline: sand band bordering water
  const sandify = ()=>{
    for (let y=1;y<height-1;y++){
      for (let x=1;x<width-1;x++){
        if (get(x,y) === '.'){
          if (get(x+1,y)==='~'||get(x-1,y)==='~'||get(x,y+1)==='~'||get(x,y-1)==='~') set(x,y,',');
        }
      }
    }
    // widen beach slightly
    for (let y=1;y<height-1;y++){
      for (let x=1;x<width-1;x++){
        if (get(x,y) === '.'){
          const nearSand = (get(x+1,y)===','||get(x-1,y)===','||get(x,y+1)===','||get(x,y-1)===',');
          if (nearSand && rng()<0.5) set(x,y,',');
        }
      }
    }
  };
  sandify();

  // 3) Mountain ridges removed (no inland decorative clutter)

  // 4) Towns: small clusters + roads
  const towns:{x:number;y:number}[] = [];
  const townCount = Math.max(2, Math.floor((width*height)/15000));
  let attempts=0;
  while (towns.length < townCount && attempts++ < 200){
    const x = irand(rng, Math.floor(width*0.18), Math.floor(width*0.82));
    const y = irand(rng, Math.floor(height*0.22), Math.floor(height*0.78));
    if (get(x,y) !== '.') continue;
    let far=true; for (const t of towns){ const dx=t.x-x, dy=t.y-y; if (dx*dx+dy*dy < 1200) { far=false; break; } }
    if (!far) continue; towns.push({x,y});
  }
  // Remove towns/roads for a pure island: skip placing buildings and roads entirely

  // Helper function to check if a position connects to main landmass
  function isConnectedToLand(testX: number, testY: number): boolean {
    const isWalkable = (x:number,y:number)=>{ const t=get(x,y); return t==='.' || t===','; };
    if (!isWalkable(testX, testY)) return false;
    
    // BFS to check if we can reach a significant landmass (at least 100 tiles)
    const visited = new Uint8Array(width*height);
    const queue = [testY*width + testX];
    visited[testY*width + testX] = 1;
    let landSize = 0;
    
    while (queue.length > 0 && landSize < 150) { // Stop early if we find enough land
      const idx = queue.shift()!;
      const x = idx % width;
      const y = Math.floor(idx / width);
      landSize++;
      
      const dirs = [[0,-1], [1,0], [0,1], [-1,0]];
      for (const [dx,dy] of dirs) {
        const nx = x + dx;
        const ny = y + dy;
        const nidx = ny*width + nx;
        
        if (nx >= 0 && ny >= 0 && nx < width && ny < height && 
            !visited[nidx] && isWalkable(nx, ny)) {
          visited[nidx] = 1;
          queue.push(nidx);
        }
      }
    }
    
    return landSize >= 100; // Require substantial connected landmass
  }

  // 5) Rocket placement: 80% coastal preference, 20% inland with launchpad
  let rocketX:number|undefined, rocketY:number|undefined;
  const inlandChance = 0.20; // 20% chance inland
  
  if (rng() < inlandChance) {
    // INLAND PLACEMENT: Find a good inland spot and create a launchpad
    const isLand = (x:number,y:number)=> get(x,y) === '.';
    const isWaterOrSand = (x:number,y:number)=>{ const t=get(x,y); return t==='~' || t===','; };
    
    // Find distance from water/sand for all land tiles
    const dist = new Int32Array(width*height).fill(-1);
    const q:number[] = [];
    for (let y=0;y<height;y++) for (let x=0;x<width;x++){
      if (isWaterOrSand(x,y)) { const i=idx(x,y); dist[i]=0; q.push(i); }
    }
    const DIRS = [1,-1,width,-width];
    while (q.length){
      const i = q.shift()!; const x = i%width, y=(i/width)|0;
      for (const d of DIRS){ const ni=i+d; let nx=x, ny=y; if (d===1) nx++; else if (d===-1) nx--; else if (d>0) ny++; else ny--; if (!inB(nx,ny)) continue; if (dist[ni]!==-1) continue; dist[ni]=dist[i]+1; q.push(ni); }
    }
    
    // Find best inland location (farthest from water)
    let best=-1, bx=Math.floor(width/2), by=Math.floor(height/2);
    for (let y=1;y<height-1;y++) for (let x=1;x<width-1;x++){
      if (!isLand(x,y)) continue; 
      const d = dist[idx(x,y)]; 
      if (d<0 || d<4) continue; // must be at least 4 tiles from water
      if (d>best){ best=d; bx=x; by=y; }
    }
    
    if (best>=4) { 
      rocketX=bx; rocketY=by; 
      
      // CREATE LAUNCHPAD: Surround with water and sand
      const padRadius = 4;
      const waterRadius = 2;
      
      // First, create water pool around the rocket site
      for (let dy = -padRadius; dy <= padRadius; dy++) {
        for (let dx = -padRadius; dx <= padRadius; dx++) {
          const x = rocketX + dx;
          const y = rocketY + dy;
          const dist = Math.hypot(dx, dy);
          
          if (inB(x, y)) {
            if (dist <= waterRadius && !(dx === 0 && dy === 0)) {
              set(x, y, '~'); // Water pool
            } else if (dist <= padRadius && dist > waterRadius) {
              set(x, y, ','); // Sand border around water
            }
          }
        }
      }
      
      // Ensure rocket site itself is on sand (launchpad)
      set(rocketX, rocketY, ',');
      
      // Add some sand "walkways" connecting to nearby land
      const directions = [[1,0], [-1,0], [0,1], [0,-1]];
      for (const [dx, dy] of directions) {
        let x = rocketX + dx * (padRadius + 1);
        let y = rocketY + dy * (padRadius + 1);
        // Create narrow walkway if there's land nearby
        let steps = 0;
        while (inB(x, y) && steps < 8) {
          if (get(x, y) === '.') {
            // Found land, create walkway back to launchpad
            let wx = rocketX + dx * (padRadius + 1);
            let wy = rocketY + dy * (padRadius + 1);
            while (wx !== rocketX || wy !== rocketY) {
              if (inB(wx, wy)) set(wx, wy, ',');
              wx -= Math.sign(dx);
              wy -= Math.sign(dy);
            }
            break;
          }
          x += dx; y += dy; steps++;
        }
      }
    }
  }
  if (rocketX===undefined || rocketY===undefined) {
    // pick a shoreline tile by scanning outward from a random row/col
    const coastSide = ['right','left','bottom','top'][Math.floor(rng()*4)] as 'right'|'left'|'bottom'|'top';
    function findShoreOnRow(yy:number, dir:1|-1, startX:number){ let x=startX; while (inB(x,yy) && get(x,yy) !== '~') x+=dir; return inB(x,yy)?x: -1; }
    function findShoreOnCol(xx:number, dir:1|-1, startY:number){ let y=startY; while (inB(xx,y) && get(xx,y) !== '~') y+=dir; return inB(xx,y)?y: -1; }
    for (let tries=0; tries<height && rocketX===undefined; tries++){
      if (coastSide==='right' || coastSide==='left'){
        const y = irand(rng, Math.floor(height*0.2), Math.floor(height*0.8));
        const sx = (coastSide==='right') ? findShoreOnRow(y, 1, Math.floor(width*0.6)) : findShoreOnRow(y, -1, Math.floor(width*0.4));
        if (sx>=0){ 
          const beachX = clampInt(sx + (coastSide==='right'?-1:1),1,width-2); 
          // Ensure rocket location connects to main landmass
          if (isConnectedToLand(beachX, y)) {
            rocketX = beachX; rocketY = y; set(rocketX, rocketY, ','); 
          }
        }
      } else {
        const x = irand(rng, Math.floor(width*0.2), Math.floor(width*0.8));
        const sy = (coastSide==='bottom') ? findShoreOnCol(x, 1, Math.floor(height*0.6)) : findShoreOnCol(x, -1, Math.floor(height*0.4));
        if (sy>=0){ 
          const beachY = clampInt(sy + (coastSide==='bottom'?-1:1),1,height-2); 
          // Ensure rocket location connects to main landmass
          if (isConnectedToLand(x, beachY)) {
            rocketX = x; rocketY = beachY; set(rocketX, rocketY, ','); 
          }
        }
      }
    }
  }
  // Absolute fallback: pick any sand, else any land; as last resort set center to land and place there
  if (rocketX===undefined || rocketY===undefined) {
    outerSand: for (let y=1;y<height-1;y++){
      for (let x=1;x<width-1;x++){
        if (get(x,y)===','){ rocketX=x; rocketY=y; break outerSand; }
      }
    }
  }
  if (rocketX===undefined || rocketY===undefined) {
    outerLand: for (let y=1;y<height-1;y++){
      for (let x=1;x<width-1;x++){
        if (get(x,y)==='.') { rocketX=x; rocketY=y; break outerLand; }
      }
    }
  }
  if (rocketX===undefined || rocketY===undefined) {
    const cx2=Math.floor(width/2), cy2=Math.floor(height/2);
    set(cx2,cy2,'.'); rocketX=cx2; rocketY=cy2;
  }
  // Ensure final rocket placement is on walkable land/sand; if not, nudge to nearest walkable
  if (typeof rocketX==='number' && typeof rocketY==='number'){
    const isWalk = (x:number,y:number)=>{ const t=get(x,y); return t==='.' || t===','; };
    if (!isWalk(rocketX,rocketY)){
      const seen = new Uint8Array(width*height);
      const q:number[] = []; const start = idx(rocketX,rocketY); seen[start]=1; q.push(start);
      const DIRS = [1,-1,width,-width];
      let px=rocketX, py=rocketY; let found=false;
      while (q.length){
        const i=q.shift()!; const x=i%width, y=(i/width)|0;
        if (isWalk(x,y)) { px=x; py=y; found=true; break; }
        for (const d of DIRS){ const ni=i+d; let nx=x, ny=y; if (d===1) nx++; else if (d===-1) nx--; else if (d>0) ny++; else ny--; if (!inB(nx,ny)) continue; if (seen[ni]) continue; seen[ni]=1; q.push(ni); }
      }
      if (found) { rocketX=px; rocketY=py; }
    }
  }

  // 6) Ensure sand borders water
  sandify();

  // 7) Spawn: farthest reachable from rocket on land/sand;
  // enforce a minimum separation when possible to avoid spawns right next to the rocket
  let spawnX= Math.floor(width/2), spawnY = Math.floor(height/2);
  if (typeof rocketX==='number' && typeof rocketY==='number'){
    const isWalk = (x:number,y:number)=>{ const t=get(x,y); return t==='.' || t===','; };
    const dist = floodFillDistances(width, height, isWalk, rocketX, rocketY);
    // dynamic minimum distance threshold in tiles (scaled to map size)
    const minDistTiles = Math.max(18, Math.floor(Math.min(width, height) * 0.22));
    let best=-1, bx=spawnX, by=spawnY;
    let bestFar=-1, bfx=spawnX, bfy=spawnY; // best that satisfies minDistTiles
    for (let y=1;y<height-1;y++) for (let x=1;x<width-1;x++){
      if (!isWalk(x,y)) continue;
      const d = dist[idx(x,y)]; if (d<0) continue;
      const t = get(x,y);
      const open = ((get(x+1,y)===t)?1:0)+((get(x-1,y)===t)?1:0)+((get(x,y+1)===t)?1:0)+((get(x,y-1)===t)?1:0);
      const score = d + (t==='.'?5:0) + (open>=2?3:0);
      // Track overall best
      if (score > best){ best=score; bx=x; by=y; }
      // Track best that meets minimum distance from rocket
      if (d >= minDistTiles && score > bestFar){ bestFar=score; bfx=x; bfy=y; }
    }
    if (bestFar >= 0) { spawnX=bfx; spawnY=bfy; }
    else { spawnX=bx; spawnY=by; }
  }

  
  // --- Connectivity Fix: Ensure rocket is reachable from spawn ---
  if (typeof rocketX === 'number' && typeof rocketY === 'number' &&
      typeof spawnX === 'number' && typeof spawnY === 'number') {
    const isWalk = (x:number,y:number)=>{ const t=get(x,y); return t==='.' || t===','; };
    const dist = floodFillDistances(width, height, isWalk, spawnX, spawnY);
    const idxFlat = (x:number,y:number)=> y*width + x;
    if (dist[idxFlat(rocketX, rocketY)] < 0) {
      // Rocket unreachable -> relocate to farthest reachable walkable
      let best = -1, bx = rocketX, by = rocketY;
      for (let y=1; y<height-1; y++) {
        for (let x=1; x<width-1; x++) {
          if (!isWalk(x,y)) continue;
          const d = dist[idxFlat(x,y)];
          if (d > best) { best = d; bx = x; by = y; }
        }
      }
      if (best >= 0) {
        rocketX = bx; rocketY = by;
      } else {
        // Absolute fallback: set rocket to spawn
        rocketX = spawnX; rocketY = spawnY;
      }
    }
  }


  // 8) Entrance landmark: pick closest town to rocket or spawn
  let entranceX:number|undefined, entranceY:number|undefined;
  if (towns.length){
    const refX = (rocketX ?? spawnX), refY = (rocketY ?? spawnY);
    let best=1e9, pick=towns[0];
    for (const t of towns){ const d2=(t.x-refX)**2+(t.y-refY)**2; if (d2<best){ best=d2; pick=t; } }
    entranceX = pick.x; entranceY = pick.y;
  }

  // 9) Beach decor: shells on sand sometimes; remove other random objects
  for (let y=2;y<height-2;y++){
    for (let x=2;x<width-2;x++){
      const t = get(x,y);
      const r = hash2d(x,y,(seed^0xabcddcba)>>>0);
      if (t===',' && r>0.985) items.push({ x,y, kind:'shell' });
    }
  }

  // 10) Breadcrumb hints removed (no debris/panels)

  // Return
  return { tiles, width, height, rocketX, rocketY, spawnX, spawnY, entranceX, entranceY, items, rooms: [] };
}

function irand(rng: () => number, a: number, b: number) {
  return Math.floor(a + rng() * (b - a + 1));
}

// 2D value noise on an integer lattice with bilinear interpolation
function hash2d(x: number, y: number, seed: number) {
  // x,y are integer lattice coords
  let h = (x * 374761393) ^ (y * 668265263) ^ seed;
  h = (h ^ (h >>> 13)) * 1274126177;
  h ^= h >>> 16;
  // map to [0,1)
  return (h >>> 0) / 4294967296;
}

function valueNoise2D(x: number, y: number, seed: number, scale = 16) {
  const fx = x / scale;
  const fy = y / scale;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const sx = fx - x0;
  const sy = fy - y0;
  const h00 = hash2d(x0, y0, seed);
  const h10 = hash2d(x1, y0, seed);
  const h01 = hash2d(x0, y1, seed);
  const h11 = hash2d(x1, y1, seed);
  const ix0 = h00 + (h10 - h00) * sx;
  const ix1 = h01 + (h11 - h01) * sx;
  return ix0 + (ix1 - ix0) * sy;
}

function fbm2D(x: number, y: number, seed: number, octaves = 4, scale = 32, gain = 0.5, lacunarity = 2.0) {
  let amp = 1.0;
  let freq = 1.0;
  let sum = 0.0;
  let norm = 0.0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2D(x * freq, y * freq, (seed + i * 1013904223) >>> 0, scale);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / (norm || 1);
}

function clampInt(v: number, min: number, max: number) {
  return v < min ? min : v > max ? max : v;
}

// Flood fill distances on walkable '.' tiles
function floodFillDistances(width:number, height:number, isWalkable:(x:number,y:number)=>boolean, sx:number, sy:number) {
  const idx = (x:number,y:number)=>y*width+x;
  const q:number[] = [];
  const dist = new Int32Array(width*height).fill(-1);
  if (sx<0||sy<0||sx>=width||sy>=height) return dist;
  if (!isWalkable(sx,sy)) return dist;
  dist[idx(sx,sy)] = 0; q.push(idx(sx,sy));
  const dirs = [1, -1, width, -width];
  while (q.length) {
    const i = q.shift()!;
    const x = i % width, y = (i/width)|0;
    for (const d of dirs) {
      const ni = i + d;
      let nx=x, ny=y; if (d===1) nx++; else if (d===-1) nx--; else if (d>0) ny++; else ny--;
      if (nx<0||ny<0||nx>=width||ny>=height) continue;
      if (!isWalkable(nx,ny)) continue;
      if (dist[ni] !== -1) continue;
      dist[ni] = dist[i] + 1; q.push(ni);
    }
  }
  return dist;
}

// Ensure all floors are connected by opening minimal doorways in walls
function ensureConnectivity(width:number, height:number, get:(x:number,y:number)=>Tile, set:(x:number,y:number,t:Tile)=>void) {
  // Find any walkable start
  let sx=-1, sy=-1;
  outer: for (let y=0;y<height;y++) for (let x=0;x<width;x++) if (get(x,y)==='.') { sx=x; sy=y; break outer; }
  if (sx<0) return;
  const isWalk = (x:number,y:number)=>get(x,y)==='.';
  let dist = floodFillDistances(width, height, isWalk, sx, sy);
  // Connect remaining components by linking their nearest tile to the main component
  for (;;) {
    let bestWall:{x:number;y:number;px:number;py:number;d:number}|null = null;
    for (let y=1;y<height-1;y++) for (let x=1;x<width-1;x++) {
      if (isWalk(x,y) || get(x,y)!=='#') continue;
      // Check if this wall borders both visited and unvisited walkable areas
      const nbrs = [[1,0],[-1,0],[0,1],[0,-1]] as const;
      let touchesVisited=false, touchesUnvisited=false, px=x, py=y, d=Infinity;
      for (const [dx,dy] of nbrs) {
        const nx=x+dx, ny=y+dy;
        if (!isWalk(nx,ny)) continue;
        const di = dist[ny*width+nx];
        if (di >= 0) { touchesVisited = true; if (di < d) { d=di; px=nx; py=ny; } }
        else touchesUnvisited = true;
      }
      if (touchesVisited && touchesUnvisited) {
        if (!bestWall || d < bestWall.d) bestWall = { x, y, px, py, d };
      }
    }
    if (!bestWall) break;
    set(bestWall.x, bestWall.y, '.'); // punch the minimal door
    dist = floodFillDistances(width, height, isWalk, sx, sy);
  }
}

type Pt = { x: number; y: number };
function dist2(a: Pt, b: Pt) { const dx=a.x-b.x, dy=a.y-b.y; return dx*dx+dy*dy; }

function connectRoomsMST(rooms: { cx:number; cy:number }[], carve: (x:number,y:number)=>void, rng:()=>number) {
  if (rooms.length === 0) return [] as [number,number][];
  const used = new Set<number>();
  const edges: [number, number][] = [];
  used.add(0);
  while (used.size < rooms.length) {
    let bestA = -1, bestB = -1, bestD = Infinity;
    for (const a of used) {
      for (let b = 0; b < rooms.length; b++) {
        if (used.has(b)) continue;
        const d = dist2(rooms[a], rooms[b]);
        if (d < bestD) { bestD = d; bestA = a; bestB = b; }
      }
    }
    if (bestA>=0 && bestB>=0) { edges.push([bestA, bestB]); used.add(bestB); }
    else break;
  }
  // Add a few random extra edges for loops
  for (let k = 0; k < Math.min(3, Math.floor(rooms.length/6)); k++) {
    const a = Math.floor(rng()*rooms.length);
    const b = Math.floor(rng()*rooms.length);
    if (a !== b) edges.push([a,b]);
  }
  // Carve corridors with slight variability
  for (const [ai, bi] of edges) {
    const a = rooms[ai], b = rooms[bi];
    let x = a.cx, y = a.cy;
    const firstHorizontal = rng() < 0.5;
    const widen = (xx:number, yy:number)=>{
      carve(xx,yy);
      if (rng() < 0.35) { carve(xx+1,yy); }
      if (rng() < 0.35) { carve(xx,yy+1); }
    };
    if (firstHorizontal) {
      while (x !== b.cx) { widen(x, y); x += (b.cx > x) ? 1 : -1; }
      while (y !== b.cy) { widen(x, y); y += (b.cy > y) ? 1 : -1; }
    } else {
      while (y !== b.cy) { widen(x, y); y += (b.cy > y) ? 1 : -1; }
      while (x !== b.cx) { widen(x, y); x += (b.cx > x) ? 1 : -1; }
    }
    carve(b.cx, b.cy);
  }
  return edges;
}

// Post-pass: widen doorways on room perimeters where corridors meet rooms.
function widenRoomDoorways(
  rooms: { x:number; y:number; w:number; h:number; cx:number; cy:number }[],
  get:(x:number,y:number)=>Tile,
  set:(x:number,y:number,t:Tile)=>void,
  rng:()=>number,
  width:number,
  height:number
){
  const inB = (x:number,y:number)=> x>=0&&y>=0&&x<width&&y<height;
  // Helper to widen along an edge centered at (x,y)
  const widenAlong = (x:number,y:number, horizontal:boolean, w:number)=>{
    const half = Math.floor((w-1)/2);
    for (let k=-half; k<=half; k++){
      const xx = horizontal ? (x+k) : x;
      const yy = horizontal ? y : (y+k);
      if (!inB(xx,yy)) continue;
      if (get(xx,yy) === '#') set(xx,yy,'.');
    }
  };
  for (const r of rooms){
    // Top edge
    for (let x=r.x; x<r.x+r.w; x++){
      const y = r.y;
      const outsideY = y-1;
      if (outsideY<0) continue;
      if (inB(x,y) && inB(x,outsideY) && get(x,y)==='.' && get(x,outsideY)==='.'){
        const w = (rng()<0.15)?3: (rng()<0.5?2:1);
        widenAlong(x,y,true,w);
      }
    }
    // Bottom edge
    for (let x=r.x; x<r.x+r.w; x++){
      const y = r.y+r.h-1; const outsideY=y+1;
      if (outsideY>=height) continue;
      if (inB(x,y) && inB(x,outsideY) && get(x,y)==='.' && get(x,outsideY)==='.'){
        const w = (rng()<0.15)?3: (rng()<0.5?2:1);
        widenAlong(x,y,true,w);
      }
    }
    // Left edge
    for (let y=r.y; y<r.y+r.h; y++){
      const x = r.x; const outsideX=x-1;
      if (outsideX<0) continue;
      if (inB(x,y) && inB(outsideX,y) && get(x,y)==='.' && get(outsideX,y)==='.'){
        const w = (rng()<0.15)?3: (rng()<0.5?2:1);
        widenAlong(x,y,false,w);
      }
    }
    // Right edge
    for (let y=r.y; y<r.y+r.h; y++){
      const x = r.x+r.w-1; const outsideX=x+1;
      if (outsideX>=width) continue;
      if (inB(x,y) && inB(outsideX,y) && get(x,y)==='.' && get(outsideX,y)==='.'){
        const w = (rng()<0.15)?3: (rng()<0.5?2:1);
        widenAlong(x,y,false,w);
      }
    }
  }
}

export type DungeonOptions = {
  roomCount?: number;
  minRoom?: { w: number; h: number };
  maxRoom?: { w: number; h: number };
  minCenterDist?: number; // minimum distance between room centers
};

export function generateDungeon(width: number, height: number, seed: number, options?: DungeonOptions): Dungeon {
  const rng = mulberry32(seed >>> 0);
  const tiles: Tile[] = new Array(width * height).fill('#');
  const idx = (x: number, y: number) => y * width + x;
  const set = (x: number, y: number, t: Tile) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    tiles[idx(x, y)] = t;
  };
  const get = (x: number, y: number): Tile => tiles[idx(x, y)];

  // Improved room placement with minimum distance between centers
  const rooms: { x: number; y: number; w: number; h: number; cx: number; cy: number }[] = [];
  const roomCount = clampInt(options?.roomCount ?? 35, 8, 120);
  const minW = options?.minRoom?.w ?? 5;
  const minH = options?.minRoom?.h ?? 4;
  const maxW = options?.maxRoom?.w ?? 14;
  const maxH = options?.maxRoom?.h ?? 10;
  const minCenterDist2 = Math.pow(options?.minCenterDist ?? 6, 2);
  let attempts = 0;
  while (rooms.length < roomCount && attempts++ < roomCount * 50) {
    const w = irand(rng, minW, maxW);
    const h = irand(rng, minH, maxH);
    const x = irand(rng, 1, Math.max(1, width - w - 2));
    const y = irand(rng, 1, Math.max(1, height - h - 2));
    const cx = Math.floor(x + w / 2);
    const cy = Math.floor(y + h / 2);
    // keep rooms reasonably spaced by center distance
    let ok = true;
    for (const r of rooms) {
      const dx = r.cx - cx, dy = r.cy - cy;
      if (dx*dx + dy*dy < minCenterDist2) { ok = false; break; }
      // also prevent bounding box overlap with 1-tile padding
      if (x < r.x + r.w + 1 && x + w + 1 > r.x && y < r.y + r.h + 1 && y + h + 1 > r.y) { ok = false; break; }
    }
    if (!ok) continue;
    // carve room
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++) set(xx, yy, '.');
    rooms.push({ x, y, w, h, cx, cy });
  }

  // Connect rooms via MST + a few loops
  connectRoomsMST(rooms.map(r=>({cx:r.cx, cy:r.cy})), (x,y)=>set(x,y,'.'), rng);
  // Vary doorway widths between rooms for a more organic feel
  widenRoomDoorways(rooms, get, set, rng, width, height);

  // Ensure at least one room exists
  if (rooms.length === 0) {
    const w = 10, h = 6;
    const x = Math.max(1, Math.floor(width / 2 - w / 2));
    const y = Math.max(1, Math.floor(height / 2 - h / 2));
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++) set(xx, yy, '.');
  }

  // Ensure connectivity among floors
  ensureConnectivity(width, height, get, set);

  return { tiles, width, height, rooms };
}

// Generate a coastal city: ocean with an island, buildings, simple roads, and a small maze
export type CoastalOptions = {
  islandScale?: number; // larger = smoother/larger island
  beachWidth?: number;
  buildingCount?: number;
};

export function generateCoastalCity(width: number, height: number, seed: number, options?: CoastalOptions): Dungeon {
  const rng = mulberry32(seed >>> 0);
  const tiles: Tile[] = new Array(width * height).fill('~');
  const items: { x:number; y:number; kind: WorldItemKind }[] = [];
  const idx = (x: number, y: number) => y * width + x;
  const set = (x: number, y: number, t: Tile) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    tiles[idx(x, y)] = t;
  };
  const get = (x: number, y: number): Tile => tiles[idx(x, y)];

  // 1) Island via fBm noise modulated by radial falloff
  const cx = Math.floor(width * 0.5);
  const cy = Math.floor(height * 0.55);
  const scale = options?.islandScale ?? 36;
  const beachW = clampInt(options?.beachWidth ?? 3, 1, 8);
  const islandSeed = (seed ^ 0x9e3779b9) >>> 0;
  // normalized radius field centered near c
  const maxR = Math.min(width, height) * 0.42;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);
      const falloff = 1.0 - (r / maxR);
      const n = fbm2D(x, y, islandSeed, 4, scale, 0.5, 2.0);
      // shape: land when noise+falloff clears threshold
      const v = n * 0.7 + falloff * 0.9; // weight toward center
      if (v > 0.55) {
        // beach band near water edge using gradient of v
        if (v < 0.62) set(x, y, ',');
        else set(x, y, '.');
      }
    }
  }

  // 2) Carve a simple harbor inlet
  const inletY = Math.floor(height * 0.6);
  const inletW = Math.max(6, Math.floor(width * 0.08));
  for (let x = cx - inletW; x <= cx + inletW; x++) {
    for (let y = inletY; y < height; y++) {
      set(x, y, '~');
    }
  }
  // Reinforce sand around coastline near inlet
  for (let y = inletY - 3; y < inletY + 1; y++) {
    for (let x = cx - inletW - 3; x <= cx + inletW + 3; x++) {
      if (get(x, y) === '.') set(x, y, ',');
    }
  }

  // Helper: place rectangle if all within land (not water)
  function placeRect(x: number, y: number, w: number, h: number, wall: Tile, floor: Tile) {
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++)
        if (get(xx, yy) === '~') return false;
    // Walls
    for (let xx = x; xx < x + w; xx++) { set(xx, y, wall); set(xx, y + h - 1, wall); }
    for (let yy = y; yy < y + h; yy++) { set(x, yy, wall); set(x + w - 1, yy, wall); }
    // Floor
    for (let yy = y + 1; yy < y + h - 1; yy++)
      for (let xx = x + 1; xx < x + w - 1; xx++) set(xx, yy, floor);
    return true;
  }

  // 3) Scatter buildings on land
  const buildings: { x: number; y: number; w: number; h: number; cx: number; cy: number; kind: 'maze'|'hall'|'divided' }[] = [];
  const bcount = clampInt(options?.buildingCount ?? 22, 8, 80);
  let tries = 0;
  while (buildings.length < bcount && tries++ < bcount * 20) {
    const w = irand(rng, 6, 12);
    const h = irand(rng, 5, 10);
    const x = irand(rng, 2, width - w - 3);
    const y = irand(rng, 2, Math.floor(height * 0.75) - h - 2);
    // ensure land presence and some spacing
    let ok = true;
    for (let yy = y - 1; yy < y + h + 1 && ok; yy++)
      for (let xx = x - 1; xx < x + w + 1 && ok; xx++)
        if (xx < 0 || yy < 0 || xx >= width || yy >= height || get(xx, yy) === '~') ok = false;
    if (!ok) continue;
    // avoid overlap
    for (const b of buildings) {
      if (x < b.x + b.w + 1 && x + w + 1 > b.x && y < b.y + b.h + 1 && y + h + 1 > b.y) { ok = false; break; }
    }
    if (!ok) continue;
    // Build shell; interior will be carved as a maze
    placeRect(x, y, w, h, '#', '#');
    const cx = Math.floor(x + w / 2), cy = Math.floor(y + h / 2);
    const r = rng();
    const kind: 'maze'|'hall'|'divided' = r < 0.55 ? 'maze' : (r < 0.75 ? 'hall' : 'divided');
    buildings.push({ x, y, w, h, cx, cy, kind });
  }

  // 4) Road network: harbor avenue + loose grid; then connect buildings to nearest roads
  // Harbor avenue slightly above inlet
  const avenueY = clampInt(inletY - Math.floor(height*0.06), 2, height-3);
  for (let x=1; x<width-1; x++) if (get(x, avenueY) !== '~') set(x, avenueY, '.');
  // Vertical spines every ~N tiles across island mass
  const spacing = Math.max(6, Math.floor(width * 0.08));
  for (let sx = Math.max(2, cx - spacing*2); sx <= Math.min(width-3, cx + spacing*2); sx += spacing) {
    // carve downwards until water
    for (let y=2;y<height-2;y++) if (get(sx, y) !== '~') set(sx, y, '.');
  }
  // Snap building centers to nearest road by carving L-corridors
  const isRoadOrLand = (x:number,y:number)=>{ const t=get(x,y); return t!== '~'; };
  const carveRoad = (x:number,y:number)=>{ if (get(x,y) !== '#') set(x,y,'.'); };
  for (const b of buildings) {
    // find nearest road tile along axis-aligned search
    let best:{x:number;y:number;d:number}|null=null;
    // sample along horizontal and vertical rays from building center
    for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]] as const) {
      let x=b.cx, y=b.cy, d=0;
      while (x>1 && y>1 && x<width-2 && y<height-2) {
        if (get(x,y) === '.') { best = (!best || d<best.d) ? {x,y,d} : best; break; }
        x+=dx; y+=dy; d++;
      }
    }
    if (best) {
      let x=b.cx, y=b.cy;
      while (x !== best.x) { if (isRoadOrLand(x,y)) carveRoad(x,y); x += (best.x>x)?1:-1; }
      while (y !== best.y) { if (isRoadOrLand(x,y)) carveRoad(x,y); y += (best.y>y)?1:-1; }
      carveRoad(best.x,best.y);
    }
  }

  // 5) For every building, carve interior per kind and ensure at least one door
  const openMazeInBuilding = (bx:number, by:number, bw:number, bh:number) => {
    // Maze grid inside building bounds with walls kept as '#'
    const cellW = Math.floor((bw - 1) / 2);
    const cellH = Math.floor((bh - 1) / 2);
    if (cellW <= 0 || cellH <= 0) return;
    const visited = new Array(cellW * cellH).fill(false);
    const cidx = (x: number, y: number) => y * cellW + x;
    const stack: { x: number; y: number }[] = [];
    const start = { x: irand(rng, 0, cellW - 1), y: irand(rng, 0, cellH - 1) };
    stack.push(start); visited[cidx(start.x, start.y)] = true;
    const dirs = [ [1,0], [-1,0], [0,1], [0,-1] ] as const;
    const shuffle = <T,>(arr: T[]) => { for (let i=arr.length-1;i>0;i--){ const j=Math.floor(rng()*(i+1)); [arr[i],arr[j]]=[arr[j],arr[i]]; } };
    const carve = (gx: number, gy: number) => set(bx + gx, by + gy, '.');
    carve(1 + start.x * 2, 1 + start.y * 2);
    while (stack.length) {
      const cur = stack[stack.length - 1];
      const options: { nx: number; ny: number; dx: number; dy: number }[] = [];
      for (const [dx, dy] of dirs) {
        const nx = cur.x + dx, ny = cur.y + dy;
        if (nx >= 0 && ny >= 0 && nx < cellW && ny < cellH && !visited[cidx(nx, ny)]) {
          options.push({ nx, ny, dx, dy });
        }
      }
      if (options.length === 0) { stack.pop(); continue; }
      shuffle(options);
      const pick = options[0];
      const gx = 1 + cur.x * 2, gy = 1 + cur.y * 2;
      const gnx = 1 + pick.nx * 2, gny = 1 + pick.ny * 2;
      carve(gx, gy);
      carve(gx + pick.dx, gy + pick.dy);
      carve(gnx, gny);
      visited[cidx(pick.nx, pick.ny)] = true;
      stack.push({ x: pick.nx, y: pick.ny });
    }
  };
  const openHallInBuilding = (bx:number, by:number, bw:number, bh:number) => {
    for (let yy = by+1; yy < by + bh - 1; yy++)
      for (let xx = bx+1; xx < bx + bw - 1; xx++) set(xx, yy, '.');
  };
  const dividedInBuilding = (bx:number, by:number, bw:number, bh:number) => {
    // Recursive division: place a wall splitting larger rectangles and add a gap
    const stack = [{ x: bx+1, y: by+1, w: bw-2, h: bh-2 }];
    while (stack.length) {
      const r = stack.pop()!;
      if (r.w < 5 || r.h < 5) {
        for (let yy=r.y; yy<r.y+r.h; yy++) for (let xx=r.x; xx<r.x+r.w; xx++) set(xx,yy,'.');
        continue;
      }
      const splitH = r.w < r.h ? true : (r.w === r.h ? rng()<0.5 : false);
      if (splitH) {
        const wy = r.y + irand(rng, 2, r.h-3);
        for (let xx=r.x; xx<r.x+r.w; xx++) set(xx, wy, '#');
        // gap
        const gx = r.x + irand(rng, 1, r.w-2);
        set(gx, wy, '.');
        stack.push({ x:r.x, y:r.y, w:r.w, h:wy-r.y });
        stack.push({ x:r.x, y:wy+1, w:r.w, h:r.y+r.h - (wy+1) });
      } else {
        const wx = r.x + irand(rng, 2, r.w-3);
        for (let yy=r.y; yy<r.y+r.h; yy++) set(wx, yy, '#');
        const gy = r.y + irand(rng, 1, r.h-2);
        set(wx, gy, '.');
        stack.push({ x:r.x, y:r.y, w:wx-r.x, h:r.h });
        stack.push({ x:wx+1, y:r.y, w:r.x+r.w - (wx+1), h:r.h });
      }
    }
  };
  for (const b of buildings) {
    if (b.kind === 'maze') openMazeInBuilding(b.x, b.y, b.w, b.h);
    else if (b.kind === 'hall') openHallInBuilding(b.x, b.y, b.w, b.h);
    else dividedInBuilding(b.x, b.y, b.w, b.h);
    // Populate simple furniture inside buildings sparsely
    for (let yy=b.y+1; yy<b.y+b.h-1; yy++){
      for (let xx=b.x+1; xx<b.x+b.w-1; xx++){
        if (get(xx,yy) !== '.') continue;
        const r = rng();
        if (r < 0.01) items.push({ x: xx, y: yy, kind: 'table' });
        else if (r < 0.02) items.push({ x: xx, y: yy, kind: 'bed' });
        else if (r < 0.03) items.push({ x: xx, y: yy, kind: 'plant' });
        else if (r < 0.05) items.push({ x: xx, y: yy, kind: 'crate' });
      }
    }
  }

  // 6) Add doors where roads touch building walls to guarantee connectivity
  const roadAdjacent = (x:number,y:number)=>{
    return (get(x+1,y)==='.' || get(x-1,y)==='.' || get(x,y+1)==='.' || get(x,y-1)==='.');
  };
  for (const b of buildings) {
    const candidates: {x:number;y:number}[] = [];
    for (let xx=b.x; xx<b.x+b.w; xx++){
      // top and bottom walls
      if (get(xx, b.y)==='#' && roadAdjacent(xx,b.y)) candidates.push({x:xx,y:b.y});
      if (get(xx, b.y+b.h-1)==='#' && roadAdjacent(xx,b.y+b.h-1)) candidates.push({x:xx,y:b.y+b.h-1});
    }
    for (let yy=b.y; yy<b.y+b.h; yy++){
      // left and right walls
      if (get(b.x, yy)==='#' && roadAdjacent(b.x,yy)) candidates.push({x:b.x,y:yy});
      if (get(b.x+b.w-1, yy)==='#' && roadAdjacent(b.x+b.w-1,yy)) candidates.push({x:b.x+b.w-1,y:yy});
    }
    if (candidates.length) {
      const pick = candidates[Math.floor(rng()*candidates.length)];
      set(pick.x, pick.y, '.');
      // also ensure the immediate interior behind door is open
      let ix=pick.x, iy=pick.y;
      if (pick.x === b.x) ix = pick.x+1; else if (pick.x === b.x+b.w-1) ix = pick.x-1;
      if (pick.y === b.y) iy = pick.y+1; else if (pick.y === b.y+b.h-1) iy = pick.y-1;
      set(ix, iy, '.');
    }
  }

  // 6) Embed a dungeon region on the same map: choose an inland entrance and carve a maze/rooms area
  // Compute a simple coast distance to place entrance inland
  function coastDist(x:number,y:number, rMax=12){
    if (get(x,y) === '~') return 0;
    let best = rMax+1;
    for (let r=1; r<=rMax; r++){
      for (let dy=-r; dy<=r; dy++){
        const yy = y+dy; if (yy<0||yy>=height) continue;
        const xx1 = x-r, xx2 = x+r;
        if (xx1>=0 && xx1<width && get(xx1,yy)==='~') return r;
        if (xx2>=0 && xx2<width && get(xx2,yy)==='~') return r;
      }
      for (let dx=-r+1; dx<=r-1; dx++){
        const xx = x+dx; if (xx<0||xx>=width) continue;
        const yy1 = y-r, yy2 = y+r;
        if (yy1>=0 && yy1<height && get(xx,yy1)==='~') return r;
        if (yy2>=0 && yy2<height && get(xx,yy2)==='~') return r;
      }
    }
    return best;
  }
  let entranceX = cx, entranceY = Math.max(2, avenueY-3);
  let bestCD = -1;
  for (let y=2; y<Math.floor(height*0.8); y+=2){
    for (let x=2; x<width-2; x+=2){
      if (get(x,y) !== '.') continue;
      const cd = coastDist(x,y, 14);
      if (cd > bestCD) { bestCD = cd; entranceX = x; entranceY = y; }
    }
  }
  // Dungeon bounding rect centered near entrance
  const dW = clampInt(Math.floor(Math.min(width, height) * 0.28), 20, 44);
  const dH = clampInt(Math.floor(Math.min(width, height) * 0.26), 18, 40);
  let dx0 = clampInt(entranceX - Math.floor(dW*0.4), 2, width - dW - 2);
  let dy0 = clampInt(entranceY - Math.floor(dH*0.4), 2, height - dH - 2);
  // Prepare dungeon area: solid walls
  for (let y=dy0; y<dy0+dH; y++) for (let x=dx0; x<dx0+dW; x++) set(x,y,'#');
  // Carve rooms within rect using MST corridors
  const dRooms: { x:number;y:number;w:number;h:number;cx:number;cy:number }[] = [];
  const dCount = 16 + Math.floor(rng()*10);
  let dTries = 0;
  while (dRooms.length < dCount && dTries++ < dCount*40) {
    const w = irand(rng, 4, 9);
    const h = irand(rng, 3, 7);
    const x = irand(rng, dx0+1, dx0 + dW - w - 2);
    const y = irand(rng, dy0+1, dy0 + dH - h - 2);
    let ok = true;
    for (const r of dRooms) {
      if (x < r.x + r.w + 1 && x + w + 1 > r.x && y < r.y + r.h + 1 && y + h + 1 > r.y) { ok=false; break; }
    }
    if (!ok) continue;
    for (let yy=y; yy<y+h; yy++) for (let xx=x; xx<x+w; xx++) set(xx,yy,'.');
    const cxr = Math.floor(x + w/2), cyr = Math.floor(y + h/2);
    dRooms.push({ x, y, w, h, cx: cxr, cy: cyr });
  }
  connectRoomsMST(dRooms.map(r=>({cx:r.cx, cy:r.cy})), (x,y)=>set(x,y,'.'), rng);
  widenRoomDoorways(dRooms, get, set, rng, width, height);
  // Connect entrance to nearest room center with corridor
  if (dRooms.length) {
    let bestI = 0; let bestDist = Infinity;
    for (let i=0;i<dRooms.length;i++){ const r=dRooms[i]; const d=dist2({x:entranceX,y:entranceY},{x:r.cx,y:r.cy}); if (d<bestDist){bestDist=d;bestI=i;} }
    const target = dRooms[bestI];
    let x=entranceX, y=entranceY;
    // Ensure the doorway cell is open
    set(x,y,'.');
    while (x !== target.cx) { set(x,y,'.'); x += (target.cx>x)?1:-1; }
    while (y !== target.cy) { set(x,y,'.'); y += (target.cy>y)?1:-1; }
  }
  // Place some torches on dungeon walls near floors
  for (let y=dy0; y<dy0+dH; y++){
    for (let x=dx0; x<dx0+dW; x++){
      if (get(x,y) !== '#') continue;
      // adjacent to floor?
      if (get(x+1,y)==='.' || get(x-1,y)==='.' || get(x,y+1)==='.' || get(x,y-1)==='.'){
        if (rng() < 0.01) items.push({ x, y, kind: 'torch' });
      }
    }
  }
  // Scatter overworld decor (trees, rocks, flowers) on grass outside dungeon rect
  for (let y=2; y<height-2; y++){
    for (let x=2; x<width-2; x++){
      const t = get(x,y);
      if (t !== '.') continue;
      if (x>=dx0 && x<dx0+dW && y>=dy0 && y<dy0+dH) continue; // skip dungeon interior
      const r = rng();
      if (r < 0.007) items.push({ x, y, kind: 'tree' });
      else if (r < 0.012) items.push({ x, y, kind: 'rock' });
      else if (r < 0.018) items.push({ x, y, kind: 'flower' });
    }
  }

  // 7) Place rocket deep inside the dungeon (farthest from entrance within walkable area)
  let rocketX: number | undefined;
  let rocketY: number | undefined;
  {
    const isWalk = (x:number,y:number)=>get(x,y)==='.';
    const dist = floodFillDistances(width, height, isWalk, entranceX, entranceY);
    let best = -1;
    for (let y=dy0; y<dy0+dH; y++){
      for (let x=dx0; x<dx0+dW; x++){
        if (!isWalk(x,y)) continue;
        const di = dist[y*width+x];
        if (di > best) { best = di; rocketX = x; rocketY = y; }
      }
    }
  }

  // 8) Final connectivity pass
  ensureConnectivity(width, height, get, set);

  return { tiles, width, height, rocketX, rocketY, buildings, entranceX, entranceY, items };
}

// New: Adventure world generator — Nethack-like dungeon connected to a coastal shore with a party + rocket.
export function generateAdventureWorld(width: number, height: number, seed: number): Dungeon {
  // Use the new biome generator and return early.
  return generateBiomeWorld(width, height, seed);
  // Legacy code below is retained but unreachable; kept for reference during iteration.
  const rng = mulberry32(seed >>> 0);
  const tiles: Tile[] = new Array(width * height).fill('#');
  const idx = (x: number, y: number) => y * width + x;
  const set = (x: number, y: number, t: Tile) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    tiles[idx(x, y)] = t;
  };
  const get = (x: number, y: number): Tile => tiles[idx(x, y)];
  const items: { x:number; y:number; kind: WorldItemKind }[] = [];

  // 1) Dungeon on left ~60%
  const dungeonMargin = 2;
  const dungeonW = Math.floor(width * 0.6);
  const dungeonRect = { x: dungeonMargin, y: dungeonMargin, w: dungeonW - dungeonMargin*2, h: height - dungeonMargin*2 };
  const rooms: { x:number; y:number; w:number; h:number; cx:number; cy:number }[] = [];
  const maxRooms = 42;
  let tries = 0;
  while (rooms.length < maxRooms && tries++ < maxRooms * 60) {
    const rw = irand(rng, 4, 12);
    const rh = irand(rng, 3, 9);
    const rx = irand(rng, dungeonRect.x + 1, dungeonRect.x + dungeonRect.w - rw - 1);
    const ry = irand(rng, dungeonRect.y + 1, dungeonRect.y + dungeonRect.h - rh - 1);
    let ok = true;
    for (const r of rooms) {
      if (rx < r.x + r.w + 1 && rx + rw + 1 > r.x && ry < r.y + r.h + 1 && ry + rh + 1 > r.y) { ok=false; break; }
    }
    if (!ok) continue;
    for (let y=ry; y<ry+rh; y++) for (let x=rx; x<rx+rw; x++) set(x,y,'.');
    const cx = Math.floor(rx + rw/2), cy = Math.floor(ry + rh/2);
    rooms.push({ x:rx, y:ry, w:rw, h:rh, cx, cy });
  }
  if (rooms.length === 0) {
    const rx = Math.floor(dungeonRect.x + dungeonRect.w/2 - 5);
    const ry = Math.floor(dungeonRect.y + dungeonRect.h/2 - 3);
    for (let y=0;y<6;y++) for (let x=0;x<10;x++) set(rx+x, ry+y, '.');
    rooms.push({ x: rx, y: ry, w: 10, h: 6, cx: rx+5, cy: ry+3 });
  }
  connectRoomsMST(rooms.map(r=>({cx:r.cx, cy:r.cy})), (x,y)=>set(x,y,'.'), rng);

  // Add a maze overlay inside dungeon bounds to create more winding corridors
  (function carveMazeInDungeon(){
    const rx0 = dungeonRect.x + 1, ry0 = dungeonRect.y + 1;
    const rx1 = dungeonRect.x + dungeonRect.w - 2, ry1 = dungeonRect.y + dungeonRect.h - 2;
    const visited = new Set<number>();
    const key = (x:number,y:number)=> y*width + x;
    const dirs = [ [2,0], [-2,0], [0,2], [0,-2] ] as const;
    const shuffle = <T,>(arr:T[])=>{ for(let i=arr.length-1;i>0;i--){ const j=Math.floor(rng()*(i+1)); const t=arr[i]; arr[i]=arr[j]; arr[j]=t; } };
    const carveBetween = (x0:number,y0:number,x1:number,y1:number)=>{ set(x0,y0,'.'); set(x1,y1,'.'); set((x0+x1)>>1, (y0+y1)>>1, '.'); };
    const stack: {x:number;y:number}[] = [];
    const tryStart = (sx:number, sy:number)=>{
      if (sx<rx0||sy<ry0||sx>rx1||sy>ry1) return;
      if ((sx&1)===0 || (sy&1)===0) return; // odd cells only
      if (get(sx,sy) !== '#') return; // don't overwrite rooms/corridors
      const k = key(sx,sy); if (visited.has(k)) return;
      visited.add(k); set(sx,sy,'.'); stack.push({x:sx,y:sy});
      while (stack.length){
        const cur = stack[stack.length-1];
        const options: {nx:number; ny:number}[] = [];
        for (const [dx,dy] of dirs){
          const nx = cur.x + dx, ny = cur.y + dy;
          if (nx<rx0||ny<ry0||nx>rx1||ny>ry1) continue;
          if (get(nx,ny) !== '#') continue;
          const kk = key(nx,ny); if (visited.has(kk)) continue;
          options.push({nx,ny});
        }
        if (!options.length) { stack.pop(); continue; }
        shuffle(options);
        const pick = options[0];
        carveBetween(cur.x, cur.y, pick.nx, pick.ny);
        visited.add(key(pick.nx,pick.ny));
        stack.push({x:pick.nx,y:pick.ny});
      }
    };
    for (let y=ry0; y<=ry1; y+=2){
      for (let x=rx0; x<=rx1; x+=2){ tryStart(x,y); }
    }
  })();

  // Extra guarantee: ensure every room center is connected inside the dungeon rect
  const rectIdx = (x:number,y:number)=>y*width+x;
  const inRect = (x:number,y:number)=> x>=dungeonRect.x && y>=dungeonRect.y && x<dungeonRect.x+dungeonRect.w && y<dungeonRect.y+dungeonRect.h;
  const bfsFrom = (sx:number,sy:number)=>{
    const dist = new Int32Array(width*height).fill(-1);
    if (!inRect(sx,sy) || get(sx,sy) !== '.') return dist;
    const q:number[] = [];
    dist[rectIdx(sx,sy)] = 0; q.push(rectIdx(sx,sy));
    const dirs = [1,-1,width,-width];
    while (q.length){
      const i=q.shift()!; const x=i%width, y=(i/width)|0;
      for (const d of dirs){
        const ni=i+d; let nx=x, ny=y; if(d===1)nx++; else if(d===-1)nx--; else if(d>0)ny++; else ny--;
        if (!inRect(nx,ny)) continue;
        if (get(nx,ny) !== '.') continue;
        if (dist[ni] !== -1) continue;
        dist[ni] = dist[i] + 1; q.push(ni);
      }
    }
    return dist;
  };
  const connectCenters = () => {
    if (!rooms.length) return;
    let dist = bfsFrom(rooms[0].cx, rooms[0].cy);
    const connected = new Set<number>();
    const centerIdx = (x:number,y:number)=>rectIdx(x,y);
    connected.add(centerIdx(rooms[0].cx, rooms[0].cy));
    for (let pass=0; pass<rooms.length; pass++){
      let madeProgress = false;
      for (let i=1;i<rooms.length;i++){
        const c = rooms[i];
        const ci = centerIdx(c.cx, c.cy);
        if (connected.has(ci)) continue;
        if (dist[ci] !== -1) { connected.add(ci); continue; }
        // Not connected: carve a simple L-corridor to nearest connected center
        let bestJ = 0; let bestD = Infinity;
        for (let j=0;j<rooms.length;j++){
          const r = rooms[j]; const ri = centerIdx(r.cx, r.cy); if (!connected.has(ri)) continue;
          const d2 = dist2({x:c.cx,y:c.cy},{x:r.cx,y:r.cy}); if (d2 < bestD) { bestD = d2; bestJ = j; }
        }
        const t = rooms[bestJ];
        let x=c.cx, y=c.cy;
        const carveCell = (xx:number,yy:number)=>{ if (inRect(xx,yy)) set(xx,yy,'.'); };
        while (x !== t.cx) { carveCell(x,y); x += (t.cx>x)?1:-1; }
        while (y !== t.cy) { carveCell(x,y); y += (t.cy>y)?1:-1; }
        carveCell(t.cx,t.cy);
        madeProgress = true;
        dist = bfsFrom(rooms[0].cx, rooms[0].cy);
        connected.add(ci);
      }
      if (!madeProgress) break;
    }
  };
  connectCenters();
  // Widen dungeon room doorways slightly for variety and to connect rooms to the maze
  widenRoomDoorways(rooms, get, set, rng, width, height);
  // Variety: carve occasional alcoves off corridors inside dungeon bounds
  for (let y=dungeonRect.y+1; y<dungeonRect.y+dungeonRect.h-1; y++){
    for (let x=dungeonRect.x+1; x<dungeonRect.x+dungeonRect.w-1; x++){
      if (get(x,y) !== '#') continue;
      const n = (get(x+1,y)==='.'?1:0) + (get(x-1,y)==='.'?1:0) + (get(x,y+1)==='.'?1:0) + (get(x,y-1)==='.'?1:0);
      if (n === 1 && rng() < 0.06) set(x,y,'.');
    }
  }
  // Pick a good spawn near the first room center with open neighbors
  let spawnX = rooms[0].cx, spawnY = rooms[0].cy;
  const hasOpenNeighbors = (x:number,y:number)=>{
    let open=0; if (get(x+1,y)==='.') open++; if (get(x-1,y)==='.') open++; if (get(x,y+1)==='.') open++; if (get(x,y-1)==='.') open++; return open>=2;
  };
  outerSpawn: for (let rad=0; rad<6; rad++){
    for (let dy=-rad; dy<=rad; dy++){
      for (let dx=-rad; dx<=rad; dx++){
        const sx = rooms[0].cx + dx, sy = rooms[0].cy + dy;
        if (sx<dungeonRect.x||sy<dungeonRect.y||sx>=dungeonRect.x+dungeonRect.w||sy>=dungeonRect.y+dungeonRect.h) continue;
        if (get(sx,sy) !== '.') continue;
        if (!hasOpenNeighbors(sx,sy)) continue;
        spawnX = sx; spawnY = sy; break outerSpawn;
      }
    }
  }
  // torches on corridor walls
  for (let y=dungeonRect.y; y<dungeonRect.y+dungeonRect.h; y++){
    for (let x=dungeonRect.x; x<dungeonRect.x+dungeonRect.w; x++){
      if (get(x,y) !== '#') continue;
      if (get(x+1,y)==='.' || get(x-1,y)==='.' || get(x,y+1)==='.' || get(x,y-1)==='.'){
        if (rng() < 0.006) items.push({ x, y, kind: 'torch' });
      }
    }
  }

  // 2) Pick special room far from start; carve tunnel to coast
  const start = rooms[0];
  let special = rooms[0]; let bestD2 = -1;
  for (const r of rooms){ const d=dist2({x:r.cx,y:r.cy},{x:start.cx,y:start.cy}); if (d>bestD2){bestD2=d; special=r;} }
  // Choose a coast side based on seed (uniform over 4 sides)
  const sides = ['right','left','top','bottom'] as const;
  const coastSide = sides[Math.floor(rng()*sides.length)];
  let entranceX = special.cx, entranceY = special.cy;
  // Carve a meandering tunnel toward the coast side (less straight than L-corridor)
  const meander = (tx:number, ty:number, toward:'right'|'left'|'bottom'|'top')=>{
    let x = tx, y = ty;
    const maxSteps = Math.floor(Math.max(width, height) * 5);
    const targetX = Math.floor(width * (toward==='right'?0.65: (toward==='left'?0.35: 0.5)));
    const targetY = Math.floor(height * (toward==='bottom'?0.65: (toward==='top'?0.35: 0.5)));
    const inRect = (xx:number,yy:number)=> xx>=dungeonRect.x && yy>=dungeonRect.y && xx<dungeonRect.x+dungeonRect.w && yy<dungeonRect.y+dungeonRect.h;
    let steps=0;
    while (steps++ < maxSteps) {
      set(x,y,'.');
      if (rng() < 0.2) { if (toward==='right' || toward==='left') set(x, y + (rng()<0.5?-1:1), '.'); else set(x + (rng()<0.5?-1:1), y, '.'); }
      // stop when we reach target band or exit dungeon rect
      if ((toward==='right' && x >= targetX) || (toward==='left' && x <= targetX) || (toward==='bottom' && y >= targetY) || (toward==='top' && y <= targetY)) break;
      // choose step with bias toward target
      const choices: {dx:number;dy:number;w:number}[] = [];
      const dx = Math.sign((toward==='right'?1:(toward==='left'?-1:0)));
      const dy = Math.sign((toward==='bottom'?1:(toward==='top'?-1:0)));
      if (dx!==0) choices.push({dx,dy:0,w:0.6});
      if (dy!==0) choices.push({dx:0,dy,w:0.6});
      // lateral wiggles
      choices.push({dx: (rng()<0.5?-1:1), dy:0, w:0.2});
      choices.push({dx:0, dy:(rng()<0.5?-1:1), w:0.2});
      // pick a weighted direction
      let r = rng(), pick = {dx:0,dy:0,w:0};
      for (const c of choices){ if ((r -= c.w) <= 0) { pick=c; break; } }
      const nx = x + pick.dx, ny = y + pick.dy;
      if (nx>1 && ny>1 && nx<width-2 && ny<height-2 && inRect(nx,ny)) { x=nx; y=ny; }
    }
    return {x,y};
  };
  if (coastSide === 'right') { const p = meander(entranceX, entranceY, 'right'); entranceX = p.x; entranceY = p.y; }
  else if (coastSide === 'left') { const p = meander(entranceX, entranceY, 'left'); entranceX = p.x; entranceY = p.y; }
  else if (coastSide === 'bottom') { const p = meander(entranceX, entranceY, 'bottom'); entranceX = p.x; entranceY = p.y; }
  else { const p = meander(entranceX, entranceY, 'top'); entranceX = p.x; entranceY = p.y; }

  // Rocket location will be chosen near the coastline/beach in the coast step
  let rocketX: number | undefined;
  let rocketY: number | undefined;

  // 3) Coast region with wavy shore and inland land, orientation-aware
  const waveSeed = (seed ^ 0x85ebca6b) >>> 0;
  const inDungeon = (xx:number,yy:number)=> (xx>=dungeonRect.x && xx<dungeonRect.x+dungeonRect.w && yy>=dungeonRect.y && yy<dungeonRect.y+dungeonRect.h);
  if (coastSide === 'right') {
    const coastX0 = Math.floor(width * 0.62);
    for (let yy=0; yy<height; yy++) for (let xx=coastX0; xx<width; xx++) set(xx, yy, '~');
    for (let yy=1; yy<height-1; yy++) {
      const offset = Math.floor(3 * Math.sin(yy * 0.13) + 2 * (valueNoise2D(0, yy, waveSeed, 8) - 0.5));
      const shore = coastX0 + 2 + offset;
      const sandA = Math.max(0, shore - 5);
      const sandB = Math.min(width-1, shore + 1);
      // wider sand band near shore (outside dungeon only)
      for (let xx=sandA; xx<=sandB; xx++) if (!inDungeon(xx,yy)) set(xx, yy, ',');
      // inland land fill up to sand band
      for (let xx=1; xx<sandA; xx++) if (!inDungeon(xx,yy) && get(xx,yy) !== '#') set(xx, yy, '.');
    }
    // Connect tunnel to beach and place rocket
    const shoreXForY = (yy:number)=>{ let x=coastX0; while (x<width && get(x,yy) !== '~') x++; return x; };
    const beachX = Math.max(1, shoreXForY(entranceY) - 1);
    // Fallback: if rocket not yet placed in dungeon, place on beach
    if (rocketX === undefined || rocketY === undefined) {
      rocketX = beachX; rocketY = entranceY; const rt = get(rocketX, rocketY); if (rt !== ',') set(rocketX, rocketY, ',');
    }
    // Shoreline decor along land edge
    for (let yy=1; yy<height-1; yy++){
      const shore = shoreXForY(yy);
      const lx = Math.max(1, shore - 2);
      const place = (x:number,y:number,kind:WorldItemKind, p:number)=>{ if (get(x,y) !== '~' && rng() < p) items.push({ x, y, kind }); };
      // Prefer sand-specific items nearest shore
      place(lx, yy, (rng()<0.5 ? 'shell':'starfish'), 0.05);
      place(lx-1, yy, 'driftwood', 0.02);
      place(lx-2, yy, 'pebble', 0.03);
      place(lx-1, yy, 'flower', 0.02);
      place(lx-3, yy, 'plant', 0.02);
    }
  } else if (coastSide === 'left') {
    const coastX0 = Math.floor(width * 0.38);
    for (let yy=0; yy<height; yy++) for (let xx=0; xx<coastX0; xx++) set(xx, yy, '~');
    for (let yy=1; yy<height-1; yy++) {
      const offset = Math.floor(3 * Math.sin(yy * 0.13) + 2 * (valueNoise2D(0, yy, waveSeed, 8) - 0.5));
      const shore = coastX0 - 2 - offset;
      const sandA = Math.max(0, shore - 1);
      const sandB = Math.min(width-1, shore + 5);
      for (let xx=sandA; xx<=sandB; xx++) if (!inDungeon(xx,yy)) set(xx, yy, ',');
      for (let xx=sandB+1; xx<width-1; xx++) if (!inDungeon(xx,yy) && get(xx,yy) !== '#') set(xx, yy, '.');
    }
    const shoreXForY = (yy:number)=>{ let x=coastX0-1; while (x>=0 && get(x,yy) !== '~') x--; return x; };
    const beachX = Math.min(width-2, shoreXForY(entranceY) + 1);
    if (rocketX === undefined || rocketY === undefined) {
      rocketX = beachX; rocketY = entranceY; const rt = get(rocketX, rocketY); if (rt !== ',') set(rocketX, rocketY, ',');
    }
    for (let yy=1; yy<height-1; yy++){
      const shore = shoreXForY(yy);
      const rx = Math.min(width-2, shore + 2);
      const place = (x:number,y:number,kind:WorldItemKind, p:number)=>{ if (get(x,y) !== '~' && rng() < p) items.push({ x, y, kind }); };
      place(rx, yy, (rng()<0.5 ? 'shell':'starfish'), 0.05);
      place(rx+1, yy, 'driftwood', 0.02);
      place(rx+2, yy, 'pebble', 0.03);
      place(rx+1, yy, 'flower', 0.02);
      place(rx+3, yy, 'plant', 0.02);
    }
  } else if (coastSide === 'bottom') {
    const coastY0 = Math.floor(height * 0.62);
    for (let yy=coastY0; yy<height; yy++) for (let xx=0; xx<width; xx++) set(xx, yy, '~');
    for (let xx=1; xx<width-1; xx++) {
      const offset = Math.floor(3 * Math.sin(xx * 0.13) + 2 * (valueNoise2D(xx, 0, waveSeed, 8) - 0.5));
      const shore = coastY0 + 2 + offset;
      const sandA = Math.max(0, shore - 5);
      const sandB = Math.min(height-1, shore + 1);
      for (let yy=sandA; yy<=sandB; yy++) if (!inDungeon(xx,yy)) set(xx, yy, ',');
      for (let yy=1; yy<sandA; yy++) if (!inDungeon(xx,yy) && get(xx,yy) !== '#') set(xx, yy, '.');
    }
    const shoreYForX = (xx:number)=>{ let y=coastY0; while (y<height && get(xx,y) !== '~') y++; return y; };
    const beachY = Math.max(1, shoreYForX(entranceX) - 1);
    if (rocketX === undefined || rocketY === undefined) {
      rocketX = entranceX; rocketY = beachY; const rt = get(rocketX, rocketY); if (rt !== ',') set(rocketX, rocketY, ',');
    }
    for (let xx=1; xx<width-1; xx++){
      const shore = shoreYForX(xx);
      const ly = Math.max(1, shore - 2);
      const place = (x:number,y:number,kind:WorldItemKind, p:number)=>{ if (get(x,y) !== '~' && rng() < p) items.push({ x, y, kind }); };
      place(xx, ly, (rng()<0.5 ? 'shell':'starfish'), 0.05);
      place(xx, ly-1, 'driftwood', 0.02);
      place(xx, ly-2, 'pebble', 0.03);
      place(xx, ly-1, 'flower', 0.02);
      place(xx, ly-3, 'plant', 0.02);
    }
  } else { // top
    const coastY0 = Math.floor(height * 0.38);
    for (let yy=0; yy<coastY0; yy++) for (let xx=0; xx<width; xx++) set(xx, yy, '~');
    for (let xx=1; xx<width-1; xx++) {
      const offset = Math.floor(3 * Math.sin(xx * 0.13) + 2 * (valueNoise2D(xx, 0, waveSeed, 8) - 0.5));
      const shore = coastY0 - 2 - offset;
      const sandA = Math.max(0, shore - 1);
      const sandB = Math.min(height-1, shore + 5);
      for (let yy=sandA; yy<=sandB; yy++) if (!inDungeon(xx,yy)) set(xx, yy, ',');
      for (let yy=sandB+1; yy<height-1; yy++) if (!inDungeon(xx,yy) && get(xx,yy) !== '#') set(xx, yy, '.');
    }
    const shoreYForX = (xx:number)=>{ let y=coastY0-1; while (y>=0 && get(xx,y) !== '~') y--; return y; };
    const beachY = Math.min(height-2, shoreYForX(entranceX) + 1);
    if (rocketX === undefined || rocketY === undefined) {
    rocketX = entranceX; rocketY = beachY; const rt = get(rocketX, rocketY); if (rt !== ',') set(rocketX, rocketY, ',');
  }

  // 4) Choose a deterministic spawn reachable to the rocket, preferably inside the dungeon area
  if (typeof rocketX === 'number' && typeof rocketY === 'number') {
    const idxFlat = (x:number,y:number)=>y*width+x;
    const isSpawnWalk = (x:number,y:number)=>{ const t=get(x,y); return t==='.' || t===','; };
    const distFromRocket = floodFillDistances(width, height, isSpawnWalk, rocketX, rocketY);
    let bestX = -1, bestY = -1, bestD = -1;
    // Prefer farthest reachable '.' inside dungeonRect with open neighbors
    for (let y=dungeonRect.y; y<dungeonRect.y+dungeonRect.h; y++){
      for (let x=dungeonRect.x; x<dungeonRect.x+dungeonRect.w; x++){
        if (get(x,y) !== '.') continue;
        const di = distFromRocket[idxFlat(x,y)]; if (di < 0) continue;
        // reuse local neighbor check
        const open = ((get(x+1,y)==='.') as any ?1:0) + ((get(x-1,y)==='.')?1:0) + ((get(x,y+1)==='.')?1:0) + ((get(x,y-1)==='.')?1:0);
        if (open < 2) continue;
        if (di > bestD) { bestD = di; bestX = x; bestY = y; }
      }
    }
    // Fallback: farthest reachable walkable anywhere with open neighbors
    if (bestD < 0) {
      for (let y=1; y<height-1; y++){
        for (let x=1; x<width-1; x++){
          if (!isSpawnWalk(x,y)) continue;
          const di = distFromRocket[idxFlat(x,y)]; if (di < 0) continue;
          const t = get(x,y);
          const open = ((get(x+1,y)===t)?1:0) + ((get(x-1,y)===t)?1:0) + ((get(x,y+1)===t)?1:0) + ((get(x,y-1)===t)?1:0);
          if (open < 2) continue;
          if (di > bestD) { bestD = di; bestX = x; bestY = y; }
        }
      }
    }
    if (bestD >= 0) { spawnX = bestX; spawnY = bestY; }
  }
    for (let xx=1; xx<width-1; xx++){
      const shore = shoreYForX(xx);
      const ry = Math.min(height-2, shore + 2);
      const place = (x:number,y:number,kind:WorldItemKind, p:number)=>{ if (get(x,y) !== '~' && rng() < p) items.push({ x, y, kind }); };
      place(xx, ry, (rng()<0.5 ? 'shell':'starfish'), 0.05);
      place(xx, ry+1, 'driftwood', 0.02);
      place(xx, ry+2, 'pebble', 0.03);
      place(xx, ry+1, 'flower', 0.02);
      place(xx, ry+3, 'plant', 0.02);
    }
  }
  // No breadcrumbs to rocket
  // Inland decor: scatter on generic land
  for (let yy=2; yy<height-2; yy++){
    for (let xx=2; xx<width-2; xx++){
      const t = get(xx,yy);
      if (t !== '.' && t !== ',') continue;
      const r = rng();
      // inland variety
      if (t === '.' && r < 0.005) items.push({ x:xx, y:yy, kind:'tree' });
      else if (t === '.' && r < 0.008) items.push({ x:xx, y:yy, kind:'bush' });
      else if (t === '.' && r < 0.011) items.push({ x:xx, y:yy, kind:'pebble' });
      else if (t === ',' && r < 0.012) items.push({ x:xx, y:yy, kind:(rng()<0.5?'shell':'starfish') });
      else if (t === ',' && r < 0.014) items.push({ x:xx, y:yy, kind:'driftwood' });
      else if (t === '.' && r < 0.015) items.push({ x:xx, y:yy, kind:'log' });
    }
  }
  // Variety: convert a few inland patches into dirt paths (sand) and small groves
  const makePatch = (count:number, radMin:number, radMax:number, toSand:boolean)=>{
    let made=0, tries=0;
    while (made<count && tries++<count*50){
      const cx = irand(rng, Math.floor(width*0.42), width-3);
      const cy = irand(rng, 2, height-3);
      if (get(cx,cy) !== '.') continue;
      // avoid dungeon area
      if (cx>=dungeonRect.x && cx<dungeonRect.x+dungeonRect.w && cy>=dungeonRect.y && cy<dungeonRect.y+dungeonRect.h) continue;
      const rad = irand(rng, radMin, radMax);
      for (let y=cy-rad; y<=cy+rad; y++){
        for (let x=cx-rad; x<=cx+rad; x++){
          const dx=x-cx, dy=y-cy; if (dx*dx+dy*dy > rad*rad) continue;
          if (x<1||y<1||x>=width-1||y>=height-1) continue;
          const t = get(x,y); if (t === '~' || t === '#') continue;
          // Never convert dungeon (indoor) floors to sand; keep corridors/rooms green
          const inDungeonRect = (x>=dungeonRect.x && x<dungeonRect.x+dungeonRect.w && y>=dungeonRect.y && y<dungeonRect.y+dungeonRect.h);
          if (toSand) { if (t === '.' && !inDungeonRect) set(x,y,','); }
          else { if (rng()<0.08) items.push({ x, y, kind: 'tree' }); }
        }
      }
      made++;
    }
  };
  makePatch(4, 3, 6, true);  // dirt clusters
  makePatch(3, 3, 5, false); // grove clusters

  // Mountain ridges (decorative only): use noise threshold to place rocky glyphs on land far from coast
  const ridgeSeed = (seed ^ 0x51ed1eaf) >>> 0;
  for (let y=2; y<height-2; y++){
    for (let x=Math.floor(width*0.12); x<Math.floor(width*0.42); x++){
      const t = get(x,y); if (t !== '.') continue; // land only
      if (inDungeon(x,y)) continue;
      const n = fbm2D(x*0.6, y*0.6, ridgeSeed, 3, 18, 0.5, 2.0);
      const h = hash2d(x,y,ridgeSeed);
      if (n > 0.76 && h > 0.7) {
        items.push({ x, y, kind: 'mountain' });
        if (n > 0.86 && h > 0.82) items.push({ x, y, kind: 'snowcap' });
      }
    }
  }

  // Palms on beaches: scatter on sand near shoreline
  for (let y=2; y<height-2; y++){
    for (let x=2; x<width-2; x++){
      if (get(x,y) !== ',') continue;
      if (inDungeon(x,y)) continue;
      const r = hash2d(x,y,(seed^0xabcddcba)>>>0);
      if (r > 0.985) items.push({ x, y, kind: 'palm' });
    }
  }

  // 6c) Pool party vibe: shallow pools and beach gear on sand/land outside dungeon
  const placePoolCluster = (cx:number, cy:number, rad:number)=>{
    for (let y=cy-rad; y<=cy+rad; y++){
      for (let x=cx-rad; x<=cx+rad; x++){
        const dx=x-cx, dy=y-cy; if (dx*dx+dy*dy > rad*rad) continue;
        if (x<1||y<1||x>=width-1||y>=height-1) continue;
        if (inDungeon(x,y)) continue;
        const t = get(x,y); if (t==='~' || t==='#') continue;
        items.push({ x, y, kind:'pool' });
      }
    }
    // Surroundings
    const ring = rad+1;
    for (let k=0;k<4;k++){
      const ang = rng()*Math.PI*2;
      const rx = cx + Math.round(Math.cos(ang)*ring);
      const ry = cy + Math.round(Math.sin(ang)*ring);
      if (rx<1||ry<1||rx>=width-1||ry>=height-1) continue;
      if (inDungeon(rx,ry)) continue;
      const t = get(rx,ry); if (t==='~' || t==='#') continue;
      const deco: WorldItemKind[] = ['umbrella','towel','floaty','bench'];
      items.push({ x: rx, y: ry, kind: deco[Math.floor(rng()*deco.length)] });
    }
  };
  // Try a few clusters near the coast half of the map, outside the dungeon
  for (let i=0;i<3;i++){
    const cx = irand(rng, Math.floor(width*0.45), width-4);
    const cy = irand(rng, 4, height-4);
    if (!inDungeon(cx,cy) && (get(cx,cy) !== '~')) placePoolCluster(cx, cy, irand(rng, 2, 3));
  }

  // 5-) Ensure sand always borders water: convert grass touching water into sand
  const toSand: {x:number;y:number}[] = [];
  for (let y=1; y<height-1; y++){
    for (let x=1; x<width-1; x++){
      if (get(x,y) !== '.') continue;
      if (get(x+1,y)==='~' || get(x-1,y)==='~' || get(x,y+1)==='~' || get(x,y-1)==='~') {
        toSand.push({x,y});
      }
    }
  }
  for (const p of toSand) set(p.x, p.y, ',');

  // 5) Connectivity
  ensureConnectivity(width, height, get, set);
  // Guarantee spawn can reach rocket and a minimum area; ONLY green floor ('.') walkable for gameplay
  const isWalk = (x:number,y:number)=>{ const t=get(x,y); return t==='.'; };
  let distFromSpawn = floodFillDistances(width, height, isWalk, spawnX, spawnY);
  const idxFlat = (x:number,y:number)=>y*width+x;
  const reachableCount = (()=>{ let c=0; for (let i=0;i<distFromSpawn.length;i++) if (distFromSpawn[i]>=0) c++; return c; })();
  const rocketReachable = (typeof rocketX==='number' && typeof rocketY==='number') ? (distFromSpawn[idxFlat(rocketX!,rocketY!)]>=0) : true;
  if (!rocketReachable || reachableCount < Math.floor(width*height*0.08)) {
    // Avoid carving explicit corridors toward rocket; rely on minimal doorway connectivity only
    ensureConnectivity(width, height, get, set);
    distFromSpawn = floodFillDistances(width, height, isWalk, spawnX, spawnY);
  }

  // If rocket still unreachable, carve the thinnest possible path through non-ocean tiles
  if (typeof rocketX==='number' && typeof rocketY==='number' && distFromSpawn[idxFlat(rocketX,rocketY)] < 0) {
    const sx = spawnX, sy = spawnY;
    const tx = rocketX, ty = rocketY;
    const q:number[] = [];
    const prev = new Int32Array(width*height).fill(-1);
    const start = idxFlat(sx,sy), goal = idxFlat(tx,ty);
    const push=(i:number)=>{ if (prev[i]===-1){ prev[i]=i; q.push(i);} };
    if (sx>=0&&sy>=0&&sx<width&&sy<height && get(sx,sy) !== '~') push(start);
    const dirs = [1,-1,width,-width];
    while (q.length){
      const i = q.shift()!; if (i===goal) break;
      const x = i % width, y = (i/width)|0;
      for (const d of dirs){
        const ni = i + d; let nx=x, ny=y; if (d===1) nx++; else if (d===-1) nx--; else if (d>0) ny++; else ny--;
        if (nx<0||ny<0||nx>=width||ny>=height) continue;
        const t = get(nx,ny);
        if (t === '~') continue; // never carve ocean
        if (prev[ni] !== -1) continue;
        prev[ni] = i; q.push(ni);
      }
    }
    if (prev[goal] !== -1) {
      // Reconstruct and carve through non-ocean tiles to walkable '.'
      // Randomly widen some segments to create occasional 2-wide corridors
      const widenRocketPath = (rng() < 0.35) ? 2 : (rng() < 0.8 ? 1 : 0);
      let cur = goal;
      while (cur !== start){
        const x = cur % width, y = (cur/width)|0;
        const tt = get(x,y);
        // Carve through walls to '.'; preserve sand as sand
        if (tt === '#') set(x,y,'.');
        // Optionally widen perpendicular to the current step direction
        const pi = prev[cur];
        if (pi !== -1 && widenRocketPath > 0) {
          const px = pi % width, py = (pi/width)|0;
          const dx = x - px, dy = y - py;
          const carve = (cx:number,cy:number)=>{ if (cx<0||cy<0||cx>=width||cy>=height) return; const t=get(cx,cy); if (t==='~') return; if (t==='#') set(cx,cy,'.'); };
          if (dx !== 0) { // horizontal step, widen vertically
            carve(x, y+1);
            if (widenRocketPath > 1) carve(x, y-1);
          } else if (dy !== 0) { // vertical step, widen horizontally
            carve(x+1, y);
            if (widenRocketPath > 1) carve(x-1, y);
          }
        }
        // leave existing '.' as-is to keep a green footpath
        cur = prev[cur]; if (cur === -1) break;
      }
      // Recompute distances after carving
      distFromSpawn = floodFillDistances(width, height, isWalk, spawnX, spawnY);
    }
  }

  // 6) Layout polish: a visible footpath from spawn to entrance and rocket, and a meandering inland stream
  const carveTrail = (tx:number, ty:number, widen=0)=>{
    const dist = floodFillDistances(width, height, isWalk, spawnX, spawnY);
    const idxF = (x:number,y:number)=>y*width+x;
    if (dist[idxF(tx,ty)] < 0) return; // unreachable; skip
    // backtrack from target to spawn along gradient
    let x=tx, y=ty; const dirs = [[1,0],[-1,0],[0,1],[0,-1]] as const;
    const mark = (xx:number,yy:number)=>{ if (xx<0||yy<0||xx>=width||yy>=height) return; const t=get(xx,yy); if (t !== '~') set(xx,yy,'.'); };
    const seen = new Set<number>();
    while (!(x===spawnX && y===spawnY)){
      mark(x,y);
      if (widen>0){ mark(x+1,y); mark(x-1,y); if (widen>1){ mark(x,y+1); mark(x,y-1); } }
      seen.add(idxF(x,y));
      let bestNx=x, bestNy=y, best=dist[idxF(x,y)];
      for (const [dx,dy] of dirs){
        const nx=x+dx, ny=y+dy; if (nx<0||ny<0||nx>=width||ny>=height) continue;
        const di=dist[idxF(nx,ny)]; if (di>=0 && di<best){ best=di; bestNx=nx; bestNy=ny; }
      }
      if (bestNx===x && bestNy===y) break; // stuck
      x=bestNx; y=bestNy;
    }
    mark(spawnX, spawnY);
  };
  // Trail from spawn to entrance — sometimes widen to 2 tiles
  if (typeof entranceX==='number' && typeof entranceY==='number') {
    const w = (rng() < 0.4) ? 2 : 1; // 40% chance to be thicker
    carveTrail(entranceX, entranceY, w);
  }
  // If needed, mark the connection to the rocket; occasionally widen
  if (typeof rocketX==='number' && typeof rocketY==='number' && distFromSpawn[idxFlat(rocketX,rocketY)]>=0) {
    const w = (rng() < 0.25) ? 2 : ((rng() < 0.6) ? 1 : 0);
    carveTrail(rocketX, rocketY, w);
  }

  // Breadcrumb hints: scattered crashed parts along shortest land path from spawn→rocket
  if (typeof rocketX==='number' && typeof rocketY==='number') {
    const dist = floodFillDistances(width, height, (x,y)=>{ const t=get(x,y); return t!== '~'; }, spawnX, spawnY);
    const dirs = [[1,0],[-1,0],[0,1],[0,-1]] as const;
    let x = rocketX, y = rocketY;
    const idxF = (xx:number,yy:number)=>yy*width+xx;
    let steps = 0;
    const debrisKinds: WorldItemKind[] = ['crate','barrel','panel' as any, 'debris' as any, 'booster' as any, 'pebble'];
    while (!(x===spawnX && y===spawnY)){
      const d0 = dist[idxF(x,y)]; if (d0 < 0) break;
      // place every ~10 tiles, denser near rocket
      if (steps % 10 === 0 || d0 < 25) {
        if (get(x,y) !== '~') {
          const kind = debrisKinds[Math.floor((hash2d(x,y,(seed^0x13579bdf)>>>0))*debrisKinds.length) % debrisKinds.length] as WorldItemKind;
          items.push({ x, y, kind });
        }
      }
      // step to neighbor with lower dist
      let bestX=x, bestY=y, best=d0;
      for (const [dx,dy] of dirs){
        const nx=x+dx, ny=y+dy; if (nx<0||ny<0||nx>=width||ny>=height) continue;
        const di = dist[idxF(nx,ny)]; if (di>=0 && di<best){ best=di; bestX=nx; bestY=ny; }
      }
      if (bestX===x && bestY===y) break;
      x=bestX; y=bestY; steps++;
      if (steps>width*height) break;
    }
    // Extra hint cluster near rocket
    for (let yy=y-2; yy<=y+2; yy++){
      for (let xx=x-2; xx<=x+2; xx++){
        if (xx<1||yy<1||xx>=width-1||yy>=height-1) continue;
        if (get(xx,yy) === '~') continue;
        if (hash2d(xx,yy,(seed^0x2468ace1)>>>0) > 0.85) items.push({ x:xx, y:yy, kind: (hash2d(xx,yy,seed)>0.5 ? 'panel' as any : 'debris' as any) });
      }
    }
  }

  // Meandering stream: walkable sand band from inland toward coast; avoids dungeon rect and ocean
  // No inland stream to avoid directional cues

  // 7) Landmark items: signs along the trail, torches near entrance, crates near rocket
  const pushIfLand = (x:number,y:number,kind:WorldItemKind)=>{ if (x<1||y<1||x>=width-1||y>=height-1) return; const t=get(x,y); if (t==='.'||t===',') items.push({x,y,kind}); };
  if (typeof entranceX==='number' && typeof entranceY==='number') {
    for (let k=0;k<3;k++) pushIfLand(entranceX + irand(rng,-2,2), entranceY + irand(rng,-2,2), 'torch');
    pushIfLand(entranceX, entranceY-1, 'sign');
  }
  if (typeof rocketX==='number' && typeof rocketY==='number') {
    pushIfLand(rocketX+1, rocketY, 'crate');
    pushIfLand(rocketX-1, rocketY, 'barrel');
  }

  const buildings: { x:number;y:number;w:number;h:number;cx:number;cy:number;kind:'maze'|'hall'|'divided' }[] = [];
  return { tiles, width, height, rocketX, rocketY, buildings, entranceX, entranceY, items, spawnX, spawnY, rooms };
}
