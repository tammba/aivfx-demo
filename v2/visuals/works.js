// Плеер работ для лендинга ai-vfx.com. Вырос из прототипа showreel/prototypes/time-strip.
// Всем управляет одно число: где мы на круге. Каждый кадр опорный и декодируется отдельно (WebCodecs),
// поэтому любой кадр так же близко, как следующий. Каталог — works.json (собирает tools/works/build.py),
// медиа лежит отдельно: его адрес страница передаёт в #m=….
const $ = i => document.getElementById(i), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), mod = (a, n) => ((a % n) + n) % n, mix = (a, b, t) => a + (b - a) * t, sm = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const spring = (x, resp = .4) => ({ x, v: 0, t: x, resp }); function step(s, dt) { const w = 2 * Math.PI / s.resp, n = Math.max(1, Math.ceil(dt / .008)), h = dt / n; for (let i = 0; i < n; i++) { s.v += (w * w * (s.t - s.x) - 2 * w * s.v) * h; s.x += s.v * h; } if (calm) { s.x = s.t; s.v = 0; } }
let noteT; function say(t, ms = 1400) { $('note').textContent = t; $('note').classList.add('on'); clearTimeout(noteT); if (ms) noteT = setTimeout(() => $('note').classList.remove('on'), ms); }

// ---------- откуда брать медиа: тот же сайт, localhost или поддомен ai-vfx.com; прочие адреса не принимаем
const hashParams = new URLSearchParams(location.hash.slice(1));
const maxQ = hashParams.get('q') || '';
const base = (() => { try { const m = hashParams.get('m'); if (!m) return null; const u = new URL(m, location.href), h = u.hostname; if (!/^https?:$/.test(u.protocol)) return null; if (u.origin === location.origin || h === 'localhost' || h === '127.0.0.1' || h === 'ai-vfx.com' || h.endsWith('.ai-vfx.com')) return u.href.replace(/\/?$/, '/'); } catch { } return null; })();
const cat = await fetch('works.json?v=11').then(r => r.json()).catch(() => null);
if (!cat || !base) { say('Медиа плеера не подключено', 0); if (parent !== window) parent.postMessage({ type: 'aivfx:works-error' }, location.origin === 'null' ? '*' : location.origin); throw new Error('works: no catalog or media base'); }

const TS = 30, SW = 320, SN = 32;   // TS — только шкала меток времени для декодера; SW, SN — ширина кадра и число кадров в листе превью
const shots = new Map(), film = []; let total = 0;
const sums = z => { const a = new Uint32Array(z.length + 1); for (let i = 0; i < z.length; i++) a[i + 1] = a[i] + z[i]; return a; };
for (const s of cat.shots) { s.s = total; s.e = total += s.n; s.hd = sums(s.hd); s.md = sums(s.md); s.sd = sums(s.sd); shots.set(s.id, s); film.push(s.id); }
const owner = new Int16Array(total).fill(-1); for (const s of shots.values()) owner.fill(s.id, s.s, s.e);

let queue = film.slice(), qi = 0, frame = 0, playing = !calm, filter = 'all', dir = 1, visible = false, raf = 0;
const cur = () => shots.get(queue[qi]);

// ---------- превью. Неподвижным плиткам ленты хватает одного кадра: они берутся из общего листа постеров.
// Лист из 32 кадров нужен только текущему шоту и его соседям: пока не раскодированы настоящие кадры и там, где декодера нет.
let posters = null, readySent = false, postersFailed = false;
const notifyReady = () => { if (!readySent) { readySent = true; if (parent !== window) parent.postMessage({ type: 'aivfx:works-ready' }, location.origin === 'null' ? '*' : location.origin); } };
fetch(base + cat.posters.file).then(r => r.ok ? r.blob() : Promise.reject()).then(createImageBitmap).then(b => { posters = b; drawn = ''; notifyReady(); }).catch(() => { postersFailed = true; });
const sheets = new Map(), SHEETS = 10; let sheetBusy = false;
async function fetchSheets() {
  if (sheetBusy) return; sheetBusy = true; let fails = 0;
  while (visible && fails < 4) {
    const n = queue.length, want = [0, 1, -1, 2].map(d => queue[mod(qi + d, n)]), id = want.find(i => !sheets.has(i)); if (id == null) break;
    sheets.set(id, null);
    try { const r = await fetch(base + cat.sheets + id + '.jpg'); if (!r.ok) throw 0; sheets.set(id, await createImageBitmap(await r.blob())); fails = 0; drawn = ''; notifyReady(); }
    catch { sheets.delete(id); fails++; await new Promise(r => setTimeout(r, 1200)); }
    for (const [k, v] of sheets) { if (sheets.size <= SHEETS) break; if (want.includes(k) || !v) continue; v.close(); sheets.delete(k); }
  }
  if (fails >= 4 && postersFailed && !readySent) {
    say('Медиа недоступно с этого домена', 0);
    if (parent !== window) parent.postMessage({ type: 'aivfx:works-error' }, location.origin === 'null' ? '*' : location.origin);
  }
  sheetBusy = false;
}
const still = (g, s, t, x, y, w, h) => {
  const b = sheets.get(s.id); if (b) { const f = Math.round(clamp(t, 0, 1) * (SN - 1)); return g.drawImage(b, (f % 8) * SW + .5, (f >> 3) * s.sh + .5, SW - 1, s.sh - 1, x, y, w, h); }
  if (posters) { const P = cat.posters; g.drawImage(posters, (s.p % P.cols) * P.w + .5, Math.floor(s.p / P.cols) * P.h + .5, P.w - 1, s.sh - 1, x, y, w, h); }
};

// ---------- кадры: у каждого шота свой файл в двух качествах. Файл читаем потоком и декодируем кадр, как только пришли его байты,
// поэтому шот начинает играть сразу, не дожидаясь конца загрузки.
const CAP = 44, BUDGET = 70e6, cache = new Map(), bytes = new Map(), flying = new Map(); let dec = null, need = [], failed = null, boots = 0;
// hd — 1080p, как в исходнике (около 14 Мбит/с); md — 1280 px (около 7); sd — 960 px (около 4). Телефону хватает sd,
// остальным качество подбирается по измеренной скорости загрузки и может меняться в обе стороны от шота к шоту.
const net = navigator.connection || {}, small = maxQ === 'sd' || innerWidth <= 760 || net.saveData || /2g|3g/.test(net.effectiveType || '');
const pick = v => small ? 'sd' : v >= 18 ? 'hd' : v >= 9.5 ? 'md' : 'sd';
let mbps = 0, quality = small ? 'sd' : net.downlink && net.downlink < 5 ? 'sd' : net.downlink && net.downlink < 9.5 ? 'md' : 'hd';
function load(id) {
  const s = shots.get(id); let e = bytes.get(id); if (e) { e.used = performance.now(); return e; }
  const q = quality, at = s[q]; e = { q, at, size: at[s.n], buf: new Uint8Array(at[s.n]), have: 0, done: false, used: performance.now(), stop: new AbortController() }; bytes.set(id, e);
  (async () => {
    let t1 = 0, b1 = 0;   // скорость считаем от первого пришедшего куска: время ожидания ответа в неё не входит
    try {
      const r = await fetch(`${base}${q}/${id}.h264`, { signal: e.stop.signal }); if (!r.ok || !r.body) throw 0; const rd = r.body.getReader();
      for (;;) { const { done, value } = await rd.read(); if (done) break; const v = value.subarray(0, e.size - e.have); e.buf.set(v, e.have); e.have += v.length; if (!t1) { t1 = performance.now(); b1 = e.have; } pump(); }
      if (e.have < e.size) throw 0; e.done = true;
      const ms = performance.now() - t1, got = e.size - b1; if (got > 3e5 && ms > 30) { const now = got * 8 / ms / 1000; mbps = mbps ? mix(mbps, now, .5) : now; quality = pick(mbps); }
      evict(); plan(true);
    } catch { if (bytes.get(id) === e) bytes.delete(id); }
  })();
  return e;
}
// в памяти держим текущий шот, два следующих и предыдущий; остальное выбрасываем, когда набралось больше бюджета
function evict() { let sum = 0; for (const e of bytes.values()) sum += e.size; if (sum <= BUDGET) return; const n = queue.length, keep = new Set([0, 1, 2, -1].map(d => queue[mod(qi + d, n)])); for (const [id, e] of [...bytes].sort((a, b) => a[1].used - b[1].used)) { if (sum <= BUDGET) break; if (keep.has(id)) continue; e.stop.abort(); bytes.delete(id); sum -= e.size; } }
const FULL = [0, 0, 1, 1];
// Кадр 1080p приходит с полями, в лёгких качествах обрезка сделана при кодировании. Отличаем по фактическим размерам картинки:
// пропорции не совпали с пропорциями шота — значит она с полями, и при рисовании берём из неё только область шота.
const bare = (w, h, s) => Math.abs(w / h - s.ar) > .06;
function paint(g, b, s, x, y, w, h) { if (!bare(b.width, b.height, s)) return g.drawImage(b, x, y, w, h); const c = s.crop; g.drawImage(b, c[0] * b.width, c[1] * b.height, c[2] * b.width, c[3] * b.height, x, y, w, h); }
async function boot() {
  dec = null; if (maxQ === 'sheets' || !('VideoDecoder' in window) || boots++ > 5) return;   // без декодера плеер показывает кадры из листов превью
  try { if (!(await VideoDecoder.isConfigSupported({ codec: cat.codec })).supported) return; } catch { return; }
  dec = new VideoDecoder({
    // Картинку из кадра делаем целиком, без обрезки: в части браузеров createImageBitmap с прямоугольником обрезки
    // не вырезает кусок, а сжимает в него весь кадр, и картинка выходит сплющенной. Поля срезаются при рисовании (paint).
    output: async v => { const f = Math.round(v.timestamp / 1e6 * TS), s = shots.get(owner[f]);
      try { if (s) { const b = await createImageBitmap(v), old = cache.get(f); cache.set(f, b); if (old) { old.close(); drawn = ''; } } } catch { } v.close(); flying.delete(f); trim(); pump(); },
    error: e => { failed = String(e); flying.clear(); setTimeout(boot, 50); },
  });
  dec.configure({ codec: cat.codec, optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware' });
  plan(true);
}
boot();
function trim() { if (cache.size <= CAP) return; const rank = new Map(need.map((f, i) => [f, i])); for (const f of [...cache.keys()].sort((a, b) => (rank.get(b) ?? 1e6) - (rank.get(a) ?? 1e6))) { if (cache.size <= CAP - 6) break; if (f === shownF) continue; cache.get(f).close(); cache.delete(f); sharp.delete(f); } }
// на паузе кадр показываем в полном качестве, даже если шот идёт в лёгком: один кадр 1080p — это один небольшой запрос
const sharp = new Set();
async function sharpen() {
  if (maxQ === 'sd' || maxQ === 'sheets' || playing || !dec || dec.state !== 'configured') return; const S = cur(), i = Math.floor(frame), f = S.s + i, e = bytes.get(S.id);
  if (!e || e.q === 'hd' || sharp.has(f) || flying.has(f) || !cache.has(f)) return; sharp.add(f);
  try { const r = await fetch(`${base}hd/${S.id}.h264`, { headers: { Range: `bytes=${S.hd[i]}-${S.hd[i + 1] - 1}` } }); if (r.status !== 206) throw 0; const d = new Uint8Array(await r.arrayBuffer()); if (flying.has(f) || !dec || dec.state !== 'configured') throw 0; flying.set(f, 'hd'); dec.decode(new EncodedVideoChunk({ type: 'key', timestamp: Math.round(f / TS * 1e6), data: d })); }
  catch { sharp.delete(f); }
}
// файл текущего шота pump запрашивает сам; чужой шот ради пары кадров не качаем: его подгружает plan() по ходу движения
function pump() { if (!dec || dec.state !== 'configured') return; for (const f of need) { if (flying.size >= 5) return; if (cache.has(f) || flying.has(f)) continue; const s = shots.get(owner[f]), e = s.id === queue[qi] ? load(s.id) : bytes.get(s.id), i = f - s.s; if (!e || e.at[i + 1] > e.have) continue; flying.set(f, e.q); dec.decode(new EncodedVideoChunk({ type: 'key', timestamp: Math.round(f / TS * 1e6), data: e.buf.subarray(e.at[i], e.at[i + 1]) })); } }
function around(k) { // кадр в k шагах отсюда, если идти по ленте
  let i = qi, f = Math.floor(frame) + k, g = 0; while (f < 0 && g++ < 40) { i = mod(i - 1, queue.length); f += shots.get(queue[i]).n; } while (f >= shots.get(queue[i]).n && g++ < 40) { f -= shots.get(queue[i]).n; i = mod(i + 1, queue.length); } return shots.get(queue[i]).s + f;
}
let needKey = '', lastPos = 0, run = 0; const pos = () => run;
function plan(again) { const k = queue[qi] + ':' + Math.floor(frame) + ':' + dir; if (k === needKey && !again) return; needKey = k; if (maxQ === 'sheets' || !dec) return; const o = new Set([around(0)]); const v = Math.abs(pos() - lastPos); lastPos = pos(); if (v > 14) for (let i = 1; i <= 3; i++) o.add(around(Math.round(v * i) * dir)); else for (let i = 1; i <= 20; i++) { o.add(around(i * dir)); if (i <= 9) o.add(around(-i * dir)); } need = [...o]; pump(); if (!dec) return; const n = queue.length; for (const d of [0, dir, 2 * dir]) if (!load(queue[mod(qi + d, n)]).done) break; }   // вперёд по ходу движения; назад — только когда листают назад
let shownF = -1; function best(S) { const f = S.s + Math.floor(frame); if (cache.has(f)) return f; for (let d = 1; d < 5; d++) for (const g of [f - d * dir, f + d * dir]) if (g >= S.s && g < S.e && cache.has(g)) return g; return -1; }

// ---------- движение по кругу
function move(d) { qi = mod(qi + d, queue.length); dir = Math.sign(d) || 1; ui(); fetchSheets(); }
function go(i, f = 0) { live.x = live.v = 0; qi = mod(i, queue.length); frame = clamp(f, 0, cur().n - 1); dir = 1; ui(); fetchSheets(); }
function scrub(df) { if (!df) return; run += df; dir = df > 0 ? 1 : -1; held = performance.now() + 140; frame += df; let g = 0; while (frame < 0 && g++ < 60) { move(-1); frame += cur().n; } while (frame >= cur().n && g++ < 60) { frame -= cur().n; move(1); } }
// пауза и продолжение видны сразу: значок вспыхивает по центру кадра, на паузе в углу стоит метка, а курсор над кадром становится обычным
function play(p) { if (p === playing) return; playing = p; document.body.classList.toggle('paused', !p); const ic = $('state-ic'); ic.classList.toggle('is-play', p); ic.classList.remove('flash'); void ic.offsetWidth; ic.classList.add('flash'); } let held = 0;
document.body.classList.toggle('paused', !playing);
function advance() { frame -= cur().n; move(1); frame = clamp(frame, 0, cur().n - 1); }

// ---------- фильтр по типу работ: шот на экране остаётся, если подходит под фильтр, иначе экран занимает первый подходящий
const count = {}; for (const s of shots.values()) for (const t of s.tags) count[t] = (count[t] || 0) + 1;
const pool = () => film.filter(i => filter === 'all' || shots.get(i).tags.includes(filter));
function setFilter(f) { filter = f; const p = pool(), k = p.indexOf(queue[qi]); queue = p; qi = Math.max(0, k); if (k < 0) frame = 0; ui(); fetchSheets(); }
for (const [id, label] of [['all', 'All'], ...cat.tags.filter(t => count[t[0]])]) { const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.dataset.t = id; b.textContent = label; b.title = (id === 'all' ? film.length : count[id]) + ' shots'; b.onclick = () => { setFilter(id === filter ? 'all' : id); b.blur(); }; $('tags').append(b); }
function ui() { for (const b of $('tags').children) b.setAttribute('aria-pressed', b.dataset.t === filter); $('film').textContent = cur().film; $('count').textContent = `${qi + 1} / ${queue.length}`; }

// ---------- ввод: стрелки влево-вправо и пробел остаются плееру, вертикальные жесты отдаём странице (она листает развороты)
const framed = parent !== window, tell = m => { if (framed) parent.postMessage(m, location.origin === 'null' ? '*' : location.origin); };
const full = () => !!document.fullscreenElement;
$('fs').onclick = e => { full() ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => { }); e.currentTarget.blur(); };
document.addEventListener('fullscreenchange', () => { const on = full(), t = on ? 'Свернуть' : 'Во весь экран'; $('fs').classList.toggle('is-full', on); $('fs').title = t; $('fs').setAttribute('aria-label', t); });
if (!document.fullscreenEnabled) $('fs').hidden = true;   // на айфоне страница во весь экран не разворачивается
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return; const k = e.key;
  if (k === ' ') play(!playing);
  else if (k === 'ArrowRight' || k === 'ArrowLeft') { play(false); frame = Math.floor(frame) + .001; scrub(k === 'ArrowRight' ? 1 : -1); }
  else if (full() && (k === 'ArrowDown' || k === 'ArrowUp')) go(qi + (k === 'ArrowDown' ? 1 : -1));
  else if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(k)) tell({ type: 'aivfx:key', key: k });
  else if (k === 'f' || k === 'а') $('fs').click();
  else return;
  e.preventDefault();
});
const hero = $('hero'), st = $('strip'), hx = hero.getContext('2d', { alpha: false, desynchronized: true }), sx = st.getContext('2d', { alpha: false });
let browse = 0; const heroMove = px => { browse = performance.now(); scrub(px / 6); }; // 6 px пальцев на кадр
function stripMove(px) { browse = performance.now(); let left = px, g = 0; while (Math.abs(left) > .01 && g++ < 40) { const c = here(), per = c.W + c.gap, fr = per / c.span, room = left > 0 ? c.to - (frame + 1e-4) : c.from - frame - 1e-4, df = left / fr, s = Math.abs(df) < Math.abs(room) ? df : room + Math.sign(left) * 2e-4; scrub(s || Math.sign(left) * 2e-4); left -= s * fr; if (Math.abs(df) < Math.abs(room)) break; } } // лента едет за пальцами, плитка за плиткой
addEventListener('wheel', e => {
  const side = Math.abs(e.deltaX) > Math.abs(e.deltaY), on = e.target === hero || e.target === st, f = e.target === st ? stripMove : heroMove;
  if (full()) { e.preventDefault(); if (on) f(side ? e.deltaX : e.deltaY); }        // во весь экран колесо в любую сторону листает кадры, как в прототипе
  else if (side) { if (on) { e.preventDefault(); f(e.deltaX); } }
  else tell({ type: 'aivfx:wheel', dy: e.deltaY, t: performance.timeOrigin + e.timeStamp });                                // вертикальное колесо — странице
}, { passive: false });
let drag = null, fling = 0; for (const el of [hero, st]) { const mv = el === st ? d => stripMove(-d) : d => heroMove(d * .8); el.onpointerdown = e => { fling = 0; el.setPointerCapture(e.pointerId); drag = { x: e.clientX, t: performance.now(), v: 0, moved: 0 }; };
  el.onpointermove = e => { if (!drag) return; const dx = e.clientX - drag.x, n = performance.now(); drag.moved += Math.abs(dx); if (drag.moved > 4) { mv(dx); drag.v = mix(drag.v, dx / Math.max(1, n - drag.t), .5); } drag.x = e.clientX; drag.t = n; };
  el.onpointerup = e => { if (!drag) return; if (drag.moved <= 4) { if (el === hero) play(!playing); else { const far = t => Math.max(t.x - e.clientX, e.clientX - t.x - t.w, 0), t = [...tiles].sort((a, b) => far(a) - far(b))[0]; if (t) { if (t.q === qi && t.o > .5) play(!playing); else go(t.q, t.from + .001); } } } else if (el === st && performance.now() - drag.t < 60) fling = -drag.v * 1000; drag = null; }; el.onpointercancel = () => drag = null; }

// ---------- лента: один круг на всю ширину, один шот — одна плитка. Мало шотов: плитки крупнее и расставлены, пока круг не заполнит экран.
let cells = [], cellKey = '', tiles = [], ghosts = [], oldQueue = null, last = performance.now(); const zoom = spring(0, .3), slide = new Map(), live = spring(0, .28), rest = spring(0, .38); let prevU = null;
let fill = 1, GAPX = 0; function cut(w, base, big) { const key = [w, Math.round(base), Math.round(big / 8), queue.length].join(); if (key === cellKey && oldQueue === queue) return; cellKey = key; const ar = queue.map(i => shots.get(i).ar), sum = ar.reduce((a, b) => a + b, 0), n = queue.length;
  const lap = k => base * k * (sum - sum / n) + big * sum / n + n * GAP + 28; fill = clamp((w * .94) / lap(1), 1, big * .8 / base); GAPX = n > 1 ? clamp((w * .94 - lap(fill)) / n, 0, w * .22) : 0; // сначала растут размеры, потом промежутки
  cells = queue.map((id, i) => { const s = shots.get(id); return { q: i, i, id, s, j: 0, m: 1, from: 0, to: s.n, span: s.n, first: true, last: true, W: base * fill * s.ar, gap: GAP + GAPX }; }); }
const GAP = 6; function here() { return cells.find(c => c.q === qi && frame >= c.from - 1e-6 && frame < c.to) || cells.find(c => c.q === qi) || cells[0]; }
// у краёв плитка передаёт место соседней; между ними стоит в середине и меняются только её кадры
function glide(c) { const f = clamp((frame - c.from) / c.span, 0, 1), z = Math.min(.5, 8 / c.span), e = t => 1 - (1 - t) * (1 - t); return f < z ? -.5 * (1 - e(f / z)) : f > 1 - z ? .5 * (1 - e((1 - f) / z)) : 0; }
function size(c, w, h, cap = 1e9) { const r = Math.min(2, devicePixelRatio || 1, cap / w), W = Math.round(w * r), H = Math.round(h * r); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; c.style.height = h + 'px'; return true; } }
// кадр показываем целиком, в его собственных пропорциях: по краям остаются поля, но ничего не подрезается
function drawHero(S, f, w, h) { const r = hero.width / w, W = Math.min(w, h * S.ar), H = W / S.ar, box = [(w - W) / 2 * r, (h - H) / 2 * r, W * r, H * r]; if (W < w || H < h) { hx.fillStyle = '#000'; hx.fillRect(0, 0, hero.width, hero.height); } f >= 0 ? paint(hx, cache.get(f), S, ...box) : still(hx, S, frame / S.n, ...box); }
let drawn = '', heroH = 0;
function draw(now) {
  raf = 0; if (!visible) return;
  const dt = Math.min(.1, (now - last) / 1000); last = now; const w = innerWidth, h = innerHeight, top = barH, sH = clamp(h * .235, h < 440 ? 104 : 128, 220), hh = Math.max(60, h - sH - top); if (hh !== heroH) { heroH = hh; document.documentElement.style.setProperty('--hero', hh + 'px'); }
  if (Math.abs(fling) > 8) { stripMove(fling * dt); fling *= Math.exp(-dt * 3.2); } else fling = 0;
  if (playing && !drag && now > held && !fling) { const S = cur(); if (!dec || cache.has(S.s + Math.floor(frame)) || cache.has(around(1))) { frame += dt * S.fps; dir = 1; if (frame >= S.n) advance(); } }
  const S = cur(); plan(); if (!playing && !drag && now > held + 200) sharpen(); const f = best(S); let key = S.id + ':' + (f >= 0 ? f : 's' + Math.round(frame / S.n * (SN - 1)) + !!sheets.get(S.id) + !!posters); if (size(hero, w, hh, 1920)) key += now; if (key !== drawn) { drawn = key; shownF = f; drawHero(S, f, w, hh); }
  // ---- лента
  size(st, w, sH); const r = st.width / w; zoom.t = now - browse < 420 || (drag && drag.moved > 4) ? 1 : 0; step(zoom, dt); const z = clamp(zoom.x, 0, 1.1), base0 = sH * .27, big = sH * mix(.5, .58, z), base1 = base0 * mix(1, 1.12, z);
  const edited = oldQueue !== queue, before = tiles; cut(w, base0, big); const base = Math.min(base1 * fill, big * .92); oldQueue = queue; const C = cells.length, c = here();
  live.t = playing || now - browse < 260 || drag || fling ? 1 : 0; step(live, dt); step(rest, dt); const raw = c.i + glide(c) * clamp(live.x, 0, 1);
  if (prevU != null && !edited) { let du = raw - prevU; du -= Math.round(du / C) * C; if (Math.abs(du) > .3 && (live.x < .9 || now - browse > 160)) rest.x = clamp(rest.x - du, -5, 5); } if (edited) rest.x = rest.v = 0; prevU = raw; // прыжки сглаживаются, а в покое текущий шот стоит посередине
  const u = raw + rest.x, grow = k => { const d = Math.abs(k - u); return sm(1 - d) + (1 - sm(1 - d)) * .16 * z * Math.exp(-d * d / 5); };
  const dims = k => { const q = cells[mod(k, C)], o = sm(1 - Math.abs(k - u)), G = grow(k), H = mix(base, big, G); return { q, o, H, W: H * q.s.ar, pad: 7 * o }; };
  // только один круг: по половине ленты в каждую сторону от текущего места
  const k0 = Math.floor(u), list = [], A = dims(k0), B = dims(k0 + 1), t = u - k0, span = A.W / 2 + A.pad + A.q.gap + B.pad + B.W / 2; let x = w / 2 - t * span; const lo = Math.ceil(u - C / 2 + .25), hi = lo + C - 1, seam = k => sm(Math.min((C / 2 + .25 - (k - u)), (k - u) + C / 2 - .25) / .22 + .0);
  { let X = x; for (let k = k0; k >= lo && X > -300; k--) { const D = k === k0 ? A : dims(k); if (k !== k0) { X -= D.pad + D.q.gap + D.W / 2; } list.unshift({ ...D, k, cx: X }); X -= D.W / 2 + D.pad; } X = x + A.W / 2 + A.pad + A.q.gap; for (let k = k0 + 1; k <= hi && X < w + 300; k++) { const D = k === k0 + 1 ? B : dims(k); X += D.pad + D.W / 2; list.push({ ...D, k, cx: X }); X += D.W / 2 + D.pad + D.q.gap; } }
  if (edited && before.length) { slide.clear(); const by = new Map(); for (const b of before) { const o = by.get(b.id); if (!o || Math.abs(b.x - w / 2) < Math.abs(o.x - w / 2)) by.set(b.id, b); } const keep = new Set(queue); ghosts = before.filter(b => !keep.has(b.id)).map(b => ({ ...b, a: 1 })); for (const L of list) { const o = by.get(L.q.id); slide.set(L.q.i, { off: spring(o ? o.x + o.w / 2 - L.cx : 0, .5), a: spring(o ? 1 : 0, .4) }); const v = slide.get(L.q.i); v.off.t = 0; v.a.t = 1; } }
  for (const [k, v] of slide) { step(v.off, dt); step(v.a, dt); if (Math.abs(v.off.x) < .2 && v.a.x > .995) slide.delete(k); }
  sx.setTransform(r, 0, 0, r, 0, 0); sx.fillStyle = '#000'; sx.fillRect(0, 0, w, sH); sx.imageSmoothingQuality = 'medium'; const cy = sH * .42; tiles = [];
  for (const b of ghosts) { b.a -= dt * 3.6; if (b.a > 0) { const a = sm(b.a), H = b.H * a, W = b.w * a; sx.globalAlpha = a; still(sx, b.s, b.t, b.x + (b.w - W) / 2, cy - H / 2, W, H); } } ghosts = ghosts.filter(b => b.a > 0);
  for (const L of list.sort((a, b) => a.o - b.o)) { const q = L.q, v = slide.get(q.i), a = (v ? clamp(v.a.x, 0, 1) : 1) * (C < 14 && C > 1 ? seam(L.k) : 1), W = L.W * mix(.6, 1, a), H = L.H * mix(.6, 1, a), X = L.cx + (v ? v.off.x : 0) - W / 2, Y = cy - H / 2, R = mix(4, 7, L.o), isCur = q === c; if (X > w || X + W < 0) continue; const tm = isCur ? frame / S.n : (q.j + .5) / q.m;
    sx.globalAlpha = a * mix(.62, 1, Math.max(L.o, .35 * z)) * mix(.3, 1, sm((w * .5 + 30 - Math.abs(X + W / 2 - w / 2)) / (w * .16))); sx.save(); sx.beginPath(); sx.roundRect(X, Y, W, H, R); sx.clip(); isCur && f >= 0 ? paint(sx, cache.get(f), q.s, X, Y, W, H) : still(sx, q.s, tm, X, Y, W, H); sx.restore(); tiles.push({ id: q.id, q: q.q, from: q.from, s: q.s, t: tm, x: X, w: W, H, o: L.o, al: a }); }
  sx.globalAlpha = 1; const fi = Math.floor(frame), fr = Math.round(S.fps), sec = fi / fr; $('tc').textContent = `${sec / 60 | 0}:${String(sec % 60 | 0).padStart(2, '0')}:${String(fi % fr).padStart(2, '0')}`;
  raf = requestAnimationFrame(draw);
}

// ряд кнопок на широком экране переносится на вторую строку; кадр начинается сразу под ним
let barH = 46; const fitBar = () => { barH = $('tags').offsetHeight; document.documentElement.style.setProperty('--bar', barH + 'px'); drawn = ''; };
if ('ResizeObserver' in window) new ResizeObserver(fitBar).observe($('tags')); fitBar();

// ---------- вне экрана плеер стоит: не рисует, не декодирует и не качает
function wake(v) { if (v === visible) return; visible = v; if (v) { last = performance.now(); drawn = ''; if (!raf) raf = requestAnimationFrame(draw); fetchSheets(); } }
let onScreen = !('IntersectionObserver' in window);
if (!onScreen) new IntersectionObserver(es => { onScreen = es[es.length - 1].isIntersecting; wake(onScreen && !document.hidden); }, { threshold: .2 }).observe(hero);
document.addEventListener('visibilitychange', () => wake(onScreen && !document.hidden));
ui(); wake(onScreen && !document.hidden);
// состояние для проверок
window.__works = { get s() { return { qi, frame, id: queue[qi], n: queue.length, film: cur().film, playing, filter, visible, decoder: !!dec, shown: shownF, cache: cache.size, bytes: [...bytes.values()].reduce((a, e) => a + e.size, 0), got: [...bytes.values()].reduce((a, e) => a + e.have, 0), sheets: [...sheets.values()].filter(Boolean).length, posters: !!posters, quality, mbps: Math.round(mbps), sharp: sharp.size, failed }; }, go, setFilter, play };
