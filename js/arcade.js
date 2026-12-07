// The arcade machines in the back room of a player's house: three small games
// played on their own canvas. All three lean on the player's tricky keys, speed
// up while the typing is right and slow down when it is wrong, so nobody is
// ever left behind by them.
//   beat: a tune scrolls in, one letter per note; the right key plays the note.
//         A tune played with no slips leads on to the next one, up to three.
//   rain: letters fall; type one to pop it before it lands.
//   pop:  words float up on balloons; type a whole word to pop it.
const W = 680, H = 360, LINE = 120;
// Three old tunes, as steps of the scale from C
const SONGS = [
  ['Ode to Joy', [2, 2, 3, 4, 4, 3, 2, 1, 0, 0, 1, 2, 2, 1, 1, 2, 2, 3, 4, 4, 3, 2, 1, 0, 0, 1, 2, 1, 0, 0]],
  ['Mary Had a Little Lamb', [2, 1, 0, 1, 2, 2, 2, 1, 1, 1, 2, 4, 4, 2, 1, 0, 1, 2, 2, 2, 2, 1, 1, 2, 1, 0]],
  ['Twinkle, Twinkle, Little Star', [0, 0, 4, 4, 5, 5, 4, 3, 3, 2, 2, 1, 1, 0, 4, 4, 3, 3, 2, 2, 1, 4, 4, 3, 3, 2, 2, 1, 0, 0, 4, 4, 5, 5, 4, 3, 3, 2, 2, 1, 1, 0]],
];
const FREQ = [262, 294, 330, 349, 392, 440];
const tune = k => SONGS[k][1].map((n, i) => ({ n, c: letter(), x: 320 + i * 112 }));
export const GAMES = { beat: ['🎵', 'Key Beat', '#e5484d'], rain: ['🌧️', 'Letter Rain', '#2f7de1'], pop: ['🎈', 'Balloon Pop', '#2fae66'] };
let A = null;
const rnd = a => a[(Math.random() * a.length) | 0];
const letter = () => (A.o.hard.length && Math.random() < 0.65 ? rnd(A.o.hard) : rnd(A.o.easy));

export const on = () => !!A;
/** o: { hard, easy (letters), words, beep(freq, dur, type, vol), onKey(letter, ok), onEnd(kind, score) -> best } */
export function start(kind, cv, o) {
  cv.width = W; cv.height = H;
  A = { kind, cv, ctx: cv.getContext('2d'), o, last: performance.now() };
  reset();
  requestAnimationFrame(loop);
}
export function stop() { A = null; }
function reset() {
  Object.assign(A, { t: 0, score: 0, hits: 0, miss: 0, speed: 1, over: false, best: 0, flash: 0, bad: 0, items: [], spawn: 0, buf: '', hearts: 5, left: 60, song: 0, note: 0, next: 0 });
  if (A.kind === 'beat') A.items = tune(0);
}
/** Enter: play again once a game is over. */
export function enter() { if (A && A.over) reset(); }
export const isOver = () => !!A && A.over;
function hit() { A.hits++; A.speed = Math.min(2.6, A.speed + 0.05); A.flash = 0.15; }
function slip(want) {
  A.miss++; A.speed = Math.max(0.6, A.speed * (A.kind === 'beat' ? 0.82 : 0.92)); A.bad = 0.25; // a slip costs a little speed
  A.o.beep(150, 0.15, 'sawtooth', 0.06);
  if (want) A.o.onKey(want, false);
}
export function key(ch) {
  if (!A || A.over || ch === ' ') return;
  ch = ch.toLowerCase();
  if (A.kind === 'beat') {
    const f = A.items[0];
    if (!f || f.x > W - 20) return; // not on the screen yet
    if (ch !== f.c) return slip(f.c);
    A.items.shift(); hit(); A.score++; A.note++;
    A.o.beep(FREQ[f.n], 0.4, 'triangle', 0.13); A.o.onKey(ch, true);
  } else if (A.kind === 'rain') {
    const low = A.items.filter(d => d.c === ch).sort((a, b) => b.y - a.y)[0];
    if (!low) return slip(null);
    A.items.splice(A.items.indexOf(low), 1); hit(); A.score++;
    A.o.beep(500 + Math.random() * 300, 0.1, 'triangle', 0.08); A.o.onKey(ch, true);
  } else {
    const next = A.buf + ch, live = A.items.filter(b => b.w.startsWith(next));
    if (!live.length) { const cur = A.items.filter(b => b.w.startsWith(A.buf)); return slip(A.buf && cur.length === 1 ? cur[0].w[A.buf.length] : null); }
    A.buf = next; A.o.onKey(ch, true); A.o.beep(640, 0.04, 'triangle', 0.04);
    const done = live.find(b => b.w === next);
    if (done) { A.items.splice(A.items.indexOf(done), 1); A.buf = ''; hit(); A.score += done.w.length; A.o.beep(880, 0.12, 'sine', 0.1); }
  }
}
function finish() {
  A.over = true;
  if (A.kind === 'beat') A.score = Math.round(A.hits / Math.max(1, A.t) * 60); // notes a minute
  A.best = A.o.onEnd(A.kind, A.score);
  [523, 659, 784, 1047].forEach((f, i) => A.o.beep(f, 0.16, 'triangle', 0.09, i * 0.1));
}
function update(dt) {
  A.t += dt; A.flash = Math.max(0, A.flash - dt); A.bad = Math.max(0, A.bad - dt);
  if (A.kind === 'beat') {
    const f = A.items[0];
    if (!f) { // the tune is over: no slips at all earns the next one
      if (A.miss || A.song >= SONGS.length - 1) return finish();
      A.song++; A.note = 0; A.next = 2.5; A.items = tune(A.song);
      [784, 988, 1175].forEach((q, i) => A.o.beep(q, 0.14, 'triangle', 0.09, i * 0.09));
      return;
    }
    if (A.next > 0) { A.next -= dt; return; }
    if (f.x > LINE) { const dx = Math.min(f.x - LINE, 95 * A.speed * dt); for (const n of A.items) n.x -= dx; }
    else A.speed = Math.max(0.6, A.speed - 0.3 * dt); // the tune waits for the note, and the tempo sags
    return;
  }
  A.left -= dt; A.spawn -= dt;
  if (A.kind === 'rain') {
    if (A.spawn <= 0) { A.items.push({ c: letter(), x: 40 + Math.random() * (W - 80), y: 40 }); A.spawn = 1.5 / A.speed; }
    for (const d of A.items) d.y += 36 * A.speed * dt;
    for (const d of A.items.filter(d => d.y > H - 36)) { A.items.splice(A.items.indexOf(d), 1); A.hearts--; A.speed = Math.max(0.6, A.speed * 0.85); A.bad = 0.3; A.o.beep(180, 0.2, 'sawtooth', 0.05); }
    if (A.hearts <= 0 || A.left <= 0) finish();
  } else {
    if (A.spawn <= 0 || !A.items.length) {
      let w = '';
      for (let k = 0; k < 12 && !w; k++) { const c = rnd(A.o.words); if (!A.items.some(b => b.w.startsWith(c) || c.startsWith(b.w))) w = c; }
      if (w) A.items.push({ w, x: 70 + Math.random() * (W - 140), y: H + 10, hue: (Math.random() * 360) | 0 });
      A.spawn = 3.4 / A.speed;
    }
    for (const b of A.items) b.y -= 24 * A.speed * dt;
    for (const b of A.items.filter(b => b.y < 30)) { A.items.splice(A.items.indexOf(b), 1); if (A.buf && b.w.startsWith(A.buf)) A.buf = ''; A.speed = Math.max(0.6, A.speed * 0.9); }
    if (A.left <= 0) finish();
  }
}
function draw() {
  const c = A.ctx, [icon, name, color] = GAMES[A.kind], mono = 'ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, monospace';
  c.fillStyle = A.bad > 0 ? '#3a1622' : '#1b1530'; c.fillRect(0, 0, W, H);
  c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillStyle = '#fff'; c.font = '800 18px system-ui';
  c.fillText(`${icon} ${name}`, 14, 20);
  c.textAlign = 'right';
  c.fillText(A.kind === 'beat' ? `song ${A.song + 1} of ${SONGS.length}   ♪ ${A.note} of ${SONGS[A.song][1].length}` : `score ${A.score}   ${A.kind === 'rain' ? '💧'.repeat(Math.max(0, A.hearts)) + '   ' : ''}${Math.max(0, Math.ceil(A.left))}s`, W - 14, 20);
  // the tempo: it climbs with every right key
  c.fillStyle = '#ffffff22'; c.fillRect(W / 2 - 90, 13, 180, 14);
  c.fillStyle = color; c.fillRect(W / 2 - 90, 13, 180 * (A.speed - 0.6) / 2, 14);
  c.fillStyle = '#fff'; c.font = '800 11px system-ui'; c.textAlign = 'center'; c.fillText(`SPEED ×${A.speed.toFixed(1)}`, W / 2, 21);
  if (A.kind === 'beat') {
    const y0 = 110, gap = 34;
    c.strokeStyle = '#ffffff33'; c.lineWidth = 2;
    for (let k = 0; k < 5; k++) { c.beginPath(); c.moveTo(0, y0 + k * gap); c.lineTo(W, y0 + k * gap); c.stroke(); }
    c.strokeStyle = A.flash > 0 ? '#ffd23d' : color; c.lineWidth = 6; c.beginPath(); c.moveTo(LINE, y0 - 24); c.lineTo(LINE, y0 + 4 * gap + 24); c.stroke();
    A.items.forEach((n, i) => {
      if (n.x > W + 30) return;
      const y = y0 + (4 - n.n) * gap;
      c.fillStyle = i === 0 ? '#ffe08a' : '#fff'; c.beginPath(); c.arc(n.x, y, 24, 0, 7); c.fill();
      c.fillStyle = '#1b1530'; c.font = `800 26px ${mono}`; c.textAlign = 'center'; c.fillText(n.c.toUpperCase(), n.x, y + 1);
    });
    c.fillStyle = '#ffffffaa'; c.font = '600 15px system-ui'; c.textAlign = 'center';
    c.fillText(`${SONGS[A.song][0]}: play it with no slips to hear the next song.`, W / 2, H - 40);
    if (A.next > 0) { c.fillStyle = '#ffd23d'; c.font = '800 30px system-ui'; c.fillText(`⭐ Perfect! Next: ${SONGS[A.song][0]}`, W / 2, 62); }
  } else if (A.kind === 'rain') {
    c.fillStyle = '#2c3f66'; c.fillRect(0, H - 30, W, 30);
    for (const d of A.items) {
      c.fillStyle = A.o.hard.includes(d.c) ? '#ffd23d' : '#9fd0ff'; c.beginPath(); c.arc(d.x, d.y, 20, 0, 7); c.fill();
      c.fillStyle = '#1b1530'; c.font = `800 22px ${mono}`; c.textAlign = 'center'; c.fillText(d.c.toUpperCase(), d.x, d.y + 1);
    }
  } else {
    for (const b of A.items) {
      const live = A.buf && b.w.startsWith(A.buf), tw = b.w.length * 15 + 26;
      c.strokeStyle = '#ffffff55'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(b.x, b.y + 22); c.lineTo(b.x, b.y + 54); c.stroke();
      c.fillStyle = `hsl(${b.hue} 75% ${live ? 72 : 60}%)`; c.beginPath(); c.ellipse(b.x, b.y, tw / 2, 24, 0, 0, 7); c.fill();
      c.font = `800 22px ${mono}`; c.textAlign = 'left';
      const x0 = b.x - b.w.length * 6.6;
      [...b.w].forEach((ch, i) => { c.fillStyle = live && i < A.buf.length ? '#fff' : '#1b1530'; c.fillText(ch, x0 + i * 13.2, b.y + 1); });
    }
  }
  // always on show: how to get out
  c.font = '700 14px system-ui'; c.textAlign = 'right'; c.fillStyle = '#ffffffcc';
  c.fillText('Press Tab to quit', W - 14, H - 14);
  if (A.over) {
    c.fillStyle = '#1b1530dd'; c.fillRect(0, 0, W, H);
    c.fillStyle = '#fff'; c.textAlign = 'center'; c.font = '800 34px system-ui';
    c.fillText(A.kind === 'beat' ? `${A.score} notes a minute!` : `Score: ${A.score}`, W / 2, H / 2 - 40);
    c.font = '700 20px system-ui'; c.fillStyle = A.score >= A.best ? '#ffd23d' : '#ffffffcc';
    c.fillText(A.score >= A.best ? '⭐ A new best!' : `Your best: ${A.best}`, W / 2, H / 2 + 6);
    const all = A.hits + A.miss;
    c.fillStyle = '#ffffffcc'; c.font = '600 16px system-ui';
    if (A.kind === 'beat') c.fillText(A.miss ? 'Play a song with no slips and the next song comes on.' : '🏆 All three songs with no slips!', W / 2, H / 2 + 82);
    c.fillText(`${all ? Math.round(A.hits / all * 100) : 100}% of your keys were right.   Press Enter to play again for 🪙 1, or Tab to quit.`, W / 2, H / 2 + 50);
  }
}
function loop(now) {
  if (!A) return;
  const dt = Math.min(0.05, (now - A.last) / 1000); A.last = now;
  if (!A.over) update(dt);
  if (A) { draw(); requestAnimationFrame(loop); }
}
export const state = () => A; // for debugging in the console
