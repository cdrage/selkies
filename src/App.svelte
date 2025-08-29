<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { joinRoom, selfId } from 'trystero';
  import { selkieNames } from './selkieNames';
  import { EditorView, basicSetup } from 'codemirror';
  import { javascript } from '@codemirror/lang-javascript';
  import { oneDark } from '@codemirror/theme-one-dark';


  // Deterministic selkie name assignment from peerID
  function getSelkieNameFromPeerID(peerID: string): string {
    // Create a simple hash from the peerID
    let hash = 0;
    for (let i = 0; i < peerID.length; i++) {
      const char = peerID.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    
    // Use absolute value and modulo to get consistent index
    const nameIndex = Math.abs(hash) % selkieNames.length;
    return selkieNames[nameIndex];
  }

  // Generate 4-character hex identifier from peerID for local display
  function getHexIdentifier(peerID: string): string {
    let hash = 0;
    for (let i = 0; i < peerID.length; i++) {
      const char = peerID.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    // Convert to 4-character hex
    return Math.abs(hash).toString(16).toUpperCase().slice(-4).padStart(4, '0');
  }

  // Get display name (with hex for current player, without for others)
  function getDisplayName(peerID: string): string {
    const baseName = names.get(peerID) || getSelkieNameFromPeerID(peerID);
    if (peerID === me) {
      // Check if the name already has a hex identifier to prevent duplicates
      const hexPattern = /-[A-Fa-f0-9]{4}$/;
      if (hexPattern.test(baseName)) {
        return baseName; // Already has hex, don't add another
      }
      return `${baseName}-${getHexIdentifier(peerID)}`;
    }
    return baseName;
  }

  // Get leaderboard name (always full name with hex)
  function getLeaderboardName(peerID: string): string {
    const baseName = names.get(peerID) || getSelkieNameFromPeerID(peerID);
    // Check if the name already has a hex identifier to prevent duplicates
    const hexPattern = /-[A-Fa-f0-9]{4}$/;
    if (hexPattern.test(baseName)) {
      return baseName; // Already has hex, don't add another
    }
    return `${baseName}-${getHexIdentifier(peerID)}`;
  }
  
  // Get clean name without hex identifier for announcements
  function getCleanName(peerID: string): string {
    const baseName = names.get(peerID) || getSelkieNameFromPeerID(peerID);
    // Remove any existing hex identifier
    const hexPattern = /-[A-Fa-f0-9]{4}$/;
    return baseName.replace(hexPattern, '');
  }

  const ROOM_NAME = 'selkies-for-life';
  // Optional server endpoint to store authoritative world seed/version per room
  let SEED_ENDPOINT = (import.meta as any).env?.VITE_SEED_ENDPOINT || '';
  let roomVersion = -1; // authoritative world version from server, if used
  
  // In-memory seed storage when no external endpoint is configured
  let localSeedServer: {
    rooms: Map<string, {seed: number, version: number}>,
    initialized: boolean
  } | null = null;
  // Dynamic canvas size based on browser viewport
  let CANVAS_W = 768;  
  let CANVAS_H = 1280;
  // ASCII world (tiles) and tile pixel size (Nethack-like)
  // Portrait-first world for mobile (taller than wide)
  const WORLD_TILES_W = 96;
  const WORLD_TILES_H = 160;
  const TILE = 8; // monospace char size
  const WORLD_W = WORLD_TILES_W * TILE; // world in pixels
  const WORLD_H = WORLD_TILES_H * TILE;
  // Movement speeds for different modes (pixels per frame)
  const MANUAL_SPEED = 2; // Manual movement - fastest (2px/frame)
  const AUTO_SPEED = 1;    // Auto mode - balanced
  const CODE_SPEED = 1;    // Programming mode - same as auto for fairness
  
  // Legacy constants (kept for compatibility)
  const SPEED = 2;
  const AUTO_SLOW_FACTOR_VISIBLE = 0.65;
  const AUTO_SLOW_FACTOR_HIDDEN = 0.65;
  const EMOTE_COOLDOWN = 1.0; // seconds between hearts per player (prevent spam)
  const MOVE_HZ = 30; // throttle outgoing/incoming move handling
  const MOVE_INTERVAL = 1 / MOVE_HZ;

  let canvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null = null;
  let joystickBase: HTMLElement;
  let joystickKnob: HTMLElement;
  // ASCII world tiles: '#': wall, '.': floor, '~': water, ',': sand.
  import { generateAdventureWorld, type Tile } from './dungeon';
  let dungeon: Tile[] = new Array(WORLD_TILES_W * WORLD_TILES_H).fill('#');
  let discovered: Uint8Array = new Uint8Array(WORLD_TILES_W * WORLD_TILES_H); // 0/1 per tile
  let mapSeed = (Math.floor(Math.random()*1e9)>>>0);
  function idx(tx:number,ty:number){ return ty*WORLD_TILES_W + tx; }
  function inBounds(tx:number,ty:number){ return tx>=0 && ty>=0 && tx<WORLD_TILES_W && ty<WORLD_TILES_H; }
  function tget(tx:number,ty:number): Tile { return dungeon[idx(tx,ty)] as Tile; }
  function tset(tx:number,ty:number,t:Tile){ dungeon[idx(tx,ty)] = t; }
  // Movement allowed on floor, sand, and water
  function isWalkableTile(tx:number,ty:number){ const t=tget(tx,ty); return t==='.' || t===',' || t==='~'; }
  
  // Find nearest walkable tile using BFS
  function findNearestWalkable(startX: number, startY: number): TilePt | null {
    const visited = new Set<number>();
    const queue: {x: number, y: number, dist: number}[] = [{x: startX, y: startY, dist: 0}];
    const directions = [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    
    while (queue.length > 0) {
      const current = queue.shift()!;
      const key = current.y * WORLD_TILES_W + current.x;
      
      if (visited.has(key)) continue;
      visited.add(key);
      
      if (inBounds(current.x, current.y) && isWalkableTile(current.x, current.y)) {
        return {x: current.x, y: current.y};
      }
      
      // Add neighbors
      for (const [dx, dy] of directions) {
        const nx = current.x + dx;
        const ny = current.y + dy;
        const nkey = ny * WORLD_TILES_W + nx;
        
        if (!visited.has(nkey) && nx >= 0 && ny >= 0 && nx < WORLD_TILES_W && ny < WORLD_TILES_H) {
          queue.push({x: nx, y: ny, dist: current.dist + 1});
        }
      }
    }
    
    return null; // No walkable tile found
  }
  // generation moved to src/dungeon.ts
  let selkieImg: HTMLImageElement | null = null;
  let selkieLoaded = false;
  let rocketImg: HTMLImageElement | null = null;
  let rocketLoaded = false;
  // Rocket site in tile space (hidden until triggered)
  let rocketTileX = 0;
  let rocketTileY = 0;
  let rocketSiteSet = false;
  // Dungeon entrance in overworld
  let entranceTileX = 0;
  let entranceTileY = 0;
  let entranceSet = false;

  // Single-map flow: overworld with an embedded dungeon
  let worldMode: 'dungeon' | 'coast' = 'coast';

  // Make the selkie smaller relative to 8px tiles
  const SPRITE_W = 16;
  const SPRITE_H = 16;
  const ROCKET_W = TILE*2;
  const ROCKET_H = TILE*4;
  const ROCKET_SCALE = 1;
  const ROCKET_PAD_MARGIN_RIGHT = 0;
  const ROCKET_SPEED = 240; // px/sec during launch
  const PRELAUNCH_SECONDS = 3; // countdown before launch
  const COOLDOWN_SECONDS = 5; // cooldown between launches
  // Visual tuning
  const DUNGEON_GRID = { checker: 0.06, top: 0.10, left: 0.07 };

  // Game Boy aesthetic toggle (4-color palette + dithering)
  let gbMode = false;

  type Player = { x: number; y: number; color: string };
  const players = new Map<string, Player>();
  const lastPos = new Map<string, { x: number; y: number }>();
  const names = new Map<string, string>();
  // Country code per peer (ISO-3166 alpha-2), derived from client IP via a public service
  const country = new Map<string, string>();
  const facing = new Map<string, number>(); // 1 right, -1 left (estimated)
  // Track peers that have moved at least once to avoid showing idle ghosts on load
  const activePeers = new Set<string>();
  // Presence: last time we saw any message from a peer (seconds)
  const lastSeenAt = new Map<string, number>();
  let me = '' as string;
  let my: Player = { x: Math.floor(Math.random() * (CANVAS_W - SPRITE_W)), y: Math.floor(Math.random() * (CANVAS_H - SPRITE_H)), color: '#4A90E2' };
  let myCC: string | null = null; // my ISO country code
  let peerCount = 1;
  const hiddenPlayers = new Set<string>(); // hide while on rocket

  // Rocket + launchpad state
  type RocketState = 'idle' | 'countdown' | 'launching' | 'cooldown';
  let rocketState: RocketState = 'idle';
  const rocketPad = { x: 0, y: 0, w: ROCKET_W, h: TILE };
  
  // Multi-passenger rocket system (max 3 passengers)
  const MAX_ROCKET_PASSENGERS = 3;
  const rocketPassengers = new Set<string>(); // player IDs aboard the rocket
  let rocketPassengerOrder: string[] = []; // ordered list of passengers (first to board = first in list)
  let rocketBoarding = false; // true during countdown phase
  
  // Launch animation state
  let launchEffects: Array<{x: number, y: number, vx: number, vy: number, life: number, type: 'explosion' | 'smoke' | 'spark'}> = [];
  let rocketShakeOffset = {x: 0, y: 0};
  let launchStartTime = 0;
  
  // Welcome popup state
  let showWelcome = !sessionStorage.getItem('selkieWelcomeDismissed');

  function rocketDrawDims() {
    return { dw: Math.floor(ROCKET_W * ROCKET_SCALE), dh: Math.floor(ROCKET_H * ROCKET_SCALE) };
  }
  const rocket = {
    // position is rocket center while drawing
    x: 0,
    y: 0,
    angle: 0, // radians; 0 = straight up (dynamic during flight)
    targetAngle: 0, // radians; chosen at reserve
    turnRate: Math.PI / 3, // rad/sec turning speed while launching (~60deg/s)
    vx: 0,
    vy: 0,
  };
  let reservedBy: string | null = null;
  let countdownEndsAt = 0; // seconds timestamp
  let cooldownEndsAt = 0; // seconds timestamp (unused in dungeon mode)
  let launchWinnerId: string | null = null;
  let launchWinnerName: string | null = null;
  let announcement = '';
  let announcementEndsAt = 0;
  let announcementTimeoutId: number | null = null;
  let worldResetCooldownEndsAt = 0; // seconds timestamp to debounce rocket triggers
  
  // Game timing variables
  let gameStartTime = 0; // timestamp when the current game/map started
  let rocketFoundTime = 0; // timestamp when rocket was first found
  let nextGameCountdownEndsAt = 0; // 5-second countdown before next game starts

  // Helper function to set announcements with automatic 4-second failsafe timeout
  function setAnnouncement(text: string, duration: number = 4.0) {
    // Clear any existing timeout
    if (announcementTimeoutId) {
      clearTimeout(announcementTimeoutId);
      announcementTimeoutId = null;
    }
    
    announcement = text;
    if (duration === Infinity) {
      announcementEndsAt = Infinity;
    } else {
      announcementEndsAt = time + duration;
    }
    
    // Always set a 4-second maximum failsafe timeout
    const maxTimeout = Math.min(duration, 4.0);
    announcementTimeoutId = window.setTimeout(() => {
      announcement = '';
      announcementEndsAt = 0;
      announcementTimeoutId = null;
    }, maxTimeout * 1000);
  }

  // Helper function to clear announcements
  function clearAnnouncement() {
    if (announcementTimeoutId) {
      clearTimeout(announcementTimeoutId);
      announcementTimeoutId = null;
    }
    announcement = '';
    announcementEndsAt = 0;
  }

  let keys = { up: false, down: false, left: false, right: false };
  // Zoom scales world rendering inside the canvas (not the canvas element size)
  let zoom = 1;
  // Define the base zoom where 100% means the whole map fits the canvas in both dimensions
  function baseZoom(): number { return Math.min(CANVAS_W / WORLD_W, CANVAS_H / WORLD_H); }
  let camX = 0, camY = 0; // camera top-left in world coordinates
  let initialCentered = true; // instantly center camera on first render
  let stageEl: HTMLDivElement;
  let autoMode = false;
  type TilePt = { x: number; y: number };
  
  // Programming API interface
  interface SelkieAPI {
    getPosition(): TilePt;
    getVision(): string[][];
    getFullVision(): string[][];
    getMapSize(): {width: number, height: number};
    left(): void;
    right(): void;
    up(): void;
    down(): void;
    heart(): void;
    hug(): void;
    fish(): void;
    wave(): void;
  }
  let autoPath: TilePt[] = [];
  // Auto target and behavior tuning
  let autoTarget: TilePt | null = null;
  let autoReplanAt = 0;
  let autoWiggleUntil = 0;
  let autoConvergeAt = 0;
  let autoWiggleDir: { x: number; y: number } = { x: 0, y: 0 };
  // Auto path progress tracking to detect "stuck" situations
  let autoLastWaypointDist = Infinity;
  let autoNoProgressSince = 0;
  // Subtle humanization: occasional short pauses and brief wrong turns
  let autoPauseUntil = 0;
  let autoMistakeUntil = 0;
  let autoMistakeDir: { x: number; y: number } = { x: 0, y: 0 };
  let autoNextHumanAt = 0;
  // Emoji selection removed

  // Programming mode variables
  let programmingMode = false;
  let userCode = sessionStorage.getItem('selkieCustomCode') || '';
  let codeError = '';
  let editorElement: HTMLElement;
  let editorView: EditorView;
  let visionRadius = 4; // 9x9 vision (radius 4 = -4 to +4 = 9 tiles)
  let showFullMap = false; // Toggle between local vision and full map
  let showLeaderboard = true; // Toggle leaderboard visibility
  let showPlayerNames = sessionStorage.getItem('selkieShowPlayerNames') !== 'false'; // Toggle other players' names visibility
  let lastCodeExecution = 0;
  let userMoveFunction: ((api: SelkieAPI) => void) | null = null;
  let selectedAlgorithm = sessionStorage.getItem('selkieSelectedAlgorithm') || 'Default';
  let showAIPrompt = false;

  // AI Prompt documentation for copy-paste
  const aiPromptDoc = `Write a JavaScript algorithm for a multiplayer game where players explore islands to find a rocket. Use this exact function structure:

function move(api) {
  // Your algorithm here
}

GAME CONTEXT:
- 2D tile-based world with fog of war (9x9 vision around player)
- Goal: Find and reach the rocket tile 'R' before other players
- Multiple players compete in real-time
- World: 96×160 tiles, various terrain types
- Moving reveals a 9×9 square around your position permanently
- Fog of war is shared - all players see areas discovered by any player
- When rocket is found, countdown starts for all players to board (max 3)
- First player to reach rocket starts the countdown, others can join
- Rocket always spawns on land (floor '.' or sand ','), never in water

API REFERENCE:

api.getPosition() 
→ Returns {x: number, y: number} - Current tile coordinates

api.getVision() 
→ Returns string[][] - 9×9 grid around player
→ Player is at center [4][4] of this array
→ Only shows discovered tiles (respects fog of war)

api.getFullVision() 
→ Returns string[][] - Full 160×96 world map  
→ Only includes discovered areas, rest is '?'
→ Useful for pathfinding to known locations

api.getMapSize() 
→ Returns {width: 96, height: 160} - World dimensions

api.left(), api.right(), api.up(), api.down()
→ Move player one tile in specified direction
→ Call only once per move() execution

api.heart()
→ Send heart emote to other players

api.hug()
→ Send hug emote to other players

api.fish()
→ Send fish emote to other players

api.wave()
→ Send wave emote to other players

TILE TYPES:
'.' = Floor (walkable, fast)
'~' = Water (walkable, slower)  
',' = Sand (walkable, slower)
'#' = Wall (blocked, cannot walk)
'R' = Rocket (goal - reach this to win!)
'S' = Other players (selkies)
'?' = Undiscovered (fog of war)
'X' = Out of bounds (map edge)

STRATEGY TIPS:
- Explore systematically to reveal more map
- Each move uncovers a 9×9 area permanently around your new position
- Shared fog of war - benefit from other players' discoveries
- Search land areas first before exploring water (rocket spawns on land)
- Use getFullVision() to pathfind to known locations
- Look for 'R' tiles in discovered areas
- Rush to rocket when found - first to reach starts countdown
- Avoid walls '#' and out-of-bounds 'X'
- Water '~' is very slow (25% speed), sand ',' is moderate (70% speed)
- Optimize exploration paths to maximize new area coverage
- Watch for other players 'S' - they may know rocket location

EXAMPLE:
function move(api) {
  const pos = api.getPosition();
  const vision = api.getVision();
  const fullMap = api.getFullVision();
  
  // Check for rocket in discovered areas
  for (let y = 0; y < fullMap.length; y++) {
    for (let x = 0; x < fullMap[y].length; x++) {
      if (fullMap[y][x] === 'R') {
        // Found rocket, navigate toward it
        if (x > pos.x) api.right();
        else if (x < pos.x) api.left();
        else if (y > pos.y) api.down();
        else if (y < pos.y) api.up();
        return;
      }
    }
  }
  
  // No rocket found, explore
  const center = 4;
  if (vision[center][center + 1] === '.' || vision[center][center + 1] === ',') {
    api.right();
  } else if (vision[center + 1][center] === '.' || vision[center + 1][center] === ',') {
    api.down();
  } else {
    api.left();
  }
}`;

  // Copy AI prompt to clipboard
  async function copyAIPrompt() {
    try {
      await navigator.clipboard.writeText(aiPromptDoc);
      console.log('AI prompt copied to clipboard');
    } catch (err) {
      console.warn('Failed to copy to clipboard:', err);
      // Fallback: select text for manual copy
      const textArea = document.createElement('textarea');
      textArea.value = aiPromptDoc;
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
    }
  }


  // Default algorithms for examples
// Default algorithms for examples
const defaultAlgorithms = {
  'Default': `// Strategic exploration with rocket hunting, terrain awareness, and selkie emotes
function move(api) {
  const pos = api.getPosition();
  const vision = api.getVision();
  const fullMap = api.getFullVision();
  const size = api.getMapSize();
  const center = 4; // player is always vision[4][4]

  // ---------- 1. Rocket priority ----------
  let rocket = null;
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      if (fullMap[y] && fullMap[y][x] === 'R') {
        rocket = {x, y};
        break;
      }
    }
    if (rocket) break;
  }

  if (rocket) {
    const dx = rocket.x - pos.x;
    const dy = rocket.y - pos.y;
    if (Math.abs(dx) > Math.abs(dy)) {
      if (dx > 0 && vision[center][center+1] !== '#') return api.right();
      if (dx < 0 && vision[center][center-1] !== '#') return api.left();
    } else {
      if (dy > 0 && vision[center+1][center] !== '#') return api.down();
      if (dy < 0 && vision[center-1][center] !== '#') return api.up();
    }
  }

  // ---------- 2. Explore nearest unknown ----------
  let nearestUnknown = null;
  let bestUnknownDist = Infinity;
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const tile = fullMap[y] && fullMap[y][x];
      if (tile === '?' || tile === undefined) {
        const dist = Math.abs(x - pos.x) + Math.abs(y - pos.y);
        if (dist < bestUnknownDist) {
          bestUnknownDist = dist;
          nearestUnknown = {x, y};
        }
      }
    }
  }

  if (nearestUnknown) {
    const dx = nearestUnknown.x - pos.x;
    const dy = nearestUnknown.y - pos.y;
    if (Math.abs(dx) > Math.abs(dy)) {
      if (dx > 0 && vision[center][center+1] !== '#') return api.right();
      if (dx < 0 && vision[center][center-1] !== '#') return api.left();
    } else {
      if (dy > 0 && vision[center+1][center] !== '#') return api.down();
      if (dy < 0 && vision[center-1][center] !== '#') return api.up();
    }
  }

  // ---------- 3. Terrain-aware fallback ----------
  const moves = [
    {dx: 0, dy: -1, dir: () => api.up(), tile: vision[center-1]?.[center]},   // up
    {dx: 0, dy:  1, dir: () => api.down(), tile: vision[center+1]?.[center]}, // down
    {dx: -1, dy: 0, dir: () => api.left(), tile: vision[center]?.[center-1]}, // left
    {dx:  1, dy: 0, dir: () => api.right(), tile: vision[center]?.[center+1]} // right
  ];

  const terrainScore = t => {
    if (t === '.') return 3;
    if (t === ',') return 2;
    if (t === '~') return 1;
    return 0; // walls, out of bounds, etc.
  };

  moves.sort((a, b) => terrainScore(b.tile) - terrainScore(a.tile));
  for (const m of moves) {
    if (m.tile && m.tile !== '#' && m.tile !== 'X') {
      return m.dir();
    }
  }

  // ---------- 4. Absolute fallback random ----------
  const r = Math.floor(Math.random() * 4);
  if (r === 0) return api.up();
  if (r === 1) return api.down();
  if (r === 2) return api.left();
  return api.right();
}`,

  'Hearts': `// Search for rocket, otherwise find players (selkies) and emote, then explore fog
function move(api) {
  const pos = api.getPosition();
  const map = api.getFullVision();
  const size = api.getMapSize();
  const center = 4;
  const vision = api.getVision();

  // 1. Rocket first
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      if (map[y] && map[y][x] === 'R') {
        if (x > pos.x) return api.right();
        if (x < pos.x) return api.left();
        if (y > pos.y) return api.down();
        if (y < pos.y) return api.up();
      }
    }
  }

  // 2. Selkies second
  let nearest = null;
  let bestDist = Infinity;
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      if (map[y] && map[y][x] === 'S') {
        const dist = Math.abs(x - pos.x) + Math.abs(y - pos.y);
        if (dist < bestDist) {
          bestDist = dist;
          nearest = {x, y};
        }
      }
    }
  }

  if (nearest) {
    const dx = nearest.x - pos.x;
    const dy = nearest.y - pos.y;
    if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) return api.heart();
    if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? api.right() : api.left();
    return dy > 0 ? api.down() : api.up();
  }

  // 3. Explore nearest unknown
  let unknown = null;
  let best = Infinity;
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      if (map[y] && (map[y][x] === '?' || map[y][x] === undefined)) {
        const dist = Math.abs(x - pos.x) + Math.abs(y - pos.y);
        if (dist < best) {
          best = dist;
          unknown = {x, y};
        }
      }
    }
  }
  if (unknown) {
    const dx = unknown.x - pos.x;
    const dy = unknown.y - pos.y;
    if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? api.right() : api.left();
    return dy > 0 ? api.down() : api.up();
  }

  // 4. Random fallback
  const r = Math.floor(Math.random() * 4);
  if (r === 0) return api.up();
  if (r === 1) return api.down();
  if (r === 2) return api.left();
  return api.right();
}`,

  'Custom': sessionStorage.getItem('selkieCustomCode') || `// Write your custom JavaScript code here
function move(api) {
  const pos = api.getPosition();
  const vision = api.getVision();
  
  // Example: always move right
  api.right();
}
`
};


  // Disable auto-mode without clearing current manual inputs
  function stopAutoDueToManual() {
    if (!autoMode && !programmingMode) return;
    autoMode = false;
    // Don't close programming interface during map transitions - preserve user's work
    if (!isTransitioningMap) {
      programmingMode = false;
    }
    // Clear auto-navigation state but do not modify keys so manual input continues
    autoPath = [];
    autoTarget = null;
    autoWiggleUntil = 0;
    userMoveFunction = null;
  }

  function centerTileOf(px:number, py:number): TilePt {
    const cx = Math.floor((px + SPRITE_W/2) / TILE);
    const cy = Math.floor((py + SPRITE_H/2) / TILE);
    return { x: clamp(cx, 0, WORLD_TILES_W-1), y: clamp(cy, 0, WORLD_TILES_H-1) };
  }
  function findPath(sx:number, sy:number, tx:number, ty:number): TilePt[] {
    if (!inBounds(sx,sy) || !inBounds(tx,ty)) return [];
    // Allow start to be nudged to nearest walkable tile if currently non-walkable
    if (!isWalkableTile(sx,sy)) {
      const seen = new Set<number>();
      const q: TilePt[] = [{ x: sx, y: sy }];
      const dirs = [ [1,0],[-1,0],[0,1],[0,-1] ] as const;
      while (q.length) {
        const { x, y } = q.shift()!;
        if (!inBounds(x,y)) continue;
        const ii = idx(x,y);
        if (seen.has(ii)) continue;
        seen.add(ii);
        if (isWalkableTile(x,y)) { sx = x; sy = y; break; }
        for (const [dx,dy] of dirs) q.push({ x:x+dx, y:y+dy });
        if (seen.size > 64) break; // small radius only
      }
      if (!isWalkableTile(sx,sy)) return [];
    }
    const N = WORLD_TILES_W * WORLD_TILES_H;
    const prev = new Int32Array(N).fill(-1);
    const q: number[] = [];
    const start = idx(sx,sy), goal = idx(tx,ty);
    prev[start] = start; q.push(start);
    const dirs4 = [1, -1, WORLD_TILES_W, -WORLD_TILES_W];
    // Track best reachable tile if goal is unreachable
    let best = start;
    let bestD2 = Infinity;
    const targetX = tx, targetY = ty;
    while (q.length) {
      const i = q.shift()!;
      const x = i % WORLD_TILES_W, y = (i / WORLD_TILES_W) | 0;
      if (i === goal) { best = goal; break; }
      const dx = x - targetX; const dy = y - targetY; const d2 = dx*dx + dy*dy;
      if (d2 < bestD2) { bestD2 = d2; best = i; }
      // Orthogonal moves
      for (const d of dirs4) {
        const ni = i + d;
        let nx = x, ny = y;
        if (d === 1) nx++; else if (d === -1) nx--; else if (d > 0) ny++; else ny--;
        if (!inBounds(nx,ny)) continue;
        if (!isWalkableTile(nx,ny)) continue;
        if (prev[ni] !== -1) continue;
        prev[ni] = i; q.push(ni);
      }
      // Diagonal moves (avoid corner cutting)
      const diag = [ [1,1], [1,-1], [-1,1], [-1,-1] ] as const;
      for (const [dx1,dy1] of diag) {
        const nx = x + dx1, ny = y + dy1;
        if (!inBounds(nx,ny)) continue;
        if (!isWalkableTile(nx,ny)) continue;
        if (!isWalkableTile(x+dx1, y) || !isWalkableTile(x, y+dy1)) continue;
        const ni = idx(nx,ny);
        if (prev[ni] !== -1) continue;
        prev[ni] = i; q.push(ni);
      }
    }
    // Choose goal if reachable, else the best reachable tile closest to target (not start)
    let end = (prev[goal] !== -1) ? goal : best;
    if (end === start) return [];
    // Reconstruct path from end to start
    const path: TilePt[] = [];
    let cur = end;
    while (cur !== start) {
      const x = cur % WORLD_TILES_W, y = (cur / WORLD_TILES_W) | 0;
      path.push({ x, y });
      cur = prev[cur];
      if (cur === -1) break;
    }
    path.reverse();
    return path;
  }
  function findAutoPath(sx:number, sy:number, tx:number, ty:number): TilePt[] {
    if (!inBounds(sx,sy) || !inBounds(tx,ty)) return [];
    // Nudge start/target to nearest walkable if needed
    const nudge = (ax:number, ay:number): TilePt | null => {
      if (isWalkableTile(ax,ay)) return { x: ax, y: ay };
      const seen = new Set<number>();
      const q: TilePt[] = [{ x: ax, y: ay }];
      const dirs = [ [1,0],[-1,0],[0,1],[0,-1] ] as const;
      while (q.length) {
        const { x, y } = q.shift()!;
        if (!inBounds(x,y)) continue;
        const ii = idx(x,y);
        if (seen.has(ii)) continue;
        seen.add(ii);
        if (isWalkableTile(x,y)) return { x, y };
        for (const [dx,dy] of dirs) q.push({ x:x+dx, y:y+dy });
        if (seen.size > 64) break;
      }
      return null;
    };
    const sN = nudge(sx,sy); if (!sN) return [];
    const tN = nudge(tx,ty); if (!tN) return [];
    sx = sN.x; sy = sN.y; tx = tN.x; ty = tN.y;
    const N = WORLD_TILES_W * WORLD_TILES_H;
    const prev = new Int32Array(N).fill(-1);
    const q: number[] = [];
    const start = idx(sx,sy), goal = idx(tx,ty);
    prev[start] = start; q.push(start);
    const DIRS4 = [1, -1, WORLD_TILES_W, -WORLD_TILES_W];
    const DIAG = [ [1,1], [1,-1], [-1,1], [-1,-1] ] as const;
    function shuffledDirs() {
      const a = DIRS4.slice();
      for (let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); const t=a[i]; a[i]=a[j]; a[j]=t; }
      return a;
    }
    while (q.length) {
      const i = q.shift()!;
      if (i === goal) break;
      const x = i % WORLD_TILES_W, y = (i / WORLD_TILES_W) | 0;
      for (const d of shuffledDirs()) {
        const ni = i + d;
        let nx = x, ny = y; if (d===1) nx++; else if (d===-1) nx--; else if (d>0) ny++; else ny--;
        if (!inBounds(nx,ny)) continue;
        if (!isWalkableTile(nx,ny)) continue;
        if (prev[ni] !== -1) continue;
        prev[ni] = i; q.push(ni);
      }
      // Randomized diagonals with corner check
      const diag = DIAG.slice();
      for (let k=diag.length-1;k>0;k--){ const j=Math.floor(Math.random()*(k+1)); const t=diag[k]; (diag as any)[k]=(diag as any)[j]; (diag as any)[j]=t; }
      for (const [dx1,dy1] of diag) {
        const nx = x + dx1, ny = y + dy1;
        if (!inBounds(nx,ny)) continue;
        if (!isWalkableTile(nx,ny)) continue;
        if (!isWalkableTile(x+dx1, y) || !isWalkableTile(x, y+dy1)) continue;
        const ni = idx(nx,ny);
        if (prev[ni] !== -1) continue;
        prev[ni] = i; q.push(ni);
      }
    }
    if (prev[goal] === -1) return [];
    const path: TilePt[] = [];
    let cur = goal;
    while (cur !== start) {
      const x = cur % WORLD_TILES_W, y = (cur / WORLD_TILES_W) | 0;
      path.push({ x, y });
      cur = prev[cur];
      if (cur === -1) break;
    }
    path.reverse();
    return path;
  }
  // A tile that is currently fogged, adjacent to any revealed tile
  function isFogFrontier(tx:number, ty:number): boolean {
    if (!inBounds(tx,ty)) return false;
    if (!isWalkableTile(tx,ty)) return false;
    const ii = idx(tx,ty);
    if (discovered[ii] !== 0) return false; // must be undiscovered itself
    const neigh = [ [1,0],[-1,0],[0,1],[0,-1] ] as const;
    for (const [dx,dy] of neigh) {
      const nx = tx+dx, ny = ty+dy; if (!inBounds(nx,ny)) continue;
      if (discovered[idx(nx,ny)] !== 0) return true; // has at least one known neighbor
    }
    return false;
  }
  function fogRevealScore(tx:number, ty:number, r=4): number {
    let score = 0;
    for (let dy=-r; dy<=r; dy++){
      for (let dx=-r; dx<=r; dx++){
        const nx = tx+dx, ny = ty+dy; if (!inBounds(nx,ny)) continue;
        if (dx*dx+dy*dy > r*r) continue;
        if (discovered[idx(nx,ny)] === 0) score++;
      }
    }
    return score;
  }
  // Pick an undiscovered frontier tile that maximizes new reveal
  function pickExploreTargetFrom(cx:number, cy:number): TilePt | null {
    type Cand = { x:number;y:number; score:number; d2:number };
    const cands: Cand[] = [];
    const minY = Math.max(0, cy-64), maxY = Math.min(WORLD_TILES_H-1, cy+64);
    const minX = Math.max(0, cx-64), maxX = Math.min(WORLD_TILES_W-1, cx+64);
    for (let y=minY; y<=maxY; y++){
      for (let x=minX; x<=maxX; x++){
        if (!isFogFrontier(x,y)) continue;
        const s = fogRevealScore(x,y,4);
        if (s <= 0) continue;
        const dx = x-cx, dy = y-cy; const d2 = dx*dx + dy*dy;
        cands.push({ x, y, score: s, d2 });
      }
    }
    if (!cands.length) return null;
    // Prefer higher reveal, then nearer
    cands.sort((a,b)=> (b.score - a.score) || (a.d2 - b.d2));
    const top = cands.slice(0, Math.min(60, cands.length));
    // Slight randomness among top candidates
    const pick = top[Math.floor(Math.random()*top.length)];
    return pick ? { x: pick.x, y: pick.y } : null;
  }
  function pickWanderTargetFrom(cx:number, cy:number): TilePt | null {
    for (let tries=0; tries<60; tries++){
      const rx = cx + Math.floor((Math.random()*25)-12);
      const ry = cy + Math.floor((Math.random()*25)-12);
      if (!inBounds(rx,ry)) continue;
      if (!isWalkableTile(rx,ry)) continue;
      return { x: rx, y: ry };
    }
    return null;
  }
  // Programming mode functions
  function getSelkieVision(centerX: number, centerY: number, radius: number): string[][] {
    const vision: string[][] = [];
    for (let dy = -radius; dy <= radius; dy++) {
      const row: string[] = [];
      for (let dx = -radius; dx <= radius; dx++) {
        const tx = centerX + dx;
        const ty = centerY + dy;
        let tile: string;
        
        if (!inBounds(tx, ty)) {
          tile = 'X'; // Out of bounds (map edge)
        } else if (discovered[idx(tx, ty)] === 0) {
          tile = '?'; // Undiscovered
        } else {
          tile = tget(tx, ty);
          // Special markers
          if (rocketSiteSet && tx === rocketTileX && ty === rocketTileY) tile = 'R';
          
          // Show current player as 'U' in center
          if (tx === centerX && ty === centerY) {
            tile = 'U';
          } else {
            // Check for other selkies
            for (const [peerId, player] of players) {
              if (peerId !== me) {
                const playerTilePos = centerTileOf(player.x, player.y);
                if (playerTilePos.x === tx && playerTilePos.y === ty) {
                  tile = 'S'; // Other selkie
                  break;
                }
              }
            }
          }
        }
        row.push(tile);
      }
      vision.push(row);
    }
    return vision;
  }

  function getFullMapView(): string[][] {
    const fullMap: string[][] = [];
    for (let y = 0; y < WORLD_TILES_H; y++) {
      const row: string[] = [];
      for (let x = 0; x < WORLD_TILES_W; x++) {
        let tile: string;
        
        if (!inBounds(x, y)) {
          tile = 'X'; // Out of bounds (map edge)
        } else if (discovered[idx(x, y)] === 0) {
          tile = '?'; // Undiscovered
        } else {
          tile = tget(x, y);
          // Special markers
          if (rocketSiteSet && x === rocketTileX && y === rocketTileY) tile = 'R';
          
          // Check for other selkies
          for (const [peerId, player] of players) {
            if (peerId !== me) {
              const playerTilePos = centerTileOf(player.x, player.y);
              if (playerTilePos.x === x && playerTilePos.y === y) {
                tile = 'S'; // Other selkie
                break;
              }
            }
          }
        }
        row.push(tile);
      }
      fullMap.push(row);
    }
    return fullMap;
  }

  function createSelkieAPI(): SelkieAPI {
    let nextMove: TilePt | null = null;
    
    return {
      getPosition(): TilePt {
        return centerTileOf(my.x, my.y);
      },
      
      getVision(): string[][] {
        const pos = centerTileOf(my.x, my.y);
        return getSelkieVision(pos.x, pos.y, visionRadius);
      },
      
      getFullVision(): string[][] {
        const fullMap: string[][] = [];
        for (let y = 0; y < WORLD_TILES_H; y++) {
          const row: string[] = [];
          for (let x = 0; x < WORLD_TILES_W; x++) {
            let tile: string;
            
            if (!inBounds(x, y)) {
              tile = 'X'; // Out of bounds (map edge)
            } else if (discovered[idx(x, y)] === 0) {
              tile = '?'; // Undiscovered
            } else {
              tile = tget(x, y);
              // Special markers
              if (rocketSiteSet && x === rocketTileX && y === rocketTileY) tile = 'R';
              
              // Check for other selkies
              for (const [peerId, player] of players) {
                if (peerId !== me) {
                  const playerTilePos = centerTileOf(player.x, player.y);
                  if (playerTilePos.x === x && playerTilePos.y === y) {
                    tile = 'S'; // Other selkie
                    break;
                  }
                }
              }
            }
            row.push(tile);
          }
          fullMap.push(row);
        }
        return fullMap;
      },
      
      getMapSize(): {width: number, height: number} {
        return { width: WORLD_TILES_W, height: WORLD_TILES_H };
      },
      
      left(): void {
        const currentTile = centerTileOf(my.x, my.y);
        const target = { x: currentTile.x - 1, y: currentTile.y };
        if (inBounds(target.x, target.y) && isWalkableTile(target.x, target.y)) {
          nextMove = target;
        }
      },
      
      right(): void {
        const currentTile = centerTileOf(my.x, my.y);
        const target = { x: currentTile.x + 1, y: currentTile.y };
        if (inBounds(target.x, target.y) && isWalkableTile(target.x, target.y)) {
          nextMove = target;
        }
      },
      
      up(): void {
        const currentTile = centerTileOf(my.x, my.y);
        const target = { x: currentTile.x, y: currentTile.y - 1 };
        if (inBounds(target.x, target.y) && isWalkableTile(target.x, target.y)) {
          nextMove = target;
        }
      },
      
      down(): void {
        const currentTile = centerTileOf(my.x, my.y);
        const target = { x: currentTile.x, y: currentTile.y + 1 };
        if (inBounds(target.x, target.y) && isWalkableTile(target.x, target.y)) {
          nextMove = target;
        }
      },
      
      heart(): void {
        // Trigger heart emote with proper scope access
        if (time - lastEmoteTime < EMOTE_COOLDOWN) return;
        lastEmoteTime = time;
        const em = '❤️';
        queueEmote(me, em);
        try { sendEmote({ emoji: em }); } catch {}
      },
      
      hug(): void {
        // Trigger hug emote with proper scope access
        if (time - lastEmoteTime < EMOTE_COOLDOWN) return;
        lastEmoteTime = time;
        const em = '🤗';
        queueEmote(me, em);
        try { sendEmote({ emoji: em }); } catch {}
      },
      
      fish(): void {
        // Trigger fish emote with proper scope access
        if (time - lastEmoteTime < EMOTE_COOLDOWN) return;
        lastEmoteTime = time;
        const em = '🐟';
        queueEmote(me, em);
        try { sendEmote({ emoji: em }); } catch {}
      },
      
      wave(): void {
        // Trigger wave emote with proper scope access
        if (time - lastEmoteTime < EMOTE_COOLDOWN) return;
        lastEmoteTime = time;
        const em = '👋';
        queueEmote(me, em);
        try { sendEmote({ emoji: em }); } catch {}
      }
    };
  }

  function executeUserCode(): TilePt | null {
    if (!userMoveFunction) return null;
    
    try {
      let nextMove: TilePt | null = null;
      const api = createSelkieAPI();
      
      // Override directional functions to capture movement
      api.left = () => {
        const currentTile = centerTileOf(my.x, my.y);
        const target = { x: currentTile.x - 1, y: currentTile.y };
        if (inBounds(target.x, target.y) && isWalkableTile(target.x, target.y)) {
          nextMove = target;
        }
      };
      
      api.right = () => {
        const currentTile = centerTileOf(my.x, my.y);
        const target = { x: currentTile.x + 1, y: currentTile.y };
        if (inBounds(target.x, target.y) && isWalkableTile(target.x, target.y)) {
          nextMove = target;
        }
      };
      
      api.up = () => {
        const currentTile = centerTileOf(my.x, my.y);
        const target = { x: currentTile.x, y: currentTile.y - 1 };
        if (inBounds(target.x, target.y) && isWalkableTile(target.x, target.y)) {
          nextMove = target;
        }
      };
      
      api.down = () => {
        const currentTile = centerTileOf(my.x, my.y);
        const target = { x: currentTile.x, y: currentTile.y + 1 };
        if (inBounds(target.x, target.y) && isWalkableTile(target.x, target.y)) {
          nextMove = target;
        }
      };
      
      // Execute user function
      userMoveFunction(api);
      return nextMove;
      
    } catch (error: any) {
      codeError = `Runtime error: ${error.message}`;
      return null;
    }
  }

  function compileUserCode(code: string): boolean {
    try {
      codeError = '';
      // Save custom code to sessionStorage if it's the custom option
      if (selectedAlgorithm === 'Custom') {
        sessionStorage.setItem('selkieCustomCode', code);
      }
      
      // Simple validation and compilation
      if (!code.includes('function move(api)')) {
        codeError = 'Code must contain: function move(api) { ... }';
        return false;
      }
      
      // Create function from code
      const functionBody = `
        ${code}
        return move;
      `;
      userMoveFunction = new Function('', functionBody)();
      return true;
      
    } catch (error: any) {
      codeError = `Compile error: ${error.message}`;
      userMoveFunction = null;
      return false;
    }
  }

  function toggleAuto() {
    autoMode = !autoMode;
    if (autoMode) {
      const ct = centerTileOf(my.x, my.y);
      // If rocket isn't visible yet, explore toward nearby frontier; otherwise path to rocket
      let tgt: TilePt | null = null;
      const rocketVisible = rocketSiteSet && inBounds(rocketTileX, rocketTileY) && (discovered[idx(rocketTileX, rocketTileY)] !== 0);
      if (!rocketVisible) tgt = pickExploreTargetFrom(ct.x, ct.y) || pickWanderTargetFrom(ct.x, ct.y);
      if (!tgt && rocketSiteSet) tgt = { x: rocketTileX, y: rocketTileY };
      autoTarget = tgt;
      if (autoTarget) {
        autoPath = findAutoPath(ct.x, ct.y, autoTarget!.x, autoTarget!.y);
        if (!autoPath.length) autoPath = findPath(ct.x, ct.y, autoTarget!.x, autoTarget!.y);
      } else {
        autoPath = [];
      }
      autoReplanAt = time + 1.2 + Math.random()*1.2;
      autoConvergeAt = time + 9999; // do not converge until rocket is actually visible
      autoLastWaypointDist = Infinity;
      autoNoProgressSince = time;
      autoPauseUntil = 0;
      autoMistakeUntil = 0;
      autoNextHumanAt = time + 1.2;
    } else {
      keys.up = keys.down = keys.left = keys.right = false;
      autoPath = [];
      autoTarget = null;
      autoWiggleUntil = 0;
      autoLastWaypointDist = Infinity;
      autoNoProgressSince = time;
      autoPauseUntil = 0;
      autoMistakeUntil = 0;
      autoNextHumanAt = time + 1.2;
    }
  }

  function toggleProgrammingMode() {
    programmingMode = !programmingMode;
    if (programmingMode) {
      // Always load the selected algorithm when opening code editor
      if (selectedAlgorithm !== 'Custom') {
        userCode = defaultAlgorithms[selectedAlgorithm] || defaultAlgorithms['Default'];
        compileUserCode(userCode);
      } else {
        // Only for Custom: load saved code or default
        const savedCustomCode = sessionStorage.getItem('selkieCustomCode');
        if (savedCustomCode) {
          userCode = savedCustomCode;
        } else if (!userCode.trim()) {
          userCode = defaultAlgorithms['Custom'];
        }
        compileUserCode(userCode);
      }
    } else {
      // Don't disable auto mode when exiting code mode - preserve the state
      keys.up = keys.down = keys.left = keys.right = false;
      autoPath = [];
      autoTarget = null;
    }
  }

  function toggleCodeAutomation() {
    // Toggle auto mode without showing the programming interface
    autoMode = !autoMode;
    
    if (autoMode) {
      // Load and compile code if needed, but don't show the interface
      if (!userCode.trim()) {
        // Load the selected algorithm
        if (selectedAlgorithm === 'Custom') {
          const saved = sessionStorage.getItem('selkieCustomCode');
          userCode = saved || defaultAlgorithms['Default'];
        } else {
          userCode = defaultAlgorithms[selectedAlgorithm] || defaultAlgorithms['Default'];
        }
      }
      // Compile the code for auto mode
      compileUserCode(userCode);
      
      // Clear any manual paths
      autoPath = [];
      autoTarget = null;
    } else {
      // Clear movement keys when disabling auto
      keys.up = keys.down = keys.left = keys.right = false;
      autoPath = [];
      autoTarget = null;
    }
  }

  let raf = 0;
  let facingX = 1; // 1 right, -1 left
  let tPrev = 0;
  let time = 0;
  let lastEmoteTime = -Infinity;
  let wasAtEdge = false;
  let lastMoveSend = 0;
  // Next-room fallback: if the winner disappears before broadcasting the new map
  let nextMapDeadline = 0; // seconds timestamp
  let nextMapTriggered = false;
  function isLeader(): boolean {
    const ids = [me, ...players.keys()];
    ids.sort();
    return ids.length>0 && ids[0] === me;
  }
  function scheduleNextMapFallback(afterSec:number){
    const nowS = performance.now()/1000;
    nextMapDeadline = Math.max(nextMapDeadline, nowS + Math.max(0.5, afterSec));
    nextMapTriggered = false;
  }
  // Leaderboard: rocket finds per player (ephemeral)
  const winsBy = new Map<string, number>();
  let topLeaders: { id: string; name: string; count: number }[] = [];
  
  function recomputeLeaders() {
    const arr: { id: string; name: string; count: number }[] = [];
    for (const [id, count] of winsBy) {
      if (count <= 0) continue;
      const nm = getLeaderboardName(id);
      arr.push({ id, name: nm, count });
    }
    arr.sort((a,b) => b.count - a.count || a.name.localeCompare(b.name));
    topLeaders = arr.slice(0, 5);
  }
  function recordFind(peerId: string | null | undefined) {
    if (!peerId) return;
    winsBy.set(peerId, (winsBy.get(peerId) || 0) + 1);
    recomputeLeaders();
  }
  

  // Pixel sprite data removed; using image or simple rect fallback

  // Pastel color generator aimed for readable name tags on dark-ish bg
  function randomColor() {
    const h = Math.floor(Math.random() * 360); // any hue
    const s = 60; // moderate saturation for clarity
    const l = 78; // lightness for pastel, readable against dark bg
    return `hsl(${h} ${s}% ${l}%)`;
  }

  function clamp(v: number, min: number, max: number) {
    return Math.max(min, Math.min(max, v));
  }

  // HUD inset tracking (CSS px) and CSS scale for canvas sizing
  let hudTopCss = 0, hudBottomCss = 0;
  let cssScale = 1; // CSS px per canvas px
  function measureHudInsets() {
    const tops: number[] = [];
    const bottoms: number[] = [];
    const pushTop = (sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      tops.push(Math.max(0, Math.floor(r.bottom)));
    };
    const pushBottom = (sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      bottoms.push(Math.max(0, Math.floor(window.innerHeight - r.top)));
    };
    pushTop('.overlay');
    pushTop('.zoom-controls');
    pushBottom('.controls');
    pushBottom('.footer');
    hudTopCss = tops.length ? Math.max(...tops) : 0;
    hudBottomCss = bottoms.length ? Math.max(...bottoms) : 0;
  }

  function drawSprite(px: number, py: number, faceX: number, isInWater: boolean = false) {
    if (!ctx) return;
    const bob = Math.sin(time * 4 + (px+py)*0.01) * 2; // idle bob
    const x = Math.floor(px);
    const y = Math.floor(py + bob);
    
    // Apply water transparency effect
    const originalAlpha = ctx.globalAlpha;
    if (isInWater) {
      ctx.globalAlpha = 0.7; // Make selkie semi-transparent in water
    }
    
    if (!gbMode && selkieImg && selkieLoaded) {
      ctx.save();
      ctx.translate(x + SPRITE_W/2, y + SPRITE_H/2);
      ctx.scale(faceX, 1);
      ctx.drawImage(selkieImg, -SPRITE_W/2, -SPRITE_H/2, SPRITE_W, SPRITE_H);
      ctx.restore();
    } else {
      // In GB mode (or no sprite), draw a simple 1-bit-ish block with outline
      const fill = gbMode ? gbPickShade(3) : '#c7d0d9';
      ctx.fillStyle = fill;
      ctx.fillRect(x, y, SPRITE_W, SPRITE_H);
      // simple 1px black outline
      ctx.strokeStyle = gbMode ? gbPickShade(0) : '#000000';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, SPRITE_W - 1, SPRITE_H - 1);
    }
    
    // Restore original alpha
    if (isInWater) {
      ctx.globalAlpha = originalAlpha;
    }
  }

  function drawRocketAndPad(now: number) {
    if (!ctx) return;
    // Hide rocket until discovered like classic roguelikes
    const rtx = Math.floor(rocketPad.x / TILE);
    const rty = Math.floor(rocketPad.y / TILE);
    if (!inBounds(rtx, rty) || discovered[idx(rtx, rty)] === 0) return;
    // Draw image rocket when visible
    const dims = rocketDrawDims();
    if (rocketImg && rocketLoaded) {
      ctx.save();
      ctx.imageSmoothingEnabled = gbMode ? false : true;
      if (rocketState === 'idle') {
        ctx.globalAlpha = 0.9;
      }
      const drawX = Math.floor(rocket.x - dims.dw/2);
      const drawY = Math.floor(rocket.y - dims.dh/2);
      
      // Apply rotation for realistic angle changes during launch
      if (rocketState === 'launching' && rocket.angle !== 0) {
        ctx.save();
        ctx.translate(rocket.x, rocket.y);
        ctx.rotate(rocket.angle);
        ctx.drawImage(rocketImg, -dims.dw/2, -dims.dh/2, dims.dw, dims.dh);
        ctx.restore();
      } else {
        ctx.drawImage(rocketImg, drawX, drawY, dims.dw, dims.dh);
      }
      // Subtle pulsing ring to make it more visible when idle
      if (rocketState === 'idle') {
        const pulse = (Math.sin(now*4) * 0.5 + 0.5);
        const padX = Math.floor(rocketPad.x);
        const padY = Math.floor(rocketPad.y);
        ctx.globalAlpha = 0.5 + 0.3*pulse;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.strokeRect(padX, padY, TILE, TILE);
      }
      ctx.restore();
    } else {
      // fallback ASCII 'R'
      ctx.save();
      ctx.font = `${Math.floor(TILE)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText('R', Math.floor(rocket.x), Math.floor(rocket.y));
      ctx.restore();
    }

    // Countdown text (prelaunch) or cooldown text
    if (rocketState === 'countdown') {
      const remain = Math.max(0, countdownEndsAt - now);
      const txt = String(Math.ceil(remain));
      ctx.save();
      ctx.font = 'bold 22px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = gbMode ? gbPickShade(3) : '#ffffff';
      ctx.strokeStyle = gbMode ? gbPickShade(0) : 'rgba(0,0,0,0.85)';
      ctx.lineWidth = 3;
      ctx.strokeText(txt, rocket.x, rocket.y - dims.dh / 2 - 8);
      ctx.fillText(txt, rocket.x, rocket.y - dims.dh / 2 - 8);
      ctx.restore();
    }
    // Announcement text moved to a full-width DOM overlay
  }

  function drawDungeonEntrance() {
    if (!ctx) return;
    if (!entranceSet) return;
    // Hide until discovered
    if (!inBounds(entranceTileX, entranceTileY) || discovered[idx(entranceTileX, entranceTileY)] === 0) return;
    // Draw a small cave/doorway marker centered on the entrance tile
    const cx = entranceTileX * TILE + TILE/2;
    const cy = entranceTileY * TILE + TILE/2;
    ctx.save();
    ctx.globalAlpha = 0.95;
    const w = Math.floor(TILE*0.8);
    const h = Math.floor(TILE*0.65);
    const x = Math.floor(cx - w/2);
    const y = Math.floor(cy - h/2);
    // Dark doorway
    ctx.fillStyle = '#171515';
    ctx.fillRect(x, y, w, h);
    // Light stone outline
    ctx.strokeStyle = gbMode ? gbPickShade(2) : '#e0d0a0';
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  function drawNameTag(id: string, px: number, py: number) {
    if (!ctx) return;
    const raw = getDisplayName(id);
    const cc = (id === me) ? myCC : (country.get(id) || null);
    const flag = cc ? countryCodeToFlag(cc) : ''; // Use actual country flags
    const nameText = raw; // do not capitalize; render as-is
    ctx.save();
    
    // GBA-style pixelated font
    ctx.font = 'bold 7px "Quantico", sans-serif';
    ctx.textBaseline = 'bottom';
    
    // Strong outline for readability
    ctx.shadowColor = 'rgba(0,0,0,0.3)';
    ctx.shadowBlur = 2;
    ctx.shadowOffsetX = 1;
    ctx.shadowOffsetY = 1;
    
    // Player-specific color and opacity
    let col = id === me ? my.color : (players.get(id)?.color || '#ffffff');
    const isCurrentPlayer = id === me;
    ctx.globalAlpha = isCurrentPlayer ? 1.0 : 0.6; // Make other players' names more transparent
    ctx.fillStyle = gbMode ? '#e6edf3' : col;
    
    // Add dark outline for better contrast
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';

    const centerX = Math.floor(px + SPRITE_W/2);
    const y = Math.floor(py - 4);
    const gap = flag ? 2 : 0;
    
    ctx.textAlign = 'left';
    const flagW = flag ? Math.ceil(ctx.measureText(flag).width) : 0;
    const nameW = Math.ceil(ctx.measureText(nameText).width);
    const totalW = flagW + gap + nameW;
    const startX = centerX - Math.floor(totalW / 2);

    let x = startX;
    if (flag) {
      ctx.strokeText(flag, x, y);
      ctx.fillText(flag, x, y);
      x += flagW + gap;
    }
    ctx.strokeText(nameText, x, y);
    ctx.fillText(nameText, x, y);
    
    ctx.restore();
  }

  // Convert ISO country code (e.g., 'US') to flag emoji
  function countryCodeToFlag(cc: string | null | undefined): string {
    if (!cc) return '';
    const s = cc.trim().toUpperCase();
    if (s.length !== 2) return '';
    const A = 0x1F1E6;
    const Z = 0x1F1FF;
    const codePoints = [...s].map(ch => {
      const k = ch.charCodeAt(0) - 65; // 'A' = 65
      if (k < 0 || k > 25) return 0; // non A-Z
      return A + k;
    });
    if (codePoints.some(cp => cp < A || cp > Z)) return '';
    return String.fromCodePoint(...codePoints);
  }

  // Best-effort country detection via public IP geolocation endpoints
  async function detectCountryCode(): Promise<string | null> {
    const tryFetch = async (url: string, picker: (j: any) => string | null) => {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 3000);
        const r = await fetch(url, { signal: ctrl.signal });
        clearTimeout(t);
        if (!r.ok) return null;
        const j = await r.json();
        const v = picker(j);
        return (v && typeof v === 'string') ? v.toUpperCase().slice(0,2) : null;
      } catch {
        return null;
      }
    };
    // Try a couple of CORS-friendly services
    const fromIpapi = await tryFetch('https://ipapi.co/json/', j => j?.country || j?.country_code);
    if (fromIpapi) return fromIpapi;
    const fromIpwho = await tryFetch('https://ipwho.is/', j => j?.country_code);
    if (fromIpwho) return fromIpwho;
    // Last resort
    return null;
  }

  // Draw a solid vector heart (fully opaque, crisp edges)
  function drawSolidHeart(cx: number, cy: number, size: number) {
    if (!ctx) return;
    const s = size;
    ctx.save();
    // Pixel-align for crisper stroke
    ctx.translate(Math.floor(cx) + 0.5, Math.floor(cy) + 0.5);
    ctx.beginPath();
    // Heart path using two cubic beziers
    ctx.moveTo(0, -s * 0.20);
    ctx.bezierCurveTo(-s * 0.50, -s * 0.90, -s * 1.00, -s * 0.10, 0, s * 0.95);
    ctx.bezierCurveTo(s * 1.00, -s * 0.10, s * 0.50, -s * 0.90, 0, -s * 0.20);
    ctx.closePath();
    ctx.globalAlpha = 1;
    if (gbMode) {
      ctx.fillStyle = '#ff2f55';
      ctx.strokeStyle = '#7a0f24';
    } else {
      ctx.fillStyle = '#ff2f55';
      ctx.strokeStyle = '#7a0f24';
    }
    ctx.lineWidth = Math.max(1, Math.floor(s * 0.10));
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Draw an emoji emote at the specified position
  function drawEmote(cx: number, cy: number, emoji: string, size: number = 12, inWater: boolean = false) {
    if (!ctx) return;
    ctx.save();
    // Apply water transparency effect (same as selkies)
    ctx.globalAlpha = inWater ? 0.7 : 1.0;
    ctx.globalCompositeOperation = 'source-over';
    ctx.font = `${size}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#000000'; // Set a solid fill color as fallback
    // Add subtle shadow for better visibility
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowOffsetX = 1;
    ctx.shadowOffsetY = 1;
    ctx.shadowBlur = 2;
    ctx.fillText(emoji, Math.floor(cx), Math.floor(cy));
    ctx.restore();
  }

  // Simple item overlay drawing (trees, rocks, furniture, torches, etc.)
  type WorldItem = { x:number; y:number; kind: 'tree'|'rock'|'flower'|'table'|'barrel'|'plant'|'bed'|'crate'|'torch'|'sign'|'shell'|'starfish'|'driftwood'|'pebble'|'bush'|'lantern'|'bench'|'log'|'pool'|'umbrella'|'towel'|'floaty'|'mountain'|'palm'|'snowcap'|'debris'|'panel'|'booster' };
  let items: WorldItem[] = [];
  function drawItems(startTileX:number, startTileY:number, tilesWide:number, tilesHigh:number) {
    if (!ctx) return;
    const endX = startTileX + tilesWide;
    const endY = startTileY + tilesHigh;
    // simple deterministic hash to vary colors by position
    const ihash01 = (x:number,y:number)=>{
      let h = ((x|0)*73856093) ^ ((y|0)*19349663) ^ (mapSeed|0);
      h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
      return ((h>>>0) / 0xffffffff);
    };
    for (const it of items) {
      if (it.x < startTileX || it.x >= endX || it.y < startTileY || it.y >= endY) continue;
      // Respect fog-of-war: only draw items on discovered tiles
      if (discovered[idx(it.x, it.y)] === 0) continue;
      const x = it.x * TILE;
      const y = it.y * TILE;
      ctx.save();
      const r = ihash01(it.x, it.y);
      if (it.kind === 'tree') {
        ctx.fillStyle = '#2f6e3b';
        ctx.fillRect(x+1, y+1, TILE-2, TILE-2);
      } else if (it.kind === 'rock') {
        ctx.fillStyle = '#767e88';
        ctx.fillRect(x+2, y+2, TILE-4, TILE-4);
      } else if (it.kind === 'flower') {
        ctx.fillStyle = '#ff8bd0';
        ctx.fillRect(x+3, y+3, TILE-6, TILE-6);
      } else if (it.kind === 'bush') {
        ctx.fillStyle = '#3d8f44';
        ctx.fillRect(x+2, y+2, TILE-4, TILE-4);
      } else if (it.kind === 'pebble') {
        ctx.fillStyle = '#8f98a1';
        ctx.fillRect(x+4, y+4, TILE-8, TILE-8);
      } else if (it.kind === 'shell') {
        ctx.fillStyle = '#f2e6c9';
        ctx.fillRect(x+4, y+5, TILE-8, TILE-9);
      } else if (it.kind === 'starfish') {
        ctx.fillStyle = '#f08a41';
        ctx.fillRect(x+3, y+3, TILE-6, TILE-6);
      } else if (it.kind === 'driftwood') {
        ctx.fillStyle = '#7b5d3e';
        ctx.fillRect(x+1, y+TILE-4, TILE-2, 3);
      } else if (it.kind === 'log') {
        ctx.fillStyle = '#6a4b2b';
        ctx.fillRect(x+1, y+TILE-5, TILE-2, 4);
      } else if (it.kind === 'pool') {
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = '#3aa7e0';
        ctx.fillRect(x+1, y+1, TILE-2, TILE-2);
        ctx.globalAlpha = 1;
      } else if (it.kind === 'umbrella') {
        const colors = ['#e74c3c','#f39c12','#f1c40f','#9b59b6','#3498db','#2ecc71'];
        ctx.fillStyle = colors[Math.floor(r*colors.length) % colors.length];
        ctx.fillRect(x+2, y+2, TILE-4, TILE-4);
      } else if (it.kind === 'towel') {
        const colors = ['#6dc5ff','#ffd1dc','#a3e4d7','#fde68a','#c39bd3'];
        const c = colors[Math.floor(r*colors.length) % colors.length];
        ctx.fillStyle = c;
        ctx.fillRect(x+1, y+TILE-5, TILE-2, 4);
        // stripe
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        ctx.fillRect(x+1, y+TILE-4, TILE-2, 1);
      } else if (it.kind === 'floaty') {
        ctx.fillStyle = '#ffcc00';
        ctx.fillRect(x+3, y+3, TILE-6, TILE-6);
      } else if (it.kind === 'table') {
        ctx.fillStyle = '#7b5a37';
        ctx.fillRect(x+1, y+2, TILE-2, TILE-3);
      } else if (it.kind === 'bed') {
        ctx.fillStyle = '#9c6b4a';
        ctx.fillRect(x+1, y+1, TILE-2, TILE-2);
      } else if (it.kind === 'plant') {
        ctx.fillStyle = '#5aa04e';
        ctx.fillRect(x+2, y+2, TILE-4, TILE-4);
      } else if (it.kind === 'bench') {
        ctx.fillStyle = '#876846';
        ctx.fillRect(x+1, y+TILE-4, TILE-2, 3);
      } else if (it.kind === 'lantern') {
        ctx.fillStyle = '#ffd27a';
        ctx.fillRect(x+TILE-4, y+2, 3, 3);
      } else if (it.kind === 'palm') {
        ctx.fillStyle = '#2c8e4b';
        ctx.fillRect(x+3, y+1, 2, TILE-2); // trunk
        ctx.fillStyle = '#3fbf64';
        ctx.fillRect(x+1, y+1, TILE-2, 3); // fronds
      } else if (it.kind === 'mountain') {
        // Layered shading to suggest elevation
        ctx.fillStyle = '#6f7680'; // base shadow
        ctx.fillRect(x+1, y+3, TILE-2, TILE-3);
        ctx.fillStyle = '#8b929c'; // mid
        ctx.fillRect(x+2, y+2, TILE-4, TILE-3);
        ctx.fillStyle = '#a7afba'; // highlight
        ctx.fillRect(x+3, y+2, TILE-6, TILE-4);
      } else if (it.kind === 'snowcap') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x+3, y+1, TILE-6, 2);
      } else if (it.kind === 'debris') {
        ctx.fillStyle = '#a69b8f';
        ctx.fillRect(x+2, y+TILE-4, TILE-5, 2);
      } else if (it.kind === 'panel') {
        ctx.fillStyle = '#c0d4ff';
        ctx.fillRect(x+2, y+2, TILE-4, TILE-3);
      } else if (it.kind === 'booster') {
        ctx.fillStyle = '#ff8333';
        ctx.fillRect(x+3, y+1, TILE-6, TILE-2);
      } else if (it.kind === 'crate') {
        ctx.fillStyle = '#8a6f47';
        ctx.fillRect(x+1, y+1, TILE-2, TILE-2);
      } else if (it.kind === 'barrel') {
        ctx.fillStyle = '#6b5234';
        ctx.fillRect(x+2, y+1, TILE-4, TILE-2);
      } else if (it.kind === 'torch') {
        ctx.fillStyle = '#ffcc66';
        ctx.fillRect(x+3, y+1, TILE-6, TILE-6);
      } else if (it.kind === 'sign') {
        ctx.fillStyle = '#c9a66b';
        ctx.fillRect(x+2, y+2, TILE-4, TILE-4);
      }
      ctx.restore();
    }
  }

  function shortId(id: string) {
    const tail = (id || '').replace(/[^a-z0-9]/gi, '').slice(-6) || Math.random().toString(36).slice(2, 8);
    return 'selkie-' + tail.toLowerCase();
  }

  // Generate a lowercase client-side name from the provided selkie/folklore list
  function getSelkieName(peerID: string): string {
    // Use our deterministic mapping
    return getSelkieNameFromPeerID(peerID).toLowerCase();
  }

  type Particle = { x:number; y:number; vx:number; vy:number; life:number; max:number; size:number; type:'splash' | 'paddle' };
  const particles: Particle[] = [];
  type Emote = { owner:string; emoji:string; start:number; duration:number };
  const emotes: Emote[] = [];
  const lastEmoteBy = new Map<string, number>();

  function splash(x:number, y:number) {
    // Create more particles for water splashing effect
    for (let i=0;i<8;i++) {
      const a = Math.random()*Math.PI*2;
      const s = 0.8 + Math.random()*2.2; // Slightly varied speed
      particles.push({ 
        x, 
        y, 
        vx: Math.cos(a)*s, 
        vy: Math.sin(a)*s - 0.3, // Slight upward bias for water splash
        life:0, 
        max:25+Math.random()*25, // Longer lasting particles
        size:1.5+Math.random()*2, 
        type:'splash' 
      });
    }
  }

  function paddleSplash(x:number, y:number) {
    // Create subtle paddling ripples - fewer, smaller particles
    for (let i=0;i<3;i++) {
      const a = Math.random()*Math.PI*2;
      const s = 0.3 + Math.random()*0.8; // Much slower speed
      particles.push({ 
        x: x + (Math.random()-0.5)*8, // Spread around selkie
        y: y + (Math.random()-0.5)*8, 
        vx: Math.cos(a)*s, 
        vy: Math.sin(a)*s, // No upward bias, just gentle ripples
        life:0, 
        max:15+Math.random()*15, // Shorter lasting
        size:0.8+Math.random()*1, // Much smaller particles
        type:'paddle' 
      });
    }
  }

  // Exhaust/fire removed as requested

  function loop(ts?: number) {
    raf = requestAnimationFrame(loop);
    if (!ctx) return;
    const now = (ts ?? performance.now())/1000;
    const dt = tPrev ? Math.min(0.05, now - tPrev) : 0.016;
    tPrev = now; time += dt;
    const oldX = my.x, oldY = my.y;

    // Periodic map validation check (only after boot is complete)
    if (!isBooting && !isTransitioningMap && bootDecided) {
      // Check every 2 seconds, keep retrying until map is valid
      if (now - lastMapValidationTime > 2.0) {
        lastMapValidationTime = now;

        // Check if map is blank (all walls)
        const isBlank = dungeon.every(tile => tile === '#');
        if (isBlank) {
          mapValidationRetries++;
          console.warn(`Map appears blank (retry ${mapValidationRetries}), fetching seed from server...`);

          // Fetch from server and regenerate
          const hasExternalServer = SEED_ENDPOINT !== '' && SEED_ENDPOINT !== 'local';
          if (hasExternalServer) {
            (async () => {
              const s = await fetchRoomState();
              if (s) {
                console.log(`Found seed from server: ${s.seed}, regenerating map...`);
                roomVersion = s.version|0;
                mapSeed = s.seed>>>0;
                regenerate(s.seed>>>0, 'coast');
              } else {
                console.warn(`Server returned no seed (retry ${mapValidationRetries})`);
              }
            })();
          } else {
            // P2P mode: try to get seed from connected peers via hello broadcast
            console.warn(`No external server, waiting for peer seed sync...`);
          }
        }
      }
    }
    // Determine if rocket is currently visible (tile discovered)
    const rocketVisible = rocketSiteSet && inBounds(rocketTileX, rocketTileY) && (discovered[idx(rocketTileX, rocketTileY)] !== 0);
    if (!hiddenPlayers.has(me)) {
      // Build normalized movement vector to avoid faster diagonals
      let vx = 0, vy = 0;
      if (keys.up) vy -= 1;
      if (keys.down) vy += 1;
      if (keys.left) vx -= 1;
      if (keys.right) vx += 1;
      if (vx !== 0 && vy !== 0) { const s = 1/Math.SQRT2; vx *= s; vy *= s; }
      
      // Dynamic speed based on current mode
      let currentSpeed;
      if (programmingMode || autoMode) {
        currentSpeed = CODE_SPEED; // Both programming and auto modes use CODE_SPEED
      } else {
        currentSpeed = MANUAL_SPEED; // Manual control gets 2x speed boost
      }
      
      // Apply terrain speed modifiers
      const playerTile = centerTileOf(my.x, my.y);
      const currentTerrain = inBounds(playerTile.x, playerTile.y) ? tget(playerTile.x, playerTile.y) : '.';
      let terrainModifier = 1.0;
      
      if (currentTerrain === '~') {
        terrainModifier = 0.25; // Water is slow but viable (25% speed)
      } else if (currentTerrain === ',') {
        terrainModifier = 0.7; // Sand is moderately slower (70% speed)
      }
      // Floor '.' keeps full speed (100%)
      
      currentSpeed *= terrainModifier;
      vx *= currentSpeed; vy *= currentSpeed;
      const nx = my.x + vx;
      const ny = my.y + vy;
      // Collision against walls using center-point test
      const canMove = (px:number,py:number)=>{
        const cx = Math.floor((px + SPRITE_W/2) / TILE);
        const cy = Math.floor((py + SPRITE_H/2) / TILE);
        return inBounds(cx,cy) && isWalkableTile(cx,cy);
      };
      // Try axis-separated movement for smoother sliding
      if (canMove(nx, my.y)) my.x = nx;
      if (canMove(my.x, ny)) my.y = ny;
      my.x = clamp(my.x, 0, WORLD_W - SPRITE_W);
      my.y = clamp(my.y, 0, WORLD_H - SPRITE_H);
    }
    
    // Auto-board rocket when manually moving within 3 tiles (only in manual mode)
    if (rocketSiteSet && !programmingMode && !autoMode && rocketState === 'idle') {
      const playerTile = centerTileOf(my.x, my.y);
      const distToRocket = Math.abs(playerTile.x - rocketTileX) + Math.abs(playerTile.y - rocketTileY);
      
      if (distToRocket <= 3 && distToRocket > 0) {
        // Auto-move to rocket when close (only in manual mode)
        const path = findPath(playerTile.x, playerTile.y, rocketTileX, rocketTileY);
        if (path.length > 0) {
          autoPath = path;
          autoTarget = { x: rocketTileX, y: rocketTileY };
        }
      }
    }
    
    // Check for paddling when moving in water
    if (oldX !== my.x || oldY !== my.y) {
      const newPlayerTile = centerTileOf(my.x, my.y);
      const newTerrain = inBounds(newPlayerTile.x, newPlayerTile.y) ? tget(newPlayerTile.x, newPlayerTile.y) : '.';
      
      // Create small paddling ripples when moving in water
      if (newTerrain === '~') {
        paddleSplash(my.x + SPRITE_W/2, my.y + SPRITE_H/2);
      }
    }
    
    // Check for entering launchpad to reserve rocket (client-side request)
    maybeBeginLaunch(now);
    if (!hiddenPlayers.has(me) && (oldX !== my.x || oldY !== my.y) && (time - lastMoveSend) >= MOVE_INTERVAL) {
      lastMoveSend = time;
      try { sendMove({ x: Math.floor(my.x), y: Math.floor(my.y) }); } catch {}
    }
    const dx = my.x - oldX, dy = my.y - oldY;
    if (dx !== 0) facingX = dx > 0 ? 1 : -1;
    const speed = Math.hypot(dx, dy);
    // Reveal around player (shared fog-of-war) - 9x9 square
    const visR = 4; // tiles (9x9 = -4 to +4)
    const pcx = Math.floor((my.x + SPRITE_W/2)/TILE);
    const pcy = Math.floor((my.y + SPRITE_H/2)/TILE);
    for (let dy=-visR; dy<=visR; dy++){
      for (let dx=-visR; dx<=visR; dx++){
        const tx=pcx+dx, ty=pcy+dy; if (!inBounds(tx,ty)) continue;
        // Square fog reveal instead of circular
        const ii = idx(tx,ty);
        if (discovered[ii] === 0) { discovered[ii] = 1; pendingReveal.push(ii); }
      }
    }
    // Send reveal deltas on throttle
    if (pendingReveal.length && (time - lastRevealSend) >= MOVE_INTERVAL) {
      const CHUNK = 256;
      const sendChunk = pendingReveal.splice(0, CHUNK);
      try { sendReveal({ idx: sendChunk }); } catch {}
      lastRevealSend = time;
    }

    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    // Auto-move: execute user code when autoMode is active
    if (autoMode) {
      // Pause auto if we're boarding/launching or hidden
      if (hiddenPlayers.has(me) || rocketState === 'launching') {
        keys.up = keys.down = keys.left = keys.right = false;
      } else {
        // Execute user code for movement
        keys.up = keys.down = keys.left = keys.right = false;
        
        if (time - lastCodeExecution > 0.1) { // Execute every 100ms - faster decision making
          const nextMove = executeUserCode();
          if (nextMove) {
            const currentPos = centerTileOf(my.x, my.y);
            autoTarget = nextMove;
            autoPath = findPath(currentPos.x, currentPos.y, nextMove.x, nextMove.y);
          }
          lastCodeExecution = time;
        }
        
        // Follow the path if we have one
        if (autoPath.length) {
          const next = autoPath[0];
          const targetPx = next.x * TILE + TILE/2 - SPRITE_W/2;
          const targetPy = next.y * TILE + TILE/2 - SPRITE_H/2;
          const dx = targetPx - my.x;
          const dy = targetPy - my.y;
          const tol = 1;
          
          if (Math.abs(dx) <= tol && Math.abs(dy) <= tol) {
            autoPath.shift();
          } else {
            keys.left = dx < -tol;
            keys.right = dx > tol;
            keys.up = dy < -tol;
            keys.down = dy > tol;
          }
        }
      }
    }
    
    // Compute camera based on zoom level
    const viewW = CANVAS_W / zoom;
    const viewH = CANVAS_H / zoom;
    let targetCamX: number;
    let targetCamY: number;
    const centerX = my.x + SPRITE_W/2;
    const centerY = my.y + SPRITE_H/2;
    const baseZoomLevel = baseZoom();
    
    if (zoom <= baseZoomLevel) {
      // When zoomed out to show full map, center the world in the viewport
      targetCamX = (WORLD_W - viewW) / 2;
      targetCamY = (WORLD_H - viewH) / 2;
    } else {
      // When zoomed in, always center on the selkie
      targetCamX = centerX - viewW/2;
      targetCamY = centerY - viewH/2;
    }
    
    camX = targetCamX;
    camY = targetCamY;

    ctx.save();
    ctx.scale(zoom, zoom);
    ctx.translate(-camX, -camY);
    // Draw colorful pixel tiles in the visible viewport with fog of war
    ctx.imageSmoothingEnabled = false;
    const startTileX = Math.max(0, Math.floor(camX / TILE) - 1);
    const startTileY = Math.max(0, Math.floor(camY / TILE) - 1);
    const tilesWide = Math.min(WORLD_TILES_W - startTileX, Math.ceil(viewW / TILE) + 2);
    const tilesHigh = Math.min(WORLD_TILES_H - startTileY, Math.ceil(viewH / TILE) + 2);
    ctx.fillStyle = gbMode ? gbPickShade(0) : '#0b0f14';
    ctx.fillRect(camX, camY, viewW, viewH);
    // helpers for deterministic per-tile variance
    const hash01 = (x:number,y:number)=>{
      let h = ((x|0)*73856093) ^ ((y|0)*19349663) ^ (mapSeed|0);
      h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
      return ((h>>>0) / 0xffffffff);
    };
    const lerpColor = (a:[number,number,number], b:[number,number,number], t:number): string => {
      const r = Math.round(a[0] + (b[0]-a[0])*t);
      const g = Math.round(a[1] + (b[1]-a[1])*t);
      const bch = Math.round(a[2] + (b[2]-a[2])*t);
      return `rgb(${r},${g},${bch})`;
    };
    const palettes = {
      grass: [[46, 125, 50],[34, 94, 40],[60, 160, 70]] as [number,number,number][],
      // Warmer, brighter sand for beaches
      sand:  [[210, 190, 140],[196, 176, 128],[224, 204, 156]] as [number,number,number][],
      // Neutral stone for dungeon floors (used if worldMode === 'dungeon')
      rock:  [[90, 96, 108],[112, 120, 132],[142, 150, 164]] as [number,number,number][],
      water: [[33, 87, 154],[42, 123, 191],[24, 66, 125]] as [number,number,number][],
      // Terracotta roofs/walls to reduce gray monotony
      roof:  [[176, 92, 54],[196, 110, 68],[156, 78, 42]] as [number,number,number][],
    };
    const pick = (arr:[number,number,number][], t:number)=>{
      const i = Math.min(arr.length-2, Math.floor(t*(arr.length-1)));
      const tt = t*(arr.length-1)-i;
      return lerpColor(arr[i], arr[i+1], tt);
    };
    // Draw solid colored pixels instead of ASCII glyphs, with subtle variance
    for (let ty = 0; ty < tilesHigh; ty++) {
      for (let tx = 0; tx < tilesWide; tx++) {
        const gx = startTileX + tx;
        const gy = startTileY + ty;
        const seen = discovered[idx(gx,gy)] !== 0;
        if (!seen) continue;
        const ch = tget(gx,gy);
        const r = hash01(gx,gy);
        let fill = '#000';
        if (ch === '~') {
          // Animated water tint
          const anim = (Math.sin((time*1.5) + (gx+gy)*0.25)*0.5 + 0.5);
          fill = pick(palettes.water, (r*0.5 + anim*0.5));
        } else if (ch === ',') {
          fill = pick(palettes.sand, r*0.7 + 0.15); // bias to mid/dark tones
        } else if (ch === '#') {
          fill = pick(palettes.roof, r);
        } else { // '.'
          // Different floors for mode: grass in coast, rock in dungeon
          fill = worldMode === 'coast' ? pick(palettes.grass, r) : pick(palettes.rock, r);
        }
        // GB palette quantization + dithering
        if (gbMode) {
          ctx.fillStyle = gbQuantize(fill, gx, gy);
        } else {
          ctx.fillStyle = fill;
        }
        ctx.fillRect(gx*TILE, gy*TILE, TILE, TILE);
        // Wet sand band: darken sand edges that touch water for visual depth
        if (ch === ',') {
          const waterL = gx>0 && tget(gx-1,gy) === '~';
          const waterR = gx<WORLD_TILES_W-1 && tget(gx+1,gy) === '~';
          const waterT = gy>0 && tget(gx,gy-1) === '~';
          const waterB = gy<WORLD_TILES_H-1 && tget(gx,gy+1) === '~';
          if (waterL || waterR || waterT || waterB) {
            if (!gbMode) {
              ctx.fillStyle = 'rgba(24, 56, 72, 0.28)';
            } else {
              ctx.fillStyle = gbPickShade(1);
            }
            if (waterT) ctx.fillRect(gx*TILE, gy*TILE, TILE, 1);
            if (waterB) ctx.fillRect(gx*TILE, gy*TILE+TILE-1, TILE, 1);
            if (waterL) ctx.fillRect(gx*TILE, gy*TILE, 1, TILE);
            if (waterR) ctx.fillRect(gx*TILE+TILE-1, gy*TILE, 1, TILE);
          }
        }
        // Improve dungeon floor readability with a subtle checker and faint grid lines
        if (!gbMode && worldMode === 'dungeon' && ch === '.') {
          if (((gx ^ gy) & 1) === 0) {
            ctx.fillStyle = `rgba(255,255,255,${DUNGEON_GRID.checker})`;
            ctx.fillRect(gx*TILE, gy*TILE, TILE, TILE);
          }
          // top line
          ctx.fillStyle = `rgba(255,255,255,${DUNGEON_GRID.top})`;
          ctx.fillRect(gx*TILE, gy*TILE, TILE, 1);
          // left line
          ctx.fillStyle = `rgba(255,255,255,${DUNGEON_GRID.left})`;
          ctx.fillRect(gx*TILE, gy*TILE, 1, TILE);
        }
        // Optional light outline for walls to pop
        if (!gbMode) {
          if (ch === '#') {
            ctx.fillStyle = 'rgba(0,0,0,0.25)';
            ctx.fillRect(gx*TILE, gy*TILE+TILE-1, TILE, 1);
          }
        }
      }
    }

    // Draw items on top of tiles
    drawItems(startTileX, startTileY, tilesWide, tilesHigh);

    // No starfield in dungeon

    // Update particles (splashes only)
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += 60*dt; // approx frames
      
      // Apply physics for water particles
      if (p.type === 'splash') {
        // Add gravity for realistic water droplet movement
        p.vy += 150 * dt; // gravity acceleration
        // Add air resistance to slow particles down
        p.vx *= (1 - 0.8 * dt);
        p.vy *= (1 - 0.3 * dt);
      } else if (p.type === 'paddle') {
        // Gentle ripple physics - minimal movement, mostly fading in place
        p.vx *= (1 - 2.0 * dt); // Slow down quickly
        p.vy *= (1 - 2.0 * dt);
      }
      
      p.x += p.vx * 60 * dt;
      p.y += p.vy * 60 * dt;
      
      if (p.life >= p.max) particles.splice(i, 1);
    }
    // Draw particles beneath sprites as water droplets
    for (const p of particles) {
      if (!ctx) break;
      ctx.save();
      
      if (p.type === 'splash') {
        // Calculate fade alpha based on particle life
        const fadeAlpha = 1 - (p.life / p.max);
        ctx.globalAlpha = Math.max(0.1, fadeAlpha * 0.8);
        
        // Use varying water-blue colors
        const blues = ['#4a9fff', '#87ceeb', '#b4dcff', '#6bb6ff'];
        ctx.fillStyle = blues[Math.floor(p.life / 10) % blues.length];
        
        // Draw as small circles instead of dots for better water effect
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * fadeAlpha, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.type === 'paddle') {
        // Subtle paddling ripples - much more transparent
        const fadeAlpha = 1 - (p.life / p.max);
        ctx.globalAlpha = Math.max(0.05, fadeAlpha * 0.3); // Much more transparent
        
        // Lighter water colors for subtle ripples
        const lightBlues = ['#87ceeb', '#b4dcff', '#c7e9ff', '#daf3ff'];
        ctx.fillStyle = lightBlues[Math.floor(p.life / 5) % lightBlues.length];
        
        // Draw as tiny circles for ripple effect
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * fadeAlpha * 0.8, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Legacy particle rendering for other types
        ctx.globalAlpha = 0.7;
        ctx.fillStyle = '#b4dcff';
        ctx.font = `${Math.max(10, Math.floor(TILE*0.8))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillText('.', Math.floor(p.x), Math.floor(p.y));
      }
      
      ctx.restore();
    }

    // Update rocket state machine
    // When idle or countdown, rocket stays on pad
    if (rocketState === 'countdown' && now >= countdownEndsAt) {
      rocketState = 'launching';
      rocketBoarding = false;
      launchStartTime = now; // Initialize launch time
      
      // Show "Blast off!" message in cool colors
      setAnnouncement('BLAST OFF!', 2.0);
      
      // No launch effects - clean rocket launch
      
      try { sendRocket({ type: 'launch' }); } catch {}
      scheduleNextMapFallback(3.5);
    }
    if (rocketState === 'launching') {
      const launchTime = time - launchStartTime;
      
      // Rocket ascent - move UP into space with much slower speed
      const speed = 2; // 2x slower upward speed 
      rocket.y -= speed; // Move UP (subtract from Y)
      
      // More frequent realistic rocket angle adjustments - like wind corrections and course adjustments
      if (Math.random() < 0.2) { // 20% chance each frame to adjust angle (more frequent)
        const maxAngleChange = 0.08; // Small angle changes in radians (~4.6 degrees)
        rocket.angle += (Math.random() - 0.5) * maxAngleChange;
        // Keep angle within reasonable bounds
        rocket.angle = Math.max(-0.2, Math.min(0.2, rocket.angle));
      }
      
      // Add subtle smoke puffs from rocket exhaust
      if (Math.random() < 0.3) { // 30% chance each frame for subtle exhaust
        const dims = rocketDrawDims();
        launchEffects.push({
          x: rocket.x + (Math.random() - 0.5) * 8, // Small spread
          y: rocket.y + dims.dh/2 + Math.random() * 5, // Just below rocket
          vx: (Math.random() - 0.5) * 20, // Gentle horizontal drift
          vy: Math.random() * 30 + 10, // Slow downward drift
          life: Math.random() * 1.5 + 0.5, // Fade out over 0.5-2 seconds
          type: 'smoke'
        });
      }
      
      // Update launch effects
      launchEffects = launchEffects.filter(effect => {
        effect.x += effect.vx * dt;
        effect.y += effect.vy * dt;
        effect.vy += 200 * dt; // gravity
        effect.life -= dt;
        return effect.life > 0;
      });
      
      const { dh } = rocketDrawDims();
      const offTop = (rocket.y + dh/2) < -200;
      if (offTop) {
        // Announce the winner before clearing everything
        const winnerName = launchWinnerName || (launchWinnerId ? (names.get(launchWinnerId) || shortId(launchWinnerId)) : 'someone');
        
        // Broadcast launch announcement with all passengers to all players
        const passengerNames = rocketPassengerOrder.map(id => getCleanName(id));
        try { 
          sendRocket({ 
            type: 'launchAnnouncement', 
            passengers: passengerNames,
            timestamp: time
          }); 
        } catch {}
        
        // Create launch message showing all passengers in boarding order
        const passengerText = passengerNames.length > 1 
          ? passengerNames.slice(0, -1).join(', ') + ' and ' + passengerNames[passengerNames.length - 1]
          : passengerNames[0] || 'someone';
        setAnnouncement(`🚀 ${passengerText} blasted off!`, 2.0); // Shorter duration

        // Start 5-second countdown before next game
        nextGameCountdownEndsAt = now + 5.0;
        rocketState = 'cooldown'; // Change to cooldown state for countdown
        
        // Clear all passengers and effects before new map
        rocketPassengers.clear();
        rocketPassengerOrder = [];
        launchEffects = [];
        rocket.angle = 0; // Reset rocket angle
      }
    }
    
    // Handle 5-second countdown before next game starts
    if (rocketState === 'cooldown' && nextGameCountdownEndsAt > 0) {
      const nowS = performance.now() / 1000;
      const timeLeft = nextGameCountdownEndsAt - nowS;
      
      if (timeLeft > 0) {
        const countdown = Math.ceil(timeLeft);
        setAnnouncement(`Next game starts in ${countdown}...`, 0.5);
      } else {
        // Countdown finished, start new game
        nextGameCountdownEndsAt = 0;
        void resetWorldAfterLaunch();
      }
    }
    
    // Fallback: if no newMap arrives in time, the elected leader advances the room
    if ((rocketState === 'launching' || rocketState === 'cooldown') && nextMapDeadline>0 && !nextMapTriggered) {
      const nowS = performance.now()/1000;
      if (nowS >= nextMapDeadline && isLeader()) {
        // Force next map as a safety; treat self as winner to reuse logic
        reservedBy = me;
        rocketState = 'launching';
        nextMapTriggered = true;
        void resetWorldAfterLaunch();
      }
    }

    // Prune peers that appear gone (no messages for a while) as a safety
    {
      const nowS = performance.now()/1000;
      const STALE_SEC = 20;
      for (const id of Array.from(players.keys())){
        const ls = lastSeenAt.get(id) ?? nowS;
        if ((nowS - ls) > STALE_SEC) {
          players.delete(id);
          activePeers.delete(id);
          facing.delete(id);
          names.delete(id);
          country.delete(id);
          lastPos.delete(id);
          hiddenPlayers.delete(id);
          lastSeenAt.delete(id);
        }
      }
    }
    // Draw remote players (hide until they move, unless within line of sight)
    for (const [id, p] of players) {
      if (hiddenPlayers.has(id)) { lastPos.set(id, { x: p.x, y: p.y }); continue; }
      const ct = centerTileOf(p.x, p.y);
      const inSight = inBounds(ct.x, ct.y) && (discovered[idx(ct.x, ct.y)] !== 0);
      const shouldDraw = activePeers.has(id) || inSight;
      if (shouldDraw) {
        const fx = facing.get(id) ?? 1;
        // Check if other player is in water
        const playerTile = centerTileOf(p.x, p.y);
        const terrain = inBounds(playerTile.x, playerTile.y) ? tget(playerTile.x, playerTile.y) : '.';
        const inWater = terrain === '~';
        drawSprite(p.x, p.y, fx, inWater);
        if (showPlayerNames) drawNameTag(id, p.x, p.y);
      }
      lastPos.set(id, { x: p.x, y: p.y });
    }
    // Draw me
    if (!hiddenPlayers.has(me)) {
      // Check if current player is in water
      const myTile = centerTileOf(my.x, my.y);
      const myTerrain = inBounds(myTile.x, myTile.y) ? tget(myTile.x, myTile.y) : '.';
      const inWater = myTerrain === '~';
      drawSprite(my.x, my.y, facingX, inWater);
      if (showPlayerNames) drawNameTag(me, my.x, my.y);
    }

    // Draw entrance marker and rocket
    if (entranceSet) drawDungeonEntrance();
    if (rocketSiteSet) drawRocketAndPad(now);

    // Draw emotes above owners
    for (let i = emotes.length - 1; i >= 0; i--) {
      const e = emotes[i];
      const owner = e.owner === me ? my : players.get(e.owner);
      if (!owner) { emotes.splice(i,1); continue; }
      const elapsed = (time - e.start);
      const t = elapsed / e.duration;
      if (t >= 1) { emotes.splice(i,1); continue; }
      // Tiny emote appearing in front of the selkie based on facing direction
      const facingDirection = e.owner === me ? facingX : (facing.get(e.owner) ?? 1);
      const facingOffset = 9 * facingDirection; // distance in front of selkie
      const cx = owner.x + SPRITE_W/2 + facingOffset;
      
      // Apply the same bounce as the selkie
      const bob = Math.sin(time * 4 + (owner.x + owner.y) * 0.01) * 2;
      const cy = owner.y + SPRITE_H/2 + bob - 2; // center height of selkie with bounce, 2px up
      
      // Check if selkie is in water for transparency
      const ownerTile = centerTileOf(owner.x, owner.y);
      const terrain = inBounds(ownerTile.x, ownerTile.y) ? tget(ownerTile.x, ownerTile.y) : '.';
      const inWater = terrain === '~';
      
      // Add slight upward drift over time
      const rise = -1 * t; // gentle upward movement
      drawEmote(cx, cy + rise, e.emoji, 5, inWater);
    }
    
    // Draw EXTRAVAGANT launch effects ON TOP of everything else
    if (launchEffects.length > 0) {
      ctx.save();
      for (const effect of launchEffects) {
        const alpha = Math.max(0.3, effect.life / 3); // Keep more opaque longer
        ctx.globalAlpha = alpha;
        
        if (effect.type === 'explosion') {
          const size = 8 + (1 - effect.life) * 6; // Small explosions
          const gradient = ctx.createRadialGradient(effect.x, effect.y, 0, effect.x, effect.y, size);
          gradient.addColorStop(0, '#ffff00');
          gradient.addColorStop(0.5, '#ff6600');
          gradient.addColorStop(1, 'rgba(255, 0, 0, 0)');
          ctx.fillStyle = gradient;
          ctx.beginPath();
          ctx.arc(effect.x, effect.y, size, 0, Math.PI * 2);
          ctx.fill();
          
        } else if (effect.type === 'flame') {
          const size = 6 + (1 - effect.life) * 4; // Small flames
          ctx.fillStyle = '#ff8800';
          ctx.beginPath();
          ctx.ellipse(effect.x, effect.y, size*0.7, size, 0, 0, Math.PI * 2);
          ctx.fill();
          
        } else if (effect.type === 'smoke') {
          const size = 3 + (1 - effect.life) * 3; // Smaller, more subtle smoke
          ctx.fillStyle = `rgba(140, 140, 140, ${alpha * 0.4})`; // Lighter, more transparent
          ctx.beginPath();
          ctx.arc(effect.x, effect.y, size, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }
    
    ctx.restore(); // end camera transform
  }

  let room: any;
  let sendHello: (data: any, peerId?: string) => void;
  let onHello: (cb: (data: any, peerId: string) => void) => void;
  let sendMove: (data: any, peerId?: string) => void;
  let onMove: (cb: (data: any, peerId: string) => void) => void;
  let sendEmote: (data: any, peerId?: string) => void;
  let onEmote: (cb: (data: any, peerId: string) => void) => void;
  let sendRocket: (data: any, peerId?: string) => void;
  let onRocket: (cb: (data: any, peerId: string) => void) => void;
  let sendReveal: (data: any, peerId?: string) => void;
  let onReveal: (cb: (data: any, peerId: string) => void) => void;
  // Incoming move throttling per peer
  const lastMoveAt = new Map<string, number>();
  // Shared fog-of-war buffers
  let pendingReveal: number[] = [];
  let lastRevealSend = 0;

  // Seed authority: the peer whose seed we adopt during a short join window
  let seedAuthorityId: string | null = null;
  let seedLockDeadline = 0; // seconds timestamp; during this window we may adopt a peer's seed once
  function nowSeconds() { return performance.now()/1000; }

  // Boot flow: avoid rendering a map that will immediately refresh after peer discovery
  let isBooting = true; // true until we pick a seed (from server, peer, or self)
  let bootDecided = false; // ensure we only finalize boot once
  let isLoadingMap = false; // loading map phase after connections
  let loadingProgress = 0; // progress bar value 0-100
  let isTransitioningMap = false; // 3-second delay between maps for sync
  let lastMapValidationTime = 0; // Track last time we checked map validity
  let mapValidationRetries = 0; // Track number of retries
  function startLoopOnce(){ if (!raf) loop(); }
  function endBoot(){
    if (bootDecided) return;
    bootDecided = true;
    // Start loading map phase
    isLoadingMap = true;
    loadingProgress = 0;
    
    // Animate progress bar over 2 seconds
    const progressInterval = setInterval(() => {
      loadingProgress += 5; // Increment by 5% every 100ms
      if (loadingProgress >= 100) {
        clearInterval(progressInterval);
        loadingProgress = 100;
      }
    }, 100);
    
    // Wait 2 seconds to give peers time to connect
    setTimeout(() => {
      clearInterval(progressInterval);
      isLoadingMap = false;
      isBooting = false;
      loadingProgress = 0;
      // Recalculate HUD insets now that overlays are visible
      startLoopOnce();
    }, 2000);
  }

  

  

  function setupKeys() {
    const down = (e: KeyboardEvent) => {
      // Disable all keyboard controls when programming interface is open or during rocket launch
      if (programmingMode || rocketState === 'launching') return;
      
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('.controls') || t.closest('.zoom-controls') || t.closest('button') || t.closest('a'))) return;
      let moved = false;
      if (['ArrowUp','KeyW'].includes(e.code)) { keys.up = true; moved = true; }
      if (['ArrowDown','KeyS'].includes(e.code)) { keys.down = true; moved = true; }
      if (['ArrowLeft','KeyA'].includes(e.code)) { keys.left = true; moved = true; }
      if (['ArrowRight','KeyD'].includes(e.code)) { keys.right = true; moved = true; }
      if (moved) stopAutoDueToManual();
      if (e.code === 'Space') triggerEmote();
      if (e.code === 'KeyH') triggerHugEmote();
      if (e.code === 'KeyF') triggerFishEmote();
      if (e.code === 'KeyV') triggerWaveEmote();
    };
    const up = (e: KeyboardEvent) => {
      // Disable all keyboard controls when programming interface is open
      if (programmingMode) return;
      
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('.controls') || t.closest('.zoom-controls') || t.closest('button') || t.closest('a'))) return;
      if (['ArrowUp','KeyW'].includes(e.code)) keys.up = false;
      if (['ArrowDown','KeyS'].includes(e.code)) keys.down = false;
      if (['ArrowLeft','KeyA'].includes(e.code)) keys.left = false;
      if (['ArrowRight','KeyD'].includes(e.code)) keys.right = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    // Return cleanup so callers can tear down listeners during unmount
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }


  function setZoom(z: number) {
    const minZ = baseZoom();
    zoom = clamp(z, minZ, 3);
    // Save zoom preference
    try { localStorage.setItem('selkies_zoom', zoom.toString()); } catch {}
  }
  function toggleGBMode() {
    gbMode = !gbMode;
    try { localStorage.setItem('selkies_gbmode', gbMode ? '1' : '0'); } catch {}
  }
  function zoomIn() { setZoom(zoom * 1.15); }
  function zoomOut() { setZoom(zoom / 1.15); }
  function zoomReset() { setZoom(baseZoom()); }
  function zoomDefault() { setZoom(3); }

  function blurTarget(t: EventTarget | null) {
    try {
      const el = t as HTMLElement | null;
      if (el && typeof (el as any).blur === 'function') (el as any).blur();
    } catch {}
  }

  // Initialize local seed server if no external endpoint
  function initializeLocalSeedServer() {
    if (!localSeedServer) {
      localSeedServer = {
        rooms: new Map(),
        initialized: true
      };
      console.log('Initialized local in-memory seed server');
    }
  }

  // Local seed server functions
  function localFetchRoomState(roomName: string) {
    if (!localSeedServer) return null;
    const room = localSeedServer.rooms.get(roomName);
    return room ? { seed: room.seed, version: room.version } : null;
  }

  function localSetRoomSeed(roomName: string, newSeed: number, prevVersion: number) {
    if (!localSeedServer) return false;
    
    const currentRoom = localSeedServer.rooms.get(roomName);
    const currentVersion = currentRoom ? currentRoom.version : 0;
    
    // Version control: only allow update if prevVersion matches current
    if (currentRoom && prevVersion !== currentVersion) {
      return false; // Version conflict
    }
    
    const nextVersion = currentVersion + 1;
    localSeedServer.rooms.set(roomName, {
      seed: newSeed,
      version: nextVersion
    });
    
    console.log(`Local seed server: Set room ${roomName} to seed ${newSeed} (v${nextVersion})`);
    return { version: nextVersion };
  }

  // Server-side seed helpers (uses local server if SEED_ENDPOINT is empty)
  async function fetchRoomState() {
    if (SEED_ENDPOINT === '' || SEED_ENDPOINT === 'local') {
      // In P2P hybrid mode, local seed server is just for tracking, not authority
      return localFetchRoomState(ROOM_NAME);
    }
    try {
      const r = await fetch(`${SEED_ENDPOINT}/room/${encodeURIComponent(ROOM_NAME)}`);
      if (!r.ok) return null;
      const j = await r.json();
      if (typeof j.seed === 'number' && typeof j.version === 'number') return { seed: (j.seed>>>0), version: j.version|0 };
    } catch {}
    return null;
  }
  async function setRoomSeed(newSeed:number, prevVersion:number) {
    if (SEED_ENDPOINT === '' || SEED_ENDPOINT === 'local') {
      // In P2P hybrid mode, update local tracking but rely on P2P broadcast
      const result = localSetRoomSeed(ROOM_NAME, newSeed, prevVersion);
      if (result && typeof result === 'object' && 'version' in result) {
        roomVersion = result.version;
        // Always return true for P2P mode since broadcast handles distribution
        return true;
      }
      return false;
    }
    try {
      const r = await fetch(`${SEED_ENDPOINT}/room/${encodeURIComponent(ROOM_NAME)}`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ seed: (newSeed>>>0), prevVersion }) });
      if (!r.ok) return false;
      const j = await r.json();
      if (j && typeof j.version === 'number') { roomVersion = j.version|0; return true; }
    } catch {}
    return false;
  }

  // Global leaderboard helpers. Use same-origin if SEED_ENDPOINT is empty.
  type LBEntry = { id: string; name: string; count: number; cc?: string };
  async function fetchLeaderboard(): Promise<LBEntry[] | null> {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3000);
      const base = (SEED_ENDPOINT || '');
      const r = await fetch(`${base}/leaderboard/${encodeURIComponent(ROOM_NAME)}`, { signal: ctrl.signal });
      clearTimeout(t);
      if (!r.ok) return null;
      const j = await r.json();
      if (Array.isArray(j)) return j as LBEntry[];
      return null;
    } catch { return null; }
  }
  async function bumpLeaderboard(byId: string, displayName: string) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3000);
      const base = (SEED_ENDPOINT || '');
      await fetch(`${base}/leaderboard/${encodeURIComponent(ROOM_NAME)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: byId, name: displayName, delta: 1, cc: (myCC ? String(myCC).toUpperCase().slice(0,2) : undefined) }), signal: ctrl.signal
      });
      clearTimeout(t);
      const lb = await fetchLeaderboard();
      if (lb && lb.length) {
        winsBy.clear();
        for (const e of lb) winsBy.set(e.id, Math.max(0, e.count|0));
        for (const e of lb) {
          if (e.name && typeof e.name === 'string') names.set(e.id, sanitizeName(e.name));
          if (e.cc && typeof e.cc === 'string') country.set(e.id, e.cc.toUpperCase().slice(0,2));
        }
        recomputeLeaders();
      }
    } catch { /* ignore */ }
  }

  // Start map transition with 3-second delay for all users
  function startMapTransition(seed: number, mode?: 'dungeon' | 'coast') {
    if (isTransitioningMap) return; // Prevent multiple transitions
    
    isTransitioningMap = true;
    loadingProgress = 0;
    
    // Clear announcement from previous map
    clearAnnouncement();
    
    // Show transition loading screen
    const progressInterval = setInterval(() => {
      loadingProgress += (100 / 30); // 30 steps over 3 seconds (100ms each)
      if (loadingProgress >= 100) {
        clearInterval(progressInterval);
        loadingProgress = 100;
      }
    }, 100);
    
    // After 3 seconds, generate the new map
    setTimeout(() => {
      clearInterval(progressInterval);
      isTransitioningMap = false;
      loadingProgress = 0;
      regenerate(seed, mode);
    }, 3000);
  }

  // Generate world and place spawn + entrance/rocket site
  function regenerate(seed:number, mode?: 'dungeon' | 'coast'){
    mapSeed = seed>>>0;
    if (mode) worldMode = mode;

    console.log(`Regenerating map with seed: ${mapSeed}, mode: ${worldMode}`);

    // Clear all rocket animations and effects
    launchEffects = [];
    rocket.angle = 0;
    rocketPassengers.clear();
    rocketPassengerOrder = [];
    hiddenPlayers.clear();
    rocketState = 'idle';
    rocketBoarding = false;

    // Clear any announcements
    clearAnnouncement();

    // Initialize game timing
    gameStartTime = performance.now() / 1000;
    rocketFoundTime = 0;
    nextGameCountdownEndsAt = 0;

      const d = generateAdventureWorld(WORLD_TILES_W, WORLD_TILES_H, mapSeed);
      dungeon = d.tiles.slice();
      console.log(`Map generated: ${dungeon.length} tiles, first tile: ${dungeon[0]}`);
      discovered = new Uint8Array(WORLD_TILES_W * WORLD_TILES_H);
      // Accept items if provided
      items = Array.isArray((d as any).items) ? (d as any).items.slice() : [];
      // Choose spawn strictly inside the dungeon rooms area on a valid tile.
      const sx = (d as any).spawnX as number | undefined;
      const sy = (d as any).spawnY as number | undefined;
      const rx0 = (d as any).rocketX as number | undefined;
      const ry0 = (d as any).rocketY as number | undefined;
      const ex0 = (d as any).entranceX as number | undefined;
      const ey0 = (d as any).entranceY as number | undefined;
      const rooms = (d as any).rooms as { x:number;y:number;w:number;h:number;cx:number;cy:number }[] | undefined;
      const hasOpenNeighbors = (tx:number,ty:number)=>{
        let open=0; if (isWalkableTile(tx+1,ty)) open++; if (isWalkableTile(tx-1,ty)) open++; if (isWalkableTile(tx,ty+1)) open++; if (isWalkableTile(tx,ty-1)) open++; return open>=2;
      };
      // Ensure spawn has breathing room: require majority of 3x3 around be walkable
      const hasSpaceAround = (tx:number, ty:number, r=1)=>{
        let count = 0, total = 0;
        for (let dy=-r; dy<=r; dy++){
          for (let dx=-r; dx<=r; dx++){
            const x = tx+dx, y = ty+dy;
            if (!inBounds(x,y)) continue;
            total++;
            if (isWalkableTile(x,y)) count++;
          }
        }
        // For a 3x3 (total up to 9), require at least 6 walkable tiles
        return count >= Math.min(total, 6);
      };
      // Avoid spawning too close to the rocket when present
      // Increase distance to ensure joiners don't immediately find the rocket
      const MIN_SPAWN_ROCKET_DIST_TILES = 48;
      const farFromRocket = (tx:number,ty:number)=>{
        if (typeof rx0 === 'number' && typeof ry0 === 'number'){
          const dx = tx - rx0; const dy = ty - ry0;
          return (dx*dx + dy*dy) >= (MIN_SPAWN_ROCKET_DIST_TILES*MIN_SPAWN_ROCKET_DIST_TILES);
        }
        return true;
      };
      const floodFrom = (sx:number, sy:number, mark: Uint8Array)=>{
        if (!inBounds(sx,sy) || !isWalkableTile(sx,sy)) return 0;
        let count = 0; const q:number[] = [];
        const start = idx(sx,sy); if (mark[start]) return 0; mark[start]=1; q.push(start); count++;
        const dirs = [1, -1, WORLD_TILES_W, -WORLD_TILES_W];
        while (q.length){
          const i = q.shift()!; const x=i%WORLD_TILES_W, y=(i/WORLD_TILES_W)|0;
          for (const ddir of dirs){
            const ni = i + ddir; let nx=x, ny=y; if (ddir===1) nx++; else if (ddir===-1) nx--; else if (ddir>0) ny++; else ny--;
            if (!inBounds(nx,ny)) continue; if (!isWalkableTile(nx,ny)) continue; if (mark[ni]) continue; mark[ni]=1; q.push(ni); count++;
          }
        }
        return count;
      };
      // Compute loose dungeon bounds from rooms; if missing, allow whole map
      let dMinX = 0, dMinY = 0, dMaxX = WORLD_TILES_W-1, dMaxY = WORLD_TILES_H-1;
      if (rooms && rooms.length) {
        dMinX = Math.min(...rooms.map(r=>r.x)) - 1;
        dMinY = Math.min(...rooms.map(r=>r.y)) - 1;
        dMaxX = Math.max(...rooms.map(r=>r.x + r.w - 1)) + 1;
        dMaxY = Math.max(...rooms.map(r=>r.y + r.h - 1)) + 1;
        dMinX = Math.max(0, dMinX); dMinY = Math.max(0, dMinY);
        dMaxX = Math.min(WORLD_TILES_W-1, dMaxX); dMaxY = Math.min(WORLD_TILES_H-1, dMaxY);
      }
      const inDungeonBounds = (tx:number,ty:number)=> tx>=dMinX && ty>=dMinY && tx<=dMaxX && ty<=dMaxY;

      // Random spawn point for all players - deterministic based on map seed
      // This ensures everyone spawns at the same random location per map
      const seededRandom = (seed: number) => {
        let x = Math.sin(seed) * 10000;
        return x - Math.floor(x);
      };
      const SPAWN_X = Math.floor(seededRandom(mapSeed * 123) * (WORLD_TILES_W * 0.8)) + Math.floor(WORLD_TILES_W * 0.1);
      const SPAWN_Y = Math.floor(seededRandom(mapSeed * 456) * (WORLD_TILES_H * 0.8)) + Math.floor(WORLD_TILES_H * 0.1);
      
      let placed = false;
      // Try the random spawn location first
      if (inBounds(SPAWN_X, SPAWN_Y) && isWalkableTile(SPAWN_X, SPAWN_Y)) {
        my.x = SPAWN_X * TILE; 
        my.y = SPAWN_Y * TILE; 
        placed = true;
      }
      
      // If fixed spawn isn't walkable, find nearest walkable tile
      if (!placed) {
        let bestDist = Infinity;
        let bestX = SPAWN_X, bestY = SPAWN_Y;
        
        // Search in expanding squares around the random spawn point
        for (let radius = 1; radius < 20 && !placed; radius++) {
          for (let dy = -radius; dy <= radius; dy++) {
            for (let dx = -radius; dx <= radius; dx++) {
              // Only check the perimeter of current radius
              if (Math.abs(dx) !== radius && Math.abs(dy) !== radius) continue;
              
              const tx = SPAWN_X + dx;
              const ty = SPAWN_Y + dy;
              
              if (inBounds(tx, ty) && isWalkableTile(tx, ty)) {
                const dist = Math.abs(dx) + Math.abs(dy);
                if (dist < bestDist) {
                  bestDist = dist;
                  bestX = tx;
                  bestY = ty;
                }
              }
            }
          }
          if (bestDist < Infinity) {
            my.x = bestX * TILE;
            my.y = bestY * TILE;
            placed = true;
          }
        }
      }
      
      // Absolute fallback
      if (!placed) { my.x = TILE*2; my.y = TILE*2; }
    // Compute reachable area via BFS
    const pcx = Math.floor((my.x+SPRITE_W/2)/TILE), pcy = Math.floor((my.y+SPRITE_H/2)/TILE);
    const q: number[] = [];
    const dist = new Int32Array(WORLD_TILES_W * WORLD_TILES_H).fill(-1);
    const push = (x:number,y:number)=>{ if (!inBounds(x,y)) return; if (!isWalkableTile(x,y)) return; const i=idx(x,y); if (dist[i]!==-1) return; dist[i]=0; q.push(i); };
    push(pcx,pcy);
    const dirs = [1, -1, WORLD_TILES_W, -WORLD_TILES_W];
    while (q.length){
      const i = q.shift()!;
      const x = i % WORLD_TILES_W, y = (i / WORLD_TILES_W) | 0;
      for (const d of dirs){
        const ni = i + d;
        let nx = x, ny = y;
        if (d === 1) nx++; else if (d === -1) nx--; else if (d > 0) ny++; else ny--;
        if (!inBounds(nx,ny)) continue;
        if (!isWalkableTile(nx,ny)) continue;
        const ii = idx(nx,ny);
        if (dist[ii] !== -1) continue;
        dist[ii] = dist[i] + 1;
        q.push(ii);
      }
    }
    // Use generator-provided dungeon entrance and rocket positions
    const ex = ex0;
    const ey = ey0;
    if (typeof ex === 'number' && typeof ey === 'number') { entranceTileX = ex; entranceTileY = ey; entranceSet = true; }
    const rx = rx0;
    const ry = ry0;
    if (typeof rx === 'number' && typeof ry === 'number') {
      // Validate rocket is on walkable terrain, relocate if needed
      let finalRocketX = rx;
      let finalRocketY = ry;
      
      if (!inBounds(rx, ry) || !isWalkableTile(rx, ry)) {
        // Find nearest walkable tile using BFS
        const found = findNearestWalkable(rx, ry);
        if (found) {
          finalRocketX = found.x;
          finalRocketY = found.y;
        } else {
          // Fallback: find ANY walkable tile on the map
          let foundAny = false;
          for (let y = 0; y < WORLD_TILES_H && !foundAny; y++) {
            for (let x = 0; x < WORLD_TILES_W && !foundAny; x++) {
              if (isWalkableTile(x, y)) {
                finalRocketX = x;
                finalRocketY = y;
                foundAny = true;
              }
            }
          }
        }
      }
      
      rocketTileX = finalRocketX; rocketTileY = finalRocketY; rocketSiteSet = true;
      rocketPad.x = rocketTileX*TILE;
      rocketPad.y = rocketTileY*TILE;
      const dims = rocketDrawDims();
      rocket.x = Math.floor(rocketPad.x + TILE/2);
      rocket.y = Math.floor(rocketPad.y - dims.dh/2);
      rocketState = 'idle';
    } else { rocketSiteSet = false; }
    // Safety: ensure current spawn can reach rocket; if not, relocate to a reachable tile in the rocket's land component
    if (rocketSiteSet) {
      const st = centerTileOf(my.x, my.y);
      const pathToRocket = findPath(st.x, st.y, rocketTileX, rocketTileY);
      const spawnWalkable = (tx:number,ty:number)=> inBounds(tx,ty) && isWalkableTile(tx,ty);
      const relocateToRocketComponent = () => {
        // BFS from rocket tile across walkable terrain ('.' and ',')
        const vis = new Uint8Array(WORLD_TILES_W * WORLD_TILES_H);
        const dist = new Int32Array(WORLD_TILES_W * WORLD_TILES_H).fill(-1);
        const q:number[] = [];
        const ridx = idx(rocketTileX, rocketTileY);
        if (!spawnWalkable(rocketTileX, rocketTileY)) return false;
        vis[ridx] = 1; dist[ridx] = 0; q.push(ridx);
        const dirs = [1,-1,WORLD_TILES_W,-WORLD_TILES_W];
        const cand: TilePt[] = [];
        while (q.length){
          const i = q.shift()!;
          const x = i % WORLD_TILES_W, y = (i / WORLD_TILES_W) | 0;
          // Prefer roomy spots away from rocket tile by distance in tiles
          const dtiles = dist[i];
          if (dtiles >= MIN_SPAWN_ROCKET_DIST_TILES && hasOpenNeighbors(x,y) && hasSpaceAround(x,y)) cand.push({x,y});
          for (const d of dirs){
            const ni = i + d; let nx=x, ny=y; if (d===1) nx++; else if (d===-1) nx--; else if (d>0) ny++; else ny--;
            if (!inBounds(nx,ny)) continue;
            if (vis[ni]) continue;
            if (!spawnWalkable(nx,ny)) continue;
            vis[ni] = 1; dist[ni] = dist[i] + 1; q.push(ni);
          }
        }
        if (!cand.length) {
          // Fallback: pick the farthest reachable walkable tile from rocket
          let far=-1, fx=rocketTileX, fy=rocketTileY;
          for (let yy=0; yy<WORLD_TILES_H; yy++){
            for (let xx=0; xx<WORLD_TILES_W; xx++){
              const ii = idx(xx,yy);
              if (!vis[ii]) continue;
              if (!spawnWalkable(xx,yy)) continue;
              if (dist[ii] > far) { far = dist[ii]; fx=xx; fy=yy; }
            }
          }
          if (far >= 0) { my.x = fx*TILE; my.y = fy*TILE; return true; }
          return false;
        }
        // Pick candidate closest to previous intended spawn if available, else random
        let best: TilePt | null = null; let bestD = Infinity;
        const target = (typeof sx === 'number' && typeof sy === 'number' && inBounds(sx,sy)) ? {x:sx,y:sy} : centerTileOf(my.x,my.y);
        for (const c of cand){
          const dx = c.x - target.x, dy = c.y - target.y; const d = dx*dx + dy*dy;
          if (d < bestD) { bestD = d; best = c; }
        }
        if (!best) best = cand[Math.floor(Math.random()*cand.length)];
        my.x = best.x * TILE; my.y = best.y * TILE;
        return true;
      };
      if (!pathToRocket || !pathToRocket.length) {
        // Try generator-provided spawn first
        let moved=false;
        if (typeof sx === 'number' && typeof sy === 'number' && inBounds(sx,sy) && isWalkableTile(sx,sy)) {
          my.x = sx*TILE; my.y = sy*TILE; moved=true;
        }
        const st2 = centerTileOf(my.x, my.y);
        const p2 = findPath(st2.x, st2.y, rocketTileX, rocketTileY);
        if (!p2 || !p2.length) relocateToRocketComponent();
      }
      // If current spawn is too close to rocket, relocate within rocket's land component to a farther tile
      const cur = centerTileOf(my.x, my.y);
      const dxr = cur.x - rocketTileX, dyr = cur.y - rocketTileY;
      const d2r = dxr*dxr + dyr*dyr;
      if (d2r < (MIN_SPAWN_ROCKET_DIST_TILES*MIN_SPAWN_ROCKET_DIST_TILES)) {
        relocateToRocketComponent();
      }
    }
    reservedBy = null; hiddenPlayers.clear();
    // reset fog
    discovered.fill(0);
    // reveal initial area around spawn - 9x9 square
    const visR = 4; // tiles (9x9 = -4 to +4)
    const pcxi = Math.floor((my.x + SPRITE_W/2)/TILE);
    const pcyi = Math.floor((my.y + SPRITE_H/2)/TILE);
    for (let dy=-visR; dy<=visR; dy++){
      for (let dx=-visR; dx<=visR; dx++){
        const tx=pcxi+dx, ty=pcyi+dy; if (!inBounds(tx,ty)) continue;
        // Square reveal instead of circular
        discovered[idx(tx,ty)] = 1;
      }
    }
    // After spawning/regenerating, snap camera centering on next frame
    initialCentered = true;
  // Recompute auto path if enabled
  if (autoMode) {
    const ct = centerTileOf(my.x, my.y);
    const rocketVisible = rocketSiteSet && inBounds(rocketTileX, rocketTileY) && (discovered[idx(rocketTileX, rocketTileY)] !== 0);
    if (rocketVisible) {
      autoPath = findPath(ct.x, ct.y, rocketTileX, rocketTileY);
    } else {
      const tgt = pickExploreTargetFrom(ct.x, ct.y) || pickWanderTargetFrom(ct.x, ct.y);
      if (tgt) {
        autoPath = findAutoPath(ct.x, ct.y, tgt.x, tgt.y);
        if (!autoPath.length) autoPath = findPath(ct.x, ct.y, tgt.x, tgt.y);
      } else {
        autoPath = [];
      }
    }
  }
  }

  // Setup CodeMirror when programming mode opens
  $: if (programmingMode && editorElement && !editorView) {
    editorView = new EditorView({
      doc: userCode,
      extensions: [
        basicSetup,
        javascript(),
        oneDark,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            userCode = update.state.doc.toString();
            compileUserCode(userCode);
          }
        })
      ],
      parent: editorElement
    });
  }
  
  // Update CodeMirror when userCode changes externally (e.g., from dropdown)
  $: if (editorView && userCode !== editorView.state.doc.toString()) {
    editorView.dispatch({
      changes: {
        from: 0,
        to: editorView.state.doc.length,
        insert: userCode
      }
    });
  }
  
  // Cleanup CodeMirror when programming mode closes
  $: if (!programmingMode && editorView) {
    editorView.destroy();
    editorView = null as any;
  }

  // Update canvas size to match browser viewport
  function updateCanvasSize() {
    const aspectRatio = window.innerWidth / window.innerHeight;
    
    if (aspectRatio > 1.5) {
      // Wide screen: use actual viewport dimensions to prevent centering issues
      CANVAS_W = window.innerWidth;
      CANVAS_H = window.innerHeight;
    } else {
      // Mobile/portrait: use actual viewport dimensions for proper centering
      CANVAS_W = window.innerWidth;
      CANVAS_H = window.innerHeight;
    }
    
    if (canvas) {
      canvas.width = CANVAS_W;
      canvas.height = CANVAS_H;
    }
  }

  onMount(async () => {
    
    ctx = canvas.getContext('2d');
    updateCanvasSize();
    // Load selkie sprite image (64x64)
    selkieImg = new Image();
    selkieImg.src = '/static/img/selkie.png';
    selkieImg.onload = () => { selkieLoaded = true; };
    selkieImg.onerror = () => { console.warn('Failed to load selkie image'); };
    rocketImg = new Image();
    rocketImg.src = '/static/img/rocket.png';
    rocketImg.onload = () => { rocketLoaded = true; };
    rocketImg.onerror = () => { console.warn('Failed to load rocket image'); };
    
    // Initialize local seed server if no external endpoint (but don't enable server mode yet)
    const hasExternalSeedEndpoint = SEED_ENDPOINT !== '';
    if (!hasExternalSeedEndpoint) {
      initializeLocalSeedServer();
      console.log('Initialized local in-memory seed server (P2P hybrid mode)');
    }
    
    // Sync with external seed server if available
    if (hasExternalSeedEndpoint) {
      const s = await fetchRoomState();
      if (s) {
        // Server has a seed, use it
        mapSeed = (s.seed>>>0);
        roomVersion = s.version|0;
        console.log(`Using seed from server: ${mapSeed}`);
      } else {
        // Server doesn't have a seed yet, create one and send it
        const newSeed = Math.floor(Math.random()*1e9)>>>0;
        const ok = await setRoomSeed(newSeed, 0);
        if (ok) {
          mapSeed = newSeed;
          console.log(`Created new seed on server: ${mapSeed}`);
        } else {
          // If setting failed, try fetching again in case another user just created one
          const s2 = await fetchRoomState();
          if (s2) {
            mapSeed = (s2.seed>>>0);
            roomVersion = s2.version|0;
            console.log(`Using seed from server (retry): ${mapSeed}`);
          }
        }
      }
      // With an external server, we can immediately generate using authoritative seed
      regenerate(mapSeed, worldMode);
      endBoot();
    } else {
      // Without external server, use enhanced P2P mode with local seed tracking
      // We will set up the room and handlers first, then decide below.
    }
    seedLockDeadline = nowSeconds() + 2.0; // legacy; harmless since adoption is now one-time regardless of time
    // Initialize zoom: check for saved preference, default to 300% on first load
    const savedZoom = localStorage.getItem('selkies_zoom');
    if (savedZoom) {
      zoom = clamp(parseFloat(savedZoom), baseZoom(), 3);
    } else {
      // Default to 300% on first load
      zoom = 3;
    }
    initialCentered = true;
    // Ensure canvas scales to fit without changing aspect ratio
    window.addEventListener('resize', updateCanvasSize);
    const cleanupKeys = setupKeys();

    room = joinRoom({ appId: 'podman-desktop-3m' }, ROOM_NAME);
    me = selfId;
    const actionsHello = room.makeAction('hello');
    sendHello = actionsHello[0];
    onHello = actionsHello[1];
    const actionsMove = room.makeAction('move');
    sendMove = actionsMove[0];
    onMove = actionsMove[1];
    const actionsEmote = room.makeAction('emote');
    sendEmote = actionsEmote[0];
    onEmote = actionsEmote[1];
    const actionsRocket = room.makeAction('rocket');
    sendRocket = actionsRocket[0];
    onRocket = actionsRocket[1];
    const actionsReveal = room.makeAction('reveal');
    sendReveal = actionsReveal[0];
    onReveal = actionsReveal[1];

    // Resolve my country code in background and broadcast when known
    (async () => {
      try {
        const cc = await detectCountryCode();
        if (cc) {
          myCC = cc;
          const payload: any = { x: my.x, y: my.y, color: my.color, name: names.get(me) };
          payload.seed = mapSeed; payload.mode = worldMode; payload.cc = myCC;
          try { sendHello(payload); } catch {}
        }
      } catch {}
    })();

    onHello((data, peerId) => {
      // Maintain a local alias and pastel color for each remote peer.
      lastSeenAt.set(peerId, performance.now()/1000);
      const existing = players.get(peerId);
      const color = existing?.color ?? randomColor();
      const x = clamp(data.x ?? existing?.x ?? 0, 0, WORLD_W - SPRITE_W);
      const y = clamp(data.y ?? existing?.y ?? 0, 0, WORLD_H - SPRITE_H);
      players.set(peerId, { x, y, color });
      peerCount = players.size + 1;
      if (!names.has(peerId)) names.set(peerId, getSelkieName(peerId));
      // Capture remote country code (if provided)
      try {
        const cc = (typeof data?.cc === 'string') ? data.cc.toUpperCase().slice(0,2) : null;
        if (cc) country.set(peerId, cc);
      } catch {}
      lastMoveAt.set(peerId, performance.now()/1000);
      // Seed authority policy:
      // - With external server: we prefer server state, but we still observe peer seeds as a hint in case a client missed the newMap broadcast.
      // - Without external server: adopt a peer's seed only once during the join window, then lock.
      if (SEED_ENDPOINT === '' || SEED_ENDPOINT === 'local') {
        const s = (data && typeof data.seed === 'number') ? (data.seed>>>0) : null;
        if (s !== null && seedAuthorityId === null) {
          seedAuthorityId = peerId;
          const mode = (data && (data.mode === 'dungeon' || data.mode === 'coast')) ? data.mode : 'coast';
          if (!bootDecided) {
            regenerate(s, mode);
            endBoot();
            // Broadcast our adopted seed to ensure all peers sync
            const payload: any = { x: my.x, y: my.y, color: my.color, name: names.get(me) };
            if (myCC) payload.cc = myCC;
            payload.seed = mapSeed; payload.mode = worldMode;
            try { sendHello(payload); } catch {}
          } else if (s !== mapSeed) {
            // After boot, ignore late conflicting seeds due to established authority
            console.log(`Ignoring conflicting seed ${s} from ${peerId}, using established seed ${mapSeed}`);
          }
        }
      } else {
        // Server mode: if a peer advertises a different seed than our local, reconcile with server.
        const hinted = (data && typeof data.seed === 'number') ? (data.seed>>>0) : null;
        if (hinted !== null && (hinted>>>0) !== (mapSeed>>>0)) {
          // Fetch authoritative room state and update if we are stale.
          (async () => {
            const s = await fetchRoomState();
            if (s && (s.seed>>>0) !== (mapSeed>>>0)) {
              roomVersion = s.version|0;
              regenerate(s.seed>>>0, 'coast');
            }
          })();
        }
      }
      // Reply to non-ACK hellos; include seed when no server endpoint so newcomers sync
      if (!data?.ack) {
        const payload: any = { x: my.x, y: my.y, color: my.color, name: names.get(me), ack: true };
        if (myCC) payload.cc = myCC;
        // Always include our current seed/mode so late joiners or missed broadcasts can catch up.
        payload.seed = mapSeed; payload.mode = worldMode;
        try { sendHello(payload, peerId); } catch {}
      }
    });

    onMove((data, peerId) => {
      const now = performance.now()/1000;
      const last = lastMoveAt.get(peerId) ?? 0;
      if (now - last < MOVE_INTERVAL * 0.5) return; // drop overly frequent updates
      lastSeenAt.set(peerId, now);
      const p = players.get(peerId) || { x: 0, y: 0, color: randomColor() };
      const prev = { x: p.x, y: p.y };
      p.x = clamp(data.x ?? p.x, 0, WORLD_W - SPRITE_W);
      p.y = clamp(data.y ?? p.y, 0, WORLD_H - SPRITE_H);
      players.set(peerId, p);
      
      // Check for paddling when other players move in water
      if (prev.x !== p.x || prev.y !== p.y) {
        const newPlayerTile = centerTileOf(p.x, p.y);
        const newTerrain = inBounds(newPlayerTile.x, newPlayerTile.y) ? tget(newPlayerTile.x, newPlayerTile.y) : '.';
        
        // Create small paddling ripples when other selkies move in water
        if (newTerrain === '~') {
          paddleSplash(p.x + SPRITE_W/2, p.y + SPRITE_H/2);
        }
      }
      
      // Estimate remote facing based on last movement delta
      const dx = p.x - prev.x;
      if (dx !== 0) facing.set(peerId, dx > 0 ? 1 : -1);
      lastPos.set(peerId, prev);
      lastMoveAt.set(peerId, now);
      // Mark this peer as active once any move is observed
      activePeers.add(peerId);
    });

    onReveal((data, peerId) => {
      lastSeenAt.set(peerId, performance.now()/1000);
      // Expect { idx: number[] } where idx values are 0..(WORLD_TILES_W*WORLD_TILES_H-1)
      const arr = (data && Array.isArray(data.idx)) ? data.idx as number[] : [];
      for (const i of arr) {
        if (i >= 0 && i < discovered.length) discovered[i] = 1;
      }
    });

    onEmote((data, peerId) => {
      lastSeenAt.set(peerId, performance.now()/1000);
      // Display the emoji that was sent
      const emoji = data?.emoji || '❤️';
      queueEmote(peerId, emoji);
    });

    onRocket(async (data, peerId) => {
      lastSeenAt.set(peerId, performance.now()/1000);
      const type = data?.type as string;
      if (!type) return;
      if (type === 'reserve') {
        const nowS = performance.now()/1000;
        if (rocketState === 'idle') {
          reservedBy = data.by;
          rocketPad.x = Math.floor(data.px ?? rocketPad.x);
          rocketPad.y = Math.floor(data.py ?? rocketPad.y);
          const dims = rocketDrawDims();
          rocket.x = Math.floor(rocketPad.x + TILE/2);
          rocket.y = Math.floor(rocketPad.y - dims.dh/2);
          rocketState = 'countdown';
          rocketBoarding = true;
          launchWinnerId = reservedBy;
          launchWinnerName = (typeof data.winner === 'string' && data.winner) ? data.winner : (reservedBy ? (names.get(reservedBy) || shortId(reservedBy)) : 'someone');
          
          // Initialize passenger list
          rocketPassengers.clear();
          rocketPassengerOrder = [];
          if (Array.isArray(data.passengers)) {
            data.passengers.forEach(id => {
              rocketPassengers.add(id);
              rocketPassengerOrder.push(id);
              hiddenPlayers.add(id);
            });
          }
          
          // Record when rocket was found for timing display (if not already set)
          if (rocketFoundTime === 0) {
            rocketFoundTime = nowS;
            const timeToFind = rocketFoundTime - gameStartTime;
            const minutes = Math.floor(timeToFind / 60);
            const seconds = Math.floor(timeToFind % 60);
            const timeStr = minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
            
            setAnnouncement(`${launchWinnerName} found the rocket in ${timeStr}! Others can board (${rocketPassengers.size}/${MAX_ROCKET_PASSENGERS})`, 3.0);
          } else {
            setAnnouncement(`${launchWinnerName} found the rocket! Others can board (${rocketPassengers.size}/${MAX_ROCKET_PASSENGERS})`, 3.0);
          }
          const duration = (typeof data.durationSec === 'number' && data.durationSec>0) ? data.durationSec : 5.0;
          countdownEndsAt = nowS + duration;
          
          // Record the finder in leaderboard when first reserve observed
          recordFind(reservedBy);
          // If a remote peer is the finder, bump global leaderboard.
          if (reservedBy && reservedBy !== me) {
            const nm = getLeaderboardName(reservedBy);
            bumpLeaderboard(reservedBy, nm);
          }
        }
      } else if (type === 'board') {
        // Someone else boarding the rocket
        if (rocketState === 'countdown' && data.passenger && !rocketPassengers.has(data.passenger) && rocketPassengers.size < MAX_ROCKET_PASSENGERS) {
          rocketPassengers.add(data.passenger);
          rocketPassengerOrder.push(data.passenger);
          hiddenPlayers.add(data.passenger);
          
          const passengerCount = Array.isArray(data.passengers) ? data.passengers.length : rocketPassengers.size;
          setAnnouncement(`${passengerCount}/${MAX_ROCKET_PASSENGERS} aboard rocket!`, 2.0);
        }
      } else if (type === 'launch') {
        if (rocketState === 'countdown' || rocketState === 'idle') {
          rocketState = 'launching';
          rocketBoarding = false;
          launchStartTime = time;
          
          // Clear any boarding announcements
          clearAnnouncement();
          
          // No launch effects - clean rocket launch
        }
        // Start a safety timer so room advances even if the winner leaves
        scheduleNextMapFallback(3.5);
      } else if (type === 'newMap') {
        const seed = (data.seed >>> 0) || (Math.floor(Math.random()*1e9)>>>0);
        const hasExternalServer = SEED_ENDPOINT !== '' && SEED_ENDPOINT !== 'local';
        if (hasExternalServer) {
          // External server mode: check server for authoritative seed
          const s = await fetchRoomState();
          if (s && (s.seed>>>0) !== (mapSeed>>>0)) { 
            roomVersion = s.version|0; 
            startMapTransition(s.seed>>>0, 'coast'); 
          } else { 
            startMapTransition(seed, 'coast'); 
          }
        } else {
          // P2P hybrid mode: use seed from broadcast
          console.log(`Received newMap with seed: ${seed}`);
          if (localSeedServer) {
            localSetRoomSeed(ROOM_NAME, seed, roomVersion);
          }
          mapSeed = seed;
          startMapTransition(seed, 'coast');
        }
        nextMapTriggered = true;
        nextMapDeadline = 0;
        // Announcement is cleared in startMapTransition
        // Refresh leaderboard for everyone after map reset
        {
          const lb = await fetchLeaderboard();
          if (lb && lb.length) {
            winsBy.clear();
            for (const e of lb) winsBy.set(e.id, Math.max(0, e.count|0));
            for (const e of lb) {
              if (e.name && typeof e.name === 'string') names.set(e.id, sanitizeName(e.name));
              if (e.cc && typeof e.cc === 'string') country.set(e.id, e.cc.toUpperCase().slice(0,2));
            }
            recomputeLeaders();
          }
        }
        // Inform others of our new position quickly
        try {
          const payload: any = { x: my.x, y: my.y, color: my.color, name: names.get(me) };
          if (myCC) payload.cc = myCC;
          sendHello(payload);
        } catch {}
      } else if (type === 'launchAnnouncement') {
        // Display launch announcement with all passengers from another player
        const passengerNames = Array.isArray(data.passengers) ? data.passengers : ['someone'];
        const passengerText = passengerNames.length > 1 
          ? passengerNames.slice(0, -1).join(', ') + ' and ' + passengerNames[passengerNames.length - 1]
          : passengerNames[0];
        setAnnouncement(`🚀 ${passengerText} blasted off!`, 4.0); // 4-second maximum
      }
    });

    room.onPeerJoin((peerId: string) => {
      peerCount = players.size + 1;
      // Send our state directly to the newly discovered peer to ensure sync
      const payload: any = { x: my.x, y: my.y, color: my.color, name: names.get(me) };
      if (myCC) payload.cc = myCC;
      // Always include current seed/mode to help peers reconcile state.
      payload.seed = mapSeed; payload.mode = worldMode;
      try { sendHello(payload, peerId); } catch {}
      lastSeenAt.set(peerId, performance.now()/1000);
      // Send full fog snapshot to the new peer in chunks
      try {
        const CHUNK = 512; let batch: number[] = [];
        for (let i=0;i<discovered.length;i++) {
          if (discovered[i]) batch.push(i);
          if (batch.length >= CHUNK) { sendReveal({ idx: batch }, peerId); batch = []; }
        }
        if (batch.length) sendReveal({ idx: batch }, peerId);
      } catch {}
      console.log('Peer joined:', peerId, 'total:', peerCount);
    });
    room.onPeerLeave((peerId: string) => {
      players.delete(peerId);
      activePeers.delete(peerId);
      facing.delete(peerId);
      names.delete(peerId);
      country.delete(peerId);
      lastPos.delete(peerId);
      hiddenPlayers.delete(peerId);
      lastSeenAt.delete(peerId);
      peerCount = players.size + 1;
      console.log('Peer left, total:', peerCount);
      // If the winner leaves during countdown/launch, leaders schedule a faster fallback
      const critical = (peerId === reservedBy) || (peerId === launchWinnerId);
      if (critical && (rocketState === 'countdown' || rocketState === 'launching')) {
        scheduleNextMapFallback(1.0);
      }
    });

    // Establish my display name client-side (lowercase from provided list).
    // No persistence: picks a new random name on each refresh/join.
    names.set(me, getSelkieName(me));
    {
      const payload: any = { x: my.x, y: my.y, color: my.color, name: names.get(me) };
      if (myCC) payload.cc = myCC;
      // Include seed/mode in initial hello for both server and p2p modes
      payload.seed = mapSeed; payload.mode = worldMode;
      sendHello(payload);
    }
    // If no external server, resolve boot after a short peer discovery timeout
    if (!hasExternalSeedEndpoint) {
      const DISCOVERY_MS = Number((import.meta as any).env?.VITE_DISCOVERY_MS) || 1400;
      setTimeout(() => {
        if (!bootDecided) {
          // Self-elect authority and generate with our local seed; lock out later adoption
          seedAuthorityId = me;
          regenerate(mapSeed, worldMode);
          endBoot();
        }
      }, DISCOVERY_MS);
    }
    if (!isBooting) startLoopOnce();

    // Load leaderboard on initial load (same-origin or server endpoint)
    try {
      const lb0 = await fetchLeaderboard();
      if (lb0 && lb0.length) {
        winsBy.clear();
        for (const e of lb0) winsBy.set(e.id, Math.max(0, e.count|0));
        for (const e of lb0) {
          if (e.name && typeof e.name === 'string') names.set(e.id, sanitizeName(e.name));
          if (e.cc && typeof e.cc === 'string') country.set(e.id, e.cc.toUpperCase().slice(0,2));
        }
        recomputeLeaders();
      }
    } catch {}

    // Cleanup when component is destroyed
    return () => {
      cleanupKeys();
      window.removeEventListener('resize', updateCanvasSize);
    };
  });

  onDestroy(() => { cancelAnimationFrame(raf); });

  async function resetWorldAfterLaunch() {
    // Avoid multiple triggers per client during ascent
    if (rocketState !== 'launching') return;
    // Small guard to not spam if called multiple frames
    rocketState = 'cooldown';
    const winner = launchWinnerName || (launchWinnerId ? (names.get(launchWinnerId) || shortId(launchWinnerId)) : 'someone');
    const amWinner = (reservedBy === me);
    // Decide/commit seed
    const hasExternalServer = SEED_ENDPOINT !== '' && SEED_ENDPOINT !== 'local';
    if (hasExternalServer) {
      // External server mode: winner updates server, others fetch from server
      if (amWinner) {
        const newSeed = Math.floor(Math.random()*1e9)>>>0;
        const ok = await setRoomSeed(newSeed, roomVersion);
        if (ok) {
          mapSeed = newSeed;
          try { sendRocket({ type: 'newMap', seed: mapSeed, mode: 'coast', winner, by: me }); } catch {}
          startMapTransition(mapSeed, 'coast');
        } else {
          const s = await fetchRoomState();
          if (s) {
            roomVersion = s.version|0; mapSeed = (s.seed>>>0);
            try { sendRocket({ type: 'newMap', seed: mapSeed, mode: 'coast', winner, by: me }); } catch {}
            startMapTransition(mapSeed, 'coast');
          }
        }
      } else {
        // Non-winners: fetch the updated seed from the server
        const s = await fetchRoomState();
        if (s && (s.seed>>>0) !== (mapSeed>>>0)) {
          roomVersion = s.version|0;
          mapSeed = (s.seed>>>0);
          console.log(`Non-winner fetching new seed from server: ${mapSeed}`);
          startMapTransition(mapSeed, 'coast');
        }
      }
    } else {
      // P2P hybrid mode: winner generates and broadcasts seed
      if (amWinner) {
        const newSeed = Math.floor(Math.random()*1e9)>>>0;
        // Update local tracking
        if (localSeedServer) {
          localSetRoomSeed(ROOM_NAME, newSeed, roomVersion);
        }
        mapSeed = newSeed;
        console.log(`Winner generating new seed: ${newSeed}`);
        try { sendRocket({ type: 'newMap', seed: newSeed, mode: 'coast', winner, by: me }); } catch {}
        startMapTransition(newSeed, 'coast');
      }
      // Non-winners: no-op; will adopt seed from 'newMap' broadcast
    }
    // Clear launch state
    launchWinnerId = null; launchWinnerName = null;
  }

  function isOnTile(x: number, y: number, tx:number, ty:number): boolean {
    const cx = Math.floor((x + SPRITE_W/2)/TILE);
    const cy = Math.floor((y + SPRITE_H/2)/TILE);
    return cx === tx && cy === ty;
  }

  async function maybeBeginLaunch(now: number) {
    if (!rocketSiteSet) return;
    
    // Check if player is on rocket tile OR within 3 tiles in manual mode
    const onRocketTile = isOnTile(my.x, my.y, rocketTileX, rocketTileY);
    
    // In manual mode, also allow boarding from 3 tiles away
    let canBoard = onRocketTile;
    if (!programmingMode && !autoMode) {
      const playerTile = centerTileOf(my.x, my.y);
      const distToRocket = Math.abs(playerTile.x - rocketTileX) + Math.abs(playerTile.y - rocketTileY);
      canBoard = canBoard || (distToRocket <= 3 && distToRocket > 0);
    }
    
    if (canBoard) {
      if (rocketState === 'idle') {
        // First person to reach rocket starts countdown
        if (rocketPassengers.size === 0) {
          reservedBy = me;
          launchWinnerId = me;
          launchWinnerName = names.get(me) || shortId(me);
          
          // Record when rocket was found for timing display
          rocketFoundTime = now;
          const timeToFind = rocketFoundTime - gameStartTime;
          const minutes = Math.floor(timeToFind / 60);
          const seconds = Math.floor(timeToFind % 60);
          const timeStr = minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
          
          setAnnouncement(`${launchWinnerName} found the rocket in ${timeStr}! Others can board (${MAX_ROCKET_PASSENGERS} max)`, 3.0);
          rocketState = 'countdown';
          rocketBoarding = true;
          const durationSec = 5.0; // 5-second countdown for boarding
          countdownEndsAt = now + durationSec;
          
          const dims = rocketDrawDims();
          rocketPad.x = rocketTileX*TILE; 
          rocketPad.y = rocketTileY*TILE;
          rocket.x = Math.floor(rocketPad.x + TILE/2);
          rocket.y = Math.floor(rocketPad.y - dims.dh/2);
          
          try { sendRocket({ 
            type: 'reserve', 
            by: me, 
            px: rocketPad.x, 
            py: rocketPad.y, 
            durationSec, 
            winner: launchWinnerName,
            passengers: [me]
          }); } catch {}
          
          recordFind(me);
          try { await bumpLeaderboard(me, getLeaderboardName(me)); } catch {}
        }
        
        // Add passenger to rocket (if not already aboard and space available)
        if (!rocketPassengers.has(me) && rocketPassengers.size < MAX_ROCKET_PASSENGERS) {
          rocketPassengers.add(me);
          rocketPassengerOrder.push(me);
          hiddenPlayers.add(me);
          
          const passengerList = Array.from(rocketPassengers);
          setAnnouncement(`${passengerList.length}/${MAX_ROCKET_PASSENGERS} aboard rocket!`, 2.0);
          
          try { sendRocket({ 
            type: 'board', 
            passenger: me,
            passengers: passengerList
          }); } catch {}
        }
      } else if (rocketState === 'countdown' && !rocketPassengers.has(me) && rocketPassengers.size < MAX_ROCKET_PASSENGERS) {
        // Join during countdown if space available
        rocketPassengers.add(me);
        rocketPassengerOrder.push(me);
        hiddenPlayers.add(me);
        
        const passengerList = Array.from(rocketPassengers);
        setAnnouncement(`${passengerList.length}/${MAX_ROCKET_PASSENGERS} aboard rocket!`, 2.0);
        
        try { sendRocket({ 
          type: 'board', 
          passenger: me,
          passengers: passengerList
        }); } catch {}
      }
    }
  }

  function triggerEmote() {
    if (time - lastEmoteTime < EMOTE_COOLDOWN) return;
    lastEmoteTime = time;
    const em = '❤️';
    queueEmote(me, em);
    try { sendEmote({ emoji: em }); } catch {}
  }

  function triggerHugEmote() {
    if (time - lastEmoteTime < EMOTE_COOLDOWN) return;
    lastEmoteTime = time;
    const em = '🤗';
    queueEmote(me, em);
    try { sendEmote({ emoji: em }); } catch {}
  }

  function triggerFishEmote() {
    if (time - lastEmoteTime < EMOTE_COOLDOWN) return;
    lastEmoteTime = time;
    const em = '🐟';
    queueEmote(me, em);
    try { sendEmote({ emoji: em }); } catch {}
  }

  function triggerWaveEmote() {
    if (time - lastEmoteTime < EMOTE_COOLDOWN) return;
    lastEmoteTime = time;
    const em = '👋';
    queueEmote(me, em);
    try { sendEmote({ emoji: em }); } catch {}
  }

  

  // On-screen control helpers
  type Dir = 'up' | 'down' | 'left' | 'right';
  function setDir(dir: Dir, active: boolean) {
    keys[dir] = active;
  }
  function beginPress(dir: Dir, e: PointerEvent) {
    if (programmingMode || rocketState === 'launching') return; // Disable touch controls when programming or launching
    e.preventDefault();
    stopAutoDueToManual();
    setDir(dir, true);
    const release = (ev: PointerEvent) => {
      if (ev.pointerId === e.pointerId) {
        setDir(dir, false);
        window.removeEventListener('pointerup', release);
        window.removeEventListener('pointercancel', release);
      }
    };
    window.addEventListener('pointerup', release, { passive: false });
    window.addEventListener('pointercancel', release, { passive: false });
  }
  function beginPressMulti(dirs: Dir[], e: PointerEvent) {
    if (programmingMode || rocketState === 'launching') return; // Disable touch controls when programming or launching
    e.preventDefault();
    stopAutoDueToManual();
    for (const d of dirs) setDir(d, true);
    const release = (ev: PointerEvent) => {
      if (ev.pointerId === e.pointerId) {
        for (const d of dirs) setDir(d, false);
        window.removeEventListener('pointerup', release);
        window.removeEventListener('pointercancel', release);
      }
    };
    window.addEventListener('pointerup', release, { passive: false });
    window.addEventListener('pointercancel', release, { passive: false });
  }

  let isJoystickActive = false;
  let joystickPointerId: number | null = null;

  function handleJoystickStart(e: PointerEvent) {
    if (programmingMode || rocketState === 'launching') return;
    if (isJoystickActive) return;
    
    e.preventDefault();
    e.stopPropagation();
    
    isJoystickActive = true;
    joystickPointerId = e.pointerId;
    stopAutoDueToManual();
    
    joystickKnob.setPointerCapture(e.pointerId);
    
    const handleJoystickMove = (ev: PointerEvent) => {
      if (ev.pointerId !== joystickPointerId) return;
      ev.preventDefault();
      ev.stopPropagation();
      updateJoystickPosition(ev);
    };
    
    const handleJoystickEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== joystickPointerId) return;
      
      isJoystickActive = false;
      joystickPointerId = null;
      
      // Reset all directions
      setDir('up', false);
      setDir('down', false);
      setDir('left', false);
      setDir('right', false);
      
      // Reset knob position smoothly
      if (joystickKnob) {
        joystickKnob.style.transition = 'transform 0.2s ease-out';
        joystickKnob.style.transform = 'translate(-50%, -50%)';
        // Remove transition after animation to allow smooth dragging
        setTimeout(() => {
          if (joystickKnob) joystickKnob.style.transition = '';
        }, 200);
      }
      
      window.removeEventListener('pointermove', handleJoystickMove);
      window.removeEventListener('pointerup', handleJoystickEnd);
      window.removeEventListener('pointercancel', handleJoystickEnd);
    };
    
    window.addEventListener('pointermove', handleJoystickMove, { passive: false });
    window.addEventListener('pointerup', handleJoystickEnd, { passive: false });
    window.addEventListener('pointercancel', handleJoystickEnd, { passive: false });
  }

  function updateJoystickPosition(e: PointerEvent) {
    if (!joystickBase || !joystickKnob) return;
    
    const baseRect = joystickBase.getBoundingClientRect();
    const baseCenterX = baseRect.left + baseRect.width / 2;
    const baseCenterY = baseRect.top + baseRect.height / 2;
    
    const deltaX = e.clientX - baseCenterX;
    const deltaY = e.clientY - baseCenterY;
    
    const maxDistance = baseRect.width / 2 - 8; // Reduced padding for more range
    const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
    
    let finalX = deltaX;
    let finalY = deltaY;
    
    if (distance > maxDistance) {
      const ratio = maxDistance / distance;
      finalX = deltaX * ratio;
      finalY = deltaY * ratio;
    }
    
    // Smooth knob position update with requestAnimationFrame
    requestAnimationFrame(() => {
      if (joystickKnob) {
        joystickKnob.style.transform = `translate(calc(-50% + ${finalX}px), calc(-50% + ${finalY}px))`;
      }
    });
    
    // Update movement directions with lower threshold and smoother logic
    const threshold = 8; // Reduced from 15 for more sensitivity
    const strongThreshold = 20; // For diagonal movements
    
    // Calculate normalized values for smoother directional detection
    const normalizedX = Math.abs(finalX) > threshold ? finalX / maxDistance : 0;
    const normalizedY = Math.abs(finalY) > threshold ? finalY / maxDistance : 0;
    
    // More responsive directional input
    setDir('up', finalY < -threshold);
    setDir('down', finalY > threshold);
    setDir('left', finalX < -threshold);
    setDir('right', finalX > threshold);
  }

  function queueEmote(ownerId: string, emoji?: string) {
    const last = lastEmoteBy.get(ownerId) ?? -Infinity;
    if (time - last < EMOTE_COOLDOWN) return;
    lastEmoteBy.set(ownerId, time);
    const em = emoji || '❤️';
    emotes.push({ owner: ownerId, emoji: em, start: time, duration: 1.5 });
  }
  function sanitizeName(n: unknown): string {
    if (typeof n !== 'string') return '';
    let s = n.trim();
    // limit length and strip control chars; allow common unicode including emoji
    s = s.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 20);
    return s.toLowerCase();
  }

  function capitalize(s: string): string {
    if (!s) return s;
    return s.charAt(0).toLocaleUpperCase() + s.slice(1);
  }

  
</script>

<div class="stage" bind:this={stageEl}>
  <canvas bind:this={canvas} style="visibility: {isBooting || isTransitioningMap ? 'hidden' : 'visible'}"></canvas>
</div>

{#if isBooting}
  <div class="boot" role="status" aria-live="polite">
    <div class="matrix-bg">
      <div class="matrix-char">0</div>
      <div class="matrix-char">1</div>
      <div class="matrix-char">0</div>
      <div class="matrix-char">1</div>
      <div class="matrix-char">0</div>
      <div class="matrix-char">1</div>
      <div class="matrix-char">0</div>
      <div class="matrix-char">1</div>
    </div>
    <div class="boot-content">
      <div class="matrix-text">{isLoadingMap ? 'Loading map…' : 'Connecting to room…'}</div>
      {#if isLoadingMap}
        <div class="progress-container">
          <div class="progress-bar matrix-progress" style="width: {loadingProgress}%"></div>
        </div>
        <div class="progress-text matrix-progress-text">{Math.round(loadingProgress)}%</div>
      {/if}
    </div>
  </div>
{/if}

{#if isTransitioningMap}
  <div class="map-loading-overlay">
    <div class="map-loading-text">New map starting…</div>
    <div class="progress-container">
      <div class="progress-bar" style="width: {loadingProgress}%"></div>
    </div>
    <div class="progress-text">{Math.round(loadingProgress)}%</div>
  </div>
{/if}

{#if !isBooting}
  <div class="selkies-badge" aria-live="polite"><span class="label">SELKIES</span><span class="value">{peerCount}</span></div>
{/if}

{#if !isBooting && !isTransitioningMap}
  {#if announcement && time < announcementEndsAt}
    <div class="announcement-banner {announcement.includes('BLAST OFF') ? 'blast-off' : ''}" role="status" aria-live="polite">{announcement}</div>
  {/if}
  <div class="leaderboard" aria-label="Leaderboard">
    <div class="title">
      LEADERBOARD (TOP 5)
      <button class="toggle-btn" on:click={() => showLeaderboard = !showLeaderboard} 
              title="{showLeaderboard ? 'Hide' : 'Show'} leaderboard" 
              aria-label="{showLeaderboard ? 'Hide' : 'Show'} leaderboard">
        {showLeaderboard ? '−' : '+'}
      </button>
    </div>
    {#if showLeaderboard}
      {#if topLeaders.length}
        {#each topLeaders as e, i}
          <div class="entry">
            <span class="rank">{i+1}.</span>
            <span class="flag">{countryCodeToFlag(country.get(e.id) || '')}</span>
            <span class="name">{e.name}</span>
            <span class="count">×{e.count}</span>
          </div>
        {/each}
      {:else}
        <div class="empty">Be the first to find the rocket!</div>
      {/if}
      <div class="leaderboard-note">
        Top 5 of the last 24 hours
      </div>
    {/if}
  </div>
  
  <div class="zoom-controls" aria-label="Zoom controls">
    <button class="zbtn" title="Default zoom (300%)" aria-label="Default zoom (300%)" tabindex="-1" on:keydown|preventDefault on:click|preventDefault={(e) => { zoomDefault(); blurTarget(e.currentTarget); }}>◉</button>
    <button class="zbtn" title="Zoom out" aria-label="Zoom out" tabindex="-1" on:keydown|preventDefault on:click|preventDefault={(e) => { zoomOut(); blurTarget(e.currentTarget); }}>−</button>
    <div class="zlevel" aria-live="polite">{Math.round((zoom / baseZoom()) * 100)}%</div>
    <button class="zbtn" title="Zoom in" aria-label="Zoom in" tabindex="-1" on:keydown|preventDefault on:click|preventDefault={(e) => { zoomIn(); blurTarget(e.currentTarget); }}>+</button>
    <button class="zbtn" title="Reset zoom" aria-label="Reset zoom" tabindex="-1" on:keydown|preventDefault on:click|preventDefault={(e) => { zoomReset(); blurTarget(e.currentTarget); }}>⟲</button>
    
  </div>
  <!--<a class="footer" href="https://podman-desktop.io" target="_blank" rel="noopener noreferrer">Podman Desktop • 3,000,000 downloads 🎉</a>-->
  <!-- On-screen controls -->
  <div class="controls" on:contextmenu|preventDefault>
    <div class="controls-layout">
      <button class="btn heart fa-btn" 
              aria-label="Heart Emote (Space)" 
              title="Heart Emote (Space)" 
              tabindex="-1" 
              on:keydown|preventDefault 
              on:click|preventDefault={(e) => { triggerEmote(); blurTarget(e.currentTarget); }}>
♥
      </button>
      <div class="joystick-container" aria-label="Move">
      <div class="joystick-base" bind:this={joystickBase}>
        <div class="joystick-arrows">
          <div class="arrow arrow-up">^</div>
          <div class="arrow arrow-right">></div>
          <div class="arrow arrow-down">v</div>
          <div class="arrow arrow-left">&lt;</div>
        </div>
        <div class="joystick-knob" bind:this={joystickKnob} 
             on:pointerdown={handleJoystickStart}
             role="button" 
             aria-label="Joystick control"
             tabindex="-1">
        </div>
      </div>
      </div>
      <button class="btn hug fa-btn" 
              aria-label="Hug Emote (H)" 
              title="Hug Emote (H)" 
              tabindex="-1" 
              on:keydown|preventDefault 
              on:click|preventDefault={(e) => { triggerHugEmote(); blurTarget(e.currentTarget); }}>
🤗
      </button>
      <button class="btn fish fa-btn" 
              aria-label="Fish Emote (F)" 
              title="Fish Emote (F)" 
              tabindex="-1" 
              on:keydown|preventDefault 
              on:click|preventDefault={(e) => { triggerFishEmote(); blurTarget(e.currentTarget); }}>
🐟
      </button>
      <button class="btn wave fa-btn" 
              aria-label="Wave Emote (V)" 
              title="Wave Emote (V)" 
              tabindex="-1" 
              on:keydown|preventDefault 
              on:click|preventDefault={(e) => { triggerWaveEmote(); blurTarget(e.currentTarget); }}>
👋
      </button>
    </div>
  </div>
  
  <div class="auto-controls">
    <button class="abtn {autoMode ? 'active' : ''}" 
            title="Toggle automation - runs your code (Speed: {CODE_SPEED}px/frame)" 
            aria-label="Toggle automation" 
            tabindex="-1" 
            on:keydown|preventDefault 
            on:click|preventDefault={(e) => { toggleCodeAutomation(); blurTarget(e.currentTarget); }}>
{autoMode ? `Auto ✓` : `Auto`}
    </button>
    <button class="abtn {programmingMode ? 'active' : ''}" title="Toggle code editor (Speed: {CODE_SPEED}px/frame)" aria-label="Code editor" tabindex="-1" on:keydown|preventDefault on:click|preventDefault={(e) => { toggleProgrammingMode(); blurTarget(e.currentTarget); }}>
      CODE
    </button>
    <button class="abtn help-btn" title="Show help and instructions" aria-label="Help" tabindex="-1" on:keydown|preventDefault on:click|preventDefault={(e) => { showWelcome = true; blurTarget(e.currentTarget); }}>
      Help
    </button>
  </div>
  
  <!-- Speed indicator in bottom left -->
  <div class="speed-display">
    {#if programmingMode}
      AUTO: {CODE_SPEED}px/f
    {:else if !autoMode}
      MANUAL: {MANUAL_SPEED}px/f <span class="speed-boost">⚡2X</span>
    {:else}
      AUTO: {AUTO_SPEED}px/f
    {/if}
  </div>

  <!-- Welcome Popup -->
  {#if showWelcome}
  <div class="welcome-overlay">
    <div class="welcome-popup">
      <div class="welcome-header">
        <div class="selkies-banner">SELKIES</div>
        <h2>A Multiplayer Island Adventure</h2>
      </div>
      <div class="welcome-content">
        <p><strong>MULTIPLAYER:</strong> You're connected to all users worldwide, real-time. Seriously. Every user visiting this site is also part of the same adventure.</p>
        <p><strong>GOAL:</strong> Find the rocket and launch with up to 3 players.</p>
        <p><strong>CASUAL & CODE:</strong> Play for fun or dive into programming - both are welcome!</p>
        <ul>
          <li>Move: WASD / Arrows</li>
          <li>Heart Emote: Space</li>
          <li>Hug Emote: H</li>
          <li>Fish Emote: F</li>
          <li>Wave Emote: V</li>
          <li>Code: Use AUTO mode or write custom JavaScript code</li>
          <li>Programming AI runs at half speed (strategic trade-off)</li>
        </ul>
        <p><strong>Selkies together strong.</strong></p>
      </div>
      <button class="welcome-dismiss" on:click={() => {
        showWelcome = false;
        sessionStorage.setItem('selkieWelcomeDismissed', 'true');
      }}>
        <i class="fas fa-check"></i> GOT IT!
      </button>
    </div>
  </div>
  {/if}

  <!-- Programming Interface -->
  {#if programmingMode}
  <div class="programming-interface">
    <button class="close-btn" on:click={() => programmingMode = false} title="Close" aria-label="Close programming interface">×</button>
    <div class="vision-display">
      <div class="vision-header">
        <h3 style="color: white;">Local Vision ({visionRadius*2+1}×{visionRadius*2+1})</h3>
      </div>
      
      <div class="ascii-map">
        {#each getSelkieVision(centerTileOf(my.x, my.y).x, centerTileOf(my.x, my.y).y, visionRadius) as row, yIdx}
          <div class="map-row">
            {#each row as tile, xIdx}
              <span class="tile {tile === '.' ? 'floor' : tile === '~' ? 'water' : tile === ',' ? 'sand' : tile === '#' ? 'wall' : tile === 'R' ? 'rocket' : tile === 'S' ? 'selkie' : tile === 'U' ? 'player' : tile === '?' ? 'undiscovered' : tile === 'X' ? 'outofbounds' : 'unknown'}" 
                    class:center={xIdx === visionRadius && yIdx === visionRadius}>
                {tile}
              </span>
            {/each}
          </div>
        {/each}
      </div>
      
      <div class="legend">
        <span><code>.</code> Floor</span>
        <span><code>~</code> Water</span>
        <span><code>,</code> Sand (slower)</span>
        <span><code>#</code> Wall</span>
        <span><code>R</code> Rocket</span>
        <span><code>U</code> You</span>
        <span><code>S</code> Other Selkies</span>
        <span><code>?</code> Undiscovered</span>
        <span><code>X</code> Out of Bounds</span>
      </div>
    </div>

    <div class="code-editor">
      <div class="editor-header">
        <h3 style="color: #4a9eff;">Code (Javascript)</h3>
        <div class="algorithm-controls">
          <select bind:value={selectedAlgorithm} on:change={(e) => {
            selectedAlgorithm = e.target.value;
            sessionStorage.setItem('selkieSelectedAlgorithm', selectedAlgorithm);
            userCode = defaultAlgorithms[selectedAlgorithm];
            compileUserCode(userCode);
          }}>
            {#each Object.keys(defaultAlgorithms) as name}
              <option value={name} selected={name === selectedAlgorithm}>{name}</option>
            {/each}
          </select>
          <button class="ai-prompt-btn" on:click={() => showAIPrompt = true} title="Get AI Prompt">
            🤖 AI
          </button>
        </div>
      </div>
      
      <div bind:this={editorElement} class="code-editor-codemirror"></div>
      
      {#if codeError}
        <div class="error">{codeError}</div>
      {/if}
      
      <div class="speed-comparison">
        <h4>Movement Speeds</h4>
        <div class="speed-row">
          <span class="mode manual">MANUAL:</span>
          <span class="speed">{MANUAL_SPEED}px/f ⚡</span>
        </div>
        <div class="speed-row active">
          <span class="mode code">CODE:</span>
          <span class="speed">{CODE_SPEED}px/f</span>
        </div>
      </div>

      <div class="api-docs">
        <h4>API Reference</h4>
        <code>api.getPosition()</code> - Current tile position &#123;x, y&#125;<br>
        <code>api.getVision()</code> - 9×9 string[][] around player. Center at [4][4]<br>
        <code>api.getFullVision()</code> - Full map string[][] (160×96). Only discovered tiles<br>
        <code>api.getMapSize()</code> - Map dimensions &#123;width: 96, height: 160&#125;<br>
        <code>api.left(), api.right(), api.up(), api.down()</code> - Move in direction<br>
        <code>api.heart()</code> - Send heart emote<br>
        <code>api.hug()</code> - Send hug emote<br>
        <code>api.fish()</code> - Send fish emote<br>
        <code>api.wave()</code> - Send wave emote<br>
        <strong>Tiles:</strong> '.' floor, '~' water, ',' sand, '#' wall, 'R' rocket, 'S' selkies, '?' undiscovered, 'X' edge<br>
      </div>
      
      <div class="settings-section">
        <h4>Settings</h4>
        <label class="setting-item">
          <input type="checkbox" bind:checked={showPlayerNames} on:change={() => {
            sessionStorage.setItem('selkieShowPlayerNames', showPlayerNames.toString());
          }}>
          <span class="checkmark"></span>
          Show usernames
        </label>
      </div>
    </div>
  </div>
  {/if}

  <!-- AI Prompt Modal -->
  {#if showAIPrompt}
  <div class="ai-prompt-overlay" on:click={() => showAIPrompt = false}>
    <div class="ai-prompt-popup" on:click|stopPropagation>
      <div class="ai-prompt-header">
        <h3>AI Assistant Prompt</h3>
        <button class="close-btn" on:click={() => showAIPrompt = false}>×</button>
      </div>
      <div class="ai-prompt-content">
        <p>Copy-pasta this into your favourite trending AI tool:</p>
        <textarea readonly class="ai-prompt-text" value={aiPromptDoc}></textarea>
        <button class="copy-btn" on:click={copyAIPrompt}>
          📋 Copy to Clipboard
        </button>
      </div>
    </div>
  </div>
  {/if}
{/if}

<style>
  @import url('/node_modules/@fortawesome/fontawesome-free/css/all.min.css');
  @import url('https://fonts.googleapis.com/css2?family=Quantico:wght@400;700&display=swap');
  
  /* Stage and canvas styling */
  .stage {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: #0b0f14;
    z-index: 0;
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    object-position: center center;
    image-rendering: pixelated;
    image-rendering: crisp-edges;
  }

  .progress-container {
    width: 200px;
    height: 8px;
    background: rgba(255,255,255,0.1);
    border-radius: 4px;
    margin-top: 16px;
    overflow: hidden;
  }
  
  .progress-bar {
    height: 100%;
    background: linear-gradient(90deg, #4a9eff, #58a6ff);
    transition: width 0.1s ease;
    border-radius: 3px;
  }

  .matrix-progress {
    background: linear-gradient(90deg, #4a9eff, #58a6ff);
  }

  .matrix-progress-text {
    color: #e6edf3;
    opacity: 0.8;
  }
  
  .progress-text {
    margin-top: 8px;
    font-size: 14px;
    opacity: 0.8;
    font-family: "Quantico", sans-serif;
    font-weight: 600;
  }

  .boot {
    position: fixed;
    top: 0;
    left: -20px;
    width: 100vw;
    height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: linear-gradient(135deg, #0c1016 0%, #0e1318 50%, #0c1016 100%);
    z-index: 3000;
    overflow: hidden;
  }

  .matrix-bg {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    opacity: 0.05;
    pointer-events: none;
  }

  .matrix-char {
    position: absolute;
    color: #4a9eff;
    font-family: 'Courier New', monospace;
    font-size: 14px;
    font-weight: normal;
    animation: matrixFall 8s linear infinite;
  }

  .matrix-char:nth-child(1) { left: 15%; animation-delay: -2s; }
  .matrix-char:nth-child(2) { left: 30%; animation-delay: -4s; }
  .matrix-char:nth-child(3) { left: 45%; animation-delay: -6s; }
  .matrix-char:nth-child(4) { left: 60%; animation-delay: -1s; }
  .matrix-char:nth-child(5) { left: 75%; animation-delay: -3s; }
  .matrix-char:nth-child(6) { left: 85%; animation-delay: -5s; }
  .matrix-char:nth-child(7) { left: 25%; animation-delay: -7s; }
  .matrix-char:nth-child(8) { left: 55%; animation-delay: -0.5s; }

  @keyframes matrixFall {
    0% { 
      top: -50px; 
      opacity: 0; 
    }
    5% { 
      opacity: 0.3; 
    }
    95% { 
      opacity: 0.1; 
    }
    100% { 
      top: 100vh; 
      opacity: 0; 
    }
  }

  .boot-content {
    background: #0c1016;
    color: #e6edf3;
    font-family: "Quantico", sans-serif;
    font-size: 16px;
    font-weight: 600;
    padding: 30px 40px;
    border: none;
    border-radius: 8px;
    text-align: center;
    backdrop-filter: blur(10px);
    box-shadow: 0 0 30px rgba(74, 158, 255, 0.05);
    z-index: 1;
    position: relative;
  }

  .matrix-text {
    color: #e6edf3;
  }

  .programming-interface {
    position: fixed;
    top: 70px;
    right: 10px;
    width: 420px;
    max-height: 80vh;
    background: #0c1016;
    color: #e6edf3;
    font-family: "Quantico", sans-serif;
    font-size: 13px;
    font-weight: bold;
    border: 2px solid #2b313c;
    border-radius: 8px;
    box-shadow: inset 0 0 0 2px #0b0f14, 0 0 0 2px rgba(255,255,255,0.06), 0 8px 32px rgba(0,0,0,0.8);
    backdrop-filter: blur(10px) saturate(120%);
    padding: 16px;
    overflow-y: auto;
    z-index: 9999; /* Highest z-index so no elements show below */
    image-rendering: pixelated;
    image-rendering: crisp-edges;
  }

  .close-btn {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 24px;
    height: 24px;
    background: rgba(25, 35, 45, 0.15);
    border: 1px solid rgba(74, 158, 255, 0.1);
    border-radius: 4px;
    color: rgba(255, 107, 157, 0.7);
    font-family: "Quantico", sans-serif;
    font-size: 16px;
    font-weight: bold;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.2s ease;
    backdrop-filter: blur(2px);
    line-height: 1;
    padding: 0;
    z-index: 10;
    opacity: 0.95;
  }

  .close-btn:hover {
    background: rgba(25, 35, 45, 0.25);
    border-color: rgba(74, 158, 255, 0.2);
    transform: translateY(-1px);
    box-shadow: 0 2px 8px rgba(74, 158, 255, 0.1);
    opacity: 0.9;
  }

  .close-btn:active {
    transform: translateY(0) scale(0.95);
  }

  .map-loading-overlay {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    background: rgba(12, 16, 22, 0.95);
    border: 2px solid rgba(74, 158, 255, 0.5);
    border-radius: 8px;
    padding: 20px;
    z-index: 1500;
    backdrop-filter: blur(4px);
  }

  .map-loading-text {
    font-family: "Quantico", sans-serif;
    font-size: 16px;
    color: #4a9eff;
    text-align: center;
    margin-bottom: 12px;
  }

  .vision-display {
    margin-bottom: 16px;
    border: 1px solid rgba(255, 255, 255, 0.4);
    padding: 10px;
    background: rgba(12, 16, 22, 0.7);
    backdrop-filter: blur(4px);
  }

  .vision-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;
  }

  .vision-display h3 {
    margin: 0;
    color: #4a9eff;
    font-size: 14px;
    font-weight: bold;
    text-transform: uppercase;
    letter-spacing: 1px;
  }
  
  .toggle-map {
    background: rgba(0, 0, 0, 0.8);
    color: #4a9eff;
    border: 1px solid rgba(255, 255, 255, 0.3);
    font-family: "Quantico", sans-serif;
    font-size: 10px;
    font-weight: bold;
    padding: 4px 8px;
    cursor: pointer;
    text-transform: uppercase;
  }
  
  .toggle-map:hover {
    border-color: rgba(255, 255, 255, 0.5);
  }

  .ascii-map {
    background: rgba(12, 16, 22, 0.3);
    border: 1px solid rgba(255, 255, 255, 0.15);
    padding: 8px;
    font-family: "Quantico", sans-serif;
    font-size: 14px;
    line-height: 1.1;
    overflow: auto;
    text-align: center;
    backdrop-filter: blur(1px);
    max-height: 300px;
  }

  .map-row {
    white-space: nowrap;
    font-weight: bold;
  }

  .tile {
    display: inline-block;
    width: 16px;
    height: 16px;
    text-align: center;
    line-height: 16px;
    margin: 0;
  }

  .tile.floor { color: #7dd87d; background: #0d1b0d; }
  .tile.water { color: #4a9eff; background: #0a1228; }
  .tile.sand { color: #ffa366; background: #1a1206; }
  .tile.wall { color: #8590a6; background: #1a1d23; }
  .tile.rocket { color: #ff4757; background: #2a0e12; font-weight: bold; animation: blink 1s infinite; }
  .tile.selkie { color: #74b9ff; background: #0d1520; font-weight: bold; }
  .tile.unknown { color: #636e7b; background: #1a1d23; }
  .tile.undiscovered { color: #4a5568; background: #0f1419; }
  .tile.outofbounds { color: #ff6b7a; background: #2a0e12; }
  .tile.player { color: #000000; background: #4a9eff; font-weight: bold; animation: pulse 2s infinite; }
  .tile.center { 
    background: #4a9eff !important; 
    color: #000000 !important; 
    animation: pulse 2s infinite;
  }
  
  .tile.player { 
    background: #4a9eff !important; 
    color: #000000 !important; 
    font-weight: bold;
    animation: pulse 2s infinite;
  }
  
  .ascii-map.full-map {
    font-size: 6px;
    line-height: 1.0;
    max-height: 400px;
    overflow: auto;
  }
  
  .full-map .tile {
    width: 4px;
    height: 8px;
    line-height: 8px;
    font-size: 6px;
  }

  @keyframes blink {
    0%, 50% { opacity: 1; }
    51%, 100% { opacity: 0.3; }
  }

  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.7; }
  }

  .legend {
    margin-top: 12px;
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 8px;
    font-size: 10px;
    font-weight: bold;
  }

  .legend code {
    background: #0a1228;
    color: #4a9eff;
    padding: 2px 4px;
    border: 1px solid #336699;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
  }

  .code-editor {
    margin-top: 16px;
    border: 1px solid rgba(74, 158, 255, 0.6);
    padding: 10px;
    background: #0d1117;
    backdrop-filter: blur(4px);
    position: relative;
    overflow: hidden;
  }

  .code-editor::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: linear-gradient(
      45deg,
      transparent 40%,
      rgba(74, 158, 255, 0.02) 50%,
      transparent 60%
    );
    animation: matrix-scan 3s linear infinite;
    pointer-events: none;
    z-index: 1;
  }

  @keyframes matrix-scan {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(100%); }
  }

  .code-editor h3 {
    margin: 0 0 12px 0;
    color: #4a9eff;
    font-size: 16px;
    font-weight: bold;
    text-transform: uppercase;
    letter-spacing: 2px;
    text-align: center;
  }

  .editor-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;
    padding: 8px 0;
  }
  
  
  .editor-header h3 {
    margin: 0;
    font-size: 14px;
    color: #4a9eff;
    text-shadow: 0 0 5px rgba(74, 158, 255, 0.5);
    position: relative;
    z-index: 3;
    animation: matrix-text-glow 2s ease-in-out infinite alternate;
  }

  @keyframes matrix-text-glow {
    0% { text-shadow: 0 0 5px rgba(74, 158, 255, 0.5); }
    100% { text-shadow: 0 0 10px rgba(74, 158, 255, 0.8), 0 0 20px rgba(74, 158, 255, 0.3); }
  }

  .editor-header select {
    background: rgba(0, 0, 0, 0.8);
    color: #4a9eff;
    border: 1px solid rgba(255, 255, 255, 0.3);
    font-size: 12px;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    padding: 4px 8px;
    text-transform: uppercase;
    backdrop-filter: blur(2px);
  }

  .editor-header select:focus {
    outline: none;
    border-color: rgba(255, 255, 255, 0.5);
    box-shadow: 0 0 8px rgba(255, 255, 255, 0.2);
  }
  
  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 1;
  }
  

  .code-input {
    width: 100%;
    height: 280px;
    background: #0d1117;
    color: #58d68d;
    border: 2px solid #30363d;
    font-family: "Quantico", sans-serif;
    font-size: 10px;
    font-weight: normal;
    padding: 12px;
    resize: vertical;
    outline: none;
    line-height: 1.4;
    backdrop-filter: blur(2px);
    tab-size: 2;
    white-space: pre;
    overflow-x: auto;
    overflow-y: auto;
    border-radius: 4px;
    box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.3);
    box-sizing: border-box;
  }
  
  .code-input:focus {
    border-color: #4a9eff;
    box-shadow: 0 0 12px rgba(74, 158, 255, 0.3), inset 0 1px 3px rgba(0, 0, 0, 0.3);
    background: #0d1520;
  }
  
  .code-editor-codemirror {
    height: 280px;
    border: 2px solid #30363d;
    border-radius: 4px;
    overflow: hidden;
    background: #0d1117;
    position: relative;
    box-shadow: 
      inset 0 0 50px rgba(74, 158, 255, 0.05),
      0 0 20px rgba(74, 158, 255, 0.1);
    animation: matrix-pulse 4s ease-in-out infinite alternate;
  }

  @keyframes matrix-pulse {
    0% { 
      box-shadow: 
        inset 0 0 50px rgba(74, 158, 255, 0.05),
        0 0 20px rgba(74, 158, 255, 0.1);
    }
    100% { 
      box-shadow: 
        inset 0 0 50px rgba(74, 158, 255, 0.08),
        0 0 30px rgba(74, 158, 255, 0.15);
    }
  }
  
  .code-editor-codemirror::after {
    content: '01100011 01101111 01100100 01100101 01101001 01101110 01100111';
    position: absolute;
    top: -50px;
    left: 0;
    right: 0;
    height: calc(100% + 100px);
    color: rgba(74, 158, 255, 0.03);
    font-family: "Quantico", monospace;
    font-size: 8px;
    line-height: 1.2;
    white-space: pre-wrap;
    overflow: hidden;
    pointer-events: none;
    z-index: 0;
    animation: matrix-rain 8s linear infinite;
    word-spacing: 4px;
  }

  @keyframes matrix-rain {
    0% { transform: translateY(-100px); opacity: 0.03; }
    50% { opacity: 0.08; }
    100% { transform: translateY(50px); opacity: 0.01; }
  }

  .code-editor-codemirror :global(.cm-editor) {
    height: 100%;
    font-family: "Quantico", sans-serif;
    font-size: 10px;
    background: #0d1117;
    position: relative;
    z-index: 2;
  }
  
  .code-editor-codemirror :global(.cm-content) {
    background: #0d1117;
  }
  
  .code-editor-codemirror :global(.cm-focused) {
    outline: none;
  }
  
  .code-editor-codemirror:focus-within {
    border-color: #4a9eff;
    box-shadow: 
      0 0 12px rgba(74, 158, 255, 0.3),
      inset 0 0 50px rgba(74, 158, 255, 0.08),
      0 0 30px rgba(74, 158, 255, 0.15);
    animation: matrix-focus-pulse 1.5s ease-in-out infinite alternate;
  }

  @keyframes matrix-focus-pulse {
    0% { 
      border-color: #4a9eff;
      box-shadow: 
        0 0 12px rgba(74, 158, 255, 0.3),
        inset 0 0 50px rgba(74, 158, 255, 0.08),
        0 0 30px rgba(74, 158, 255, 0.15);
    }
    100% { 
      border-color: #4a9eff;
      box-shadow: 
        0 0 20px rgba(74, 158, 255, 0.5),
        inset 0 0 50px rgba(74, 158, 255, 0.12),
        0 0 40px rgba(74, 158, 255, 0.25);
    }
  }
  


  .error {
    color: #ff0000;
    background: #220000;
    border: 2px solid #ff0000;
    padding: 8px 12px;
    margin: 8px 0;
    font-size: 12px;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    text-transform: uppercase;
    animation: blink 1s infinite;
  }

  .speed-comparison {
    margin-top: 16px;
    border: 1px solid rgba(255, 170, 0, 0.6);
    padding: 10px;
    background: rgba(34, 17, 0, 0.7);
    backdrop-filter: blur(4px);
  }

  .speed-comparison h4 {
    margin: 0 0 8px 0;
    color: #ffaa00;
    font-size: 14px;
    font-weight: bold;
    text-transform: uppercase;
    text-align: left;
    letter-spacing: 1px;
  }

  .speed-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin: 4px 0;
    padding: 4px 8px;
    border: 1px solid #444;
  }

  .speed-row.active {
    border-color: #4a9eff;
    background: #001100;
  }

  .mode {
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    font-size: 12px;
  }

  .mode.manual { color: #00aaff; }
  .mode.auto { color: #ffaa00; }
  .mode.code { color: #4a9eff; }

  .speed {
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    font-size: 12px;
    color: #ffffff;
  }

  .api-docs {
    margin-top: 16px;
    font-size: 10px;
    line-height: 1.5;
    border: 1px solid rgba(0, 170, 51, 0.6);
    padding: 10px;
    background: rgba(0, 17, 0, 0.7);
    backdrop-filter: blur(4px);
  }

  .api-docs h4 {
    margin: 0 0 8px 0;
    color: #4a9eff;
    font-size: 14px;
    font-weight: bold;
    text-transform: uppercase;
    letter-spacing: 1px;
  }

  .api-docs code {
    color: #00aaff;
    background: #001122;
    border: 1px solid #004488;
    padding: 2px 4px;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    font-size: 12px;
  }
  
  .settings-section {
    margin-top: 16px;
    border: 1px solid rgba(138, 43, 226, 0.6);
    padding: 10px;
    background: rgba(34, 17, 34, 0.7);
    backdrop-filter: blur(4px);
  }
  .settings-section h4 {
    margin: 0 0 8px 0;
    color: #8a2be2;
    font-size: 14px;
    font-weight: bold;
    text-transform: uppercase;
    text-align: left;
    letter-spacing: 1px;
  }
  .setting-item {
    display: flex;
    align-items: center;
    gap: 8px;
    color: #e6edf3;
    font-size: 12px;
    font-family: "Quantico", sans-serif;
    cursor: pointer;
    user-select: none;
  }
  .setting-item input[type="checkbox"] {
    appearance: none;
    width: 16px;
    height: 16px;
    border: 1px solid #8a2be2;
    border-radius: 3px;
    background: rgba(138, 43, 226, 0.1);
    cursor: pointer;
    position: relative;
  }
  .setting-item input[type="checkbox"]:checked {
    background: rgba(138, 43, 226, 0.3);
    border-color: #8a2be2;
  }
  .setting-item input[type="checkbox"]:checked::after {
    content: '✓';
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    color: #8a2be2;
    font-size: 12px;
    font-weight: bold;
  }

  .speed-indicator {
    background: #000000;
    border: 2px solid #4a9eff;
    color: #4a9eff;
    font-family: "Quantico", sans-serif;
    font-size: 10px;
    font-weight: bold;
    padding: 4px 8px;
    margin-top: 8px;
    text-align: center;
    text-transform: uppercase;
    letter-spacing: 1px;
  }
  
  .auto-controls {
    position: fixed;
    bottom: calc(16px + env(safe-area-inset-bottom));
    left: calc(16px + env(safe-area-inset-left));
    display: flex;
    gap: 8px;
    z-index: 1000;
  }
  
  .speed-display {
    position: fixed;
    bottom: calc(64px + env(safe-area-inset-bottom)); /* Above auto-controls */
    left: 15px;
    font-size: 12px;
    font-weight: bold;
    color: #8b949e;
    background: rgba(12, 16, 22, 0.6);
    border: none;
    border-radius: 6px;
    padding: 6px 10px;
    z-index: 1100; /* Always on top */
    backdrop-filter: blur(4px);
    font-family: "Quantico", sans-serif;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    opacity: 0.85;
  }

  /* Selkies count badge */
  .selkies-badge {
    position: fixed;
    top: calc(20px + env(safe-area-inset-top));
    left: calc(20px + env(safe-area-inset-left));
    font-size: 12px;
    font-weight: bold;
    color: #8fa6c4;
    background: rgba(12, 16, 22, 0.6);
    border: none;
    border-radius: 6px;
    padding: 8px 12px;
    z-index: 2100; /* Higher than other UI elements */
    backdrop-filter: blur(2px);
    font-family: "Quantico", sans-serif;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    opacity: 0.95;
    width: auto;
    white-space: nowrap;
    box-shadow: none;
    outline: none;
  }

  .selkies-badge .label {
    color: #8b949e;
    font-size: 10px;
  }

  .selkies-badge .value {
    color: #8fa6c4;
    font-weight: bold;
    font-size: 14px;
  }
  
  /* Announcement banner */
  .announcement-banner {
    position: fixed;
    top: 60px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(12, 16, 22, 0.95);
    border: 2px solid rgba(74, 158, 255, 0.5);
    border-radius: 8px;
    padding: 12px 24px;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    font-size: 16px;
    color: #e6edf3;
    z-index: 2200;
    backdrop-filter: blur(8px);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
    text-align: center;
    letter-spacing: 1px;
  }
  
  /* Special styling for "BLAST OFF!" with cool fire colors */
  .announcement-banner.blast-off {
    background: linear-gradient(45deg, 
      rgba(255, 69, 0, 0.95), 
      rgba(255, 140, 0, 0.95), 
      rgba(255, 215, 0, 0.95),
      rgba(255, 69, 0, 0.95)
    );
    background-size: 300% 300%;
    border: 2px solid rgba(255, 215, 0, 0.8);
    color: #ffffff;
    text-shadow: 2px 2px 4px rgba(0, 0, 0, 0.8);
    animation: blast-off-glow 0.6s ease-in-out infinite alternate,
               blast-off-gradient 2s ease-in-out infinite;
    box-shadow: 
      0 0 30px rgba(255, 140, 0, 0.8),
      0 4px 20px rgba(0, 0, 0, 0.4);
  }
  
  @keyframes blast-off-glow {
    from {
      box-shadow: 
        0 0 30px rgba(255, 140, 0, 0.8),
        0 4px 20px rgba(0, 0, 0, 0.4);
      text-shadow: 2px 2px 4px rgba(0, 0, 0, 0.8);
    }
    to {
      box-shadow: 
        0 0 50px rgba(255, 215, 0, 0.9),
        0 0 80px rgba(255, 69, 0, 0.6),
        0 4px 20px rgba(0, 0, 0, 0.4);
      text-shadow: 
        2px 2px 4px rgba(0, 0, 0, 0.8),
        0 0 20px rgba(255, 215, 0, 0.9);
    }
  }
  
  @keyframes blast-off-gradient {
    0% { background-position: 0% 50%; }
    50% { background-position: 100% 50%; }
    100% { background-position: 0% 50%; }
  }

  /* Welcome popup styles */
  .welcome-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(0, 0, 0, 0.4);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 9999;
    backdrop-filter: blur(2px);
  }

  .welcome-popup {
    background: rgba(12, 16, 22, 0.85);
    border: 4px solid #2b313c;
    border-radius: 12px;
    box-shadow: inset 0 0 0 2px #0b0f14, 0 0 0 2px rgba(255,255,255,0.06), 0 16px 64px rgba(0,0,0,0.8);
    padding: 24px 32px;
    backdrop-filter: blur(8px);
    max-width: 480px;
    max-height: 80vh;
    overflow-y: auto;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    color: #e6edf3;
    image-rendering: pixelated;
    image-rendering: crisp-edges;
    padding: 25px;
    margin: 25px;
  }

  .welcome-header {
    text-align: center;
    margin-bottom: 20px;
    border-bottom: 2px solid #2b313c;
    padding-bottom: 16px;
  }

  .selkies-banner {
    font-size: 48px;
    font-weight: bold;
    color: #4a9eff;
    text-shadow: 0 0 20px rgba(74, 158, 255, 0.6), 0 0 40px rgba(74, 158, 255, 0.3);
    letter-spacing: 8px;
    margin-bottom: 8px;
    font-family: "Quantico", monospace;
  }
  .welcome-header h2 {
    margin: 0;
    font-size: 16px;
    color: #8b949e;
    text-shadow: none;
    letter-spacing: 1px;
    font-weight: normal;
  }

  .welcome-content {
    line-height: 1.6;
    font-size: 14px;
  }

  .welcome-content p {
    margin: 12px 0;
  }

  .welcome-content ul {
    margin: 12px 0;
    padding-left: 20px;
  }

  .welcome-content li {
    margin: 8px 0;
    color: #c9d1d9;
  }

  .welcome-dismiss {
    width: 100%;
    padding: 12px;
    background: rgba(74, 158, 255, 0.15);
    color: #4a9eff;
    border: 1px solid rgba(74, 158, 255, 0.3);
    border-radius: 8px;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    font-size: 16px;
    cursor: pointer;
    margin-top: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    text-transform: uppercase;
    letter-spacing: 1px;
    transition: all 0.2s ease;
    backdrop-filter: blur(2px);
    opacity: 0.95;
  }

  .welcome-dismiss:hover {
    background: rgba(74, 158, 255, 0.25);
    border-color: rgba(74, 158, 255, 0.4);
    color: #6bb6ff;
    transform: translateY(-1px);
    box-shadow: 0 2px 8px rgba(74, 158, 255, 0.2);
    opacity: 0.9;
  }

  .welcome-dismiss:active {
    transform: translateY(0) scale(0.98);
  }

  .speed-boost {
    color: #ffff00;
    animation: pulse 1s infinite;
    margin-left: 4px;
  }

  .abtn {
    background: rgba(12, 16, 22, 0.6);
    color: #8fa6c4;
    border: none;
    padding: 6px 12px;
    font-size: 11px;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    cursor: pointer;
    border-radius: 4px;
    transition: all 0.2s ease;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    backdrop-filter: blur(2px);
    opacity: 0.95;
  }

  .abtn:hover {
    background: rgba(12, 16, 22, 0.8);
    color: #a2b4c4;
    transform: translateY(-1px);
    opacity: 0.9;
  }

  .abtn.active {
    background: rgba(12, 16, 22, 0.8);
    color: #b8c4d6;
    opacity: 0.95;
  }

  .abtn.active:hover {
    background: rgba(12, 16, 22, 0.9);
    color: #c8d6e4;
    transform: translateY(-1px);
    opacity: 0.9;
  }

  .abtn.disabled {
    opacity: 0.5;
    cursor: not-allowed;
    border-color: #444;
  }

  .abtn.disabled:hover {
    background: transparent;
    transform: none;
  }
  .abtn.help-btn {
    opacity: 0.95;
    font-size: 10px;
    padding: 5px 10px;
    background: rgba(12, 16, 22, 0.6);
    border: none;
  }
  .abtn.help-btn:hover {
    opacity: 0.9;
    background: rgba(12, 16, 22, 0.8);
  }

  .btn.disabled {
    opacity: 0.4;
    cursor: not-allowed;
    border-color: #444 !important;
    background: #1a1f26 !important;
    pointer-events: none;
  }
  
  .btn.disabled:hover, .btn.disabled:active {
    background: #1a1f26 !important;
    transform: none !important;
    opacity: 0.4;
  }

  .btn.fa-btn {
    display: flex;
    align-items: center;
    justify-content: center;
  }
  
  .btn.fa-btn i {
    font-size: 18px;
    image-rendering: pixelated;
    image-rendering: crisp-edges;
    text-shadow: 0 1px 2px rgba(0,0,0,0.5);
  }
  
  .btn.fa-btn.disabled i {
    opacity: 0.3;
    filter: grayscale(100%);
  }
  
  /* Quantico font for all UI text */
  body, .leaderboard, .abtn, .zbtn, .btn, .programming-interface {
    font-family: "Quantico", sans-serif;
    font-weight: 400;
    letter-spacing: 0.5px;
    image-rendering: pixelated;
    image-rendering: crisp-edges;
  }

  /* Zoom buttons - make them transparent */
  .zbtn {
    background: rgba(12, 16, 22, 0.6);
    border: none;
    color: #8fa6c4;
    padding: 8px 12px;
    font-size: 16px;
    font-weight: bold;
    cursor: pointer;
    border-radius: 4px;
    transition: all 0.2s ease;
    backdrop-filter: blur(2px);
    opacity: 0.95;
    display: flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
    letter-spacing: 0.5px;
  }

  .zbtn:hover {
    background: rgba(12, 16, 22, 0.8);
    color: #a2b4c4;
    transform: translateY(-1px);
    opacity: 0.9;
  }

  /* Toggle button - make it transparent */
  .toggle-btn {
    background: rgba(25, 35, 45, 0.15);
    border: 1px solid rgba(74, 158, 255, 0.1);
    color: #8fa6c4;
    padding: 6px 10px;
    font-size: 12px;
    font-weight: bold;
    cursor: pointer;
    border-radius: 4px;
    transition: all 0.2s ease;
    backdrop-filter: blur(2px);
    opacity: 0.95;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    font-family: "Quantico", sans-serif;
  }

  .toggle-btn:hover {
    background: rgba(25, 35, 45, 0.25);
    border-color: rgba(74, 158, 255, 0.2);
    color: #a2b4c4;
    transform: translateY(-1px);
    box-shadow: 0 2px 8px rgba(74, 158, 255, 0.1);
    opacity: 0.9;
  }


  /* Leaderboard Note */
  .leaderboard-note {
    font-size: 10px;
    color: #888;
    text-align: center;
    margin-top: 8px;
    padding-top: 6px;
    border-top: 1px solid #333;
    font-family: "Quantico", sans-serif;
    font-weight: normal;
    letter-spacing: 0.5px;
  }

  /* Leaderboard transparency */
  .leaderboard {
    background: rgba(12, 16, 22, 0.6);
    backdrop-filter: blur(4px);
    border: none;
    border-radius: 6px;
    padding: 8px;
    opacity: 0.95;
  }

  .leaderboard .entry {
    opacity: 0.85;
    transition: opacity 0.2s ease;
  }

  .leaderboard .entry:hover {
    opacity: 1;
  }

  /* Algorithm Controls */
  .algorithm-controls {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .ai-prompt-btn {
    background: rgba(25, 35, 45, 0.15);
    color: #4a9eff;
    border: 1px solid rgba(74, 158, 255, 0.1);
    padding: 4px 8px;
    font-size: 10px;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    cursor: pointer;
    border-radius: 4px;
    transition: all 0.2s ease;
    text-transform: uppercase;
    backdrop-filter: blur(2px);
    opacity: 0.95;
  }

  .ai-prompt-btn:hover {
    background: rgba(25, 35, 45, 0.25);
    border-color: rgba(74, 158, 255, 0.2);
    transform: translateY(-1px);
    box-shadow: 0 2px 8px rgba(74, 158, 255, 0.1);
    opacity: 0.9;
  }

  /* AI Prompt Modal */
  .ai-prompt-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(0, 0, 0, 0.8);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 10000;
    backdrop-filter: blur(4px);
  }

  .ai-prompt-popup {
    background: #0c1016;
    border: 2px solid #2b313c;
    border-radius: 8px;
    box-shadow: inset 0 0 0 2px #0b0f14, 0 0 0 2px rgba(255,255,255,0.06), 0 16px 64px rgba(0,0,0,0.8);
    padding: 0;
    max-width: 600px;
    max-height: 80vh;
    width: 90vw;
    overflow: hidden;
    font-family: "Quantico", sans-serif;
  }

  .ai-prompt-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 16px;
    border-bottom: 1px solid #2b313c;
    background: rgba(12, 16, 22, 0.8);
    position: relative;
  }

  .ai-prompt-header h3 {
    margin: 0;
    color: #4a9eff;
    font-size: 16px;
    font-weight: bold;
  }

  .ai-prompt-content {
    padding: 16px;
  }

  .ai-prompt-content p {
    margin: 0 0 12px 0;
    color: #e6edf3;
    font-size: 14px;
  }

  .ai-prompt-text {
    width: 100%;
    height: 400px;
    background: #0d1117;
    color: #e6edf3;
    border: 1px solid #30363d;
    font-family: "Quantico", sans-serif;
    font-size: 12px;
    padding: 12px;
    border-radius: 4px;
    resize: none;
    outline: none;
    overflow-y: auto;
    box-sizing: border-box;
    line-height: 1.4;
  }

  .copy-btn {
    width: 100%;
    margin-top: 12px;
    padding: 12px;
    background: rgba(25, 35, 45, 0.15);
    color: #8fa6c4;
    border: 1px solid rgba(74, 158, 255, 0.1);
    border-radius: 8px;
    font-family: "Quantico", sans-serif;
    font-weight: bold;
    font-size: 14px;
    cursor: pointer;
    text-transform: uppercase;
    transition: all 0.2s ease;
    backdrop-filter: blur(2px);
    opacity: 0.95;
  }

  .copy-btn:hover {
    background: rgba(25, 35, 45, 0.25);
    border-color: rgba(74, 158, 255, 0.2);
    color: #a2b4c4;
    transform: translateY(-1px);
    box-shadow: 0 2px 8px rgba(74, 158, 255, 0.1);
    opacity: 0.9;
  }

  .copy-btn:active {
    transform: translateY(0) scale(0.98);
  }

  /* Joystick Controls */
  .controls {
    position: fixed;
    bottom: calc(70px + env(safe-area-inset-bottom));
    right: calc(20px + env(safe-area-inset-right));
    z-index: 1100;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    -webkit-tap-highlight-color: transparent;
  }

  .controls-layout {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .joystick-container {
    position: relative;
    z-index: 2;
  }

  .joystick-base {
    width: 80px;
    height: 80px;
    background: rgba(43, 49, 60, 0.8);
    border: 3px solid #2b313c;
    border-radius: 50%;
    position: relative;
    backdrop-filter: blur(4px);
    box-shadow: 
      inset 0 0 0 2px #0b0f14, 
      0 0 0 2px rgba(255,255,255,0.06), 
      0 4px 16px rgba(0,0,0,0.8);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }

  .joystick-arrows {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }

  .arrow {
    position: absolute;
    font-size: 10px;
    color: rgba(255, 255, 255, 0.3);
    font-weight: bold;
    font-family: "Quantico", monospace;
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
    transition: opacity 0.3s ease;
    image-rendering: pixelated;
    text-rendering: optimizeSpeed;
  }

  .arrow-up {
    top: 8px;
    left: 50%;
    transform: translateX(-50%);
  }

  .arrow-right {
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
  }

  .arrow-down {
    bottom: 8px;
    left: 50%;
    transform: translateX(-50%);
  }

  .arrow-left {
    left: 8px;
    top: 50%;
    transform: translateY(-50%);
  }

  .joystick-base:hover .arrow {
    color: rgba(255, 255, 255, 0.5);
  }

  .joystick-knob {
    width: 32px;
    height: 32px;
    background: linear-gradient(135deg, #58a6ff, #388bfd);
    border: 2px solid #1f6feb;
    border-radius: 50%;
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    cursor: pointer;
    transition: box-shadow 0.15s ease, background 0.15s ease;
    box-shadow: 
      0 2px 8px rgba(88, 166, 255, 0.3),
      inset 0 1px 0 rgba(255, 255, 255, 0.2);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    touch-action: none;
    will-change: transform;
  }

  .joystick-knob:hover {
    background: linear-gradient(135deg, #6bb6ff, #4a9aff);
    box-shadow: 
      0 4px 12px rgba(88, 166, 255, 0.4),
      inset 0 1px 0 rgba(255, 255, 255, 0.3);
  }

  .joystick-knob:active {
    background: linear-gradient(135deg, #4285f4, #2563eb);
    transform: translate(-50%, -50%) scale(0.95);
  }

  .btn.heart {
    position: absolute;
    top: 45px;
    left: -45px;
    transform: none;
    width: 40px;
    height: 40px;
    background: rgba(25, 35, 45, 0.15);
    border: 1px solid rgba(74, 158, 255, 0.1);
    border-radius: 50%;
    color: rgba(255, 107, 157, 0.7);
    font-family: "Quantico", monospace;
    font-size: 28px;
    font-weight: bold;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all 0.2s ease;
    backdrop-filter: blur(2px);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    image-rendering: pixelated;
    text-rendering: optimizeSpeed;
    opacity: 0.95;
    z-index: 1;
  }

  .btn.heart:hover {
    background: rgba(25, 35, 45, 0.25);
    border-color: rgba(74, 158, 255, 0.2);
    transform: translateY(-2px);
    box-shadow: 0 2px 8px rgba(74, 158, 255, 0.1);
    opacity: 0.9;
  }

  .btn.heart:active {
    transform: scale(0.95);
  }

  .btn.hug {
    position: absolute;
    top: -20px;
    left: -50px;
    transform: none;
    width: 40px;
    height: 40px;
    background: rgba(25, 35, 45, 0.15);
    border: 1px solid rgba(74, 158, 255, 0.1);
    border-radius: 50%;
    color: rgba(255, 204, 0, 0.7);
    font-family: "Quantico", monospace;
    font-size: 28px;
    font-weight: bold;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all 0.2s ease;
    backdrop-filter: blur(2px);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    image-rendering: pixelated;
    text-rendering: optimizeSpeed;
    opacity: 0.95;
    z-index: 1;
  }

  .btn.hug:hover {
    background: rgba(25, 35, 45, 0.25);
    border-color: rgba(74, 158, 255, 0.2);
    transform: translateY(-2px);
    box-shadow: 0 2px 8px rgba(74, 158, 255, 0.1);
    opacity: 0.9;
  }

  .btn.hug:active {
    transform: scale(0.95);
  }

  .btn.fish {
    position: absolute;
    top: -50px;
    left: -10px;
    transform: none;
    width: 40px;
    height: 40px;
    background: rgba(25, 35, 45, 0.15);
    border: 1px solid rgba(74, 158, 255, 0.1);
    border-radius: 50%;
    color: rgba(77, 166, 255, 0.7);
    font-family: "Quantico", monospace;
    font-size: 28px;
    font-weight: bold;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all 0.2s ease;
    backdrop-filter: blur(2px);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    image-rendering: pixelated;
    text-rendering: optimizeSpeed;
    opacity: 0.95;
    z-index: 1;
  }

  .btn.fish:hover {
    background: rgba(25, 35, 45, 0.25);
    border-color: rgba(74, 158, 255, 0.2);
    transform: translateY(-2px);
    box-shadow: 0 2px 8px rgba(74, 158, 255, 0.1);
    opacity: 0.9;
  }

  .btn.fish:active {
    transform: scale(0.95);
  }

  .btn.wave {
    position: absolute;
    top: -45px;
    left: 45px;
    transform: none;
    width: 40px;
    height: 40px;
    background: rgba(25, 35, 45, 0.15);
    border: 1px solid rgba(74, 158, 255, 0.1);
    border-radius: 50%;
    color: rgba(255, 215, 0, 0.7);
    font-family: "Quantico", monospace;
    font-size: 28px;
    font-weight: bold;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all 0.2s ease;
    backdrop-filter: blur(2px);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    image-rendering: pixelated;
    text-rendering: optimizeSpeed;
    opacity: 0.95;
    z-index: 1;
  }

  .btn.wave:hover {
    background: rgba(25, 35, 45, 0.25);
    border-color: rgba(74, 158, 255, 0.2);
    transform: translateY(-2px);
    box-shadow: 0 2px 8px rgba(74, 158, 255, 0.1);
    opacity: 0.9;
  }

  .btn.wave:active {
    transform: scale(0.95);
  }

  /* Mobile adjustments */
  @media (max-width: 768px) {
    .programming-interface {
      position: fixed;
      top: env(safe-area-inset-top);
      left: env(safe-area-inset-left);
      right: env(safe-area-inset-right);
      bottom: env(safe-area-inset-bottom);
      width: calc(100% - env(safe-area-inset-left) - env(safe-area-inset-right));
      max-height: calc(100vh - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      border-radius: 0;
      padding: 16px;
      box-sizing: border-box;
    }
    
    .editor-header {
      position: sticky;
      top: 0;
      background: inherit;
      z-index: 10;
      padding: 8px 0;
      border-bottom: 1px solid rgba(255,255,255,0.1);
      margin-bottom: 16px;
    }
    
    
    .header-left h3 {
      font-size: 16px;
      margin: 0;
    }
    
    .code-input {
      height: calc(100vh - 280px);
      max-height: 400px;
      font-size: 14px;
    }
    
    .speed-indicator {
      font-size: 10px;
      padding: 3px 6px;
    }
    
    /* Enhanced mobile joystick controls */
    .controls {
      bottom: calc(65px + env(safe-area-inset-bottom));
      right: calc(20px + env(safe-area-inset-right));
    }
    
    
    /* Prevent text selection and improve touch on mobile */
    .joystick-container, .joystick-base, .joystick-knob {
      -webkit-touch-callout: none !important;
      -webkit-user-select: none !important;
      -khtml-user-select: none !important;
      -moz-user-select: none !important;
      -ms-user-select: none !important;
      user-select: none !important;
      touch-action: none !important;
      -webkit-tap-highlight-color: transparent !important;
      -webkit-appearance: none !important;
    }
    
    /* Prevent context menu on long press */
    .joystick-container *, .joystick-base *, .joystick-knob * {
      -webkit-touch-callout: none !important;
      -webkit-user-select: none !important;
      user-select: none !important;
      pointer-events: none;
    }
    
    .joystick-knob {
      pointer-events: auto;
    }
  }
</style>
