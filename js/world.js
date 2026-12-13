import JOBS from './jobs.js';
import { missionFor, setMix } from './missions.js';
import { orderSeq } from './games.js';
import { ITEMS } from './skill.js';
export { JOBS }; // city problems that pop up and need typing to fix

// The shared city. The host runs these rules; everyone else just renders the
// state the host broadcasts.
//
// The city is endless: districts open one after another on a spiral. A
// district's layout is a pure function of its index, so the state only has to
// carry how many districts are finished plus the brick counts of the one
// under construction. That keeps the broadcast tiny however big the city gets.

export const CELL_W = 820, CELL_H = 620;
export const ZONE_R = 80;
// Neighborhoods come in six kinds, in turn. Each has its own look and its own problems.
export const ENVS = ['town', 'farm', 'forest', 'city', 'beach', 'snow'];
export const envOf = i => ENVS[i % ENVS.length];
const NAMES = {
  town: ['Homerow Heights', 'Shift Street', 'Comma Corner', 'Spacebar Square', 'Period Park'],
  farm: ['Qwerty Acres', 'Ampersand Farm', 'Hyphen Hill Farm', 'Tab Meadow', 'Asterisk Orchard'],
  forest: ['Backspace Woods', 'Capslock Forest', 'Bracket Grove', 'Semicolon Pines', 'Escape Hollow'],
  city: ['Enter City', 'Uppercase Uptown', 'Delete Downtown', 'Control Plaza', 'Function Square'],
  beach: ['Backspace Bay', 'Capslock Cove', 'Tab Tide Beach', 'Slash Sands', 'Home Key Harbor'],
  snow: ['Shiver Shift', 'Icicle Insert', 'Frosty Function', 'Numlock North', 'Snowy Spacebar'],
};
export const districtName = i => {
  const round = Math.floor(i / ENVS.length), list = NAMES[envOf(i)];
  return list[round % list.length] + (round >= list.length ? ` ${Math.floor(round / list.length) + 1}` : '');
};
const DECOR = {
  town: ['🌳', '🌷', '⛲', '🌳', '🚲', '🌼'], farm: ['🌾', '🌻', '🐄', '🌽', '🐓', '🌾'], forest: ['🌲', '🌲', '🍄', '🦌', '🌳', '🌲'],
  city: ['🚏', '🌳', '🛴', '🗽', '🚏', '🌳'], beach: ['🌴', '⛱️', '🐚', '🌴', '🦀', '🏄'], snow: ['🌲', '⛄', '🧊', '🌲', '🦌', '🌲'],
};
const LOOSE = ['⚽', '🪑', '🧸', '🪴', '📦', '🎈', '🪣', '🧺', '🎸', '🪁', '📻', '🛼', '🏮', '🪆'];
/** The thing with this id, e.g. '2:9'. */
export const propOf = id => { const [i, n] = String(id).split(':').map(Number); return Number.isInteger(i) && i >= 0 && i < 5000 ? district(i).props[n] : undefined; };
// What each kind of neighborhood sells: [picture, name, price]. The last two of each list are the big, dear ones.
const SHOP = {
  town: [['🪴', 'House plant', 5], ['🪑', 'Chair', 6], ['🧸', 'Teddy bear', 7], ['🖼️', 'Picture', 8], ['🛋️', 'Sofa', 14], ['📺', 'Television', 18], ['🛏️', 'Bed', 30], ['🎹', 'Piano', 45]],
  farm: [['🌻', 'Sunflower', 4], ['🧺', 'Basket', 5], ['🥛', 'Milk churn', 7], ['🐔', 'Hen', 8], ['🌾', 'Hay bale', 6], ['🐑', 'Sheep', 16], ['🚜', 'Toy tractor', 35], ['🐴', 'Pony', 50]],
  forest: [['🌰', 'Acorn', 3], ['🪵', 'Log seat', 4], ['🍄', 'Mushroom lamp', 6], ['🦉', 'Owl', 12], ['🦊', 'Fox', 15], ['🏕️', 'Tent', 18], ['🛶', 'Canoe', 32], ['🐻', 'Bear', 55]],
  city: [['💡', 'Lamp', 6], ['☎️', 'Telephone', 7], ['🎧', 'Headphones', 9], ['🛹', 'Skateboard', 10], ['🕰️', 'Clock', 12], ['🖥️', 'Computer', 20], ['🎸', 'Guitar', 30], ['🤖', 'Robot', 60]],
  beach: [['🐚', 'Shell', 3], ['🩴', 'Flip flops', 4], ['🪣', 'Bucket', 5], ['🦀', 'Crab', 9], ['🏖️', 'Beach chair', 12], ['⚓', 'Anchor', 14], ['🏄', 'Surfboard', 35], ['🐬', 'Dolphin', 65]],
  snow: [['🧊', 'Ice block', 3], ['🧣', 'Scarf', 4], ['⛄', 'Snowman', 8], ['🛷', 'Sled', 12], ['🎿', 'Skis', 14], ['🐧', 'Penguin', 18], ['🏔️', 'Mountain painting', 28], ['🐻‍❄️', 'Polar bear', 60]],
};
/** Every picture a home shop sells: only these can be put down in the city as a gift. */
export const SHOP_E = new Set(Object.values(SHOP).flat().map(x => x[0]));
/**
 * Two kinds of building are no neighbor's: the players' house, which is the first
 * building of the first neighborhood, and a shop in every other neighborhood from the second one on.
 * They are built like the rest. Returns 'home', 'shop' or ''.
 */
export const HOME_K = 0, SHOP_K = 2;
export const special = (i, k) => (i === 0 && k === HOME_K ? 'home' : i % 2 === 1 && k === SHOP_K ? 'shop' : '');
// What a shop sells: things for the house, or one kind of wardrobe gear. The kinds take turns from shop to shop.
export const SHOP_KINDS = {
  home: { icon: '🎁', sign: 'GIFT SHOP', title: 'gift shop', color: '#e5484d', what: 'Things for your house, or to give to a friend. You carry what you buy yourself, one thing at a time.' },
  hat: { icon: '🎩', sign: 'HAT SHOP', title: 'hat shop', color: '#8e5bd6', what: 'Hats to wear. What you buy goes into your wardrobe 🎒 and you put it on right away.' },
  pet: { icon: '🐶', sign: 'PET SHOP', title: 'pet shop', color: '#2fae66', what: 'Pets that follow you around. What you buy goes into your wardrobe 🎒.' },
  ride: { icon: '🛹', sign: 'RIDE SHOP', title: 'ride shop', color: '#2f7de1', what: 'Things to ride around the city. What you buy goes into your wardrobe 🎒.' },
  tool: { icon: '🔧', sign: 'TOOL SHOP', title: 'tool shop', color: '#d98a1f', what: 'Tools to hold. What you buy goes into your wardrobe 🎒.' },
};
const SHOP_TURN = ['home', 'hat', 'pet', 'ride', 'tool'];
/**
 * The shop of neighborhood i, or null. Where its door is, what kind it is and what it sells.
 * Every shop has three things. Every other gift shop has a big thing. A gear shop sells the next three
 * of its kind, cheapest first, so a later hat shop has different hats.
 */
export function shopOf(i) {
  if (i % 2 === 0) return null; // the second neighborhood has the first shop
  const site = district(i).sites[SHOP_K];
  const D = district(i), list = SHOP[D.env] || SHOP.town, r = mulberry(i * 104729 + 5);
  const kind = SHOP_TURN[(i >> 1) % SHOP_TURN.length], K = SHOP_KINDS[kind], at = { x: site.x, y: site.y + 32, kind, name: `${D.name} ${K.title}` };
  if (kind !== 'home') {
    const all = ITEMS.filter(it => it.slot === kind && it.price).sort((a, b) => a.price - b.price), turn = Math.floor((i >> 1) / SHOP_TURN.length);
    const three = [0, 1, 2].map(n => all[(turn * 3 + n) % all.length]);
    return { ...at, items: three.map(({ id, e, name, price }) => ({ id, e, name, price })).sort((a, b) => a.price - b.price) };
  }
  const pool = list.slice(0, 6), plain = [];
  for (let k = 0; k < 3; k++) plain.push(pool.splice(Math.floor(r() * pool.length), 1)[0]);
  if ((i >> 1) % 10 === 5) plain[2] = list[6 + (r() < 0.5 ? 0 : 1)];
  return { ...at, items: plain.map(([e, name, price]) => ({ e, name, price })).sort((a, b) => a.price - b.price) };
}
/** The door of every player's own house: the first building of the first neighborhood. */
/** The neighborhoods to walk through, in order, from cell a to cell b over opened land only. */
export function cellPath(a, b, d) {
  const prev = new Map([[a, -1]]), q = [a];
  while (q.length) {
    const i = q.shift();
    if (i === b) break;
    const D = district(i);
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const j = cellOf(D.cx + ox * CELL_W, D.cy + oy * CELL_H);
      if (j === undefined || j > d || prev.has(j)) continue;
      prev.set(j, i); q.push(j);
    }
  }
  const out = [];
  if (!prev.has(b)) return out;
  for (let i = b; i !== a; i = prev.get(i)) out.unshift(i);
  return out;
}
export const homeSpot = () => { const s = district(0).sites[HOME_K]; return { x: s.x, y: s.y + 32 }; };
const HUES = { farm: [0, 28], forest: [18, 28], snow: [185, 50] }; // barns, cabins, icy blues

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Grid cell of district i on a square spiral: 0 at the origin, then outward. */
export function spiral(i) {
  let x = 0, y = 0, dx = 1, dy = 0, run = 1, done = 0, turns = 0;
  for (let k = 0; k < i; k++) {
    x += dx; y += dy;
    if (++done === run) { done = 0; [dx, dy] = [-dy, dx]; if (++turns % 2 === 0) run++; }
  }
  return { x, y };
}

const KINDS = [
  { name: 'house', floors: 2, need: 5, w: 110 },
  { name: 'shop', floors: 3, need: 7, w: 130 },
  { name: 'tower', floors: 5, need: 10, w: 120 },
  { name: 'landmark', floors: 7, need: 16, w: 150 },
];
const cache = new Map();
const cellIdx = new Map(); // "gx,gy" -> district index, for districts made so far

/** Every third district has a river where its road would be. */
export const hasRiver = i => i % 3 === 2;
/** Is this spot open water? Finished districts get a bridge in the middle. */
export function onRiver(x, y, d) {
  const i = cellIdx.get(`${Math.round(x / CELL_W)},${Math.round(y / CELL_H)}`);
  if (i === undefined || i > d || !hasRiver(i)) return false;
  const D = district(i);
  if (y - D.cy < 18 || y - D.cy > 66 || Math.abs(x - D.cx) > CELL_W / 2 - 14) return false;
  return !(i < d && Math.abs(x - D.cx) < 70);
}

export const cellOf = (x, y) => cellIdx.get(`${Math.round(x / CELL_W)},${Math.round(y / CELL_H)}`);
let ensured = 0;
/** Only opened districts can be walked on. The rest of the land is locked. */
export function walkable(x, y, d) {
  for (; ensured <= d + 1; ensured++) district(ensured);
  const i = cellOf(x, y);
  return i !== undefined && i <= d;
}

/** The six building sites of district i. Same answer on every peer. */
export function district(i) {
  if (cache.has(i)) return cache.get(i);
  const r = mulberry(i * 7919 + 17);
  const c = spiral(i);
  const cx = c.x * CELL_W, cy = c.y * CELL_H, env = envOf(i);
  const sites = [];
  for (let k = 0; k < 6; k++) {
    let kind = r() < 0.45 ? 0 : r() < 0.6 ? 1 : 2;
    if (k === 1 && i % 4 === 3) kind = 3;
    const K = KINDS[kind];
    sites.push({
      x: cx + (k % 3 - 1) * 250 + (r() - 0.5) * 30, y: cy + (k < 3 ? -110 : 190),
      kind, floors: K.floors, w: K.w, need: K.need + Math.min(6, Math.floor(i / 2)),
      hue: Math.floor(HUES[env] ? HUES[env][0] + r() * HUES[env][1] : r() * 360), roof: Math.floor(r() * 3), env,
    });
  }
  // things standing around between the buildings
  const spots = [[-385, -215], [385, -215], [-385, 255], [385, 255], [-125, -125], [125, -125], [-125, 180], [125, 180]];
  const decor = spots.map(([dx, dy]) => ({ x: cx + dx + (r() - 0.5) * 24, y: cy + dy + (r() - 0.5) * 16, e: DECOR[env][Math.floor(r() * DECOR[env].length)] }));
  // Things a player can pick up and carry: the lighter decorations, and four loose things per neighborhood.
  const fixed = ['🌳', '🌲', '🌴', '⛲', '🗽', '🚏'];
  const loose = [[-125, 95], [125, 95], [385, 10], [0, 292]].map(([dx, dy]) => ({ x: cx + dx + (r() - 0.5) * 30, y: cy + dy + (r() - 0.5) * 12, e: LOOSE[Math.floor(r() * LOOSE.length)] }));
  const props = [...decor, ...loose].map((o, n) => ({ ...o, id: `${i}:${n}`, fixed: fixed.includes(o.e) }));
  const d = { i, cx, cy, sites, decor, props, env, name: districtName(i), river: hasRiver(i) };
  cache.set(i, d);
  cellIdx.set(`${c.x},${c.y}`, i);
  return d;
}

export function newState() {
  return {
    d: 0, have: [0, 0, 0, 0, 0, 0], total: 0, combo: 0,
    boss: null, bossIn: 420, round: 0, roundLeft: 300,
    roles: {}, order: [], items: [], itemId: 1, ev: [], evId: 0,
    jobs: [], jobId: 1, jobIn: 150,
    gen: 0,     // how many times this city has been started over
    vote: null, // a restart being voted on: { by, yes: [ids], left }
    built: 0, next: null, // neighborhoods already constructed beyond the frontier (see Host.settle)
    rooms: {}, // how far each neighbor inside a building has been helped, 0 to 6: shared by everyone
    props: {}, // things that were moved: id -> [x, y], or 0 while it is in somebody's house
    gifts: {}, // things from the shops that a player put down in the city: id -> [x, y, picture, who carries it or '']
    held: {},  // things being carried: id -> the player carrying it
    mix: 0,    // the neighborhood from which the bigger mix of games and the team building apply (see missions.js)
    team: null, // the team building's game while it is open: see Host.teamTick
  };
}
// Cities this device has been part of: { id: { key, name, d, have, total, at } }.
const SAVES = 'qq.worlds';
export function loadWorlds() {
  try { const o = JSON.parse(localStorage.getItem(SAVES)); if (o && typeof o === 'object') return o; } catch { /* nothing saved */ }
  return {};
}
export function saveWorld(world, st) {
  const all = loadWorlds();
  all[world.id] = { key: world.key, name: world.name, d: st.d, have: st.have, total: st.total, rooms: st.rooms || {}, built: st.built | 0, next: st.next || null, gen: st.gen | 0, mix: st.mix, props: st.props || {}, gifts: st.gifts || {}, at: Date.now() };
  const ids = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
  for (const id of ids.slice(8)) delete all[id]; // keep the eight most recent
  try { localStorage.setItem(SAVES, JSON.stringify(all)); } catch { /* ignore */ }
}
export function dropWorld(id) {
  const all = loadWorlds();
  delete all[id];
  try { localStorage.setItem(SAVES, JSON.stringify(all)); } catch { /* ignore */ }
}
/** A city saved by an older version of the game, under the room it was played in. */
export function legacyWorld(room) {
  try {
    const k = 'qq.world.' + (room || 'solo'), s = JSON.parse(localStorage.getItem(k));
    localStorage.removeItem(k);
    if (s && typeof s.d === 'number' && Array.isArray(s.have)) return s;
  } catch { /* nothing saved */ }
  return null;
}

/**
 * Progress inside a building is six slots (six things to place, fetch or get
 * past), stored as 64 plus one bit per slot so that two players can work on
 * different slots at once. Older cities stored a plain count 0 to 6; this
 * turns either into the set of done slots.
 */
export function toMask(key, v) {
  v |= 0;
  if (v >= 64) return v & 63;
  const [i, k] = key.split(':').map(Number);
  const order = missionFor(i, k).game === 'order' ? orderSeq(`${i}:${k}`) : [0, 1, 2, 3, 4, 5];
  let mask = 0;
  for (let n = 0; n < Math.min(6, Math.max(0, v)); n++) mask |= 1 << order[n];
  return mask;
}
/** The city's record key for the neighbor in building k of neighborhood i. */
export const roomKeyOf = (i, k) => { const m = missionFor(i, k); return `${i}:${k}:${m.key || m.id}`; };
/** Is this a believable building key, like "3:2:baker", in a neighborhood that exists? */
const roomOk = (k, d) => typeof k === 'string' && /^\d{1,4}:[0-5]:[a-z]{1,12}$/.test(k) && parseInt(k) <= d;

/** Host-side rules. `st` is the live state object; mutate it in place. */
export class Host {
  constructor(st) {
    this.st = st; this.clean = {}; this.itemIn = 90; this.recent = []; st.rooms ||= {}; st.jobs ||= []; st.jobId ||= 1; st.jobIn ??= 100; st.props ||= {}; st.held = {}; st.gifts ||= {}; st.giftId ||= 1; for (const g of Object.values(st.gifts)) g[3] = '';
    // A city from before the bigger mix of games: it starts at the next neighborhood, or at this one if nobody has been helped here yet.
    if (!Number.isInteger(st.mix)) st.mix = Object.keys(st.rooms).some(k => k.startsWith(st.d + ':')) ? st.d + 1 : st.d;
    setMix(st.mix);
  }

  /**
   * The team building. key: its room, or '' while it is shut or done. here: who
   * is inside it. need: everyone connected (and not away). The game starts once
   * all of them are in. Then everyone types at the same time, and every word
   * typed with no slips moves the whole team toward one goal:
   *   rocket: fill the tank.            tug: pull the rope while the monster pulls back.
   *   row: cross the lake; two rowers landing a word close together get a bonus.
   *   dragon: tickle it away; one player at a time is the hero and hits double.
   *   feast: each dish needs so many of three things; everyone picks what to add.
   * A slower typist's word is worth more (up to three times), so everyone
   * moves the team about as much per minute. lvl runs from 0 to 1; 1 wins.
   */
  teamTick(dt, key, kind, here, need) {
    const st = this.st;
    if (!key) { st.team = null; return; }
    let t = st.team;
    if (!t || t.key !== key || t.kind !== kind) t = st.team = { key, kind, on: false, lvl: 0, n: 0, goal: 1, clock: 0, w: {}, iv: {}, last: {}, hero: '', turn: -1, dish: null, yank: -9, lastBy: '', lastAt: -9, fx: { i: 0 }, c: {}, here: [], need: [] };
    t.here = here; t.need = need;
    if (!t.on) {
      if (!here.length || !need.every(id => here.includes(id))) return;
      const n = here.length;
      Object.assign(t, { on: true, clock: 0, n: 0, lvl: kind === 'tug' ? 0.3 : 0, goal: kind === 'feast' ? 5 : kind === 'tug' ? 9 * n + 3 : kind === 'dragon' ? 20 * n + 8 : 14 * n + 6 }); // a few minutes of typing for the whole team
      if (kind === 'feast') this.newDish(t);
      return;
    }
    if (!here.length) { st.team = null; return; } // everyone walked out: it starts over
    const won = t.lvl >= 1; // looked at before the monster pulls
    t.clock += dt;
    if (kind === 'tug') { // a steady pull, and a yank every ten seconds
      t.lvl = Math.max(0, t.lvl - 0.006 * dt);
      if (Math.floor(t.clock / 10) > Math.floor((t.clock - dt) / 10)) { t.lvl = Math.max(0, t.lvl - 0.05); t.yank = t.clock; }
    }
    if (kind === 'dragon') { // the hero changes every eight seconds; the slowest typist gets every other turn
      const slot = Math.floor(t.clock / 8);
      if (slot !== t.turn || !here.includes(t.hero)) {
        t.turn = slot;
        const slow = [...here].sort((a, b) => (t.iv[b] || 0) - (t.iv[a] || 0))[0], rest = here.filter(id => id !== slow);
        t.hero = slot % 2 === 0 || !rest.length ? slow : rest[(slot >> 1) % rest.length];
      }
    }
    this.teamWeights(t);
    if (won) {
      st.rooms[key] = 127; st.team = null;
      this.event('room', { room: key, by: here[0] });
      this.settle();
    }
  }
  /** How much one word from each player is worth: 1 for the fastest, up to 3 for someone three times slower. */
  teamWeights(t) {
    const ivs = t.here.map(id => t.iv[id]).filter(Boolean), fast = ivs.length ? Math.min(...ivs) : 0;
    t.w = {};
    for (const id of t.here) t.w[id] = fast && t.iv[id] ? Math.min(3, Math.max(1, Math.round(t.iv[id] / fast * 2) / 2)) : 1;
  }
  newDish(t) {
    const most = Math.min(5, t.here.length + 2);
    t.dish = [0, 1, 2].map(() => 1 + Math.floor(Math.random() * most));
  }
  /**
   * Carrying. One thing at a time; a thing can be held by one player. Its place
   * in the world only changes when it is put down. keep: it went into the
   * player's own house. out: it is being taken back out of a house.
   */
  carry(from, kind, m) {
    if (kind === 'mine') { // a player arriving says which things are in their house, so none of them also stands outside
      for (const x of (m && Array.isArray(m.ids) ? m.ids : []).slice(0, 80)) {
        const q = typeof x === 'string' && /^\d{1,4}:\d{1,2}$/.test(x) && parseInt(x) <= this.st.d ? propOf(x) : null;
        if (q && !q.fixed && !this.st.held[x]) this.st.props[x] = 0;
      }
      return;
    }
    const st = this.st, id = m && typeof m.id === 'string' ? m.id : '', p = /^\d{1,4}:\d{1,2}$/.test(id) && parseInt(id) <= st.d ? propOf(id) : null;
    if (!p || p.fixed) return;
    if (kind === 'take') {
      if (st.held[id] || Object.values(st.held).includes(from) || (st.props[id] === 0 && !m.out)) return;
      st.held[id] = from;
    } else if (st.held[id] === from) {
      if (kind === 'keep') st.props[id] = 0;
      else if (Number.isFinite(m.x) && Number.isFinite(m.y) && walkable(m.x, m.y, st.d)) st.props[id] = [Math.round(m.x), Math.round(m.y)];
      delete st.held[id];
    }
  }
  /**
   * Things from the shops, out in the city. m.k: 'put' a new one down (m.e) or the one being carried (m.id),
   * 'pick' one up, or 'eat' the one being carried: it went into the carrier's house.
   */
  gift(from, m) {
    const st = this.st, g = m && typeof m.id === 'string' ? st.gifts[m.id] : null, spot = m && Number.isFinite(m.x) && Number.isFinite(m.y) && walkable(m.x, m.y, st.d);
    if (!m) return;
    if (m.k === 'put' && g) { if (g[3] === from && spot) { g[0] = Math.round(m.x); g[1] = Math.round(m.y); g[3] = ''; } }
    else if (m.k === 'put') { if (spot && SHOP_E.has(m.e) && Object.keys(st.gifts).length < 80) st.gifts['g' + st.giftId++] = [Math.round(m.x), Math.round(m.y), m.e, '']; }
    else if (m.k === 'pick') { if (g && !g[3] && !Object.values(st.held).includes(from) && !Object.values(st.gifts).some(x => x[3] === from)) g[3] = from; }
    else if (m.k === 'eat') { if (g && g[3] === from) delete st.gifts[m.id]; }
  }
  /** A player who left with something in their hands: it goes back where it was (or to its first place, if it came out of a house). */
  carryTick() {
    const st = this.st;
    for (const [id, who] of Object.entries(st.held)) if (!st.order.includes(who)) { delete st.held[id]; if (st.props[id] === 0) delete st.props[id]; }
    for (const g of Object.values(st.gifts)) if (g[3] && !st.order.includes(g[3])) g[3] = ''; // it stays where it was picked up
  }
  /** A player in the team building typed a word with no slips. m: { pick } says what to add to the dish. */
  teamAct(from, m) {
    const t = this.st.team;
    if (!t || !t.on || !t.here.includes(from)) return;
    // how long this player takes per word, smoothed
    const gap = Math.min(40, Math.max(0.5, t.clock - (t.last[from] || 0)));
    t.iv[from] = t.iv[from] ? t.iv[from] * 0.6 + gap * 0.4 : gap;
    t.last[from] = t.clock;
    this.teamWeights(t);
    let amt = t.w[from] || 1, note = '';
    if (t.kind === 'feast') {
      const p = m && Number.isInteger(m.pick) && m.pick >= 0 && m.pick < 3 ? m.pick : 0;
      amt = Math.min(t.dish[p], Math.round(amt));
      if (!amt) note = 'full';
      t.dish[p] -= amt;
      if (t.dish.every(x => x <= 0)) { t.n++; t.lvl = t.n / t.goal; note = 'dish'; if (t.lvl < 1) this.newDish(t); }
    } else {
      if (t.kind === 'dragon' && t.hero === from) { amt *= 2; note = 'hero'; }
      if (t.kind === 'row' && t.lastBy && t.lastBy !== from && t.clock - t.lastAt < 1.5) { amt += 1; note = 'sync'; }
      t.lvl = Math.min(1, t.lvl + amt / t.goal);
    }
    if (note !== 'full') t.c[from] = (t.c[from] || 0) + 1; // a coin for every word that helped
    t.lastBy = from; t.lastAt = t.clock;
    t.fx = { i: t.fx.i + 1, by: from, amt, note };
  }

  /** Start a city problem that suits this neighborhood and has not come up lately. */
  spawnJob() {
    const st = this.st, D = district(st.d);
    const built = D.sites.map((s, k) => ({ ...s, k })).filter(s => st.have[s.k] >= s.need && !special(st.d, s.k)); // no fires in the shop or the house
    const pool = JOBS.map((_, t) => t).filter(t => JOBS[t].env.includes(D.env) && (JOBS[t].kind !== 'in' || built.length));
    let fresh = pool.filter(t => !this.recent.includes(t));
    if (!fresh.length) fresh = pool.filter(t => t !== this.recent[this.recent.length - 1]);
    if (!fresh.length) return;
    const t = fresh[Math.floor(Math.random() * fresh.length)], J = JOBS[t];
    this.recent.push(t); if (this.recent.length > 7) this.recent.shift(); // nothing repeats until seven others have had a turn
    const hp = (t === 0 ? 4 : 3) + this.players();
    const j = { id: st.jobId++, t, v: Math.floor(Math.random() * J.v.length), hp, max: hp, left: 300, who: [] };
    if (J.kind === 'in') {
      const s = built[Math.floor(Math.random() * built.length)];
      Object.assign(j, { d: st.d, site: s.k, x: Math.round(s.x), y: Math.round(s.y), h: s.floors * 28, px: Math.round(s.x), py: Math.round(s.y + 48) });
    } else {
      const side = Math.random() < 0.5 ? -1 : 1;
      j.x = Math.round(D.cx + side * (300 + Math.random() * 50)); j.y = D.cy + (D.river ? -20 : 120);
      j.px = j.x; j.py = j.y + (J.bg ? 26 : 0);
      if (J.kind === 'run') { j.tx = j.x; j.ty = j.y; j.stun = 0; }
    }
    st.jobs.push(j);
    this.event('job', { jt: t, x: Math.round(j.px), y: Math.round(j.py) });
  }

  event(t, extra = {}) {
    this.st.ev.push({ id: ++this.st.evId, t, ...extra });
    if (this.st.ev.length > 6) this.st.ev.shift();
  }
  players() { return this.st.order.length || 1; }

  assignRoles() {
    const st = this.st;
    st.roles = {};
    st.order.forEach((id, i) => { st.roles[id] = (i + st.round) % 3; });
  }

  addLoads(siteIdx, n) {
    const st = this.st, D = district(st.d);
    const s = D.sites[siteIdx];
    if (!s || st.have[siteIdx] >= s.need) {
      // that site just got finished by someone else: put the bricks where they are needed
      siteIdx = D.sites.findIndex((x, k) => st.have[k] < x.need);
      if (siteIdx < 0) return;
    }
    const need = D.sites[siteIdx].need;
    const add = Math.min(n, need - st.have[siteIdx]);
    st.have[siteIdx] += add; st.total += add;
    if (st.have[siteIdx] >= need) this.event('built', { site: siteIdx, d: st.d });
    this.settle();
  }

  /** Has every neighbor in neighborhood i been helped? */
  helped(i) {
    for (let k = 0; k < 6; k++) { const key = roomKeyOf(i, k); if (!special(i, k) && toMask(key, this.st.rooms[key]) !== 63) return false; }
    return true;
  }
  /**
   * Keep the city's frontier honest. A neighborhood is finished when all six
   * buildings are built AND all six neighbors inside have been helped; only
   * then does the next one open. A city that got ahead of that (older versions
   * opened land on bricks alone) steps back to its earliest unfinished
   * neighborhood. What was already built further out is remembered and comes
   * back as the city reaches it again.
   */
  settle() {
    const st = this.st;
    for (let i = 0; i < st.d; i++) {
      if (this.helped(i)) continue;
      if (st.d >= (st.built | 0)) st.next = { d: st.d, have: st.have }; // the half-built frontier
      st.built = Math.max(st.built | 0, st.d);
      st.d = i; st.have = district(i).sites.map(s => s.need);
      st.boss = null; st.items = []; st.jobs = [];
      this.event('back', { d: i, name: district(i).name });
      break;
    }
    while (district(st.d).sites.every((s, k) => st.have[k] >= s.need) && this.helped(st.d)) {
      this.event('district', { d: st.d, name: district(st.d).name });
      st.d++; st.items = []; st.jobs = []; st.boss = null;
      st.have = st.d < (st.built | 0) ? district(st.d).sites.map(s => s.need)
        : st.next && st.next.d === st.d ? st.next.have.slice() : [0, 0, 0, 0, 0, 0];
      if (st.next && st.next.d <= st.d) st.next = null;
    }
  }
  /** A bonus load on every unfinished site. */
  sprinkle(n) {
    const d = this.st.d;
    for (let k = 0; k < 6 && this.st.d === d; k++) {
      if (this.st.have[k] < district(d).sites[k].need) this.addLoads(k, n);
    }
  }

  /** A player finished a prompt. */
  done(from, m) {
    const st = this.st;
    this.clean[from] = !!m.clean;
    if (m.clean) {
      // the meter fills fastest when everyone is being accurate at the same time
      const ids = st.order.length ? st.order : [from];
      const frac = ids.filter(id => this.clean[id]).length / ids.length;
      st.combo += 0.02 + 0.03 * frac; // a team bonus every few minutes, not every few prompts
    } else { st.combo = Math.max(0, st.combo - 0.12); return; } // a prompt with a slip delivers nothing
    if (st.combo >= 1) { st.combo = 0; this.event('gold'); this.sprinkle(1); }
    if (roomOk(m.room, st.d)) { // work inside a building counts for everyone in the city
      const was = toMask(m.room, st.rooms[m.room]);
      let now = was;
      if (m.all) now = 63;
      else if (Number.isInteger(m.slot) && m.slot >= 0 && m.slot < 6) now |= 1 << m.slot;
      else for (let b = 0; b < 6; b++) if (!(now >> b & 1)) { now |= 1 << b; break; } // no slot named: the next one in line
      st.rooms[m.room] = 64 | now;
      if (was !== 63 && now === 63) this.event('room', { room: m.room, by: from });
      this.settle();
    }
    if (m.job) {
      const i = st.jobs.findIndex(j => j.id === m.job);
      if (i < 0) return;
      const j = st.jobs[i];
      j.hp--; if (!j.who.includes(from)) j.who.push(from);
      if (JOBS[j.t].kind === 'run') j.stun = 5;
      if (j.hp <= 0) {
        st.jobs.splice(i, 1);
        this.event('jobDone', { jt: j.t, v: j.v, x: j.px, y: j.py, who: j.who });
        st.jobIn = Math.max(st.jobIn, 200); st.bossIn = Math.max(st.bossIn, 120);
        st.combo += 0.15;
        this.sprinkle(1); // grateful neighbors chip in bricks
      }
      return;
    }
    if (st.boss && m.boss) {
      st.boss.hp -= 1;
      if (st.boss.hp <= 0) { st.boss = null; st.bossIn = 480; st.jobIn = Math.max(st.jobIn, 90); this.event('bossWin'); this.sprinkle(2); }
      return;
    }
    if (!Number.isInteger(m.site) || m.site < 0) return; // work inside a building helps the neighbor there; it lays no bricks
    this.addLoads(m.site, m.n === 2 ? 2 : 1);
  }

  /**
   * Starting the city over needs a yes from everyone who is connected.
   * m: { start: true } to propose it, { yes: true | false } to answer.
   */
  vote(from, m) {
    const st = this.st;
    if (!m) return;
    if (m.start) { if (!st.vote) st.vote = { by: from, yes: [from], left: 60 }; }
    else if (!st.vote) return;
    else if (m.yes === false) { st.vote = null; this.event('voteNo', { by: from }); return; }
    else if (m.yes === true && !st.vote.yes.includes(from)) st.vote.yes.push(from);
    this.countVotes();
  }
  countVotes() {
    const st = this.st, v = st.vote;
    if (!v) return;
    const all = st.order.length ? st.order : [v.by];
    if (!all.every(id => v.yes.includes(id))) return;
    setMix(0); // a fresh city has every game from its first neighborhood
    Object.assign(st, {
      gen: (st.gen | 0) + 1, vote: null, mix: 0, team: null, props: {}, held: {}, gifts: {}, d: 0, have: [0, 0, 0, 0, 0, 0], total: 0, combo: 0, rooms: {}, built: 0, next: null,
      boss: null, bossIn: 420, items: [], jobs: [], jobIn: 150,
    });
    this.recent = [];
    this.event('restart');
  }

  /** Someone is busy typing at a runaway: it stays put for them. */
  hold(m) {
    const j = this.st.jobs.find(x => x.id === (m && m.job));
    if (j && JOBS[j.t].kind === 'run') j.stun = Math.max(j.stun, 3);
  }

  /** A player put one of their shields down for someone else to pick up. */
  give(from, m) {
    const st = this.st;
    if (!m || !Number.isFinite(m.x) || !Number.isFinite(m.y) || !walkable(m.x, m.y, st.d) || st.items.length >= 12) return false;
    st.items.push({ id: st.itemId++, t: m.t === 1 ? 1 : 0, x: Math.round(m.x), y: Math.round(m.y) }); // a shield, or three coins
    return true;
  }
  grab(from, m) {
    const i = this.st.items.findIndex(x => x.id === m.id);
    if (i < 0) return null;
    return this.st.items.splice(i, 1)[0];
  }

  /**
   * Another copy of this city turned up (a member's saved copy, or a host that
   * carried on alone). Keep the best of both: the one that is further along,
   * and for the same neighborhood, the taller of each building.
   */
  offer(w) {
    const st = this.st;
    if (!w || typeof w.total !== 'number' || !Number.isInteger(w.d) || w.d < 0 || !Array.isArray(w.have) || w.have.length !== 6) return;
    // A copy from before the city was last started over is out of date; one from after replaces this city.
    const gen = w.gen | 0;
    if (gen < (st.gen | 0)) return;
    if (gen > (st.gen | 0)) { setMix(Number.isInteger(w.mix) ? w.mix : 0); Object.assign(st, { gen, mix: Number.isInteger(w.mix) ? w.mix : 0, team: null, props: {}, held: {}, gifts: {}, d: 0, have: [0, 0, 0, 0, 0, 0], total: 0, rooms: {}, built: 0, next: null, boss: null, items: [], jobs: [] }); this.event('merged'); }
    for (const [k, n] of Object.entries(w.rooms && typeof w.rooms === 'object' ? w.rooms : {}).slice(0, 2000)) {
      if (roomOk(k, Math.max(st.d, w.d))) st.rooms[k] = 64 | toMask(k, st.rooms[k]) | toMask(k, Math.min(127, Math.max(0, n | 0)));
    }
    if (w.d < st.d) { st.built = Math.max(st.built | 0, w.built | 0, w.d); this.settle(); return; }
    const sites = district(w.d).sites, theirs = w.have.map((n, k) => Math.min(sites[k].need, Math.max(0, n | 0)));
    const before = st.d + ':' + st.have.join();
    if (w.d > st.d) { st.d = w.d; st.have = theirs; st.boss = null; st.items = []; st.jobs = []; }
    else st.have = st.have.map((n, k) => Math.max(n, theirs[k]));
    st.total = Math.max(st.total, w.total);
    if (before !== st.d + ':' + st.have.join()) this.event('merged'); // the city just grew
    st.built = Math.max(st.built | 0, w.built | 0);
    this.settle();
  }

  tick(dt) {
    this.settle();
    this.carryTick();
    const st = this.st, D = district(st.d);
    if (st.vote) { // someone who leaves no longer has to agree; an unanswered vote lapses
      if ((st.vote.left -= dt) <= 0) { st.vote = null; this.event('voteNo', {}); } else this.countVotes();
    }
    if ((st.roundLeft -= dt) <= 0) { st.round++; st.roundLeft = 300; this.assignRoles(); this.event('round'); }
    for (const id of st.order) if (!(id in st.roles)) { this.assignRoles(); break; }
    if (st.boss) {
      st.boss.left -= dt;
      if (st.boss.left <= 0) {
        // the monster got bored: it kicks a few bricks loose and wanders off
        const k = st.have.findIndex(n => n > 0);
        if (k >= 0) { st.have[k]--; st.total--; }
        st.boss = null; st.bossIn = 480; st.jobIn = Math.max(st.jobIn, 90); this.event('bossFlee');
      }
    } else if (st.total >= 8 && !st.jobs.length && (st.bossIn -= dt) <= 0) { // one thing at a time
      const hp = 5 + 4 * this.players();
      st.boss = { hp, max: hp, left: 80, x: D.cx, y: D.cy + 40 };
      this.event('boss');
    }
    for (let i = st.jobs.length - 1; i >= 0; i--) {
      const j = st.jobs[i];
      if (JOBS[j.t].kind === 'run') { // runaways scurry between spots, and freeze when caught up with
        if (j.stun > 0) j.stun -= dt;
        else {
          const dx = j.tx - j.x, dy = j.ty - j.y, L = Math.hypot(dx, dy);
          if (L < 10) { j.tx = D.cx + (Math.random() - 0.5) * 660; j.ty = D.cy + (D.river ? -70 + Math.random() * 70 : Math.random() * 120); }
          else { j.x += dx / L * 55 * dt; j.y += dy / L * 55 * dt; }
          j.px = j.x = Math.round(j.x * 10) / 10; j.py = j.y = Math.round(j.y * 10) / 10;
        }
      }
      // Fires, leaks and kittens wait until someone solves them. Only the thief can get away, and only if nobody is chasing.
      if (JOBS[j.t].name === 'thief' && j.stun <= 0 && (j.left -= dt) <= 0) { st.jobs.splice(i, 1); this.event('jobGone', { jt: j.t }); }
    }
    if (st.total >= 3 && !st.boss && (st.jobIn -= dt) <= 0) {
      st.jobIn = 240 + Math.random() * 180; // a calm pace: a problem every four to seven minutes, never two at once
      if (!st.jobs.length) this.spawnJob();
    }
    if ((this.itemIn -= dt) <= 0) {
      this.itemIn = 180; // a power-up is a treat, not a constant
      if (st.items.length < 1) {
        st.items.push({
          id: st.itemId++, t: Math.floor(Math.random() * 3),
          x: D.cx + (Math.random() - 0.5) * 640, y: D.cy + (D.river ? 100 : 40) + (Math.random() - 0.5) * 60,
        });
      }
    }
  }
}
