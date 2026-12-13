// QwertyQuest: screens, input, the typing engine, and the frame loop.
import * as S from './skill.js';
import { Net, findRoom } from './net.js';
import { Host, newState, loadWorlds, saveWorld, dropWorld, legacyWorld, roomKeyOf, toMask, district, ZONE_R, JOBS, onRiver, walkable, cellOf, propOf, homeSpot, shopOf, cellPath, special, HOME_K, SHOP_K, SHOP_KINDS } from './world.js';
import * as Voice from './voice.js';
import { missionFor, drawInterior, nearSpot, isFinale, setMix } from './missions.js';
import { draw, drawPlayer, COLORS } from './render.js';
import * as G from './games.js';
import DATA from './content-data.js';
import LETTERS from './letters.js';
import * as Arcade from './arcade.js';
import VERSION from './version.js';

const $ = id => document.getElementById(id);
const BUILD = '2026-12-13c';
const P = S.loadProfile();
let mode = 'start';            // start | lobby | game
let st = newState();           // shared city state (host-owned)
let host = null;               // rules engine, present while this peer runs the game
let net = null, roomId = null, roomLabel = '', roomCode = '';
let lastEv = 0, gotState = false, savedTotal = -1;
const me = { x: 0, y: 60, face: 1, walk: false, stumble: 0, prog: 0, me: true, act: -1, boat: false };
const others = new Map();
const held = new Set();
let auto = null, bootsUntil = 0, bossHit = 0, lastBossHp = 0;
const fx = [];
const cam = { x: 0, y: 0 };
const asked = new Set();
let curJob = 0;
let inside = null;             // { id, m, placed, pop } while visiting a building
let doorId = null, nagAt = 0, nearProp = '';
const redo = [];               // prompts typed with a slip; each comes back until it is typed clean
let redoGap = 0, lastSlip = false, redoDeck = '';
const CH = { opts: null, buf: '', clean: true, slips: 0 }; // a choice of labelled things: type one label to pick it
let engaged = null;            // what the player chose to work on by pressing Enter, e.g. 's0:2', 'j5', 'boss'

// ---------- sound ----------
let ac = null;
function beep(freq, dur = 0.07, type = 'sine', vol = 0.08, when = 0) {
  if (!P.sound || document.hidden) return; // a tab nobody is looking at stays quiet
  try {
    ac ||= new AudioContext();
    if (ac.state === 'suspended') ac.resume(); // after a reload the browser waits for a key press
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(Math.max(0.0002, vol * P.vol * 1.6), ac.currentTime + when);
    g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + when + dur);
    o.connect(g).connect(ac.destination);
    o.start(ac.currentTime + when); o.stop(ac.currentTime + when + dur);
  } catch { /* no audio */ }
}
const sfx = {
  key: () => beep(620 + Math.random() * 60, 0.04, 'triangle', 0.03),
  bad: () => beep(150, 0.16, 'sawtooth', 0.06),
  load: () => { beep(660, 0.08); beep(880, 0.1, 'sine', 0.08, 0.07); },
  coin: () => { beep(988, 0.07, 'square', 0.035); beep(1319, 0.32, 'square', 0.035, 0.07); beep(2637, 0.3, 'sine', 0.02, 0.07); }, // two bright notes, like a coin dropping in
  win: () => [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.16, 'triangle', 0.09, i * 0.1)),
};
// Speech uses whatever voices the device has. Pick the most natural English one.
let voice = null;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang));
  const want = [/natural/i, /Google US English/i, /Samantha|Ava|Allison/i, /Aria|Jenny|Zira/i, /Google/i, /en[-_]US/i];
  for (const re of want) {
    const v = vs.find(x => re.test(x.name) || re.test(x.lang));
    if (v) { voice = v; return; }
  }
  voice = vs[0] || null;
}
if (window.speechSynthesis) { pickVoice(); speechSynthesis.addEventListener?.('voiceschanged', pickVoice); }
function say(text) {
  if (!P.sound || !P.vol || document.hidden || !text || !window.speechSynthesis) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.rate = 0.9; u.volume = Math.min(1, P.vol * 1.3);
    speechSynthesis.speak(u);
  } catch { /* no speech */ }
}
const vol = () => Math.min(1, P.vol * 1.3);
const KEY_NAMES = { ';': 'semicolon', ',': 'comma', '.': 'period', '/': 'slash', ' ': 'space', '\'': 'apostrophe' };
// letter drills: say just the next letter, by name
function sayLetter(c) {
  if (!P.sound || !P.vol || document.hidden || Voice.busy('npc')) return;
  const name = KEY_NAMES[c] || c.toLowerCase();
  if (!Voice.play('l/' + name, vol(), 'word')) say(KEY_NAMES[c] || c.toUpperCase());
}
/** Read a word prompt aloud: recorded clips when we have them, the device voice otherwise. */
function sayWords(text) {
  if (!P.sound || !P.vol || document.hidden || Voice.busy('npc')) return;
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (Voice.play('p/' + words.join('-'), vol(), 'word')) return; // a whole phrase, recorded in one breath
  if (!Voice.play(words.map(w => 'w/' + w), vol(), 'word')) say(text);
}
/** A character speaks. Lines are recorded by tools/build_voices.py. */
function npc(...ids) {
  if (!P.sound || !P.vol || document.hidden) return;
  window.speechSynthesis?.cancel();
  Voice.play(ids.map(i => 'n/' + i).filter(Voice.has), vol(), 'npc');
}
/** Say a tutorial line only the first time it is relevant. */
function tip(id) { if (P.tips[id]) return; P.tips[id] = 1; npc(id); }

// ---------- toasts and effects ----------
function toast(text, cls = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + cls; el.textContent = text;
  $('toasts').appendChild(el);
  while ($('toasts').children.length > 2) $('toasts').firstChild.remove(); // never a wall of messages
  setTimeout(() => el.remove(), 4200);
}
function floatText(text, x, y, color, size) { fx.push({ text, x, y, vx: 0, vy: -40, life: 1.2, color, size }); }
function confetti(x, y, n = 40) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 7, v = 80 + Math.random() * 220;
    fx.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 160, g: 420, life: 0.8 + Math.random() * 0.8, color: COLORS[i % 8] });
  }
}

/** Fireworks the first time a brand-new key is pressed correctly. */
function firstHit(ch) {
  const k = P.keys[ch.toLowerCase()];
  if (mode !== 'game' || !k || k.star || P.step >= S.STAGES.length || !S.STAGES[P.step].keys.includes(ch.toLowerCase())) return;
  k.star = 1;
  const r = $('panel').getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top - 40;
  const add = (text, x, y, dx, dy, size, delay) => {
    const el = document.createElement('span');
    el.className = 'spark'; el.textContent = text;
    el.style.cssText = `left:${x}px;top:${y}px;font-size:${size}px;--dx:${dx}px;--dy:${dy}px;animation-delay:${delay}ms`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1500 + delay);
  };
  for (let burst = 0; burst < 3; burst++) { // three bursts, like fireworks
    const bx = cx + (burst - 1) * 190, by = cy - 90 - (burst === 1 ? 70 : 0);
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2, d = 90 + Math.random() * 70;
      add(['⭐', '✨', '🌟'][i % 3], bx, by, Math.cos(a) * d, Math.sin(a) * d, 22 + Math.random() * 14, burst * 220);
    }
  }
  add(`${ch.toUpperCase()} ⭐`, cx, cy - 60, 0, -70, 64, 0);
  [784, 988, 1175, 1568].forEach((f, i) => beep(f, 0.18, 'triangle', 0.09, i * 0.09));
  toast(`🎆 Your first ${ch.toUpperCase()}! You found a new key.`, 'gold');
}

// ---------- keyboard guide ----------
// Each row: unshifted keys, shifted keys, which finger presses each. Both layouts share the fingers.
const FING = [[0, 0, 1, 2, 3, 3, 4, 4, 5, 6, 7, 7, 7], [0, 1, 2, 3, 3, 4, 4, 5, 6, 7, 7, 7, 7], [0, 1, 2, 3, 3, 4, 4, 5, 6, 7, 7], [0, 1, 2, 3, 3, 4, 4, 5, 6, 7]];
const KBS = {
  qwerty: [['`1234567890-=', '~!@#$%^&*()_+'], ['qwertyuiop[]\\', 'QWERTYUIOP{}|'], ['asdfghjkl;\'', 'ASDFGHJKL:"'], ['zxcvbnm,./', 'ZXCVBNM<>?']],
  dvorak: [['`1234567890[]', '~!@#$%^&*(){}'], ['\',.pyfgcrl/=\\', '"<>PYFGCRL?+|'], ['aoeuidhtns-', 'AOEUIDHTNS_'], [';qjkxbmwvz', ':QJKXBMWVZ']],
};
// Dvorak is read from which physical key went down, so it works on a keyboard
// (and a computer) that is set up for QWERTY.
const CODES = [
  ['Backquote', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal'],
  ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash'],
  ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'],
  ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'],
];
const DV = {};
CODES.forEach((row, r) => row.forEach((code, i) => { DV[code] = [KBS.dvorak[r][0][i], KBS.dvorak[r][1][i]]; }));
/** The character a key press types on the player's chosen layout, or null. */
function charOf(e) {
  if (P.layout === 'dvorak' && DV[e.code]) return DV[e.code][e.shiftKey ? 1 : 0];
  return e.key.length === 1 ? e.key : null;
}
const FINGERS = ['left pinky', 'left ring finger', 'left middle finger', 'left pointer finger', 'right pointer finger', 'right middle finger', 'right ring finger', 'right pinky'];
function fingerOf(c) {
  const rows = KBS[P.layout] || KBS.qwerty;
  for (let r = 0; r < 4; r++) { const i = rows[r][0].indexOf(c); if (i >= 0) return FINGERS[FING[r][i]]; }
  return '';
}
const keyEl = {}; // char -> { el, shift, right }
let kbShown = null, kbNext = null;
function buildKb() {
  const kb = $('kb'); kb.innerHTML = '';
  for (const k in keyEl) delete keyEl[k];
  kbShown = kbNext = null;
  (KBS[P.layout] || KBS.qwerty).forEach(([lo, up], r) => {
    const fing = FING[r];
    const row = document.createElement('div'); row.className = 'r';
    // real keyboards stagger the rows: Q sits 1.5 keys in, A 1.75, Z 2.25
    row.style.paddingLeft = `calc(var(--kp) * ${[0, 1.5, 1.75, 0][r]})`; // --kp: key width plus gap (style.css)
    const add = (label, cls) => { const k = document.createElement('div'); k.className = 'k ' + cls; k.textContent = label; row.appendChild(k); return k; };
    if (r === 3) keyEl.shiftL = add('shift', 'wide f0');
    [...lo].forEach((c, i) => {
      const el = add(c.toUpperCase(), `f${fing[i]}` + (r === 2 && (i < 4 || (i > 5 && i < 10)) ? ' home' : '')
        + (i > 0 && fing[i] >= 4 && fing[i - 1] < 4 ? ' rh' : '')); // rh: the first key of the right hand
      keyEl[c] = { el, shift: false, right: fing[i] >= 4 };
      keyEl[up[i]] = { el, shift: true, right: fing[i] >= 4 };
    });
    if (r === 3) keyEl.shiftR = add('shift', 'wide f7');
    kb.appendChild(row);
  });
  const row = document.createElement('div'); row.className = 'r';
  row.style.paddingLeft = 'calc(var(--kp) * 4.2)';
  const sp = document.createElement('div'); sp.className = 'k space f8 on'; sp.textContent = 'space';
  row.appendChild(sp); kb.appendChild(row);
  keyEl[' '] = { el: sp, shift: false, right: false };
}
function updateKb(next) {
  const kb = $('kb');
  // The guide is a crutch, so it only appears when it helps: while keys are
  // new, after a slip, or when the player has been stuck on a key for a while.
  const show = DR.on || LT.on ? !!T.p && DR.slip : P.guide && mode === 'game' && (!!T.p || !!CH.opts)
    && (P.fresh > 0 || P.step < 5 || (P.layout === 'dvorak' && P.step < S.STAGES.length) || T.miss > 0 || performance.now() - Math.max(T.last, T.shown) > 4000);
  if (show === kbShown && next === kbNext) return;
  kbShown = show; kbNext = next;
  kb.classList.toggle('hidden', !show);
  if (!show) return;
  const known = mode === 'game' && P.step < S.STAGES.length ? S.cumKeys(P.step) : null;
  kb.querySelectorAll('.k').forEach(k => k.classList.remove('next'));
  for (const c in keyEl) {
    if (c.length > 1) continue;
    const k = keyEl[c];
    if (!k.shift && c !== ' ') k.el.classList.toggle('on', !known || known.includes(c));
  }
  const k = next != null && keyEl[next];
  if (k) {
    k.el.classList.add('next');
    if (k.shift) (k.right ? keyEl.shiftL : keyEl.shiftR).classList.add('next');
  }
}

// ---------- typing engine (shared by the game and the tricky-key practice) ----------
const DR = { on: false, keys: [], list: [], i: 0, clean: 0, slip: false }; // tricky-key practice, see below
/** Typing that counts: toward lessons, streaks and shields. Practice does not. */
const LT = { on: false }; // a letter being written, see below
const live = () => mode === 'game' && !DR.on && !LT.on;
const T = { shown: 0, errs: new Set(), p: null, pos: 0, clean: true, last: 0, t0: 0, hits: 0, miss: 0, els: null, onDone: null, key: null };

function setPrompt(p, els, onDone) {
  T.p = p; T.pos = 0; T.clean = true; T.hits = 0; T.miss = 0; T.bad = new Set(); T.t0 = 0; T.errs = new Set(); T.shown = performance.now(); T.els = els; T.onDone = onDone;
  if (!p) { els.prompt.innerHTML = ''; els.found.classList.add('hidden'); me.prog = 0; updateKb(null); return; }
  els.prompt.className = (p.spaced ? 'spaced' : p.text.length > 70 ? 'long' : '');
  els.prompt.innerHTML = '';
  for (const c of p.text) {
    const s = document.createElement('span');
    s.className = 'ch' + (c === ' ' ? ' sp' : '');
    s.textContent = c;
    els.prompt.appendChild(s);
  }
  if (p.show) {
    const f = els.found; f.classList.remove('hidden'); f.innerHTML = '';
    f.append('Found on site: ', p.show.slice(0, p.mark));
    const b = document.createElement('b'); b.textContent = p.show[p.mark]; f.append(b, p.show.slice(p.mark + 1));
  } else els.found.classList.add('hidden');
  paintPrompt();
  if (S.tierOf(P.step) <= 2 && mode === 'game') p.spaced ? sayLetter(p.text[0]) : p.say && sayWords(p.say);
}
function paintPrompt() {
  const kids = T.els.prompt.children;
  for (let i = 0; i < kids.length; i++) {
    kids[i].classList.toggle('ok', i < T.pos);
    kids[i].classList.toggle('cur', i === T.pos);
    kids[i].classList.remove('err');
  }
  me.prog = T.p ? T.pos / T.p.text.length : 0;
  updateKb(T.p ? T.p.text[T.pos] : null);
}
function typeChar(ch) {
  if (!T.p) return;
  const want = T.p.text[T.pos], now = performance.now();
  if (!T.t0) T.t0 = now;
  if (ch === want) {
    const before = T.last;
    S.recordKey(P, want, true, T.pos > 0 ? now - T.last : 0);
    T.last = now; T.hits++; T.pos++;
    if (live()) { S.lessonKey(P, true, T.pos > 1 ? now - before : 0); P.rh = (P.rh || 0) * 0.995 + 1; } // rh, rm: hits and misses over roughly the last 200 keys
    firstHit(want);
    sfx.key();
    if (T.pos >= T.p.text.length) { const cb = T.onDone; cb((now - T.t0) / 1000); return; }
    paintPrompt();
    if (T.p.spaced && mode === 'game') sayLetter(T.p.text[T.pos]);
    return;
  }
  S.recordKey(P, want, false, 0);
  T.miss++; DR.slip = true; T.bad.add(T.pos); T.errs.add(want === ' ' ? 'space' : want.toLowerCase());
  sfx.bad();
  if (live()) {
    S.lessonKey(P, false); P.rm = (P.rm || 0) * 0.995 + 1;
    me.stumble = 0.5;
    if (P.shields > 0 && T.clean) { P.shields--; floatText('🛡️ saved!', me.x, me.y - 100, '#2f7de1'); }
    else { T.clean = false; P.streak = 0; }
    if (T.p.perfect) T.pos = 0;
  }
  paintPrompt();
  T.els.prompt.children[T.pos]?.classList.add('err');
  const box = T.els.prompt.closest('#panel, .card');
  box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
}

// ---------- choices: several labels on offer, type one to pick it ----------
/** The spot being filled in a room where the right thing has to be chosen for it, or -1. */
const pickSpot = () => (inside && !inside.job && inside.m.pick && engaged && engaged.startsWith('i') ? +engaged.split(':').pop() : -1);
const choosing = () => !!inside && !inside.job && (inside.m.game === 'maze' || inside.m.game === 'order' || inside.m.game === 'run' || inside.m.game === 'quiz' || pickSpot() >= 0);
/** The key the guide should point at: only known when one choice is left in play. */
function nextKey() {
  if (T.p) return T.p.text[T.pos];
  if (!CH.opts || !CH.buf) return null;
  const live = CH.opts.filter(o => o.text && o.text.startsWith(CH.buf));
  return live.length === 1 ? live[0].text[CH.buf.length] : null;
}
function dealChoices() {
  const g = inside.g, m = inside.m;
  const spot = pickSpot();
  let opts, shut = false, pool = null;
  if (m.game === 'maze') { // every way out, except through a door that is still locked
    const all = G.exits(g.mz, g.cell), ways = all.filter(d => !G.locked(g.mz, g.cell, d, g.hasKey));
    g.labels = {}; shut = ways.length < all.length;
    opts = ways.map(d => ({ id: d, icon: G.ARROWS[d], free: !!g.walked[G.stepTo(g.mz, g.cell, d)] })); // free: a corridor already walked
  } else if (m.game === 'run') { // all three lanes at the next stop: the scene shows which are clear
    g.labels = {}; g.col = inside.placed;
    opts = g.cols[g.col].map((c, l) => ({ id: l, icon: G.LANE_ICONS[l] + (c === 2 ? '⚡' : ''), long: c === 2 }));
  } else if (m.game === 'quiz') {
    if (m.fun === 'tune') { // the tune plays first, and again whenever a new one starts
      const s = G.tuneAt(inside.placed)[0];
      if (g.sung !== s) { g.sung = s; g.play = 0; }
      if (g.play < G.tuneLen(g, inside.placed)) { $('hint').textContent = '👂 Listen to the tune…'; $('prompt').innerHTML = ''; return; }
    }
    opts = G.quizOpts(m, g, inside.placed);
  } else if (spot >= 0) { // the thing that belongs here, among a few that do not
    const rest = [0, 1, 2, 3, 4, 5].filter(k => k !== spot && !(inside.mask >> k & 1)).map(k => inside.perm[k]).sort(() => Math.random() - 0.5).slice(0, 3);
    g.labels = {}; opts = [inside.perm[spot], ...rest].sort((a, b) => a - b).map(i => ({ id: i, icon: m.items[i] }));
  } else {
    // Everything still to fetch gets its word now, so no two words ever clash later on.
    pool = [0, 1, 2, 3, 4, 5].filter(i => !(inside.mask >> i & 1)).map(i => ({ id: i, icon: m.items[i] }));
    if (m.fun === 'belt') opts = pool.filter(o => G.beltX(g, o.id) >= 0); // what is riding past right now
    else if (m.fun === 'boxes') { opts = pool.sort((a, b) => g.spot[a.id] - g.spot[b.id]); for (const o of opts) o.icon = G.LANE_ICONS[g.spot[o.id]]; } // every box, by its number
    else { // this player's own item, plus a few others still on the shelf to tell it apart from
      const rest = g.seq.filter(i => !(inside.mask >> i & 1) && i !== inside.want).slice(0, 3);
      opts = pool.filter(o => o.id === inside.want || rest.includes(o.id));
    }
  }
  const used = (pool || opts).map(o => g.labels[o.id]).filter(Boolean);
  for (const o of pool || opts) {
    if (o.free) { o.text = ''; continue; } // a corridor already walked has no word: its arrow key is enough
    let t = g.labels[o.id];
    // labels must differ, and none may be the start of another
    for (let k = 0; !t && k < 300; k++) {
      let c = S.choicePrompt(P);
      if (o.long) { const more = S.choicePrompt(P); c += (P.step >= 5 ? ' ' : '') + more; } // a ⚡ takes more typing
      if (!used.some(u => u.startsWith(c) || c.startsWith(u)) || (k > 250 && !used.includes(c))) t = c;
    }
    o.text = g.labels[o.id] = t || 'fj'.repeat(used.length + 1);
    used.push(o.text);
  }
  const item = m.items[inside.want];
  if (m.fun === 'boxes' && g.intro < G.boxIntroLen(g)) { $('hint').textContent = 'Watch closely! Where does each thing end up?'; $('prompt').innerHTML = ''; return; } // still shuffling
  if (m.fun === 'belt' && !opts.length) { $('hint').textContent = `${item} is coming round. Get ready!  (Tab to quit)`; $('prompt').innerHTML = ''; return; } // nothing on the belt just now
  CH.opts = opts; CH.buf = ''; CH.clean = true; CH.slips = 0;
  // the belt moved while a word was half typed: carry on with it if it is still there
  if (g.keep && opts.some(o => o.text.startsWith(g.keep[0]))) [CH.buf, CH.clean] = g.keep;
  g.keep = null;
  T.errs = new Set(); T.miss = 0; T.shown = performance.now();
  $('panel').classList.remove('again');
  $('hint').textContent = (m.game === 'maze' ? (shut ? '🔒 This door is locked. Find the 🗝️ key! ' : '') + (opts.every(o => o.free) ? 'You have been every way from here. Press an arrow key to go.' : 'Which way? Type the word by an arrow.' + (opts.some(o => o.free) ? ' Green: you have been that way. Just press that arrow key.' : ''))
    : m.game === 'run' ? 'Which lane is clear? Type its word.' + (opts.some(o => o.long) ? ` A ⚡ lane takes longer to type, but it trips up ${m.rival ? m.rival[1] : 'the other runner'}.` : '')
    : m.game === 'quiz' ? (g.note ? g.note + ' ' : '') + G.quizAsk(m, g, inside.placed)
    : m.fun === 'belt' ? (opts.some(o => o.id === inside.want) ? `Grab ${item} for ${m.who}! Start typing its word and the belt waits for you.` : `${item} is coming round. Get ready!`)
    : m.fun === 'boxes' ? `${m.who} wants ${item} from you. Which box is it in? Type a box's word to look inside.`
    : m.pick === 'color' ? 'Which book matches the color of this shelf tag? Type its word.'
    : spot >= 0 ? 'What goes in this spot? Type its word.'
    : `${m.who} wants ${m.items[inside.want]} from you. Type its word.`) + '  (Tab to quit)';
  paintChoices();
}
function paintChoices() {
  const el = $('prompt'); el.className = 'choices'; el.innerHTML = '';
  $('found').classList.add('hidden');
  for (const o of CH.opts) {
    const live = o.free ? !CH.buf : o.text.startsWith(CH.buf);
    const chip = document.createElement('div'); chip.className = 'opt' + (live ? '' : ' off') + (o.free ? ' free' : '');
    const ic = document.createElement('b'); ic.textContent = o.icon; chip.appendChild(ic);
    if (o.free) { const k = document.createElement('small'); k.textContent = 'arrow key'; chip.appendChild(k); }
    [...o.text].forEach((c, i) => {
      const sp = document.createElement('span');
      sp.className = 'ch' + (c === ' ' ? ' sp' : '') + (live && i < CH.buf.length ? ' ok' : live && CH.buf && i === CH.buf.length ? ' cur' : '');
      sp.textContent = c; chip.appendChild(sp);
    });
    el.appendChild(chip);
  }
  updateKb(nextKey());
}
function typeChoice(ch) {
  const now = performance.now(), next = CH.buf + ch;
  const live = CH.opts.filter(o => o.text && o.text.startsWith(CH.buf)); // only choices that have a word
  if (!live.length) return; // nothing here to type: every way out is an arrow key
  if (live.some(o => o.text.startsWith(next))) {
    if (!CH.buf) CH.t0 = now;
    S.recordKey(P, ch, true, CH.buf ? now - T.last : 0); S.lessonKey(P, true, CH.buf ? now - T.last : 0);
    T.last = now; CH.buf = next; sfx.key(); firstHit(ch);
    const hit = CH.opts.find(o => o.text === next);
    if (hit) chose(hit); else paintChoices();
    return;
  }
  const wants = new Set(live.map(o => o.text[CH.buf.length]));
  if (wants.size === 1) { const w = [...wants][0]; S.recordKey(P, w, false, 0); T.errs.add(w === ' ' ? 'space' : w.toLowerCase()); }
  S.lessonKey(P, false); T.miss++; sfx.bad(); me.stumble = 0.5;
  if (P.shields > 0 && CH.clean) { P.shields--; toast('🛡️ Your shield forgave that slip.'); }
  else { CH.clean = false; P.streak = 0; }
  if (++CH.slips >= 2) { // two slips in one word: back to its first letter
    CH.buf = ''; CH.slips = 0; CH.clean = true;
    $('hint').textContent = 'Two slips: start that word again, nice and steady.  (Tab to quit)';
  }
  paintChoices();
  const box = $('panel'); box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
}
function chose(o) {
  const g = inside.g, m = inside.m, clean = CH.clean, errs = T.errs;
  CH.buf = ''; CH.clean = true; T.errs = new Set();
  // A word finished with one slip still counts as the choice: there is no typing it all over again.
  // (Two slips in one word send it back to its first letter, see typeChoice.)
  CH.slips = 0; T.miss = 0;
  const secs = (performance.now() - CH.t0) / 1000;
  if (secs > 0.3 && o.text.length > 2) { const c = (o.text.length - 1) / secs; P.cps = P.cps ? P.cps * 0.8 + c * 0.2 : c; } // typing speed, for pacing a race
  if (m.game === 'team') { // the feast: this is what goes into the dish
    net.toHost('team', { pick: o.id });
    CH.opts = null; $('prompt').innerHTML = ''; sfx.load();
    tally({ text: o.text }, clean, errs, 0);
    return;
  }
  if (m.game === 'quiz') {
    const right = G.quizRight(m, g, inside.placed);
    if (o.id !== right) {
      g.note = G.quizMiss(m, g, o.id, right); // stays on screen with the next deal
      $('hint').textContent = g.note + '  (Tab to quit)';
      beep(220, 0.14, 'triangle', 0.06);
      if (m.fun === 'dig' || m.fun === 'tune') { CH.opts = null; $('prompt').innerHTML = ''; } else paintChoices(); // deal again: a spot is gone, or the tune plays again
      return;
    }
    g.note = '';
    if (m.fun === 'tune') beep(G.pitchOf(o.id), 0.3, 'triangle', 0.1);
  }
  if (m.game === 'run' && g.cols[g.col][o.id] === 1) { // ran into something
    $('hint').textContent = 'Bonk! Something is in that lane. Look for a clear one.  (Tab to quit)';
    me.stumble = 0.6; beep(160, 0.2, 'sawtooth', 0.07);
    if (m.rival && !g.lost) g.vx += 110; // and the other runner gets ahead
    paintChoices();
    return;
  }
  if (m.fun === 'boxes' && o.id !== inside.want) { // a look inside: remember what was there
    g.open[o.id] = 3;
    $('hint').textContent = `Box ${g.spot[o.id] + 1} has ${m.items[o.id]}. Remember that! ${m.who} wants ${m.items[inside.want]} from you.  (Tab to quit)`;
    beep(520, 0.1, 'triangle', 0.06);
    paintChoices();
    return;
  }
  if (m.game === 'order' && o.id !== inside.want) {
    $('hint').textContent = `Not that one! ${m.who} wants ${m.items[inside.want]} from you.  (Tab to quit)`;
    beep(220, 0.14, 'triangle', 0.06);
    paintChoices();
    return;
  }
  const spot = pickSpot();
  if (spot >= 0 && o.id !== inside.perm[spot]) {
    $('hint').textContent = (m.pick === 'color' ? 'That book is a different color. Look at the tag!' : 'That does not go here. Take another look!') + '  (Tab to quit)';
    if (m.pick === 'memory') inside.peek = 2.5; // a quick look at the plan
    beep(220, 0.14, 'triangle', 0.06);
    paintChoices();
    return;
  }
  sfx.load();
  net.toHost('done', { site: -1, clean: true, boss: false, n: 1, job: 0, room: m.game === 'maze' ? undefined : roomKey(inside.id), slot: spot >= 0 ? spot : m.game === 'run' || m.game === 'quiz' ? undefined : o.id });
  CH.opts = null; $('prompt').innerHTML = '';
  if (m.game === 'maze') mazeGo(o.id);
  else if (m.game === 'run') {
    g.lane = o.id;
    if (g.cols[g.col][o.id] === 2 && m.rival && !g.lost) { g.rest = 3; g.vx = Math.max(G.runStop(0) - 170, g.vx - 150); toast(`⚡ Zap! ${m.rival[1]} tripped.`); }
    for (let b = 0; b < 6; b++) if (!(inside.mask >> b & 1)) { inside.mask |= 1 << b; break; }
    inside.pop = 0;
  }
  else if (m.game === 'quiz') {
    const n = m.fun === 'dig' ? 2 : 1; // a treasure is worth two of the six
    if (n === 2) net.toHost('done', { site: -1, clean: true, boss: false, n: 1, job: 0, room: roomKey(inside.id) });
    for (let k = 0; k < n; k++) for (let b = 0; b < 6; b++) if (!(inside.mask >> b & 1)) { inside.mask |= 1 << b; break; }
    inside.placed = bits(inside.mask); inside.pop = 0;
    G.quizHit(m, g);
  }
  else if (spot >= 0) { inside.mask |= 1 << spot; inside.last = spot; inside.want = -1; inside.pop = 0; inside.talk = 0; }
  else {
    delete g.labels[o.id];
    inside.mask |= 1 << o.id; inside.want = -1; inside.pop = 0;
  }
  tally({ text: o.text }, clean, errs, 0); // a slip still breaks a clean streak
}
/**
 * The team building. Nothing starts until everyone connected is inside. Then
 * everyone types at once: every word with no slips goes to the host, which
 * moves the whole team along (see Host.teamTick). Nobody ever waits for a turn.
 */
const TEAM_HINT = {
  rocket: 'Fill the tank! Every word with no slips adds fuel.',
  tug: 'Pull! Every word with no slips pulls the rope your way.',
  row: 'Row! Land a word just after a teammate does and the boat gets a bonus.',
  dragon: 'Tickle the dragon! Every word with no slips counts. The ⭐ hero hits double.',
};
function teamPrompt() {
  const t = st.team, m = inside.m, id = net.selfId, els = { prompt: $('prompt'), found: $('found') };
  const nm = x => (x === id ? 'you' : others.get(x)?.name || 'a friend');
  if (!t || t.key !== roomKey(inside.id) || !t.on) {
    const out = (t?.need || []).filter(x => !(t.here || []).includes(x)).map(nm);
    if (T.p) setPrompt(null, els, null);
    CH.opts = null; $('prompt').innerHTML = '';
    $('hint').textContent = (out.length ? `Waiting for everyone to come in: ${out.join(', ')}.` : 'Getting ready…') + '  (Tab to quit)';
    return;
  }
  const w = t.w?.[id] || 1, boost = w >= 1.5 ? ` Your words count ×${w}!` : '';
  if (m.team === 'feast') { // choose what the dish still needs
    if (CH.opts) return;
    if (T.p) setPrompt(null, els, null);
    const opts = G.FEAST.map((icon, i) => ({ id: i, icon })), used = [];
    for (const o of opts) {
      let word = '';
      for (let k = 0; !word && k < 300; k++) { const c = S.choicePrompt(P); if (!used.some(u => u.startsWith(c) || c.startsWith(u)) || k > 280) word = c; }
      o.text = word; used.push(word);
    }
    Object.assign(CH, { opts, buf: '', clean: true, slips: 0 });
    T.errs = new Set(); T.miss = 0; T.shown = performance.now();
    $('hint').textContent = 'What does the dish still need? Look at the numbers, and type that one\'s word.' + boost + '  (Tab to quit)';
    paintChoices();
    return;
  }
  if (CH.opts) CH.opts = null;
  if (T.p) return;
  setPrompt(S.genPrompt(P, 0, false), els, secs => {
    const p = T.p, ok = T.clean;
    if (ok) { net.toHost('team', {}); sfx.load(); } else beep(300, 0.12, 'triangle', 0.06);
    tally(p, ok, T.errs, secs);
    T.p = null; me.prog = 0;
  });
  $('hint').textContent = (m.team === 'dragon' && t.hero === id ? '⭐ You are the hero! Your words hit double.' : TEAM_HINT[m.team] || 'Type it!') + boost + '  (Tab to quit)';
}
/** Is this the team building, still shut because the other five neighbors have not all been helped? */
function finaleShut(id) {
  const [i, k] = id.split(':').map(Number);
  return isFinale(i, k) && !roomDone(roomKeyOf(i, k)) && ![0, 1, 2, 3, 4].every(j => roomDone(roomKeyOf(i, j)));
}
/** Set off down a maze corridor, as far as the next fork. */
function mazeGo(d) {
  const g = inside.g;
  CH.opts = null; CH.buf = ''; $('prompt').innerHTML = '';
  g.path = G.runFrom(g.mz, g.cell, d, g.hasKey); g.cell = g.path[g.path.length - 1] ?? g.cell;
}
/** The neighbor's problem is solved, by this player or by someone else working in the same building. */
function finishRoom() {
  inside.fin = true; inside.mask = 63; inside.placed = 6;
  P.thanks++;
  toast(`❤️ ${inside.m.who} says thank you!`, 'gold');
  sfx.win(); npc(`m_${inside.m.id}_done`); inside.talk = 7;
  if (inside.m.game === 'team') { P.coins += 6; setTimeout(() => { toast('🪙 You did it together! Everyone gets 6 more coins.', 'gold'); sfx.coin(); }, 1200); }
  const g = inside.g, rival = inside.m.rival;
  if (rival && g.raced && !g.lost) { // won the race
    g.lost = true; P.ease = Math.max(0, (P.ease || 0) - 0.1);
    const shield = P.shields < 3;
    P.coins += 3; if (shield) P.shields++;
    setTimeout(() => toast(`🏆 You beat ${rival[1]}! You win 🪙 3 coins${shield ? ' and a 🛡️ shield' : ''}.`, 'gold'), 1200);
  }
  S.saveProfile(P);
}

// ---------- start screen ----------
const crewWord = () => { try { return localStorage.getItem('qq.crew') || ''; } catch { return ''; } };
/** A QWERTY / Dvorak switch. */
function layoutButtons(el, get, set) {
  el.innerHTML = '';
  for (const [id, label] of [['qwerty', 'QWERTY'], ['dvorak', 'Dvorak']]) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.className = get() === id ? 'sel' : '';
    b.onclick = () => { set(id); layoutButtons(el, get, set); };
    el.appendChild(b);
  }
}
/** New keys (or a new job) unlocked: stop and celebrate. */
function party(title, keys, note, promoted = false) {
  $('partyTitle').textContent = title;
  $('partyGo').textContent = promoted ? 'Go to the next level ▶' : 'Keep going ▶';
  $('partyStay').classList.toggle('hidden', !promoted);
  const box = $('partyKeys'); box.innerHTML = '';
  for (const k of keys) {
    const d = document.createElement('div'); d.className = 'cap'; d.textContent = k.toUpperCase();
    const f = document.createElement('small'); f.textContent = fingerOf(k);
    const w = document.createElement('div'); w.append(d, f); box.appendChild(w);
  }
  $('partyNote').textContent = note;
  $('party').classList.remove('hidden');
  $('partyGo').focus();
  held.clear();
  confetti(me.x, me.y - 60, 160); sfx.win(); npc('promo');
  [300, 700, 1100].forEach(ms => setTimeout(() => { confetti(me.x + (Math.random() - 0.5) * 500, me.y - 100 - Math.random() * 200, 60); }, ms));
}
const setCrew = code => { try { localStorage.setItem('qq.crew', code); } catch { /* ignore */ } };
/** Four random words: easy to read out over the phone, hard to guess. */
function makeCode() {
  const ws = DATA.words.flat().filter(w => w.length >= 4 && w.length <= 6), r = crypto.getRandomValues(new Uint32Array(4));
  return [...r].map(n => ws[n % ws.length]).join(' ');
}
/** Take a room code out of the page address, so the choice made on screen is the one that counts. */
function dropHashRoom() {
  const q = new URLSearchParams(location.hash.slice(1));
  if (!q.has('room')) return;
  q.delete('room');
  history.replaceState(null, '', location.pathname + location.search + (q.toString() ? '#' + q : ''));
}
/** Fill the screen. Only works from a click or a key press. */
function goFull() {
  try {
    const el = document.documentElement;
    if (document.fullscreenElement || !el.requestFullscreen) return;
    navigator.keyboard?.unlock?.(); // Esc is left alone: it is the browser's key for leaving full screen
    el.requestFullscreen().catch(() => {});
  } catch { /* stay in the window */ }
}
function initStart() {
  const row = $('colors');
  COLORS.forEach((c, i) => {
    const b = document.createElement('button');
    b.style.background = c; b.className = i === P.color ? 'sel' : ''; b.ariaLabel = 'color ' + (i + 1);
    b.onclick = () => { P.color = i; [...row.children].forEach((x, j) => x.classList.toggle('sel', j === i)); };
    row.appendChild(b);
  });
  $('name').value = P.name;
  $('name').focus();
  let layout = P.layout;
  layoutButtons($('layouts'), () => layout, l => { layout = l; });
  // who to play with: everyone on this network, or everyone who types the same room code
  const saved = new URLSearchParams(location.hash.slice(1)).get('room') || crewWord();
  let useCode = !!saved;
  $('code').value = saved;
  const paintNet = () => {
    $('netLan').classList.toggle('sel', !useCode); $('netCode').classList.toggle('sel', useCode);
    $('codeBox').classList.toggle('hidden', !useCode);
    $('netnote').textContent = useCode ? 'Everyone who types the same code builds the same city, wherever they are.' : 'Everyone on your Wi-Fi builds the same city.';
  };
  $('netLan').onclick = () => { useCode = false; paintNet(); };
  $('netCode').onclick = () => { useCode = true; paintNet(); $('code').focus(); };
  $('codeMake').onclick = () => { $('code').value = makeCode(); $('code').focus(); };
  paintNet();
  const go = () => {
    const code = useCode ? $('code').value.trim() : '';
    if (useCode && !code) { $('code').focus(); return; }
    setCrew(code); dropHashRoom();
    lookAhead(); // for a new player the search starts here, while they choose a level
    S.switchLayout(P, layout);
    buildKb();
    P.name = $('name').value.trim().slice(0, 12) || 'builder';
    S.saveProfile(P);
    $('start').classList.add('hidden');
    if (P.placed) { goFull(); startGame(); } else chooseLevel();
  };
  $('go').onclick = go;
  for (const id of ['name', 'code']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
}

// ---------- choosing a level ----------
// The player picks where to start. The game still moves them up as they get
// better (and asks first), and the level can be changed at any time.
function chooseLevel() {
  const box = $('levels'); box.innerHTML = '';
  let at = Math.min(P.step, S.MAX_STEP);
  const play = () => {
    if (P.step !== at || !P.placed) { P.step = at; P.credits = 0; P.badRun = 0; P.fresh = 12; P.lesson = { n: 0, hit: 0, miss: 0 }; }
    P.placed = true;
    S.saveProfile(P);
    $('place').classList.add('hidden');
    goFull(); startGame();
  };
  for (let i = 0; i <= S.MAX_STEP; i++) {
    const b = document.createElement('button'); b.type = 'button'; b.className = i === at ? 'sel' : '';
    const n = document.createElement('b'); n.textContent = i + 1;
    const t = document.createElement('span'); t.textContent = S.stepName(i);
    const k = document.createElement('small');
    k.textContent = i < S.STAGES.length ? 'new keys: ' + S.STAGES[i].keys.toUpperCase().split('').join(' ') : ['Shift and . , ? !', 'whole sentences', 'longer and faster', 'the hardest'][i - S.STAGES.length];
    b.append(n, t, k);
    b.onclick = () => { at = i; [...box.children].forEach((x, j) => x.classList.toggle('sel', j === i)); };
    b.ondblclick = play;
    box.appendChild(b);
  }
  $('place').classList.remove('hidden');
  box.children[at].scrollIntoView({ block: 'center' });
  $('levelGo').onclick = play;
  $('levelGo').focus();
}

// ---------- tricky-key practice ----------
// Now and then, when a building is finished, the keys this player slips on most get a short drill of
// their own: each tricky key back and forth with an easy one, then all of them
// mixed. It is offered, never forced, and does not count toward lessons.
const DRILL_EVERY = 3;     // never more than one practice in this many buildings
const DRILL_GAP = 50;      // nor within this many prompts typed by this player
const DRILL_CHANCE = 0.2;  // after that, each new building has this chance of bringing one
const drillEls = () => ({ prompt: $('dprompt'), found: $('dfound') });
function offerDrill() {
  P.sinceDrill = 0; P.drillDue = false; P.drillAt = P.loads;
  const keys = S.troubleKeys(P, 4);
  if (!keys.length) return; // nothing is giving this player trouble
  DR.keys = keys;
  const box = $('drillKeys'); box.innerHTML = '';
  for (const k of keys) {
    const d = document.createElement('div'); d.className = 'cap'; d.textContent = k.toUpperCase();
    const f = document.createElement('small'); f.textContent = fingerOf(k);
    const w = document.createElement('div'); w.append(d, f); box.appendChild(w);
  }
  $('drillSub').textContent = `The city is growing! These are the keys that trip you up the most. A little practice makes them easy.`;
  $('drillPrize').textContent = '🎁 Finish it to win 🪙 5 coins. Earn every ⭐ and you also get a 🛡️ shield.';
  $('drillIntro').classList.remove('hidden'); $('drillRun').classList.add('hidden');
  $('drill').classList.remove('hidden');
  $('drillGo').focus();
  held.clear(); beep(660, 0.1, 'sine', 0.06); beep(880, 0.14, 'sine', 0.06, 0.12);
}
function startDrill() {
  Object.assign(DR, { on: true, list: S.drillSet(P, DR.keys), i: 0, clean: 0, retry: [] });
  DR.total = DR.list.length;
  $('drillIntro').classList.add('hidden'); $('drillRun').classList.remove('hidden');
  $('drillGo').blur();
  $('dkb').appendChild($('kb')); // the keyboard picture helps here too
  nextDrill();
}
// Each line typed with no slips earns a star. A slip never holds anyone up: the
// practice moves on, and at the end each slipped line gets one second chance in
// a shorter, easier form. Every star earned wins the whole prize.
function paintStars() {
  $('drillStars').textContent = '⭐'.repeat(DR.clean) + '▫️'.repeat(Math.max(0, DR.total - DR.clean));
}
function nextDrill() {
  if (DR.i >= DR.list.length && DR.retry.length) { DR.list.push(...DR.retry); DR.retry = []; } // second chances
  $('drillBar').style.width = DR.i / (DR.list.length + DR.retry.length) * 100 + '%';
  paintStars();
  if (DR.i >= DR.list.length) return endDrill(true);
  const p = DR.list[DR.i];
  DR.slip = false; // the keyboard picture stays away until a key is missed
  $('drillNote').textContent = p.again ? 'Second chance: a shorter one. No slips and the star is yours!' : 'Type what you see. Slow and right beats fast and wrong.';
  setPrompt(p, drillEls(), () => {
    if (!T.miss) { DR.clean++; beep(880, 0.1, 'triangle', 0.07); }
    else if (!p.again) DR.retry.push(S.easierLine(P, p, DR.keys));
    DR.i++; nextDrill();
  });
}
function endDrill(finished) {
  const was = DR.on;
  DR.on = false;
  if (was) { setPrompt(null, drillEls(), null); $('panel').appendChild($('kb')); }
  $('drill').classList.add('hidden');
  if (finished) {
    // Every star: the whole prize, and it counts toward wardrobe gear. Otherwise coins for the effort.
    const all = DR.clean >= DR.total, gift = all && P.shields < 3;
    P.coins += 5;
    if (gift) P.shields++;
    if (all) P.drills++;
    toast(`💪 Practice done: ${DR.clean} of ${DR.total} stars! ` + (all ? `You win 🪙 5 coins${gift ? ' and a 🛡️ shield' : ''}.` : 'You win 🪙 5 coins. Get every star next time for the full prize.'), 'gold'); sfx.win();
    if (all) confetti(me.x, me.y - 60, 100);
  }
  S.saveProfile(P);
}
$('drillGo').onclick = startDrill;
$('drillSkip').onclick = () => endDrill(false);

// ---------- errands ----------
// Once in a while a neighbor has an errand among buildings that are already
// finished. There are three kinds: visit three neighbors in any order, carry
// something from one neighbor to the next in a set order, or leave something
// on four doorsteps without going in. The places are marked on the map. An errand belongs to one player and is
// kept with their progress; finishing it wins a prize.
const ERRANDS = [
  { icon: '📚', title: 'Book drive', ask: 'The library is collecting books. Pick one up from each of these neighbors.', at: 'for a book', got: 'hands you a book' },
  { icon: '✉️', title: 'Party invitations', ask: 'There is going to be a party! Take an invitation to each of these neighbors.', at: 'about the party', got: 'takes an invitation and beams' },
  { icon: '🥕', title: 'Soup for everyone', ask: 'A big pot of soup needs something from every kitchen. Collect one thing from each of these neighbors.', at: 'for something for the soup', got: 'adds something to your basket' },
  { icon: '🎁', title: 'Surprise presents', ask: 'Shh! There is a present for each of these neighbors. Go and hand them out.', at: 'with a present', got: 'opens the present and laughs' },
  { icon: '🔑', title: 'Spare keys', ask: 'The locksmith made new spare keys. Take one to each of these neighbors.', at: 'with a spare key', got: 'hangs the key on a hook' },
  // one stop at a time, in order
  { mode: 'chain', icon: '🎂', title: 'Cake relay', ask: 'A cake is being made by three neighbors, one after the other. Carry it from each one to the next, in this order.', at: 'about the cake', got: 'adds a layer to the cake' },
  { mode: 'chain', icon: '🤫', title: 'Pass it on', ask: 'A secret message has to go from neighbor to neighbor. Whisper it to each one, in this order.', at: 'with the secret message', got: 'giggles and whispers it back' },
  { mode: 'chain', icon: '🧩', title: 'The missing piece', ask: 'A puzzle piece is lost. Each neighbor remembers who had it next. Follow the trail, in this order.', at: 'about the puzzle piece', got: 'points you to the next neighbor' },
  // doorsteps: no going inside
  { mode: 'door', icon: '📰', title: 'Paper round', ask: 'The newspapers are here! Leave one on the doorstep of each of these buildings.', at: 'leave a newspaper here', got: 'gets a newspaper' },
  { mode: 'door', icon: '💐', title: 'Flower delivery', ask: 'Flowers for the neighbors! Leave a bunch at the door of each of these buildings.', at: 'leave the flowers here', got: 'gets a bunch of flowers' },
  { mode: 'door', icon: '🥛', title: 'Milk round', ask: 'Fresh milk! Leave a bottle on the doorstep of each of these buildings.', at: 'leave a bottle here', got: 'gets a bottle of milk' },
  // gathering: things lie on the ground near one neighbor. Carry them over one at a time; handing each one over takes a prompt.
  { mode: 'gather', icon: '🌽', title: 'Corn harvest', ask: 'The corn is ripe and lying all around. Walk over an ear of corn to pick it up, and carry it to the door. One at a time!', at: 'hand over the corn', got: 'thanks you for the corn' },
  { mode: 'gather', icon: '🍎', title: 'Apple picking', ask: 'Apples have rolled all over the neighborhood. Walk over an apple to pick it up, and carry it to the door. One at a time!', at: 'hand over the apple', got: 'thanks you for the apple' },
  { mode: 'gather', icon: '🥚', title: 'Egg hunt', ask: 'The hens have laid eggs all over the place. Walk over an egg to pick it up, and carry it to the door. One at a time, they break!', at: 'hand over the egg', got: 'thanks you for the egg' },
  { mode: 'gather', icon: '🚲', title: 'Bike tidy-up', ask: 'Bikes have been left lying all over the neighborhood. Walk over a bike to pick it up, and bring it to the door. One at a time!', at: 'hand over the bike', got: 'puts the bike away' },
  { mode: 'gather', icon: '🧸', title: 'Lost toys', ask: 'Somebody dropped their toys all over the neighborhood. Walk over a toy to pick it up, and bring it to the door. One at a time!', at: 'hand over the toy', got: 'puts the toy in the lost and found box' },
  // written first, then carried to one neighbor (see letters, below)
  { mode: 'letter', icon: '💌', title: 'A letter', ask: '', at: 'and hand over your letter', got: '' },
];
const LETTER = ERRANDS.length - 1;
const ERRAND_EVERY = 90;  // prompts between one errand and the next being offered
const errandMode = () => ERRANDS[P.quest.k].mode || 'visit';
/** Prompts typed at each stop. */
const errandTasks = () => (errandMode() === 'door' || errandMode() === 'gather' ? 1 : 2);
const GATHER_N = 5;
/** What this player carries for a gathering errand, or ''. */
const gatherCarry = () => (P.quest?.carry ? ERRANDS[P.quest.k].icon : '');
const missionAt = id => missionFor(...id.split(':').map(Number));
/** Finished buildings an errand can lead to. */
function errandSpots() {
  const out = [];
  for (let i = 0; i <= st.d; i++) for (let k = 0; k < 6; k++) {
    if (missionFor(i, k).game !== 'team' && !special(i, k) && (i < st.d || st.have[k] >= district(i).sites[k].need) && roomDone(roomKeyOf(i, k)) && !jobIn(`${i}:${k}`)) out.push(`${i}:${k}`);
  }
  return out;
}
/** The stops that can be done now: all that are left, or only the next one when they go in order. */
function errandLeft() {
  if (!P.quest) return [];
  const left = P.quest.ids.filter(id => !P.quest.got.includes(id));
  return errandMode() === 'chain' ? left.slice(0, 1) : left;
}
/** Is the building this player is in one the errand still leads to? */
const errandHere = () => !!inside && !inside.job && inside.placed >= 6 && errandLeft().includes(inside.id) && errandMode() !== 'door' && errandMode() !== 'gather';
function offerErrand(force = -1) {
  const spots = errandSpots();
  P.questAt = P.loads;
  if (spots.length < 3) return;
  if (force < 0 && (P.questK !== LETTER || Math.random() < 0.3)) return offerLetter(spots[(Math.random() * spots.length) | 0]); // most errands are letters; rarely two running
  let k = (Math.random() * LETTER) | 0;
  if (k === P.questK) k = (k + 1 + ((Math.random() * (LETTER - 1)) | 0)) % LETTER; // never the same errand twice running
  if (force >= 0) k = force;
  P.questK = k;
  const e = ERRANDS[k], mode = e.mode || 'visit', ids = spots.sort(() => Math.random() - 0.5).slice(0, mode === 'gather' ? 1 : mode === 'door' ? 4 : 3);
  let items = null;
  if (mode === 'gather') { // scattered over open ground in that neighbor's neighborhood
    const D = district(+ids[0].split(':')[0]);
    items = Array.from({ length: GATHER_N }, (_, n) => [Math.round(D.cx - 320 + (n + Math.random()) * 640 / GATHER_N), Math.round(n % 2 ? D.cy + 222 + Math.random() * 50 : D.cy - 70 + Math.random() * 85)]);
  }
  $('questTitle').textContent = `${e.icon} ${e.title}`;
  $('questAsk').textContent = e.ask;
  const box = $('questWho'); box.innerHTML = '';
  ids.forEach((id, n) => {
    const m = missionAt(id), d = document.createElement('div');
    const f = document.createElement('div'); f.className = 'face'; f.textContent = mode === 'door' ? '🚪' : mode === 'chain' ? `${n + 1}. ${m.face}` : m.face;
    const s = document.createElement('small'); s.textContent = m.title;
    d.append(f, m.who, s); box.appendChild(d);
  });
  $('questGo').textContent = 'Let\'s go ▶';
  $('questPrize').textContent = mode === 'gather' ? `🎁 Bring all ${GATHER_N} to ${missionAt(ids[0]).who} to win 🪙 8 coins and a 🛡️ shield. The door is marked ${e.icon} on the map.`
    : `🎁 ${mode === 'door' ? 'Reach' : 'Visit'} all ${ids.length} to win 🪙 8 coins and a 🛡️ shield. Their buildings are marked ${e.icon} on the map.`;
  $('questGo').onclick = () => { P.quest = { k, ids, got: [], n: 0, ...(items ? { items, have: 0, carry: false } : {}) }; S.saveProfile(P); $('quest').classList.add('hidden'); $('questGo').blur(); toast(`${e.icon} ${e.title}: follow the ${e.icon} marks.`, 'gold'); };
  $('questSkip').onclick = () => { S.saveProfile(P); $('quest').classList.add('hidden'); };
  $('quest').classList.remove('hidden');
  $('questGo').focus();
  held.clear(); beep(660, 0.1, 'sine', 0.06); beep(880, 0.14, 'sine', 0.06, 0.12);
}
// ---------- letters ----------
// The usual errand: write a neighbor a short letter and carry it to them. They
// answer: the player writes down their reply, or a note for someone else, and
// carries that on. Three letters make the errand. The lines are real phrases
// and sentences from the player's own level. Speed and accuracy are
// measured over the whole letter. It is sealed at 90% accuracy, or at the
// player's own recent accuracy when that is lower.
const letterEls = () => ({ prompt: $('lprompt'), found: $('lfound') });
function letterTarget() {
  const n = (P.rh || 0) + (P.rm || 0), recent = n > 40 ? P.rh / n : 0.9;
  return Math.round(Math.max(0.6, Math.min(0.9, recent)) * 100);
}
/** The lines of a letter to the neighbor in building `id`: about them and their building wherever the player's keys allow it. */
function letterLines(id) {
  const want = P.step < 5 ? 2 : 3; // short: three letters make one errand
  const known = P.step < S.STAGES.length ? new Set(S.cumKeys(P.step) + ' ') : null; // null: every key, capitals and punctuation too
  const fits = t => !known || [...t].every(c => known.has(c));
  const dress = t => (known ? t : (t[0].toUpperCase() + t.slice(1)).replace(/\bi\b/g, 'I') + (/^(can|do|did|is|how|may|what)\b/.test(t) ? '?' : '.'));
  const some = list => (list || []).filter(fits).sort(() => Math.random() - 0.5);
  // lines about this neighbor first, then one that suits any letter, like a sign-off
  const mine = some(LETTERS[missionAt(id).id]).slice(0, want - 1), out = [...mine, ...some(LETTERS.any)].slice(0, want).map(t => ({ text: dress(t) }));
  for (let k = 0; out.length < want && k < 200; k++) { // not enough that this player can type yet: ordinary phrases fill in
    const p = S.letterLine(P);
    if (!out.some(o => o.text === p.text)) out.push(p);
  }
  return out;
}
const LETTER_LEGS = 3;
/** from: the neighbor who is sending this one (none for the first letter). */
function offerLetter(id, leg = 1, from = null) {
  const m = missionAt(id), need = letterTarget(), place = m.title.replace(/^The /, 'the ');
  P.questK = LETTER;
  $('questTitle').textContent = from ? `💌 ${from.who} writes to ${m.who}` : `💌 A letter for ${m.who}`;
  $('questAsk').textContent = from ? `${from.who} loved your letter, and now has something to tell ${m.who}. Write it down for ${from.who}, then carry it to ${place}. (Letter ${leg} of ${LETTER_LEGS})`
    : `${m.who} would love a letter from you. Write it, then carry it to ${place}. There may be an answer to carry on!`;
  const box = $('questWho'); box.innerHTML = '';
  const d = document.createElement('div'), f = document.createElement('div'); f.className = 'face'; f.textContent = m.face;
  const sm = document.createElement('small'); sm.textContent = m.title; d.append(f, m.who, sm); box.appendChild(d);
  $('questPrize').textContent = `🎁 Type it ${need}% accurate or better to seal it. Deliver all ${LETTER_LEGS} letters to win 🪙 10 coins and a 🛡️ shield.`;
  $('questGo').textContent = 'Write the letter ▶';
  $('questGo').onclick = () => { $('quest').classList.add('hidden'); $('questGo').blur(); startLetter(id, leg, from); };
  $('questSkip').onclick = () => { P.questAt = P.loads; S.saveProfile(P); $('quest').classList.add('hidden'); };
  $('quest').classList.remove('hidden');
  $('questGo').focus();
  held.clear(); beep(660, 0.1, 'sine', 0.06); beep(880, 0.14, 'sine', 0.06, 0.12);
}
function startLetter(id, leg = 1, from = null) {
  const m = missionAt(id);
  Object.assign(LT, { on: true, id, leg, from, lines: letterLines(id), i: 0, chars: 0, miss: 0, secs: 0, need: letterTarget() });
  $('letterTitle').textContent = `💌 Dear ${m.who},`;
  $('letterEnd').classList.add('hidden'); $('letterRun').classList.remove('hidden');
  $('letter').classList.remove('hidden');
  $('lkb').appendChild($('kb'));
  held.clear();
  nextLetterLine();
}
const letterStats = () => ({ wpm: Math.round(LT.chars / 5 / Math.max(1 / 60, LT.secs / 60)), acc: Math.round(LT.chars / Math.max(1, LT.chars + LT.miss) * 100) });
function nextLetterLine() {
  const box = $('letterDone'); box.innerHTML = '';
  for (const l of LT.lines.slice(0, LT.i)) { const d = document.createElement('div'); d.textContent = l.text; box.appendChild(d); }
  const st8 = letterStats();
  $('letterStats').textContent = `Line ${Math.min(LT.i + 1, LT.lines.length)} of ${LT.lines.length}` + (LT.i ? `  ·  ${st8.wpm} words a minute  ·  ${st8.acc}% accurate` : '') + `  ·  needs ${LT.need}%`;
  if (LT.i >= LT.lines.length) return endLetter();
  DR.slip = false; // the keyboard picture stays away until a key is missed
  setPrompt(LT.lines[LT.i], letterEls(), secs => { LT.chars += T.p.text.length; LT.miss += T.miss; LT.secs += secs; LT.i++; nextLetterLine(); });
}
/** Put the letter screen away. keep: the result stays up for the player to read. */
function closeLetter(keep) {
  if (LT.on) { LT.on = false; setPrompt(null, letterEls(), null); $('panel').appendChild($('kb')); }
  if (!keep) $('letter').classList.add('hidden');
}
function endLetter() {
  const { wpm, acc } = letterStats(), ok = acc >= LT.need, m = missionAt(LT.id);
  closeLetter(true);
  $('letterRun').classList.add('hidden'); $('letterEnd').classList.remove('hidden');
  $('letterScore').textContent = `${wpm} words a minute  ·  ${acc}% accurate`;
  $('letterVerdict').textContent = ok ? `Signed and sealed! Now carry it to ${m.who} at ${m.title.replace(/^The /, 'the ')}.` : `Too many smudges to send: it needs ${LT.need}% or better. Slow down a little and write it again?`;
  $('letterOk').textContent = ok ? 'Deliver it ▶' : 'Write it again ▶';
  $('letterOk').onclick = () => {
    $('letterOk').blur();
    if (!ok) return startLetter(LT.id, LT.leg, LT.from);
    closeLetter(false);
    P.quest = { k: LETTER, ids: [LT.id], got: [], n: 0, wpm, acc, leg: LT.leg }; P.bestWpm = Math.max(P.bestWpm || 0, wpm);
    S.saveProfile(P); sfx.win(); toast(`💌 Follow the 💌 mark to ${m.who}.`, 'gold');
  };
  $('letterDrop').classList.toggle('hidden', ok);
  $('letterDrop').onclick = () => { closeLetter(false); S.saveProfile(P); };
  $('letterOk').focus();
  ok ? sfx.win() : beep(300, 0.14, 'triangle', 0.06);
}
/** Hand the letter to the neighbor it was written for. */
function deliverLetter() {
  const q = P.quest, m = inside.m, leg = q.leg || 1;
  // not the last one: this neighbor has an answer, or a note for somebody else
  const next = leg < LETTER_LEGS ? errandSpots().filter(id => id !== inside.id).sort(() => Math.random() - 0.5)[0] : null;
  if (next) {
    P.quest = null; inside.talk = 7; confetti(me.x, me.y - 60, 30); sfx.win();
    toast(`💌 ${m.who} loved your letter! ${q.wpm} words a minute, ${q.acc}% accurate.`, 'gold');
    S.saveProfile(P);
    return offerLetter(next, leg + 1, m);
  }
  const shield = P.shields < 3;
  P.coins += 10; if (shield) P.shields++;
  P.errands++; P.letters = (P.letters | 0) + 1; P.quest = null; P.questAt = P.loads;
  inside.talk = 7; confetti(me.x, me.y - 60, 60); sfx.win(); npc(`m_${m.id}_done`);
  toast(`💌 ${m.who} loved the letter! ${q.wpm} words a minute, ${q.acc}% accurate. All delivered: you win 🪙 10 coins${shield ? ' and a 🛡️ shield' : ''}.`, 'gold');
  S.saveProfile(P);
}

/** One prompt typed for the neighbor here. */
function errandStep(id) {
  const q = P.quest, e = ERRANDS[q.k], m = missionAt(id);
  if (!q.ids.includes(id) || q.got.includes(id) || ++q.n < errandTasks()) return;
  q.n = 0;
  if (e.mode === 'gather') { q.carry = false; q.have++; if (q.have >= GATHER_N) q.got.push(id); stopTyping(); } else q.got.push(id);
  const left = e.mode === 'gather' ? GATHER_N - q.have : q.ids.length - q.got.length;
  if (inside) inside.talk = 0;
  confetti(me.x, me.y - 60, 30); sfx.win();
  if (left) { toast(`${e.icon} ${m.who} ${e.got}. ${left} more to go!`, 'gold'); S.saveProfile(P); return; }
  const shield = P.shields < 3;
  P.coins += 8; if (shield) P.shields++;
  P.errands++; P.quest = null; P.questAt = P.loads;
  toast(`🎉 ${e.title}: all done! You win 🪙 8 coins${shield ? ' and a 🛡️ shield' : ''}.`, 'gold');
  S.saveProfile(P);
}
const arrowTo = (x, y) => ['➡️', '↘️', '⬇️', '↙️', '⬅️', '↖️', '⬆️', '↗️'][((Math.round(Math.atan2(y - me.y, x - me.x) / (Math.PI / 4)) % 8) + 8) % 8];
/** Which way to walk for the nearest building left on the errand. */
function errandHint() {
  const e = ERRANDS[P.quest.k];
  if (e.mode === 'gather' && !P.quest.carry) { // the nearest one still on the ground
    const near = P.quest.items.map(([x, y]) => ({ x, y, d: Math.hypot(x - me.x, y - me.y) })).sort((a, b) => a.d - b.d)[0];
    if (!near) return '';
    return `${e.icon} ${e.title}: walk over the nearest one to pick it up, this way ${arrowTo(near.x, near.y)}. ${P.quest.have} of ${GATHER_N} handed over.`;
  }
  let best = null, bd = Infinity;
  for (const id of errandLeft()) {
    const [i, k] = id.split(':').map(Number), s = district(i).sites[k], d = Math.hypot(s.x - me.x, s.y - me.y);
    if (d < bd) { bd = d; best = { s, m: missionFor(i, k) }; }
  }
  if (!best) return '';
  const arrow = arrowTo(best.s.x, best.s.y);
  const place = best.m.title.replace(/^The /, 'the ');
  if (e.mode === 'gather') return `${e.icon} Carry it to ${best.m.who}, this way ${arrow}, at the door of ${place}.`;
  return e.mode === 'door' ? `${e.icon} ${e.title}: the next doorstep is this way ${arrow}, at ${place}.` : `${e.icon} ${e.title}: ${e.mode === 'chain' ? 'next is ' : ''}${best.m.who}, this way ${arrow}, at ${place}.`;
}

// ---------- network glue ----------
function profileMsg() {
  const w = P.wear, e = id => S.itemById(id)?.e || '';
  return { name: P.name, color: P.color, hat: e(w.hat), tool: e(w.tool), pet: e(w.pet), ride: e(w.ride), rank: S.rankOf(P).i };
}
function applyProfile(o, m) {
  const s = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  Object.assign(o, { name: s(m.name, 12), color: m.color | 0, hat: s(m.hat, 8), tool: s(m.tool, 8), pet: s(m.pet, 8), ride: s(m.ride, 8), rank: Math.min(3, Math.max(0, m.rank | 0)) });
}
function sendProfile() { applyProfile(me, profileMsg()); net?.broadcast('me', profileMsg()); }
function other(id) {
  if (!others.has(id)) others.set(id, { x: 0, y: 0, tx: 0, ty: 0, face: 1, prog: 0, stumble: 0, walk: false, name: '', color: 0, rank: 0, seen: false, id, want: -1 });
  return others.get(id);
}
function grant(t) {
  if (t === 0) { P.shields = Math.min(3, P.shields + 1); toast('🛡️ Shield! Your next slip is forgiven.'); }
  else if (t === 1) { P.coins += 3; sfx.coin(); toast('🪙 You found 3 coins! Spend them in a shop.'); }
  else { bootsUntil = performance.now() + 30000; toast('👟 Speedy boots for 30 seconds!'); }
  sfx.load();
}

const handlers = {
  getState: () => st,
  onBecomeHost() {
    host ||= new Host(st);
    host.st = st; setMix(st.mix);
    st.order = net.order;
    host.assignRoles();
    gotState = true;
  },
  onState(data) {
    const first = !gotState;
    if (data.ver !== VERSION) versionClash();
    data.jobs ||= [];
    st = data; host = null; gotState = true;
    setMix(st.mix);
    if (first) {
      lastEv = st.evId;
      // This device's own copy of the city may hold work the host has not seen: offer it, and the host keeps the best of both.
      const mine = loadWorlds()[net.world.id];
      if (mine) net.toHost('offer', mine);
      if (mode === 'lobby') enterCity();
    }
    handleEvents();
  },
  myName: () => P.name,
  myVer: () => VERSION,
  onClash: () => versionClash(),
  onWorlds() {
    if (mode !== 'lobby' || !lobbyReady) return;
    const open = openCities().filter(w => w.ver === VERSION).sort((a, b) => (a.host < b.host ? -1 : 1));
    if (net.asking && !net.worlds.has(net.asking.host)) net.cancelAsk(); // that host went away
    if (!net.asking && !net.world) {
      if (open.length) joinCity(open[0]);
      else if (!openCities().length) hostCity(Object.entries(loadWorlds()).sort((a, b) => b[1].at - a[1].at)[0]?.[0]);
      else versionClash();
    }
    paintLobby();
  },
  onWelcome(world) {
    // Let in. Whatever this device had built on its own is kept as its copy of
    // the new city, and offered to the host on the first state (see onState),
    // so the two cities become one with the best of both.
    const all = loadWorlds();
    const mine = host && mode === 'game' ? { ...st, id: leaving } : bring && all[bring] ? { ...all[bring], id: bring } : null;
    const other = mine && mine.id && mine.id !== world.id; // a different city of our own is being merged in
    if (mine && (!other || !all[world.id])) saveWorld(world, mine);
    if (other) {
      dropWorld(mine.id); // it lives on inside the joined city
      P.help[world.id] = { ...P.help[mine.id], ...P.help[world.id] }; delete P.help[mine.id];
      if (P.pos?.w === mine.id) P.pos.w = world.id; // same streets, so the same spot
      toast(`🏗️ Your city is joining ${world.name}.`, 'gold');
    }
    bring = leaving = '';
    host = null; gotState = false;
    if (mode === 'lobby') paintLobby();
  },
  // Hosting a city while another one is open on the same network: fold into
  // the other and bring the progress along.
  onFold(from, w) {
    if (mode !== 'game' || w.ver !== VERSION) return;
    leaving = net.world.id;
    net.ask(from, '', w.name);
  },
  onDenied() { versionClash(); }, // only happens when the versions differ
  onPeers(id, joined) {
    if (joined) { other(id); net.broadcast('me', profileMsg()); }
    else {
      const name = others.get(id)?.name;
      if (name && mode === 'game') toast(`👋 ${name} left the city.`);
      others.delete(id);
    }
    if (net.isHost) st.order = net.order;
  },
  onMsg(kind, data, from) {
    if (kind === 'pos') {
      const o = other(from);
      [o.tx, o.ty] = [+data[0] || 0, +data[1] || 0];
      o.prog = Math.min(1, Math.max(0, data[2] / 100 || 0));
      o.walk = !!(data[3] & 1); if (data[3] & 2) o.stumble = 0.5;
      o.face = data[4] < 0 ? -1 : 1;
      o.boat = !!(data[3] & 4); o.inside = !!(data[3] & 8); o.away = !!(data[3] & 16); // away: their tab is in the background o.act = data[5] | 0;
      const was = o.in, wasScene = o.scene;
      o.in = o.inside && typeof data[6] === 'string' ? data[6].slice(0, 12) : ''; o.tix = +data[7] || 0; o.tiy = +data[8] || 0;
      o.want = o.in && Number.isInteger(data[9]) ? data[9] : -1; o.scene = typeof data[10] === 'string' ? data[10].slice(0, 8) : '';
      o.seenStr = o.scene === 'maze' && typeof data[11] === 'string' ? data[11].slice(0, 48) : ''; // what they have explored of a maze
      o.typing = typeof data[12] === 'string' ? data[12].slice(0, 20) : ''; o.tpos = Math.max(0, data[13] | 0); o.bag = typeof data[14] === 'string' ? data[14].slice(0, 8) : ''; // what they are typing, and how far along
      if (o.in !== was || o.scene !== wasScene) { o.ix = o.tix; o.iy = o.tiy; }
      if (!o.seen) { o.x = o.tx; o.y = o.ty; o.seen = true; }
      o.at = performance.now();
    } else if (kind === 'me') {
      const o = other(from), isNew = !o.name;
      applyProfile(o, data || {});
      // announce newcomers, but not everyone who was already here when this player walked in
      if (isNew && o.name && mode === 'game' && performance.now() - enteredAt > 4000) toast(`👋 ${o.name} joined the city!`, 'gold');
    }
    else if (kind === 'grant') grant(data.t | 0);
    else if (kind === 'move') { // the host is taking the city to a room that friends can reach over the internet
      if (from !== net.hostId || typeof data?.code !== 'string') return;
      const code = data.code.trim().slice(0, 40);
      toast(code ? '🌍 The city is opening to friends over the internet. One moment…' : '🏠 The city is going back to this Wi-Fi only. One moment…', 'gold'); setTimeout(() => moveTo(code), 1500);
    }
    else if (!host) return;
    else if (kind === 'done') host.done(from, data || {});
    else if (kind === 'offer') host.offer(data);
    else if (kind === 'hold') host.hold(data);
    else if (kind === 'vote') host.vote(from, data);
    else if (kind === 'team') host.teamAct(from, data);
    else if (kind === 'take' || kind === 'drop' || kind === 'keep' || kind === 'mine') host.carry(from, kind, data);
    else if (kind === 'give') host.give(from, data);
    else if (kind === 'gift') host.gift(from, data);
    else if (kind === 'grab') {
      const it = host.grab(from, data || {});
      if (it) from === net.selfId ? grant(it.t) : net.sendTo(from, 'grant', { t: it.t });
    }
  },
};

function handleEvents() {
  for (const ev of st.ev) {
    if (ev.id <= lastEv) continue;
    lastEv = ev.id;
    if (ev.t === 'built') { P.sinceDrill = (P.sinceDrill | 0) + 1; if (P.sinceDrill >= DRILL_EVERY && P.loads - (P.drillAt ?? -DRILL_GAP) >= DRILL_GAP && Math.random() < DRILL_CHANCE) P.drillDue = true; const s = district(ev.d).sites[ev.site]; if (s && nearMe(s.x, s.y) && !inside) { confetti(s.x, s.y - 80); sfx.win(); tip('built'); } }
    else if (ev.t === 'district') {
      toast(`🎉 ${ev.name} is finished! A new neighborhood opens: ${district(ev.d + 1).name}`, 'gold');
      confetti(me.x, me.y - 60, 120); sfx.win(); if (!inside) npc('district');
    } else if (ev.t === 'gold') { toast('⭐ Team combo! Bonus bricks for every site.', 'gold'); if (!busy()) { sfx.win(); npc('combo'); } }
    // City problems and the monster never interrupt: they are announced when the player walks up to them (see greet()).
    else if (ev.t === 'boss' || ev.t === 'job') { /* quiet */ }
    else if (ev.t === 'room') { // someone finished helping a neighbor; those inside hear it from the neighbor instead
      const who = ev.by === net.selfId ? '' : others.get(ev.by)?.name;
      if (who && !inside) toast(`⭐ ${who} helped a neighbor. That building is done for everyone!`);
    }
    else if (ev.t === 'restart') {
      if (inside) leaveBuilding(); else stopTyping();
      toast('🌱 Everyone agreed: the city starts over!', 'gold'); sfx.win();
    } else if (ev.t === 'voteNo') toast('The city stays as it is.');
    else if (ev.t === 'back') toast(`🔑 Every neighbor needs help before new land opens. Back to ${ev.name}: go inside the ❗ buildings!`, 'gold');
    else if (ev.t === 'merged') toast('🏗️ Two cities joined into one. The best of both was kept!', 'gold');
    else if (ev.t === 'bossWin') { if (engaged === 'boss' || !busy()) { toast('🏆 The Typo Monster ran away! Bonus bricks for everyone.', 'gold'); confetti(me.x, me.y - 60, 100); sfx.win(); npc('bosswin'); } }
    else if (ev.t === 'bossFlee') { if (!busy()) { toast('The Typo Monster kicked a brick loose and wandered off.'); npc('bossflee'); } }
    else if (ev.t === 'jobGone') { if ((!busy() || engaged?.startsWith('j')) && ev.jt === 3) { toast('The brick thief got away this time.'); npc('job3gone'); } }
    else if (ev.t === 'jobDone') {
      const names = (ev.who || []).map(id => (id === net.selfId ? me.name : others.get(id)?.name)).filter(Boolean);
      toast(`${JOBS[ev.jt].icon} ${names.join(' and ') || 'The crew'} ${JOBS[ev.jt].done}! The neighbors sent bricks to say thanks.`, 'gold');
      ['🙋 Thank you!', '🙆 You saved the day!', '❤️', '❤️'].forEach((t, i) => setTimeout(() => floatText(t, ev.x - 60 + i * 40, ev.y - 30 - (i % 2) * 24, '#d6336c', 18), i * 350));
      const mine = (ev.who || []).includes(net.selfId);
      if (!mine && busy()) continue; // someone else fixed it while this player was busy: say nothing
      if (mine || (nearMe(ev.x, ev.y) && !inside)) { confetti(ev.x, ev.y - 40, 50); sfx.win(); npc(jobClip(ev.jt, ev.v, 'done')); }
      if ((ev.who || []).includes(net.selfId)) { P.thanks++; S.saveProfile(P); }
    }
    else if (ev.t === 'round') setTimeout(() => { const r = S.ROLES[myRole()]; if (!busy()) toast(`New round! Your job: ${r.icon} ${r.name}`); }, 300);
  }
}
const myRole = () => (st.roles && st.roles[net?.selfId]) ?? 0;

// ---------- finding a city ----------
// There is one city per network. After the start screen the device listens
// for it, walks in if it is open, and opens it from its own saved copy if not.
let lobbyReady = false, timersOn = false, enteredAt = 0;
let bring = '', leaving = '';   // a city of this device's own whose progress goes along into the city being joined
const rid = () => [...crypto.getRandomValues(new Uint8Array(9))].map(b => b.toString(36).padStart(2, '0')).join('');
const openCities = () => [...net.worlds.values()].filter(w => net.peers.has(w.host));

// The search starts while the player is still on the start screen (or looking at
// the Join button after an update), so by the time they press it the city has
// usually been found already.
const roomWanted = () => new URLSearchParams(location.hash.slice(1)).get('room') || crewWord();
let pre = null; // { code, net, room: a promise, joinedAt }: a connection opened ahead of time
function lookAhead() {
  const code = roomWanted();
  if (pre?.code === code) return;
  pre?.net.close();
  const c = pre = { code, net: new Net(handlers), joinedAt: 0 };
  c.room = (async () => {
    const room = await findRoom(code, new URLSearchParams(location.hash.slice(1)).get('lan'));
    await c.net.join(room.id, { password: code, lanOnly: room.lan });
    c.joinedAt = performance.now();
    return room;
  })();
}

async function startGame() {
  mode = 'lobby';
  buildKb();
  lookAhead(); // unless one is already under way for this same room
  const c = pre; pre = null;
  net = c.net; roomCode = c.code;
  applyProfile(me, profileMsg());
  $('lobby').classList.remove('hidden');
  paintLobby();
  const room = await c.room;
  roomId = room.id; roomLabel = room.label;
  // a city saved by an older version becomes a named city
  const old = legacyWorld(roomId);
  if (old && !Object.keys(loadWorlds()).length) saveWorld({ id: rid(), key: rid(), name: `${P.name}'s city` }, old);
  setTimeout(() => {
    lobbyReady = true;
    const saved = loadWorlds(), ids = Object.keys(saved).sort((a, b) => saved[b].at - saved[a].at);
    const open = openCities().filter(w => w.ver === VERSION).sort((a, b) => (a.host < b.host ? -1 : 1));
    if (mode !== 'lobby' || net.asking) return;
    if (openCities().length > open.length) versionClash();
    // One city per network. If it is open, walk in and bring this device's own
    // copy along to be merged; otherwise open it from here.
    if (open.length) { bring = saved[open[0].id] ? '' : ids[0] || ''; return joinCity(open[0]); }
    if (openCities().length) return; // the city here is updating: wait for it (see onWorlds)
    hostCity(ids[0]);
  }, net.room ? Math.max(0, 3500 - (performance.now() - c.joinedAt)) : 0); // time for the city here to announce itself, counted from when the search began
}
function joinCity(w) {
  net.ask(w.host, loadWorlds()[w.id]?.key || '', w.name);
  paintLobby();
}
/** Host a saved city, or a brand new one when `id` is empty. */
function hostCity(id) {
  const saved = id && loadWorlds()[id];
  const world = saved ? { id, key: saved.key, name: saved.name } : { id: rid(), key: rid(), name: `${P.name}'s city` };
  st = newState();
  if (saved) Object.assign(st, { d: saved.d, have: saved.have.slice(), total: saved.total, rooms: { ...saved.rooms }, built: saved.built | 0, next: saved.next || null, gen: saved.gen | 0, mix: saved.mix, props: { ...saved.props }, gifts: { ...saved.gifts } });
  host = new Host(st);
  net.open(world);
  enterCity();
}
function paintLobby() {
  const el = $('lobbyBody'); el.innerHTML = '';
  const add = (tag, text, cls) => { const x = document.createElement(tag); x.textContent = text; if (cls) x.className = cls; el.appendChild(x); };
  const name = net.asking ? net.asking.name : net.world?.name;
  if (name) { add('h2', '🏙️ Joining…'); add('p', `Walking into ${name}.`, 'sub'); }
  else if (lobbyReady && openCities().length) { add('h2', '✨ One moment…'); add('p', 'The city here runs a different version of the game. If a green Update button shows, press it.', 'sub'); }
  else { add('h2', '🔎 Looking for your city…'); add('p', roomCode ? `Checking who is building in room ${roomCode}.` : 'Checking who is building on your Wi-Fi.', 'sub'); }
}

// ---------- the game ----------
/** Save the player, including where they stand, so a reload puts them back. */
function saveAll() {
  if (mode === 'game' && net?.world) {
    P.pos = { w: net.world.id, x: Math.round(me.x), y: Math.round(me.y), f: me.face };
    if (inside && !inside.job) { // inside a building: come back to the same room, and to the same place in a maze
      const g = inside.g, maze = inside.m.game === 'maze' && inside.placed < 6;
      P.pos.in = inside.id;
      if (maze) P.pos.mz = { c: g.cell, s: G.packSeen(g), w: G.packBits(g.walked) };
    }
  }
  S.saveProfile(P);
}

// ---------- updates ----------
// version.json holds a hash of the game's files, and js/version.js holds the
// hash this running copy was built with. When they differ, a newer game has
// been published, and a green Update button appears. Nothing reloads until the
// player presses it; then the game comes back to the same spot. Everyone in a
// city has to run the same version, so a city's players update together.
let latest = null, lastCheck = 0;
async function reloadInPlace() {
  saveAll();
  if (net?.world && host) saveWorld(net.world, st);
  try { sessionStorage.setItem('qq.resume', '1'); } catch { /* ignore */ }
  // refresh the browser's copies first, or the reload could bring back the old files
  if (latest) await Promise.all((latest.files || []).map(f => fetch(f, { cache: 'reload' }).catch(() => {})));
  location.reload();
}
async function checkVersion() {
  lastCheck = performance.now();
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const v = await r.json();
    if (!v.hash || v.hash === VERSION) { latest = null; $('update').classList.add('hidden'); return; }
    if (!latest || latest.hash !== v.hash) { latest = v; beep(660, 0.1, 'sine', 0.06); beep(990, 0.14, 'sine', 0.06, 0.1); }
    $('update').classList.remove('hidden');
  } catch { /* offline, or no version file: try again later */ }
}
/** Someone here runs a different version: find out at once whether this copy is the old one. */
function versionClash() { if (performance.now() - lastCheck > 1500) checkVersion(); }
checkVersion(); setInterval(checkVersion, 5000);

// ---------- opening a city to the internet ----------
/** Go to the room for `code`, taking this device's copy of the city along. */
function moveTo(code) {
  setCrew(code); dropHashRoom();
  try { sessionStorage.setItem('qq.newcode', '1'); } catch { /* ignore */ }
  reloadInPlace();
}
/**
 * Host: take the whole city to the room for `code`, or back to the same-Wi-Fi room when the code is empty.
 * The host changes rooms without reloading, so its game never stops. The others here are told to follow.
 */
let moving = false;
async function switchRoom(code) {
  if (!net.isHost || moving) return;
  moving = true; paintCrewNet();
  const world = net.world, old = net;
  old.broadcast('move', { code });
  setCrew(code); dropHashRoom(); saveWorld(world, st);
  await new Promise(r => setTimeout(r, 700)); // time for that message to go out
  try {
    const n = new Net(handlers), room = await findRoom(code, new URLSearchParams(location.hash.slice(1)).get('lan'));
    await n.join(room.id, { password: code, lanOnly: room.lan });
    old.close(); net = n; roomCode = code; roomId = room.id; roomLabel = room.label;
    others.clear();
    net.open(world);
    toast(code ? `🌍 The city is open. Room code: ${code}` : '🏠 The city is closed to outsiders. Only this Wi-Fi can join.', 'gold');
  } catch (e) { console.warn(e); toast('Could not change the room. Please try again.'); }
  moving = false; paintCrewNet();
}

/** After a reload: back into the building this player was in, if it is still standing here. */
function backInside(at) {
  if (!at || at.w !== net.world.id || typeof at.in !== 'string') return;
  const [i, k] = at.in.split(':').map(Number);
  if (!Number.isInteger(i) || !(k >= 0 && k < 6) || i > st.d || (i === st.d && st.have[k] < district(i).sites[k].need)) return;
  enterBuilding(`${i}:${k}`);
  const g = inside.g, mz = at.mz;
  if (inside.m.game !== 'maze' || inside.placed >= 6 || !mz || !(mz.c >= 0 && mz.c < g.seen.length)) return;
  g.cell = mz.c | 0; g.px = g.cell % g.mz.w; g.py = (g.cell / g.mz.w) | 0;
  g.hasKey = G.mergeSeen(g, mz.s); G.mergeBits(g.walked, mz.w);
  g.walked[g.cell] = 1; G.reveal(g, g.cell);
}
/**
 * The city was started over, so each player starts over in it too: an empty
 * house, empty hands, no errand, plain work clothes and nothing in the
 * wardrobe. Typing level, coins and shields are the player's own and stay.
 * Each city's restart count is remembered, so a device that was away when it
 * happened catches up the next time it sees that city.
 */
function checkRestart() {
  const id = net.world?.id, gen = st.gen | 0;
  if (!id) return;
  const seen = P.gens[id];
  if (seen === gen) return;
  P.gens[id] = gen;
  if (seen !== undefined && seen < gen) {
    if (inside) leaveBuilding(); else stopTyping();
    P.home = []; P.hand = null; P.quest = null; P.own = [];
    P.wear = { hat: 'h0', tool: 't0', pet: 'p0', ride: 'r0' };
    sendProfile();
  }
  S.saveProfile(P);
}
function enterCity() {
  mode = 'game'; enteredAt = performance.now();
  checkRestart();
  $('lobby').classList.add('hidden');
  $('hud').classList.remove('hidden'); $('panel').classList.remove('hidden');
  saveWorld(net.world, st); savedTotal = st.total; // remember this city (and its key) from the first moment
  // Help given inside buildings used to be kept per player. Hand it to the city so everyone has it.
  const mine = P.help[net.world.id];
  if (mine && Object.keys(mine).length) net.toHost('offer', { d: 0, have: [0, 0, 0, 0, 0, 0], total: 0, rooms: mine });
  delete P.help[net.world.id];
  const D = district(st.d), at = P.pos;
  // back where this player was standing, if that spot is still part of this city
  if (at && at.w === net.world.id && Number.isFinite(at.x) && Number.isFinite(at.y) && walkable(at.x, at.y, st.d)) { me.x = at.x; me.y = at.y; me.face = at.f < 0 ? -1 : 1; }
  else { me.x = D.cx + (Math.random() - 0.5) * 300; me.y = D.cy + 45; }
  cam.x = me.x; cam.y = me.y;
  if (P.home.length) net.toHost('mine', { ids: P.home.map(it => it.id) });
  backInside(at);
  if (!roomId) toast('Could not reach the network. Playing solo for now.');
  else toast(`Welcome to ${net.world.name}!`, 'gold');
  let fresh = false;
  try { fresh = !!sessionStorage.getItem('qq.newcode'); sessionStorage.removeItem('qq.newcode'); } catch { /* ignore */ }
  if (fresh && roomCode) crewOpen(true); // show the new room code, to read out to friends
  if (timersOn) return;
  timersOn = true;
  setInterval(hostTick, 250);
  // The city is saved whenever anything in it changed: bricks, neighbors helped, or things moved or taken indoors.
  const cityMark = () => st.total + Object.values(st.rooms || {}).reduce((a, b) => a + b, 0) + JSON.stringify(st.props || {}) + JSON.stringify(st.gifts || {});
  setInterval(() => { const sum = cityMark(); if (net.world && sum !== savedTotal) { savedTotal = sum; saveWorld(net.world, st); } saveAll(); }, 4000);
  addEventListener('pagehide', () => { if (net.world) saveWorld(net.world, st); });
  addEventListener('pagehide', saveAll);
  setInterval(sendPos, 100);
  requestAnimationFrame(frame);
  setTimeout(() => toast('Arrow keys to walk (tap one twice to run). Press Enter at a glowing circle to start typing.'), 2500);
  if (!P.tips.hello) { P.tips.hello = 1; npc('hello', 'walk'); }
}

let lastTick = performance.now();
function hostTick() {
  const now = performance.now(), dt = Math.min(2, (now - lastTick) / 1000);
  lastTick = now;
  if (!host || !net.isHost) return;
  st.order = net.order; st.w = net.world.id; st.wn = net.world.name; st.ver = VERSION;
  host.tick(dt);
  // The team building of this neighborhood: who is inside it, and who is connected and not away.
  const fid = `${st.d}:5`, fk = isFinale(st.d, 5) && !finaleShut(fid) && !roomDone(roomKeyOf(st.d, 5)) ? roomKeyOf(st.d, 5) : '';
  const there = id => (id === net.selfId ? inside?.id === fid && !inside.job : (o => !!o && o.in === fid && o.scene === 'team' && now - o.at < 6000)(others.get(id)));
  const awake = id => (id === net.selfId ? !document.hidden : !others.get(id)?.away);
  host.teamTick(dt, fk, fk ? missionFor(st.d, 5).team : '', fk ? net.order.filter(there) : [], net.order.filter(awake));
  setMix(st.mix);
  net.broadcast('state', st);
  handleEvents();
}

let lastPos = '', lastPosAt = 0, heldAt = 0, lastMe = 0;
// Looking at another tab: go quiet here, and tell the others at once so they see this builder as away.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { Voice.stop(); window.speechSynthesis?.cancel(); held.clear(); }
  if (mode === 'game') sendPos();
});
/** Which building this player is in and where, so others in the same one can see them. */
function whereInside() {
  const g = inside.g, game = inside.job ? 'room' : inside.m.game;
  if (game === 'maze') return [inside.id, Math.round(g.px * 100), Math.round(g.py * 100)];
  if (game === 'run') return [inside.id, Math.round(g.rx), Math.round(g.ly * 100)];
  return [inside.id, Math.round(inside.x * 1000), Math.round(inside.y * 1000)];
}
function sendPos() {
  if (!net || !net.peers.size) return;
  const m = [Math.round(me.x), Math.round(me.y), Math.round(me.prog * 100), (me.walk ? 1 : 0) | (me.stumble > 0.4 ? 2 : 0) | (me.boat ? 4 : 0) | (inside ? 8 : 0) | (document.hidden ? 16 : 0), me.face, me.act, ...(inside ? [...whereInside(), claim(), scene(), scene() === 'maze' ? G.packSeen(inside.g) : ''] : [])];
  // what this player is typing, for the others to see over their head: a window of the text around the letter they are on
  const word = T.p ? T.p.text : CH.opts && CH.buf ? CH.opts.find(o => o.text && o.text.startsWith(CH.buf))?.text : '', at = T.p ? T.pos : CH.buf.length;
  if (word && !DR.on && !LT.on) {
    const from = word.length <= 18 ? 0 : Math.min(word.length - 16, Math.max(0, at - 7));
    m[12] = (from ? '…' : '') + word.slice(from, from + 16 + (word.length <= 18 ? 2 : 0)) + (from + 16 < word.length && word.length > 18 ? '…' : '');
    m[13] = at - from + (from ? 1 : 0);
  }
  if ((P.hand || gatherCarry()) && !inside) m[14] = P.hand ? P.hand.e : gatherCarry(); // a thing from a shop, on its way home
  const k = m.join(), now = performance.now();
  if (now - lastMe > 8000) { lastMe = now; net.broadcast('me', profileMsg()); } // names reach anyone who missed the first hello
  if (k === lastPos && now - lastPosAt < 1000) return;
  lastPos = k; lastPosAt = now;
  net.broadcast('pos', m);
}

function zoneAt() {
  const D = district(st.d);
  let best = -1, bd = 1;
  D.sites.forEach((s, k) => {
    if (st.have[k] >= s.need) return;
    const dx = (me.x - s.x) / ZONE_R, dy = (me.y - s.y - 48) / (ZONE_R * 0.6);
    const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = k; }
  });
  return best;
}
/** The city problem this player is standing at, if any. */
function jobAt() {
  let best = null, bd = 100;
  for (const j of st.jobs || []) {
    if (j.site != null) continue; // fires and leaks are inside a building: use its door
    let d = Math.hypot(me.x - j.px, (me.y - j.py) / 0.7);
    if (j.id === curJob && d < 280) d = 0; // once you have started, a wandering thief cannot shake you off easily
    if (d < bd) { bd = d; best = j; }
  }
  return best;
}
function autoWalk() {
  const D = district(st.d);
  let best = null, bd = Infinity;
  for (const j of st.jobs || []) {
    const d = Math.hypot(me.x - j.px, me.y - j.py) * 0.6; // problems are a bit more tempting than bricks
    if (d < bd) { bd = d; best = { x: j.px, y: j.py, job: j.id }; }
  }
  D.sites.forEach((s, k) => {
    // an unfinished building, or a finished one whose neighbor still needs help
    if (st.have[k] >= s.need && roomDone(roomKeyOf(st.d, k))) return;
    const d = Math.hypot(me.x - s.x, me.y - s.y - 48);
    if (d < bd) { bd = d; best = { x: s.x, y: s.y + 48 }; }
  });
  auto = best;
}

/** The finished building whose door this player is standing at, as "district:site". */
function doorAt() {
  const i = cellOf(me.x, me.y);
  if (i === undefined || i > st.d) return null;
  const D = district(i);
  for (let k = 0; k < 6; k++) {
    const s = D.sites[k];
    if (i === st.d && st.have[k] < s.need) continue;
    if (Math.hypot(me.x - s.x, (me.y - s.y - 48) / 0.6) < ZONE_R) return `${i}:${k}`;
  }
  return null;
}
// How far each neighbor has been helped is part of the city, so one player's
// work inside a building counts for everyone. Keys name the neighbor too, so a
// building never inherits another one's progress.
const rooms = () => (st.rooms ||= {});
const roomDone = key => { const [i, k] = key.split(':'); return !!special(+i, +k) || toMask(key, rooms()[key]) === 63; }; // the house and the shops have no neighbor to help
/** Is building k of neighborhood i finished? */
const builtAt = (i, k) => i < st.d || (i === st.d && st.have[k] >= district(i).sites[k].need);
const bits = m => { let n = 0; for (let b = 0; b < 6; b++) n += m >> b & 1; return n; };
const roomKey = id => { const [i, k] = id.split(':').map(Number); return roomKeyOf(i, k); };
/** The fire or leak in building `id`, if there is one. Those are solved indoors. */
const jobIn = id => (st.jobs || []).find(j => j.site != null && `${j.d}:${j.site}` === id);
function enterBuilding(id) {
  const [i, k] = id.split(':').map(Number);
  if (special(i, k)) return special(i, k) === 'home' ? enterHome() : openShop(i);
  const m = missionFor(i, k);
  const job = jobIn(id);
  let mask = toMask(roomKey(id), rooms()[roomKey(id)]);
  if (m.game === 'maze' && mask !== 63) mask = 0; // a maze starts over on each visit
  const placed = bits(mask);
  inside = { id, m, placed, mask, want: -1, last: -1, fin: placed >= 6, pop: 1, x: job ? 0.96 : 0.86, y: job ? 0.5 : 0.35, talk: 7, wig: null, near: null, job: job ? job.id : 0, out: new Set(), nearF: -1, g: G.newGame(m, id, placed),
    perm: m.pick ? G.orderSeq(id) : null, peek: m.pick === 'memory' && placed < 6 && !job ? 9 : 0 };
  auto = null; held.clear(); stopTyping();
  if (job) greeted.add(job.id);
  npc(job ? `job${job.t}` : placed >= 6 ? `m_${m.id}_done` : `m_${m.id}`);
}
/**
 * The slot this player tells the others is theirs. In a fetch game that is the
 * item they were given. In a room it is only the spot they are typing at right
 * now: a spot is free again the moment they stop or walk out.
 */
function claim() {
  if (!inside || inside.job) return -1;
  if (inside.m.game === 'order') return inside.want;
  return inside.m.game === 'furnish' && engaged && engaged.startsWith('i') ? +engaged.split(':').pop() : -1;
}
/** What this player is doing in the building. A fire in the bakery and the bakery's own game are different scenes. */
const scene = () => (inside.job ? 'fire' : inside.m.game === 'home' ? 'h' + net.selfId.slice(0, 6) : inside.m.game); // a house is its owner's alone
/** Others in the same building and the same scene as this player. */
const matesHere = now => (inside ? liveOthers(now).filter(o => o.in === inside.id && o.scene === scene()) : []);
/** The player in this building who has claimed slot i, if any. */
const takenBy = i => matesHere(performance.now()).find(o => o.want === i);
/**
 * Which of the six slots this player should take. Everyone in the building
 * announces theirs, so no two players work on the same one: the first player
 * works from the front of the list, the second from the back, and so on.
 */
function pickSlot(now) {
  const m = inside.m, order = m.game === 'order' ? inside.g.seq : [0, 1, 2, 3, 4, 5];
  const free = order.filter(i => !(inside.mask >> i & 1));
  if (!free.length) return -1;
  const mates = matesHere(now), mine = inside.want;
  // In a room the player picks by walking: the spot being worked on is theirs.
  const at = m.game === 'furnish' && engaged && engaged.startsWith('i') ? +engaged.split(':').pop() : -1;
  if (at >= 0 && free.includes(at)) return at;
  // Keep the same one, unless a player who was here first wants it too and this player has not begun.
  const begun = m.game === 'order' ? CH.buf.length > 0 : !!(T.p && T.pos > 0);
  const clash = mates.some(o => o.want === mine && o.id < net.selfId) && !begun;
  if (mine >= 0 && free.includes(mine) && !clash) return mine;
  const taken = new Set(mates.map(o => o.want)), rank = mates.filter(o => o.id < net.selfId).length;
  const list = rank % 2 ? [...free].reverse() : free;
  return list.find(i => !taken.has(i)) ?? list[0];
}
// ---------- carrying things, and the player's own house ----------
// The lighter things standing around the city can be picked up with Enter,
// carried one at a time, and put down anywhere with Enter. The host keeps
// track of who holds what (see Host.carry). Each player has a house, entered
// by the one door in the first neighborhood: things carried in stay there,
// saved with that player, and only they can move them.
const HOME_ID = '0:9';
const HOME_M = { id: 'home', who: '', face: '', title: 'Your house', ask: '', thanks: '', items: [], wall: '#f3e7d3', floor: '#c9a67a', game: 'home', goal: '' };
/** The id of the thing a player is carrying, or ''. */
const carriedBy = pid => Object.keys(st.held || {}).find(id => st.held[id] === pid) || '';
const myCarry = () => carriedBy(net.selfId);
// Things from the shops can be put down anywhere in the city, for anyone to pick up: a way to give presents.
const giftHeldBy = pid => Object.keys(st.gifts || {}).find(id => st.gifts[id][3] === pid) || '';
const myGift = () => giftHeldBy(net.selfId);
/** The shop thing on the ground that the player is standing by, or ''. */
function giftNear() {
  let best = '', bd = 50;
  for (const [id, g] of Object.entries(st.gifts || {})) { const d = Math.hypot(g[0] - me.x, g[1] - me.y); if (!g[3] && d < bd) { bd = d; best = id; } }
  return best;
}
const homeNear = () => { const h = homeSpot(); return builtAt(0, HOME_K) && Math.hypot(me.x - h.x, (me.y - h.y - 16) / 0.6) < ZONE_R; };
/** The loose thing the player is standing by, if any. */
function propNear() {
  let best = '', bd = 50;
  for (let i = 0; i <= st.d; i++) for (const o of district(i).props) {
    const mv = st.props?.[o.id];
    if (o.fixed || mv === 0 || st.held?.[o.id]) continue;
    const d = Math.hypot((mv ? mv[0] : o.x) - me.x, (mv ? mv[1] : o.y) - me.y);
    if (d < bd) { bd = d; best = o.id; }
  }
  return best;
}
function enterHome() {
  inside = { id: HOME_ID, m: HOME_M, placed: 6, mask: 63, want: -1, last: -1, fin: true, pop: 1, x: 0.74, y: 0.4, talk: 0, wig: null, near: null, job: 0, out: new Set(), nearF: -1, g: { path: [], labels: {} }, perm: null, peek: 0, keeping: '', room: 0, hand: null };
  for (const it of P.home) delete it.held;
  if (myGift()) { P.hand = { e: st.gifts[myGift()][2] }; net.toHost('gift', { k: 'eat', id: myGift() }); } // picked up in the city: it is this player's now
  if (P.hand) { // something just bought comes in with the player
    const it = { id: 'b' + Date.now().toString(36), e: P.hand.e, x: 0.7, y: 0.5, r: 0, held: true };
    P.home.push(it); inside.hand = it; P.hand = null; S.saveProfile(P);
  }
  auto = null; held.clear(); stopTyping();
}
/** The thing in the house the player is standing by. */
function homeItemNear() {
  let best = null, bd = 62;
  for (const it of P.home) { if ((it.r | 0) !== inside.room || it.held) continue; const d = Math.hypot((it.x - inside.x) * 820, (it.y - inside.y) * 130); if (d < bd) { bd = d; best = it; } }
  return best;
}
// ---------- shops ----------
// Every neighborhood has a shop with three things for the house, priced in
// coins. Coins come from lessons, practice, errands, races and team games.
// What is bought goes straight to the front room of the buyer's house.
/** The neighborhood whose shop the player is standing at, or -1. */
function shopNear() {
  const i = cellOf(me.x, me.y);
  if (i === undefined || i > st.d) return -1;
  const s = shopOf(i);
  if (!s || !builtAt(i, SHOP_K)) return -1;
  return Math.hypot(me.x - s.x, (me.y - s.y - 16) / 0.6) < ZONE_R ? i : -1;
}
let shopOpen = -1;
function openShop(i) {
  const shop = shopOf(i), K = SHOP_KINDS[shop.kind];
  shopOpen = i;
  $('shopTitle').textContent = `${K.icon} ${shop.name}`;
  $('shopNote').textContent = `${K.what} Press a number to buy, or click.`;
  $('shopCoins').textContent = `You have 🪙 ${P.coins} ${P.coins === 1 ? 'coin' : 'coins'}.`;
  const box = $('shopItems'); box.innerHTML = '';
  shop.items.forEach((it, n) => {
    const have = !!it.id && S.owns(P, it);
    const b = document.createElement('button'); b.type = 'button'; b.disabled = have || P.coins < it.price;
    const f = document.createElement('span'); f.className = 'face'; f.textContent = it.e;
    const nm = document.createElement('span'); nm.textContent = it.name;
    const pr = document.createElement('b'); pr.textContent = `🪙 ${it.price}`;
    const k = document.createElement('small'); k.textContent = have ? '✓ you have it' : P.coins < it.price ? `${it.price - P.coins} more to go` : `press ${n + 1}`;
    b.append(f, nm, pr, k); b.onclick = () => buy(n);
    box.appendChild(b);
  });
  $('shop').classList.remove('hidden'); held.clear(); auto = null;
}
function buy(n) {
  const it = shopOf(shopOpen).items[n];
  if (!it || P.coins < it.price || (it.id && S.owns(P, it))) { beep(220, 0.14, 'triangle', 0.06); return; }
  if (it.id) { // wardrobe gear: owned for good, and put on right away
    const g = S.itemById(it.id);
    P.coins -= it.price; P.own.push(it.id); P.wear[g.slot] = it.id;
    S.saveProfile(P); sendProfile(); sfx.coin(); hudAt = 0;
    toast(`🛍️ You bought ${it.e} ${it.name}. It is in your wardrobe 🎒 and you have it on.`, 'gold');
    return openShop(shopOpen);
  }
  if (P.hand || myCarry() || myGift()) { beep(220, 0.14, 'triangle', 0.06); toast('Your hands are full. Put that down first.'); return; }
  P.coins -= it.price;
  P.hand = { e: it.e, name: it.name }; // carried home by hand
  S.saveProfile(P); sfx.coin(); hudAt = 0;
  toast(`🛍️ You bought ${it.e} ${it.name}. Carry it home (H walks there), or put it down anywhere as a present.`, 'gold');
  closeShop();
}
/** H on the map: hurry home, through the opened neighborhoods. */
function goHome() {
  if (!builtAt(0, HOME_K)) { toast('🏡 Your house is not built yet. It is the first building here.'); return; }
  const h = homeSpot(), from = cellOf(me.x, me.y);
  const path = from === undefined ? [] : cellPath(from, 0, st.d).map(i => { const D = district(i); return { x: D.cx, y: D.cy + 45 }; });
  path.push({ x: h.x, y: h.y + 16 });
  auto = { ...path.shift(), path, run: true };
  sfx.key();
}
function closeShop() { shopOpen = -1; $('shop').classList.add('hidden'); }
$('shopDone').onclick = closeShop;
addEventListener('keydown', e => {
  if (shopOpen < 0) return;
  if (e.key >= '1' && e.key <= '3') buy(+e.key - 1);
  else if (e.key === 'Tab' || e.key === 'Escape') closeShop();
  else return;
  e.preventDefault();
});

// ---------- the arcade in the back room ----------
const ARCADES = ['beat', 'rain', 'pop'], ARC_X = [0.25, 0.5, 0.75];
/** The machine the player is standing at, or -1. */
const arcadeNear = () => (inside.room === 1 && inside.y < 0.35 ? ARC_X.findIndex(x => Math.abs(x - inside.x) < 0.08) : -1);
/** Every arcade game costs a coin. */
function payArcade() {
  if (P.coins < 1) { beep(220, 0.14, 'triangle', 0.06); toast('🕹️ A game costs 🪙 1 coin. Earn some by typing in the city.'); return false; }
  P.coins--; hudAt = 0; S.saveProfile(P); sfx.coin(); return true;
}
function openArcade(i) {
  if (!payArcade()) return;
  const kind = ARCADES[i];
  let hard = S.troubleKeys(P, 4); if (!hard.length) hard = S.weakKeys(P, 4);
  hard = hard.filter(c => c !== ' ');
  const known = P.step < S.STAGES.length ? S.cumKeys(P.step) : 'abcdefghijklmnopqrstuvwxyz';
  let easy = [...known].filter(c => /[a-z]/.test(c) && !hard.includes(c));
  if (!easy.length) easy = hard.length ? hard : ['f', 'j'];
  let words = S.arcadeWords(P, hard);
  if (words.length < 6) { const pool = [...hard, ...easy]; words = Array.from({ length: 20 }, () => [0, 1, 2].map(() => pool[(Math.random() * pool.length) | 0]).join('')); } // too few real words yet
  $('arcTitle').textContent = `${Arcade.GAMES[kind][0]} ${Arcade.GAMES[kind][1]}`;
  $('arcBest').textContent = `You have 🪙 ${P.coins}   ·   your best: ${P.arc?.[kind] | 0}` + (hard.length ? `   ·   your tricky keys: ${hard.map(c => c.toUpperCase()).join(' ')}` : '');
  $('arcade').classList.remove('hidden'); held.clear();
  Arcade.start(kind, $('arc'), {
    hard, easy, words, beep,
    onKey: (c, ok) => S.recordKey(P, c, ok, 0),
    onEnd: (k, score) => { P.arc ||= {}; P.arc[k] = Math.max(P.arc[k] | 0, score); S.saveProfile(P); return P.arc[k]; },
  });
}
function closeArcade() { Arcade.stop(); $('arcade').classList.add('hidden'); S.saveProfile(P); }

/** The trash can stands by the back wall of the front room. */
const TRASH_X = 0.17;
const trashNear = () => inside.room === 0 && inside.y < 0.4 && Math.abs(inside.x - TRASH_X) < 0.07;
const homeAtDoor = () => inside.room === 0 && inside.x > 0.8; // anywhere near the door counts // the front door is in the first room
const HOME_ROOMS = ['front room', 'back room'];
/**
 * Does the city know this thing as one of its own that is indoors? If not (the
 * city was started over or stepped back since it was carried home), the host
 * would refuse to hand it over, so the house moves it by hand like a shop thing.
 */
const cityKeeps = id => /^\d{1,4}:\d{1,2}$/.test(id) && parseInt(id) <= st.d && st.props?.[id] === 0 && !st.held?.[id];
/** Enter, in the house: put down what is carried, pick up what is near, or leave by the door. */
function homeEnter() {
  const id = myCarry(), it = inside.nearItem, hand = inside.hand;
  if (hand) { // something from a shop: it is moved about by hand
    if (homeAtDoor()) { P.home = P.home.filter(x => x !== hand); P.hand = { e: hand.e }; inside.hand = null; S.saveProfile(P); return leaveBuilding(); } // out it goes, perhaps as a present
    if (trashNear()) { P.home = P.home.filter(x => x !== hand); beep(180, 0.18, 'triangle', 0.07); toast(`🗑️ You threw ${hand.e} away.`); }
    else { Object.assign(hand, { x: +inside.x.toFixed(3), y: +inside.y.toFixed(3), r: inside.room }); delete hand.held; sfx.load(); }
    inside.hand = null; S.saveProfile(P);
    return;
  }
  if (homeAtDoor()) return leaveBuilding();
  if (id && trashNear()) { // thrown away: it is gone for good
    inside.keeping = id; net.toHost('keep', { id }); beep(180, 0.18, 'triangle', 0.07); beep(120, 0.2, 'triangle', 0.07, 0.12);
    toast(`🗑️ You threw ${propOf(id).e} away.`);
    return;
  }
  if (id) {
    P.home.push({ id, e: propOf(id).e, x: +inside.x.toFixed(3), y: +inside.y.toFixed(3), r: inside.room });
    inside.keeping = id; net.toHost('keep', { id }); sfx.load(); S.saveProfile(P);
  } else if (it && (String(it.id)[0] === 'b' || !cityKeeps(it.id))) { it.held = true; inside.hand = it; sfx.key(); }
  else if (it) { net.toHost('take', { id: it.id, out: true }); sfx.key(); }
  else if (inside.nearArc >= 0) openArcade(inside.nearArc);
}
function homeHint() {
  const id = myCarry(), it = inside.nearItem, e = inside.hand ? inside.hand.e : id ? propOf(id).e : '';
  return (homeAtDoor() ? (inside.hand || id ? `Press Enter to go outside with ${e}.` : 'Press Enter to go back outside.')
    : e && trashNear() ? `🗑️ Press Enter to throw ${e} away. It will be gone for good.`
    : e ? `Press Enter to put ${e} down here.`
      : inside.room === 0 && trashNear() ? '🗑️ The trash can. Carry a thing here to throw it away.'
      : it ? `Press Enter to pick up ${it.e}.`
        : inside.nearArc >= 0 ? `🕹️ Press Enter to play ${Arcade.GAMES[ARCADES[inside.nearArc]][1]} for 🪙 1 coin. You have 🪙 ${P.coins}.`
        : inside.room ? 'Walk up to an arcade machine and press Enter to play. The front room is through the doorway on the right.'
          : P.home.length ? 'Walk to a thing to move it. The arcade is in the back room, through the doorway on the left.' : 'Your house is empty: carry things in from the city. The arcade is in the back room, through the doorway on the left.') + '  (Q to go outside)';
}

/** Rooms the player walks around in: furnishing, and fires or leaks. */
const roomWalk = () => !!inside && (!!inside.job || inside.m.game === 'furnish' || inside.m.game === 'home');
function leaveBuilding() { if (inside?.hand) delete inside.hand.held; inside = null; stopTyping(); Voice.stop(); }
/** Put the keyboard down: no challenge runs until the player presses Enter again. */
function stopTyping() {
  engaged = null; T.key = null; lastSlip = false; CH.opts = null;
  $('panel').classList.remove('again');
  setPrompt(null, { prompt: $('prompt'), found: $('found') }, null);
}
const nearMe = (x, y) => Math.hypot(x - me.x, y - me.y) < 900;
/** In the middle of typing, or visiting a building: not to be interrupted. */
const busy = () => !!engaged || !!inside;
const greeted = new Set();
/** The recorded line for a problem: its own variant's if there is one. */
const jobClip = (t, v, suf = '') => (v && Voice.has(`n/job${t}${suf}_${v}`) ? `job${t}${suf}_${v}` : `job${t}${suf}`);
/** Announce a problem or the monster only when a free player walks up to it. */
function greet() {
  if (busy()) return;
  for (const j of st.jobs || []) {
    if (greeted.has(j.id) || Math.hypot(j.px - me.x, j.py - me.y) > 300) continue;
    greeted.add(j.id);
    toast('🚨 ' + (JOBS[j.t].v[j.v | 0] || JOBS[j.t].v[0]).call); npc(jobClip(j.t, j.v));
  }
  const b = st.boss;
  if (!b) greeted.delete('boss');
  else if (!greeted.has('boss') && Math.hypot(b.x - me.x, b.y - me.y) < 380) {
    greeted.add('boss');
    toast('👾 A Typo Monster! Press Enter to pelt it with bricks. Its weak spots are YOUR tricky keys.'); npc('boss');
  }
}

function finishPrompt(secs) {
  const key = T.key, boss = key === 'boss', p = T.p;
  const job = key.startsWith('j') ? parseInt(key.slice(1)) : 0;
  const bricks = !job && !boss && !inside && key[0] !== 'q'; // building work at a site; indoors a prompt helps the neighbor instead
  const ok = T.clean;
  const n = 1; // every clean prompt is one load
  const slot = inside && !job && inside.m.game === 'furnish' ? +key.split(':').pop() : undefined; // which spot in the room
  net.toHost('done', { site: inside ? -1 : T.site, clean: ok, boss, n, job, room: inside && !job ? roomKey(inside.id) : undefined, slot });
  lastSlip = !ok;
  if (ok && key[0] === 'q' && P.quest) errandStep(key.slice(1));
  if (ok && secs > 0.3 && p.text.length > 2) { const c = (p.text.length - 1) / secs; P.cps = P.cps ? P.cps * 0.8 + c * 0.2 : c; } // how fast this player types, for pacing a race
  if (!ok) {
    // Not delivered. The same prompt returns after the next one, until it is typed with no slips.
    redo.push({ ...p, step: P.step }); // every slipped prompt stays owed; none is ever dropped
    redoGap = 1 + Math.floor(Math.random() * 3); // shuffled back into the deck: it returns in 1 to 3 prompts
    beep(300, 0.12, 'triangle', 0.06);
    if (!inside) floatText('↩ so close! it will come back', me.x, me.y - 100, '#8a5cf0');
  } else if (p.redo) { sfx.win(); if (!inside) floatText('✔ got it!', me.x, me.y - 124, '#2fae66', 22); }
  else sfx.load();
  if (!ok) { /* nothing delivered */ } else if (job && inside) inside.out.add(+key.split(':')[1]); // that fire is out
  else if (inside) {
    if (slot >= 0) { inside.mask |= 1 << slot; inside.last = slot; inside.want = -1; }
    else for (let b = 0; b < 6; b++) if (!(inside.mask >> b & 1)) { inside.mask |= 1 << b; break; }
    inside.placed = bits(inside.mask); inside.pop = 0; inside.talk = 0;
  } else if (job) floatText(JOBS[T.jobType]?.fx || '👍', me.x, me.y - 100, '#2f7de1');
  else if (key[0] === 'q') { /* an errand on a doorstep: no bricks */ }
  else if (boss && st.boss) fx.push({ text: '🧱', x: me.x, y: me.y - 60, vx: (st.boss.x - me.x) * 2.5, vy: (st.boss.y - 80 - me.y + 60) * 2.5, life: 0.4, size: 26 });
  else floatText(n === 2 ? '+2 🧱' : '+1 🧱', me.x, me.y - 100, '#c8553d');
  tally(p, ok, T.errs, secs);
  T.p = null; // the next frame deals a fresh prompt while the player stays on the job
  me.prog = 0;
}
/** Score one finished prompt: streaks, spaced review, the lesson count, and anything unlocked. */
function tally(p, clean, errs, secs) {
  if (clean) {
    P.streak++; P.bestStreak = Math.max(P.bestStreak, P.streak);
    if (P.streak % 10 === 0 && P.shields < 3) { P.shields++; toast(`🛡️ ${P.streak} clean in a row! You earned a shield: it forgives your next slip.`); }
  }
  if (p.burst && secs && secs <= p.burst) floatText('⚡ Speed burst!', me.x, me.y - 130, '#e6a700', 24);
  const rankBefore = S.rankOf(P).i;
  S.reviewPrompt(P, p.text, errs);
  const res = S.lessonPrompt(P);
  if (res) {
    toast(`${'⭐'.repeat(res.stars)} Lesson done: ${Math.round(res.acc * 100)}% accurate` + `. You earn 🪙 ${res.coins} ${res.coins === 1 ? 'coin' : 'coins'}.`);
    if (res.promoted) {
      const fresh = P.step < S.STAGES.length ? `New keys: ${S.STAGES[P.step].keys.toUpperCase().split('').join(' and ')}` : `New job: ${S.stepName(P.step)}`;
      const keys = P.step < S.STAGES.length ? S.STAGES[P.step].keys.split('') : [];
      setTimeout(() => party(keys.length ? 'New keys unlocked!' : 'Promotion!', keys, (res.fast ? 'So fast and so accurate: you get to skip ahead! ' : '') + (keys.length ? 'The keyboard picture will show you where they are.' : fresh) + ' Or stay and practice this level some more.', true), 900);
    }
    if (res.ready) setTimeout(() => toast('That is plenty of new keys for one day. More unlock tomorrow: sleep makes fingers smarter!'), 900);
    if (res.demoted) setTimeout(() => toast('Let\'s spend a little more time on the last keys.'), 900);
    if (res.shiftDone && P.pacing) setTimeout(() => { toast('🏁 Today\'s shift is done. Great work! Come back tomorrow for more. You can keep building for fun.', 'gold'); npc('shift'); }, 1800);
  }
  if (S.rankOf(P).i !== rankBefore) { setTimeout(() => toast(`${S.rankOf(P).icon} You are now a ${S.rankOf(P).name}!`, 'gold'), 2200); sendProfile(); }
  if (P.fresh > 0) P.fresh--;
  S.saveProfile(P);
}

/** What could be worked on from where the player stands. Nothing starts until they press Enter. */
function context() {
  if (inside && inside.m.game === 'home') { const full = !!myCarry() || !!inside.hand; inside.nearItem = full ? null : homeItemNear(); inside.nearArc = full || inside.nearItem ? -1 : arcadeNear(); return { base: null, job: null, zone: -1 }; }
  if (inside) {
    const j = inside.job && st.jobs.find(x => x.id === inside.job);
    if (inside.job && !j) inside.job = 0; // solved: the room goes back to normal
    if (j) { const i = inside.nearF = G.nearFire(inside, j.hp); return { base: i >= 0 ? `j${j.id}:${i}` : null, job: j, zone: -1 }; }
    if (errandHere()) return { base: 'q' + inside.id, job: null, zone: -1 }; // an errand for the neighbor here
    if (inside.m.game !== 'furnish') return { base: inside.placed < 6 ? `i${inside.id}:g` : null, job: null, zone: -1 };
    const sp = inside.near = nearSpot(inside);
    // any empty spot will do, unless someone else is already on it
    const ok = sp && sp.kind === 'item' && !(inside.mask >> sp.i & 1) && !takenBy(sp.i);
    return { base: ok ? `i${inside.id}:${sp.i}` : null, job: null, zone: -1 };
  }
  const job = jobAt();
  if (job) return { base: `j${job.id}`, job, zone: -1 };
  if (P.quest && (errandMode() === 'door' || (errandMode() === 'gather' && P.quest.carry))) { const d = doorAt(); if (d && errandLeft().includes(d)) return { base: 'q' + d, job: null, zone: -1 }; } // an errand's doorstep
  const zone = zoneAt();
  if (zone >= 0) return { base: `s${st.d}:${zone}`, job: null, zone };
  // the monster is a place you walk to; it never takes over what you are doing
  const nearBoss = st.boss && Math.hypot(st.boss.x - me.x, (st.boss.y - me.y) / 0.7) < 170;
  return { base: nearBoss ? 'boss' : null, job: null, zone: -1 };
}

/** Keep the prompt panel in step with where the player is and whether they chose to start. */
function updatePrompt() {
  const c = context();
  if (engaged && engaged !== c.base) stopTyping(); // walked away, or the work here is finished
  doorId = !inside && !c.base ? doorAt() : null;
  me.act = c.job ? c.job.t : -1; curJob = c.job ? c.job.id : 0;
  paintDots(c);
  if (engaged) {
    // a runaway (thief, pet, penguin) holds still for as long as someone is typing at it
    if (c.job && JOBS[c.job.t].kind === 'run' && performance.now() - heldAt > 1000) { heldAt = performance.now(); net.toHost('hold', { job: c.job.id }); }
    const errand = engaged[0] === 'q';
    if (!errand && inside && !c.job && inside.m.game === 'team') { teamPrompt(); return c.zone; }
    if (!errand && choosing()) { if (!CH.opts && !inside.g.path.length) dealChoices(); return c.zone; }
    if (!T.p) {
      T.key = engaged; T.site = c.zone; T.jobType = c.job ? c.job.t : -1;
      const role = c.base === 'boss' || c.job || inside || errand ? 0 : myRole();
      while (redo.length && redo[0].step !== P.step) redo.shift(); // the level changed: let old retries go
      let p;
      // retries are dealt back in at random, and always before the challenge can end
      if (redo.length && (redoGap-- <= 0 || redo.length >= leftIn(c))) p = { ...redo.shift(), redo: true };
      else p = S.genPrompt(P, role, c.base === 'boss');
      setPrompt(p, { prompt: $('prompt'), found: $('found') }, finishPrompt);
      $('panel').classList.toggle('again', !!p.redo);
      tip('type');
      $('hint').textContent = (p.redo ? '↩ Try this one again with no slips.'
        : lastSlip ? 'Oops, a slip. That one will come back.'
          : c.job ? JOBS[c.job.t].hint
          : errand ? `Type it for ${missionAt(engaged.slice(1)).who}.`
          : inside ? ( `Type to bring in the next thing for ${inside.m.who}.`)
        : c.base === 'boss' ? 'Throw bricks at the Typo Monster!'
            : p.show ? (p.hint ? `Fix it! It should say: ${p.hint}` : 'Spot the mistake, then type it the right way.')
              : p.perfect ? 'Perfect run: one slip sends you back to the start.'
                : p.burst ? `Speed burst: can you finish in ${p.burst} seconds?` : 'Type it to deliver bricks.') + '  (Tab to quit)';
    }
    return c.zone;
  }
  let hint;
  nearProp = !inside && !c.base && !myCarry() ? propNear() : '';
  if (c.base && c.base[0] === 'q') hint = inside ? `${ERRANDS[P.quest.k].icon} Press Enter to see ${inside.m.who} ${ERRANDS[P.quest.k].at}.  (Q to go outside)` : `${ERRANDS[P.quest.k].icon} ${missionAt(c.base.slice(1)).title}: press Enter to ${ERRANDS[P.quest.k].at}.`;
  else if (inside && c.job) {
    const what = c.job.t ? 'leak' : 'fire';
    hint = c.base ? `Press Enter to ${c.job.t ? 'fix this leak' : 'spray this fire'}.` : `Walk to a ${what} with the arrow keys.  (Q to go outside)`;
  } else if (inside && inside.m.game !== 'furnish') {
    const m = inside.m;
    hint = !c.base ? 'All done here! Press Enter to go back outside.'
      : (m.game === 'maze' ? `Press Enter to start looking for ${m.goal}.` : m.game === 'run' ? `Press Enter to start running to ${m.goal}.` : m.game === 'order' ? `Press Enter to start fetching things for ${m.who}.` : m.game === 'team' ? 'Press Enter when you are ready. It starts when the whole team is in.' : `Press Enter to start helping ${m.who}.`) + '  (Q to go outside)';
  } else if (inside) {
    const sp = inside.near, all = inside.placed >= inside.m.items.length;
    const pk = inside.m.pick;
    hint = !sp ? (all ? 'All done here! Press Enter to go back outside.'
      : pk === 'memory' ? `Remember where each thing goes, then walk to a spot. Talk to ${inside.m.who} to see the plan again.`
        : pk === 'color' ? 'Each book goes on the shelf tag of its own color. Walk to a tag with the arrow keys.' : 'Walk to the glowing spot with the arrow keys.')
      : sp.kind === 'npc' ? `Press Enter to talk to ${inside.m.who}.`
        : sp.kind === 'door' ? 'Press Enter to go back outside.'
          : inside.mask >> sp.i & 1 ? 'Press Enter to take a look.'
            : takenBy(sp.i) ? `${takenBy(sp.i).name || 'Someone'} is doing this one. Try the glowing spot.`
              : pk ? 'Press Enter to choose what goes here.' : 'Press Enter to bring something in here.';
  } else if (c.base === 'boss') hint = 'Press Enter to fight the Typo Monster!';
  else if (c.job) hint = `Press Enter to help. ${JOBS[c.job.t].hint}`;
  else if (c.base) hint = 'Press Enter to start building here.';
  else if (nearProp) hint = `Press Enter to pick up ${propOf(nearProp).e}.`;
  else if (!inside && !c.base && !P.hand && !myGift() && !myCarry() && giftNear() && !gatherCarry()) hint = `Press Enter to pick up ${st.gifts[giftNear()][2]}.`;
  else if (!inside && !c.base && !P.hand && !myGift() && !myCarry() && homeNear()) hint = '🏡 Your house. Press Enter to go in.';
  else if (doorId && jobIn(doorId)) hint = `${JOBS[jobIn(doorId).t].icon} Trouble inside! Press Enter to go in and help.`;
  else if (doorId && errandLeft().includes(doorId)) hint = `${ERRANDS[P.quest.k].icon} ${missionFor(...doorId.split(':').map(Number)).who} is in here. Press Enter to go in.`;
  else if (doorId && finaleShut(doorId)) hint = '🔒 The team building. It opens when the five other neighbors here have been helped.';
  else if (doorId && isFinale(...doorId.split(':').map(Number)) && !roomDone(roomKey(doorId))) hint = '🤝 The team building is open! Everyone goes in together. Press Enter.';
  else if (doorId) hint = roomDone(roomKey(doorId)) ? '🚪 Press Enter to visit.' : '🚪 Press Enter to go in and help.';
  else if (district(st.d).sites.every((s, k) => st.have[k] >= s.need)) hint = 'All built! Now go inside each ❗ building and help. Press Enter for the nearest one.';
  else hint = 'Walk to a glowing circle. Press Enter for the nearest one.';
  if (P.quest && !inside && !c.base && !doorId) hint = errandHint() || hint;
  if (inside && inside.m.game === 'home') hint = homeHint();
  else if (!inside && (P.hand || myGift())) { const e = P.hand ? P.hand.e : st.gifts[myGift()][2]; hint = homeNear() ? `🏡 Press Enter to carry ${e} into your house.` : `You are carrying ${e}. Press Enter to put it down here, or H to walk to your house 🏡.`; }
  else if (!inside && myCarry()) hint = homeNear() ? `🏡 Press Enter to carry ${propOf(myCarry()).e} into your house.` : `Press Enter to put ${propOf(myCarry()).e} down. Your house 🏡 is in ${district(0).name}.`;
  else if (!inside && !c.base && shopNear() >= 0) hint = `${SHOP_KINDS[shopOf(shopNear()).kind].icon} ${shopOf(shopNear()).name}. Press Enter to see what is for sale. You have 🪙 ${P.coins}.`;
  $('hint').textContent = hint;
  return c.zone;
}

/** How many clean prompts this challenge still needs. */
function leftIn(c) {
  if (!engaged) return 0;
  if (c.job) return c.job.hp;
  if (engaged[0] === 'q') return P.quest ? errandTasks() - P.quest.n : 0;
  if (inside) return inside.m.game === 'maze' ? 0 : 6 - inside.placed; // a maze in the dark does not say how far it is
  if (c.base === 'boss') return st.boss ? st.boss.hp : 0;
  return c.zone >= 0 ? district(st.d).sites[c.zone].need - st.have[c.zone] : 0;
}
/**
 * One dot per prompt left in this challenge. Type one with no slips and a dot
 * goes away. A slip turns a dot purple: that prompt is still owed and comes
 * back. The purple ones are part of the count, not extra.
 */
let dotsKey = '', dotsLeft = 0;
function paintDots(c) {
  const left = leftIn(c), again = Math.min(redo.length, left), key = `${left}:${again}`;
  if (key === dotsKey) return;
  const gone = engaged ? Math.max(0, dotsLeft - left) : 0; // dots just cleared, by this player or a teammate
  dotsKey = key; dotsLeft = left;
  const el = $('dots'); el.innerHTML = '';
  for (let i = 0; i < Math.min(4, gone); i++) { const d = document.createElement('i'); d.className = 'pop'; el.appendChild(d); }
  if (gone) setTimeout(() => el.querySelectorAll('.pop').forEach(x => x.remove()), 450);
  if (!left) return;
  for (let i = 0; i < Math.min(24, left); i++) { const d = document.createElement('i'); if (i >= left - again) d.className = 'again'; el.appendChild(d); }
  const t = document.createElement('span');
  t.textContent = `${left} to go` + (again ? ` (${again} to try again)` : '');
  el.appendChild(t);
}

/** Enter: start the work here, or use whatever the player is standing at. */
function pressEnter() {
  if (engaged) return;
  const c = context();
  if (inside && inside.m.game === 'home') return homeEnter();
  if (!inside && (P.hand || myGift())) { // something from a shop: into the house, or down on the ground for anyone
    if (homeNear()) return enterHome();
    if (!walkable(me.x, me.y + 4, st.d)) return;
    if (P.hand) { net.toHost('gift', { k: 'put', e: P.hand.e, x: me.x, y: me.y + 4 }); P.hand = null; S.saveProfile(P); }
    else net.toHost('gift', { k: 'put', id: myGift(), x: me.x, y: me.y + 4 });
    sfx.load(); return;
  }
  if (!inside && myCarry()) { // hands full: into the house, or down on the ground
    if (homeNear()) return enterHome();
    net.toHost('drop', { id: myCarry(), x: me.x, y: me.y + 4 }); sfx.load(); return;
  }
  // picking something up comes before going in anywhere
  if (nearProp && !c.base) { net.toHost('take', { id: nearProp }); sfx.key(); return; }
  if (!inside && !c.base && giftNear() && !gatherCarry()) { net.toHost('gift', { k: 'pick', id: giftNear() }); sfx.key(); return; }
  if (!inside && !c.base && homeNear()) return enterHome();
  if (!inside && !c.base && shopNear() >= 0) return openShop(shopNear());
  if (c.base && c.base[0] === 'q' && errandMode() === 'letter') return deliverLetter();
  if (c.base) {
    // Slipped prompts stay owed for the whole challenge: a whole building, a whole site, a whole problem.
    const deck = c.base[0] === 'i' ? 'i' + inside.id : c.base.split(':')[0] + (c.base[0] === 's' ? ':' + c.zone : '');
    if (deck !== redoDeck) { redo.length = 0; redoDeck = deck; }
    engaged = c.base; auto = null; return;
  }
  if (inside) {
    // Enter always does the main thing: start the work, or, once it is all done, go back outside.
    if (inside.job) return;
    if (inside.m.game !== 'furnish') { if (inside.placed >= 6) leaveBuilding(); return; }
    const sp = inside.near;
    if (!sp) { if (inside.placed >= 6) leaveBuilding(); return; }
    if (sp.kind === 'door') leaveBuilding();
    else if (sp.kind === 'npc') { inside.talk = 7; if (inside.m.pick === 'memory') inside.peek = 6; npc(inside.placed >= inside.m.items.length ? `m_${inside.m.id}_done` : `m_${inside.m.id}`); }
    else if (inside.mask >> sp.i & 1) { inside.wig = { i: sp.i, t: 0.6 }; beep(700 + sp.i * 80, 0.12, 'triangle', 0.07); }
  } else if (doorId && finaleShut(doorId)) { toast('🔒 This one is for the whole team. Help the five other neighbors here first, then everyone goes in together.'); beep(220, 0.14, 'triangle', 0.06); }
  else if (doorId) enterBuilding(doorId);
  else autoWalk();
}

// Builders we have actually heard from lately. A closed tab can linger in the
// mesh for a while, so the connection list alone overcounts.
const liveOthers = now => [...others.values()].filter(o => o.seen && now - o.at < 6000);

function debugInfo() {
  const now = performance.now(), short = id => (id || '').slice(0, 6);
  return JSON.stringify({
    build: BUILD, version: VERSION, newest: latest?.hash, time: new Date().toISOString(), room: roomLabel, roomId: short(roomId), city: net?.world?.name, citiesSeen: [...(net?.worlds.values() || [])].map(w => w.name),
    self: short(net?.selfId), host: short(net?.hostId), isHost: net?.isHost, ready: net?.ready,
    order: (net?.order || []).map(short),
    peers: [...(net?.peers || [])].map(id => {
      const o = others.get(id);
      return { id: short(id), name: o?.name, seen: !!o?.seen, posAgeMs: o?.at ? Math.round(now - o.at) : null };
    }),
    sameNetworkOnly: net?.lanOnly, shutOut: net?.badPeers.size, stillChecking: net?.checking.size,
    members: (net?.order || []).map(id => ({ id: short(id), name: id === net.selfId ? P.name : others.get(id)?.name, direct: id === net.selfId || net.peers.has(id) })),
    hostHeardAgeMs: net?.heard ? Math.round(now - net.heard) : null,
    city: { d: st.d, have: st.have, total: st.total, boss: !!st.boss, jobs: (st.jobs || []).map(j => `${JOBS[j.t].name}:${j.hp}`), roles: Object.values(st.roles || {}) },
    player: { step: P.step, lessonsToday: P.day.lessons, credits: P.credits },
    ua: navigator.userAgent,
  }, null, 1);
}

/** The restart vote: everyone connected has to say yes. */
let voteKey = '';
function paintVote() {
  const v = st.vote, el = $('vote');
  const key = v ? `${v.by}:${v.yes.length}:${v.yes.includes(net.selfId)}:${net.order.length}` : '';
  if (key === voteKey) return;
  voteKey = key;
  el.classList.toggle('hidden', !v);
  if (!v) return;
  el.innerHTML = '';
  const who = v.by === net.selfId ? 'You' : others.get(v.by)?.name || 'Someone';
  const line = t => { const d = document.createElement('div'); d.textContent = t; el.appendChild(d); };
  const btn = (t, cls, yes) => { const b = document.createElement('button'); b.textContent = t; b.className = cls; b.onclick = () => { net.toHost('vote', { yes }); b.blur(); }; el.appendChild(b); };
  if (v.yes.includes(net.selfId)) {
    line(`🗳️ Restart the city? ${v.yes.length} of ${net.order.length} said yes.`);
    line('Waiting for everyone to agree…');
    btn('Never mind, keep it', '', false);
  } else {
    line(`🗳️ ${who} want${who === 'You' ? '' : 's'} to restart the city.`);
    line('Everything built would be erased.');
    btn('✔ Yes, restart', 'yes', true); btn('✖ No, keep it', '', false);
    beep(660, 0.12, 'sine', 0.07); beep(660, 0.12, 'sine', 0.07, 0.2);
  }
}
/** Where a builder is, in a few words. */
function whereIs(insideId, fresh) {
  if (!fresh) return '…';
  if (!insideId) return 'outside';
  if (insideId === HOME_ID) return 'at home';
  const [i, k] = insideId.split(':').map(Number);
  return Number.isInteger(i) && k >= 0 && k < 6 ? `in ${missionFor(i, k).title.replace(/^The /, 'the ')}` : 'inside';
}
/** The list under the 👷 button: everyone in this city and where they are. */
function paintCrew(now) {
  const el = $('crewList'); el.innerHTML = '';
  const row = (name, color, where) => {
    const r = document.createElement('div'); r.className = 'who';
    const dot = document.createElement('i'); dot.style.background = COLORS[color % COLORS.length];
    const n = document.createElement('span'); n.textContent = name;
    const w = document.createElement('small'); w.textContent = where;
    r.append(dot, n, w); el.appendChild(r);
  };
  row(`${P.name} (you)`, P.color, whereIs(inside?.id, true));
  for (const id of net.order) {
    if (id === net.selfId) continue;
    const o = others.get(id);
    row(o?.name || 'someone new', o?.color | 0, o?.away ? 'away' : whereIs(o?.in, !!o?.seen && now - o.at < 6000));
  }
}
let shareDraft = '';
/** Under the list: this city's room code, or (for the host of a same-Wi-Fi city) a button to make one. */
function paintCrewNet() {
  const el = $('crewNet'); el.innerHTML = '';
  const add = (tag, text, cls) => { const x = document.createElement(tag); x.textContent = text; if (cls) x.className = cls; el.appendChild(x); return x; };
  if (net.isHost && roomId) { // the host decides: a share code is ready, and a box to tick opens the city to outsiders
    shareDraft ||= makeCode();
    add('small', '🌍 Share code');
    const inp = add('input'); inp.value = roomCode || shareDraft; inp.maxLength = 40; inp.spellcheck = false; inp.autocomplete = 'off'; inp.disabled = !!roomCode || moving;
    inp.setAttribute('aria-label', 'Share code'); inp.oninput = () => { shareDraft = inp.value; };
    const lab = add('label'), box = document.createElement('input'); box.type = 'checkbox'; box.checked = !!roomCode; box.disabled = moving;
    lab.append(box, ' Open to friends on other networks');
    box.onchange = () => { const code = inp.value.trim().toLowerCase(); if (box.checked && code.length < 4) { box.checked = false; toast('The share code needs at least 4 letters.'); return; } switchRoom(box.checked ? code : ''); };
    add('small', moving ? 'One moment…' : roomCode ? 'Friends anywhere can join: they pick "Room code" on the start screen and type these words.' : 'Only people on your Wi-Fi can join now. Tick the box, and friends anywhere can join with this code.');
  } else if (roomCode) {
    add('small', '🌍 Room code');
    add('div', roomCode, 'code');
    add('small', 'Friends anywhere can join: they pick "Room code" on the start screen and type these words.');
  } else if (roomId) add('small', '🏠 A same-Wi-Fi city. The builder who opened it can open it to friends on other networks from this list.');
}
function crewOpen(open) {
  $('crewPop').classList.toggle('hidden', !open);
  $('crew').setAttribute('aria-expanded', open);
  if (open) { paintCrew(performance.now()); paintCrewNet(); }
}
let hudAt = 0;
function updateHud(now) {
  if (now - hudAt < 250) return;
  hudAt = now;
  const D = district(st.d);
  const left = D.sites.filter((s, k) => st.have[k] < s.need).length;
  const helped = D.sites.filter((x, k) => roomDone(roomKeyOf(st.d, k))).length;
  $('district').textContent = `🏙️ ${D.name}   🧱 ${6 - left}/6   ⭐ ${helped}/6`;
  $('district').title = 'Buildings built, and neighbors helped inside them. Both must reach 6 to open the next neighborhood.';
  const r = S.ROLES[myRole()];
  $('role').textContent = `Your job: ${r.icon} ${r.name}`;
  const q = P.quest;
  $('questChip').classList.toggle('hidden', !q);
  if (q) { $('questChip').textContent = q.items ? `${ERRANDS[q.k].icon} ${q.have}/${GATHER_N}` : `${ERRANDS[q.k].icon} ${q.got.length}/${q.ids.length}`; $('questChip').title = `${ERRANDS[q.k].title}: still to visit ${errandLeft().map(id => missionFor(...id.split(':').map(Number)).who).join(', ')}`; }
  $('combo').style.width = Math.min(100, st.combo * 100) + '%';
  $('bossbar').classList.toggle('hidden', !st.boss);
  if (st.boss) { $('bosshp').style.width = st.boss.hp / st.boss.max * 100 + '%'; $('bosstxt').textContent = `TYPO MONSTER · ${Math.ceil(st.boss.left)}s`; }
  const done = Math.min(S.SHIFT_LESSONS, P.day.lessons);
  $('shift').textContent = P.pacing ? `⭐ ${done}/${S.SHIFT_LESSONS}` : `⭐ ${P.day.lessons}`;
  const pw = [now < bootsUntil ? '👟' : '', P.streak >= 3 ? `🔥${P.streak}` : ''].filter(Boolean).join('  ');
  $('pwShield').textContent = P.shields ? `🛡️×${P.shields}` : ''; $('pwCoin').textContent = `🪙 ${P.coins}`; $('pwRest').textContent = pw;
  const crew = Math.max(0, net.order.length - 1); // everyone the host counts as in this city
  $('crew').textContent = !net.ready ? '🔎' : `👷 ${1 + crew}`;
  if (!$('crewPop').classList.contains('hidden')) paintCrew(now);
  paintVote();
  $('crew').title = `Builders in ${net.world?.name}` + (net.isHost && crew ? ' (this device is keeping the city)' : '');
  $('comboBox').classList.toggle('hidden', !crew); // the team meter only matters with a team
}

const cv = $('cv'), ctx = cv.getContext('2d');
let vw = 0, vh = 0;
function resize() {
  const dpr = Math.min(2, devicePixelRatio || 1);
  vw = innerWidth; vh = innerHeight;
  cv.width = vw * dpr; cv.height = vh * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resize); resize();

let lastFrame = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;

  // walking
  let dx = inside ? 0 : (held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0);
  let dy = inside ? 0 : (held.has('ArrowDown') ? 1 : 0) - (held.has('ArrowUp') ? 1 : 0);
  if (inside) {
    auto = null; inside.pop += dt; if (!(inside.peek > 0 && inside.m.pick === 'memory')) inside.talk = Math.max(0, inside.talk - dt); // the bubble's time starts once the plan has faded
    inside.peek = Math.max(0, inside.peek - dt);
    if (st.team?.fx && st.team.fx.i !== inside.fxI) { // a teammate's word just landed
      inside.fxI = st.team.fx.i; inside.fxAt = now;
      if (st.team.fx.by !== net.selfId) st.team.fx.amt >= 2 ? [659, 784, 1047].forEach((f, i) => beep(f, 0.12, 'triangle', 0.07, i * 0.07)) : beep(520, 0.05, 'triangle', 0.04);
    }
    if (st.team?.c) { // coins: one for every word that helped. The host counts them; each player pockets their own.
      const seen = inside.teamC;
      inside.coinFx = (inside.coinFx || []).filter(c => now - c.at < 900);
      if (seen) for (const [id, n] of Object.entries(st.team.c)) {
        const got = n - (seen[id] | 0);
        if (got <= 0) continue;
        inside.coinFx.push({ id, n: got, at: now });
        if (id === net.selfId) { P.coins += got; hudAt = 0; sfx.coin(); if (now - (inside.coinSave || 0) > 5000) { inside.coinSave = now; S.saveProfile(P); } }
      }
      inside.teamC = { ...st.team.c };
    } else if (inside.teamC) { inside.teamC = null; S.saveProfile(P); }
    if (inside.wig && (inside.wig.t -= dt) <= 0) inside.wig = null;
    const walk = roomWalk(), g = inside.g;
    // someone else in this building may have moved the work along
    const shared = toMask(roomKey(inside.id), rooms()[roomKey(inside.id)]);
    if ((shared | inside.mask) !== inside.mask && (inside.m.game !== 'maze' || shared === 63)) { inside.mask |= shared; inside.pop = 0; }
    inside.placed = bits(inside.mask);
    // Each player gets a slot of their own, so nobody's work is finished out from under them.
    const want = inside.m.game === 'order' || inside.m.game === 'furnish' ? pickSlot(now) : -1;
    if (want !== inside.want) {
      inside.want = want;
      if (inside.m.game === 'order' && CH.opts) { CH.opts = null; $('prompt').innerHTML = ''; } // deal again around the new item
    }
    if (inside.placed >= 6 && !inside.fin) finishRoom();
    if (inside.m.game === 'quiz' && !inside.job && engaged && inside.placed < 6) {
      const fun = inside.m.fun;
      if (fun === 'tune' && g.play < G.tuneLen(g, inside.placed)) { const hz = G.tunePlay(g, inside.placed, dt); if (hz) beep(hz, 0.4, 'triangle', 0.1); }
      else if (fun === 'tune') g.lit = -1;
      // the rabbit stays put for about as long as this player needs to type a word, and waits once they have begun
      if (fun === 'pop' && !CH.buf && (g.wait += dt) > (g.labels[g.hole] || 'abcdef').length / (Math.min(8, Math.max(0.4, P.cps || 1.2)) * 0.6) + 4) { g.hole = (g.hole + 1 + ((Math.random() * 3) | 0)) % 4; g.wait = 0; }
    }
    if (inside.m.game === 'order' && !inside.job) {
      for (const k in g.open) g.open[k] = Math.max(0, g.open[k] - dt); // boxes close again after a look
      if (inside.m.fun === 'boxes' && inside.placed < 6) g.intro = Math.min(G.boxIntroLen(g), g.intro + dt); // shown, boxed, then shuffled
      if (inside.m.fun === 'belt' && engaged) {
        // The belt gives time to spot a thing at this player's own speed while it is in sight, and hurries otherwise.
        // It stands still from the first letter typed until the word is done: nothing rolls away mid-word.
        const left = [0, 1, 2, 3, 4, 5].filter(i => !(inside.mask >> i & 1)), vis = left.filter(i => G.beltX(g, i) >= 0);
        const len = (g.labels[inside.want] || 'abcdefgh').length, cross = len / (Math.min(8, Math.max(0.4, P.cps || 1.2)) * 0.6) + 5;
        if (!CH.buf) g.belt += (vis.includes(inside.want) ? 3 / cross : 2.2) * dt;
        const key = left.filter(i => G.beltX(g, i) >= 0).join();
        if (key !== g.vis) { g.vis = key; if (CH.opts) { g.keep = [CH.buf, CH.clean]; CH.opts = null; } } // deal again: something rolled in or out
      }
    }
    const ix = walk ? (held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0) : 0, iy = walk ? (held.has('ArrowDown') ? 1 : 0) - (held.has('ArrowUp') ? 1 : 0) : 0;
    inside.x = Math.min(0.97, Math.max(0.04, inside.x + ix * 0.4 * dt));
    if (inside.m.game === 'home') { // walking through the doorway leads to the other room
      if (inside.room === 0 && inside.x <= 0.045 && ix < 0) { inside.room = 1; inside.x = 0.9; }
      else if (inside.room === 1 && inside.x >= 0.965 && ix > 0) { inside.room = 0; inside.x = 0.1; }
    }
    inside.y = Math.min(1, Math.max(0, inside.y + iy * 1.3 * dt));
    if (ix) me.face = ix;
    inside.walk = !!(ix || iy);
    if (inside.m.game === 'maze' && !inside.job && inside.placed < 6) { // everyone in the maze shares what they have found
      for (const o of matesHere(now)) {
        if (G.mergeSeen(g, o.seenStr) && !g.hasKey) { g.hasKey = true; sfx.win(); toast(`🗝️ ${o.name || 'A friend'} found the key! The locked door will open for you too.`, 'gold'); if (CH.opts) CH.opts = null; }
      }
    }
    if (!walk && inside.m.game === 'maze' && g.path.length) { // walk the corridor to the next fork
      const tx = g.path[0] % g.mz.w, ty = (g.path[0] / g.mz.w) | 0, ax = tx - g.px, ay = ty - g.py, L = Math.hypot(ax, ay), s = 5 * dt;
      if (L <= s) {
        const c = g.path.shift(); g.px = tx; g.py = ty; g.walked[c] = 1;
        if (c === g.mz.key && !g.hasKey) { g.hasKey = true; sfx.win(); toast('🗝️ You found the key! Now the locked door will open.', 'gold'); }
        G.reveal(g, c);
        if (!g.path.length && g.cell === g.mz.goal && inside.placed < 6) { inside.mask = 63; inside.placed = 6; net.toHost('done', { site: -1, clean: true, boss: false, n: 1, job: 0, room: roomKey(inside.id), all: true }); }
      }
      else { g.px += ax / L * s; g.py += ay / L * s; if (ax) me.face = ax > 0 ? 1 : -1; }
      inside.walk = true;
    } else if (!walk && inside.m.game === 'run') {
      const gap = G.runStop(inside.placed) - g.rx, s = 420 * dt;
      g.rx += Math.abs(gap) <= s ? gap : Math.sign(gap) * s;
      inside.walk = Math.abs(gap) > 1; me.face = 1;
      // The one to beat runs only while there is something to type, at a pace set by this player's own speed.
      g.ly += (g.lane - g.ly) * Math.min(1, dt * 14); // hop across to the chosen lane
      if (CH.opts && g.col !== inside.placed) { CH.opts = null; $('prompt').innerHTML = ''; } // a teammate cleared this stop: deal the next one
      const rival = inside.m.rival;
      g.racing = !!rival && !g.lost && inside.placed < 6 && !!engaged && !!CH.opts;
      g.rest = Math.max(0, g.rest - dt);
      if (g.racing && !g.rest) {
        g.raced = true;
        const len = Math.min(...CH.opts.filter(o => !o.long).map(o => o.text.length));
        // P.ease slows the other runner down after each race it wins, and speeds it up a little after each one it loses.
        g.vx += 280 / ((len / (Math.min(8, Math.max(0.4, P.cps || 1.2)) * 0.7) + 3) * (1 + (P.ease || 0))) * dt;
        if (g.vx >= G.runStop(6)) { g.vx = G.runStop(6) + 50; g.lost = true; P.ease = Math.min(2, (P.ease || 0) + 0.3); toast(`${rival[0]} ${rival[1]} got there first! Keep going and finish the race. Next time will be a bit easier.`); }
      }
    }
  }
  if (P.quest?.items && !inside && !P.quest.carry && !P.hand && !myCarry() && !myGift()) { // walking over one picks it up
    const n = P.quest.items.findIndex(([x, y]) => Math.hypot(x - me.x, y - me.y) < 30);
    if (n >= 0) { P.quest.items.splice(n, 1); P.quest.carry = true; sfx.load(); S.saveProfile(P); }
  }
  if (auto && !dx && !dy) {
    const ax = auto.x - me.x, ay = auto.y - me.y, d = Math.hypot(ax, ay);
    if (d < (auto.job ? 40 : auto.path?.length ? 30 : 8)) auto = auto.path?.length ? { ...auto.path.shift(), path: auto.path, run: true } : null; else { dx = ax / d; dy = ay / d; }
  }
  me.walk = !!(dx || dy);
  if (me.walk) {
    const len = Math.hypot(dx, dy), sp = (now < bootsUntil ? 360 : 240) * (auto ? (auto.run ? 3.4 : 1) : running ? 1.7 : 1) * (me.stumble > 0 ? 0.3 : 1) * (me.boat ? 0.6 : 1);
    const nx = me.x + dx / len * sp * dt, ny = me.y + dy / len * sp * dt;
    if (walkable(nx, ny, st.d)) { me.x = nx; me.y = ny; }
    else if (walkable(nx, me.y, st.d)) me.x = nx;
    else if (walkable(me.x, ny, st.d)) me.y = ny;
    else auto = null;
    if (!walkable(nx, ny, st.d) && now - nagAt > 12000) { nagAt = now; toast('🔒 That land is locked. Finish this neighborhood to open more of the city.'); npc('locked'); }
    if (Math.abs(dx) > 0.1) me.face = dx > 0 ? 1 : -1;
  }
  me.stumble = Math.max(0, me.stumble - dt);
  if (!walkable(me.x, me.y, st.d)) { const D = district(st.d); me.x = D.cx; me.y = D.cy + 45; } // the city changed under us
  const wasBoat = me.boat;
  me.boat = onRiver(me.x, me.y, st.d);
  if (me.boat && !wasBoat) tip('river');
  if (auto?.job) { const j = st.jobs.find(x => x.id === auto.job); if (j) { auto.x = j.px; auto.y = j.py; } else auto = null; }
  for (const o of others.values()) {
    o.x += (o.tx - o.x) * Math.min(1, dt * 12); o.y += (o.ty - o.y) * Math.min(1, dt * 12);
    if (o.in) { // inside a building: glide between the positions that arrive ten times a second
      const dx = (o.tix || 0) - (o.ix || 0), dy = (o.tiy || 0) - (o.iy || 0);
      o.ix = (o.ix || 0) + dx * Math.min(1, dt * 10); o.iy = (o.iy || 0) + dy * Math.min(1, dt * 10);
      o.walk = Math.abs(dx) + Math.abs(dy) > 4; if (Math.abs(dx) > 2) o.face = dx > 0 ? 1 : -1;
    }
    o.stumble = Math.max(0, o.stumble - dt);
  }

  // pick-ups
  for (const it of st.items) {
    if (Math.hypot(it.x - me.x, it.y - me.y) < 34 && !asked.has(it.id)) { asked.add(it.id); net.toHost('grab', { id: it.id }); }
  }
  if (st.boss) { if (st.boss.hp < lastBossHp) bossHit = 0.25; lastBossHp = st.boss.hp; } else lastBossHp = 0;
  bossHit = Math.max(0, bossHit - dt);

  const modal = document.querySelector('.screen:not(.hidden)');
  const zone = modal ? -1 : updatePrompt();
  if (!modal && !busy() && P.drillDue) offerDrill();
  else if (!modal && !busy() && !P.quest && P.loads >= 12 && P.loads - (P.questAt ?? -99) >= ERRAND_EVERY) offerErrand();
  if (P.quest && !inside && errandLeft().some(id => !roomDone(roomKey(id)) || special(...id.split(':').map(Number)))) P.quest = null; // the city changed: that errand is off
  if (!modal) greet();

  for (let i = fx.length - 1; i >= 0; i--) {
    const f = fx[i];
    f.x += f.vx * dt; f.y += f.vy * dt; if (f.g) f.vy += f.g * dt;
    if ((f.life -= dt) <= 0) fx.splice(i, 1);
  }
  checkRestart();
  // who carries what
  const mine = myCarry();
  me.carry = inside?.hand ? inside.hand.e : P.hand ? P.hand.e : myGift() ? st.gifts[myGift()][2] : gatherCarry() ? gatherCarry() : mine ? propOf(mine).e : '';
  for (const o of others.values()) { const id = carriedBy(o.id); const gf = giftHeldBy(o.id); o.carry = id ? propOf(id).e : gf ? st.gifts[gf][2] : o.bag || ''; }
  if (inside && inside.keeping && inside.keeping !== mine) inside.keeping = '';
  if (mine && mine !== inside?.keeping && P.home.some(it => it.id === mine)) { P.home = P.home.filter(it => it.id !== mine); S.saveProfile(P); } // picked up from the house
  cam.x += (me.x - cam.x) * Math.min(1, dt * 6);
  cam.y += (me.y - 50 + $('panel').offsetHeight / 2 - cam.y) * Math.min(1, dt * 6);
  if (inside) {
    updateKb(nextKey());
    const drawMe = (x, y) => drawPlayer(ctx, { ...me, boat: false, walk: inside.walk }, x, y, now / 1000);
    const job = inside.job && st.jobs.find(j => j.id === inside.job);
    const mates = matesHere(now); // others in this same building, doing the same thing
    const colorOf = o => COLORS[o.color % COLORS.length];
    const drawMate = (o, x, y) => drawPlayer(ctx, { ...o, boat: false }, x, y, now / 1000);
    if (job || inside.m.game !== 'furnish') G.drawGame(ctx, { w: vw, h: vh, ph: $('panel').offsetHeight, t: now / 1000, m: inside.m, g: inside.g, placed: inside.placed, pop: inside.pop, opts: CH.opts ? CH.opts.map(o => o.id) : [], job, out: inside.out, nearF: inside.nearF, x: inside.x, y: inside.y, drawMe, mates, drawMate, mask: inside.mask, want: inside.want, colorOf, team: st.team, meId: net.selfId, roomKey: roomKey(inside.id), home: P.home, nearItem: inside.nearItem, carry: me.carry, roomNo: inside.room | 0, trashX: TRASH_X, trashNear: trashNear(), nearArc: inside.nearArc, arcades: ARCADES.map((k, i) => ({ x: ARC_X[i], icon: Arcade.GAMES[k][0], name: Arcade.GAMES[k][1], color: Arcade.GAMES[k][2] })), fxAge: (now - (inside.fxAt || 0)) / 1000, coinFx: (inside.coinFx || []).map(c => ({ id: c.id, n: c.n, age: (now - c.at) / 1000 })) });
    else drawInterior(ctx, { w: vw, h: vh, ph: $('panel').offsetHeight, t: now / 1000, m: inside.m, placed: inside.placed, pop: inside.pop, x: inside.x, y: inside.y, near: inside.near, talk: inside.talk, wig: inside.wig, drawMe, mates, drawMate, mask: inside.mask, want: inside.want, last: inside.last, colorOf, perm: inside.perm, peek: inside.peek });
    updateHud(now);
    return;
  }
  draw(ctx, {
    w: vw, h: vh, cam, st, t: now / 1000, me, others: liveOthers(now).filter(o => !o.inside), all: liveOthers(now),
    door: doorId, roomDone: id => roomDone(roomKey(id)),
    nearProp, special, shopAt: shopOf, shopKinds: SHOP_KINDS,
    gifts: Object.entries(st.gifts || {}).filter(([, g]) => !g[3]).map(([id, g]) => ({ x: g[0], y: g[1], e: g[2], near: !inside && !myCarry() && !P.hand && !myGift() && id === giftNear() })),
    loot: P.quest?.items && !inside ? P.quest.items.map(([x, y]) => ({ x, y, e: ERRANDS[P.quest.k].icon })) : [],
    marks: P.quest ? new Map(errandLeft().map(id => [id, ERRANDS[P.quest.k].icon])) : null,
    zone, job: curJob, weak: st.boss ? S.weakKeys(P, 4) : [], bossHit, fx,
  });
  updateKb(T.p ? T.p.text[T.pos] : null);
  updateHud(now);
}

// ---------- input ----------
addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  if (mode === 'start' || mode === 'lobby') return;
  if (e.target?.tagName === 'INPUT' && e.target.type !== 'checkbox' && e.target.type !== 'range') return; // typing a share code
  const ch = charOf(e);
  if (Arcade.on()) { // an arcade game has the keyboard
    if (e.key === 'Tab') closeArcade(); else if (e.key === 'Enter') { if (Arcade.isOver() && payArcade()) { Arcade.enter(); $('arcBest').textContent = $('arcBest').textContent.replace(/You have 🪙 \d+/, `You have 🪙 ${P.coins}`); } } else if (ch) Arcade.key(ch);
    e.preventDefault(); return;
  }
  if (LT.on) { // a letter being written has the keyboard
    if (e.key === 'Tab') { closeLetter(false); e.preventDefault(); } else if (ch) { e.preventDefault(); typeChar(ch); }
    return;
  }
  if (DR.on) { // tricky-key practice has the keyboard
    if (e.key === 'Tab') { endDrill(false); e.preventDefault(); } else if (ch) { e.preventDefault(); typeChar(ch); }
    return;
  }
  if (document.querySelector('.screen:not(.hidden)')) return;
  if (e.key.startsWith('Arrow') && inside && !inside.job && inside.m.game === 'maze') { // back along a corridor already walked: no typing needed
    const d = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].indexOf(e.key), o = CH.opts?.find(x => x.id === d);
    if (o?.free) { sfx.key(); mazeGo(d); } else if (o && !CH.buf) $('hint').textContent = 'That way is new: type its word to go there.  (Tab to quit)';
    e.preventDefault(); return;
  }
  if (e.key.startsWith('Arrow')) {
    // the same arrow tapped twice quickly: run for as long as an arrow stays down
    const at = performance.now();
    if (!e.repeat) { if (e.key === tapKey && at - tapAt < 320) running = true; tapKey = e.key; tapAt = at; }
    held.add(e.key); auto = null; e.preventDefault(); return;
  }
  // Tab stops typing; Tab or Q goes back outside. Esc is not used: it belongs to the browser, for leaving full screen.
  if (e.key === 'Tab') { if (engaged) stopTyping(); else if (inside) leaveBuilding(); e.preventDefault(); return; }
  if (inside && !engaged && ch && ch.toLowerCase() === 'q') { leaveBuilding(); e.preventDefault(); return; }
  if (e.key === 'Enter') { pressEnter(); e.preventDefault(); return; }
  if (!inside && !engaged && ch && ch.toLowerCase() === 'h') { goHome(); e.preventDefault(); return; }
  if (e.key === 'Backspace') { e.preventDefault(); return; }
  if (ch) { e.preventDefault(); CH.opts ? typeChoice(ch) : typeChar(ch); }
});
// Esc leaves full screen. The browser does that by itself and normally never even
// reports the key; if it does reach the page, full screen is still on, so end it here.
addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}, true);
let tapKey = '', tapAt = 0, running = false;
addEventListener('keyup', e => { held.delete(e.key); if (![...held].some(k => k.startsWith('Arrow'))) running = false; });
addEventListener('blur', () => held.clear());

// ---------- wardrobe and grown-ups ----------
function openWardrobe() {
  const list = $('wearlist'); list.innerHTML = '';
  for (const [slot, title] of [['hat', 'Hats'], ['tool', 'Tools'], ['pet', 'Pets'], ['ride', 'Rides']]) {
    const h = document.createElement('h3'); h.textContent = title; list.appendChild(h);
    const grid = document.createElement('div'); grid.className = 'items';
    for (const it of S.ITEMS.filter(i => i.slot === slot)) {
      const ok = S.owns(P, it);
      const b = document.createElement('button');
      b.className = 'item' + (ok ? '' : ' locked') + (P.wear[slot] === it.id ? ' sel' : '');
      const e = document.createElement('span'); e.className = 'e'; e.textContent = ok ? (it.e || (slot === 'hat' ? '⛑️' : '–')) : '🔒';
      const t = document.createElement('span'); t.textContent = it.name;
      const sm = document.createElement('small'); sm.textContent = ok ? '' : `🪙 ${it.price} at a ${SHOP_KINDS[slot].title}`; t.appendChild(sm);
      b.append(e, t);
      if (ok) b.onclick = () => { P.wear[slot] = it.id; S.saveProfile(P); sendProfile(); openWardrobe(); };
      grid.appendChild(b);
    }
    list.appendChild(grid);
  }
  $('wear').classList.remove('hidden');
}
function openAdult() {
  const sel = $('aStep'); sel.innerHTML = '';
  for (let i = 0; i <= S.MAX_STEP; i++) {
    const o = document.createElement('option'); o.value = i;
    o.textContent = `${i + 1}. ${S.stepName(i)}` + (i < S.STAGES.length ? ` (${S.STAGES[i].keys.toUpperCase()})` : '');
    sel.appendChild(o);
  }
  sel.value = P.step; $('aPacing').checked = P.pacing; $('aGuide').checked = P.guide;
  $('aRoom').value = new URLSearchParams(location.hash.slice(1)).get('room') || crewWord();
  const weak = S.weakKeys(P, 6).map(k => (k === ' ' ? 'space' : k.toUpperCase())).join(' ');
  $('aStats').textContent = `Loads delivered: ${P.loads} · three-star lessons: ${P.stars3} · best clean streak: ${P.bestStreak} · days played: ${P.days} · ` +
    `progress to next step: ${P.credits}/${S.creditsNeeded(P)}` + (weak ? ` · keys to work on: ${weak}` : '');
  $('adult').classList.remove('hidden');
}
// Clicking the shields or the coins in the bar puts a shield or three coins down just behind the player, for a teammate to walk over and pick up.
function putDown(t) {
  if (mode !== 'game' || inside || (t ? P.coins < 3 : !P.shields)) { if (t && mode === 'game' && !inside) toast('🪙 You need 3 coins to put some down.'); return; }
  let x = me.x - me.face * 48, y = me.y;
  if (!walkable(x, y, st.d)) x = me.x + me.face * 48;
  if (!walkable(x, y, st.d)) return;
  if (t) P.coins -= 3; else P.shields--;
  S.saveProfile(P); hudAt = 0;
  net.toHost('give', { x, y, t }); t ? sfx.coin() : sfx.load();
  toast(t ? '🪙 You put 3 coins down. A teammate can walk over them to pick them up.' : '🛡️ You put a shield down. A teammate can walk over it to pick it up.');
}
$('pwShield').onclick = () => putDown(0);
$('pwCoin').onclick = () => putDown(1);
$('btnFull').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); else goFull();
};
$('btnWear').onclick = openWardrobe;
$('btnAdult').onclick = openAdult;
$('crew').onclick = () => { crewOpen($('crewPop').classList.contains('hidden')); $('crew').blur(); };
addEventListener('pointerdown', e => { if (!$('crewWrap').contains(e.target)) crewOpen(false); }, true);
$('btnKeys').onclick = () => {
  let layout = P.layout;
  layoutButtons($('kLayouts'), () => layout, l => { layout = l; });
  $('kGo').onclick = () => {
    if (layout !== P.layout) { S.switchLayout(P, layout); S.saveProfile(P); location.reload(); }
    else $('keys').classList.add('hidden');
  };
  $('kRetest').onclick = () => { S.switchLayout(P, layout); P.placed = false; S.saveProfile(P); location.reload(); };
  $('keys').classList.remove('hidden');
};
$('partyGo').onclick = () => { $('party').classList.add('hidden'); $('partyGo').blur(); };
$('partyStay').onclick = () => { // not ready for new keys yet: back to the level just finished, to be asked again later
  P.step = Math.max(0, P.step - 1); P.credits = 0; P.fresh = 0;
  if (P.day.promos > 0) P.day.promos--;
  S.saveProfile(P); stopTyping();
  $('party').classList.add('hidden'); $('partyStay').blur();
  toast(`Staying on level ${P.step + 1}: ${S.stepName(P.step)}. You will be asked again after a few more good lessons.`);
};
// Volume: the speaker button opens a slider under it; all the way down is mute.
// The grown-ups panel has the same slider, and the two stay in step.
function showVol() {
  const v = P.sound ? P.vol : 0;
  $('vol').value = v; $('volQuick').value = v;
  $('volPct').textContent = Math.round(v * 100) + '%';
  $('btnSound').textContent = v ? (v < 0.5 ? '🔉' : '🔊') : '🔇';
}
function setVol(v) {
  P.vol = v; P.sound = v > 0; P.volSet = true;
  S.saveProfile(P); showVol();
  if (!v) window.speechSynthesis?.cancel();
}
function volOpen(open) {
  $('volPop').classList.toggle('hidden', !open);
  $('btnSound').setAttribute('aria-expanded', open);
}
for (const id of ['vol', 'volQuick']) {
  $(id).oninput = e => setVol(+e.target.value);
  $(id).onchange = e => { sfx.load(); e.target.blur(); }; // a sample at the new volume; blur so typing goes back to the game
}
showVol();
addEventListener('pointerdown', e => { if (!$('soundWrap').contains(e.target)) volOpen(false); }, true);
$('btnSound').onclick = () => { volOpen($('volPop').classList.contains('hidden')); $('btnSound').blur(); };
$('aStep').onchange = e => { P.step = +e.target.value; P.credits = 0; P.fresh = 12; P.lesson = { n: 0, hit: 0, miss: 0 }; stopTyping(); S.saveProfile(P); };
$('aPacing').onchange = e => { P.pacing = e.target.checked; S.saveProfile(P); };
$('aGuide').onchange = e => { P.guide = e.target.checked; S.saveProfile(P); };
$('aDebug').onclick = () => {
  const out = $('aDebugOut'); out.value = debugInfo(); out.classList.remove('hidden'); out.select();
  navigator.clipboard?.writeText(out.value).then(() => toast('Debug info copied.'), () => {});
};
$('aJoin').onclick = () => { setCrew($('aRoom').value.trim()); dropHashRoom(); reloadInPlace(); };
$('aMake').onclick = () => { $('aRoom').value = makeCode(); };
$('aRestart').onclick = () => {
  const n = net.order.length;
  if (!confirm(n > 1 ? `Start the whole city over? Everything built will be erased. All ${n} builders here have to agree.` : 'Start the whole city over? Everything built will be erased.')) return;
  net.toHost('vote', { start: true });
  $('adult').classList.add('hidden');
};
$('aRetest').onclick = () => { P.placed = false; S.saveProfile(P); location.reload(); };
$('aReset').onclick = () => { if (confirm('Erase this player\'s progress on this device?')) { S.resetProfile(); location.reload(); } };
document.querySelectorAll('.screen .close').forEach(b => { b.onclick = () => { b.closest('.screen').classList.add('hidden'); b.blur(); }; });
document.querySelectorAll('#hud button').forEach(b => b.addEventListener('click', () => b.blur()));

$('updateGo').onclick = reloadInPlace;
initStart();
// Coming back from an update (or a move to another room): skip the start screen,
// but ask for one click before walking back in. A browser only allows full
// screen from a click or key press, and the reload dropped out of it.
let resume = false;
try { resume = !!sessionStorage.getItem('qq.resume'); sessionStorage.removeItem('qq.resume'); } catch { /* ignore */ }
if (resume && P.name && P.placed) {
  $('start').classList.add('hidden');
  const saved = loadWorlds(), id = P.pos?.w && saved[P.pos.w] ? P.pos.w : Object.keys(saved).sort((a, b) => saved[b].at - saved[a].at)[0];
  const el = $('lobbyBody'); el.innerHTML = '';
  const add = (tag, text, cls) => { const x = document.createElement(tag); x.textContent = text; if (cls) x.className = cls; el.appendChild(x); return x; };
  add('h2', `🏙️ ${saved[id]?.name || 'Your city'}`);
  add('p', 'All set. Join to carry on where you left off.', 'sub');
  const join = add('button', 'Join ▶', 'primary');
  join.onclick = () => { goFull(); startGame(); };
  $('lobby').classList.remove('hidden');
  join.focus();
}
if (P.name || resume) lookAhead(); // a returning player: start looking for the city right away
window.__qq = { goHome, errand: k => offerErrand(k), ERRANDS, letter: id => startLetter(id), P, get inside() { return inside; }, get st() { return st; }, get net() { return net; }, me, T, CH, G, enter: id => enterBuilding(id), get engaged() { return engaged; }, get redo() { return redo; }, get host() { return host; }, others, roomKeyOf, S, matesHere, get vote() { return st.vote; }, district, party }; // for debugging in the console
