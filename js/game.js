/* Fishes — game rules, AI, drawing, input and the ⚙️ panel.
   Canvas 2D, no build step. World units are game units; the camera zooms out
   as the fish grows. See schematic.md for the rules and tuning constants. */
(function () {
  'use strict';

  var D = window.FishData;
  var SPECIES = D.SPECIES;
  var CFG = D.CONFIG;
  var TUNE = D.TUNING;   // v0.13: balance knobs (species.js); tools/balance.js measures them
  var OUT = '#2d3a4a';

  var $ = function (id) { return document.getElementById(id); };
  var canvas = $('view');
  var ctx = canvas.getContext('2d');

  var CW = 0, CH = 0, DPR = 1;
  var mode = 'title';         // title | play | over
  var run = null;
  var paused = false;
  var cam = { x: 0, y: 0, scale: 1 };
  var keys = {};
  // v0.13 headless simulation (tools/balance.js): the page's own loop stands still and a bot steers through debugStep.
  var sim = { on: false, dx: 0, dy: 0, sprint: false };
  var control = 'tap';                       // 'tap' (finger/mouse moves you) or 'joystick' (bottom-left stick)
  var joy = { id: null, cx: 0, cy: 0, dx: 0, dy: 0 };
  var ptr = { down: false, x: 0, y: 0 };
  var sprintHeld = false;
  var bubbles = [];
  var hudTimer = 0;
  var best = 0;
  var showErrors = false;
  var errorLog = [];

  try { best = Number(localStorage.getItem('fish_best')) || 0; } catch (e) { best = 0; }
  try { showErrors = localStorage.getItem('fish_show_errors') === 'on'; } catch (e) { showErrors = false; }
  try { control = localStorage.getItem('fish_control') === 'joystick' ? 'joystick' : 'tap'; } catch (e) { control = 'tap'; }
  // v0.13 Settings → Look: real (realistic), pastel (soft and simple), ink (ink drawings on blue paper),
  // dark (fog of war that thickens with depth and level; the radar reaches only about 3x what you can see).
  var LOOK = 'real';
  try { LOOK = localStorage.getItem('fish_look') || 'real'; } catch (e) { LOOK = 'real'; }
  if (['real', 'pastel', 'ink', 'dark'].indexOf(LOOK) < 0) LOOK = 'real';
  if (window.FishArt) FishArt.setStyle(LOOK);

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function rand(a, b) { return a + Math.random() * (b - a); }

  // ---------- the sea wraps left to right (v0.11) ----------
  // Positions stay in [0, W). Differences take the shorter way round the sea.
  function wrapX(x) { var W = run.info.W; return ((x % W) + W) % W; }
  function dxW(a, b) { var W = run.info.W, d = a - b; return d - W * Math.round(d / W); }
  function distXY(ax, ay, bx, by) { return Math.hypot(dxW(ax, bx), ay - by); }
  function distW(a, b) { return distXY(a.x, a.y, b.x, b.y); }

  // ---------- seabed, surface, current and kelp (v0.11) ----------
  // The seabed and the surface are periodic in x (period W): whole numbers of waves per sea, so the right edge meets the left.
  var GRAV = 1400;   // gravity for a fish that hops out of the water
  function bedY(x) {
    var W = run.info.W, H = run.info.H, u = 2 * Math.PI * wrapX(x) / W;
    return H - 140 + 45 * Math.sin(3 * u + 0.7) + 22 * Math.sin(5 * u + 2.1) + 10 * Math.sin(8 * u);
  }
  function surfY(x) {
    var W = run.info.W, u = 2 * Math.PI * wrapX(x) / W, chop = run.tide ? tideLevels().chop : 0, T = run.t || 0;
    // v0.12: during a tide the surface turns choppy (short, fast waves on top of the long swell).
    return 6 * Math.sin(3 * u) + 3 * Math.sin(7 * u + 1) + chop * (16 * Math.sin(40 * u + T * 5) + 9 * Math.sin(97 * u - T * 7));
  }
  // Sideways drift by depth: bands flow in opposite directions, so the sea moves in layers.
  function currentAt(y) { return 40 * Math.sin(2 * Math.PI * y / (run.info.H * 0.6)); }
  // v0.12 tide: every few minutes the sea turns. Choppy waves first (0-4 s), then churn (4-8 s), then a pull that
  // drags every fish, you and your school included (8-14 s), then it eases off (14-17 s).
  var TIDE_FIRST = 100, TIDE_EVERY = 140, TIDE_S = 17;
  function ramp(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
  function tideLevels() {
    var td = run && run.tide;
    if (!td) return { chop: 0, churn: 0, pull: 0 };
    var t = td.t, fade = 1 - ramp(t, 14, TIDE_S);
    return { chop: ramp(t, 0, 4) * fade, churn: ramp(t, 4, 8) * fade, pull: ramp(t, 8, 10) * fade };
  }
  function updateTide(dt) {
    var r = run;
    if (r.tideNext === undefined) r.tideNext = TIDE_FIRST;
    if (!r.tide && r.t >= r.tideNext && r.calmT <= 0) {
      r.tide = { t: 0, dir: Math.random() < 0.5 ? -1 : 1 };
      showBanner('The tide is turning!', 'Choppy water, then churn, then a strong pull. Everyone gets dragged.', 3000);
    }
    if (r.tide) {
      r.tide.t += dt;
      if (r.tide.t >= TIDE_S) { r.tide = null; r.tideNext = r.t + TIDE_EVERY; }
    }
  }
  function tideDrift(x, y) {
    var L = tideLevels(), T = run.t, dir = run.tide ? run.tide.dir : 1;
    return { x: dir * 150 * L.pull + 45 * L.churn * Math.sin(y / 170 + T * 2.1),
      y: 55 * L.churn * Math.sin(x / 210 + T * 1.7) + 25 * L.pull * Math.sin(T * 1.3 + x / 380) };
  }
  function tideNudge(o, dt, k) {
    if (!run.tide) return;
    var d = tideDrift(o.x, o.y);
    o.x = wrapX(o.x + d.x * dt * k);
    o.y = clamp(o.y + d.y * dt * k, 20, bedY(o.x) - 10);
  }
  function hopHeight(size) { return clamp(30 + size * 3, 30, 140); }
  // Kelp patches on the seabed: small fish and plankton gather round them, and ambush fish patrol them.
  // v0.11: about twice as much kelp and twice as many anemones as before, so the sea looks lived in.
  var FLORA_SPACING = 130, ANEMONE_SPACING = 210;   // world units per patch / anemone
  function makeFlora(info) {
    var count = Math.max(8, Math.round(info.W / FLORA_SPACING)), list = [], i;
    for (i = 0; i < count; i++) {
      list.push({ x: ((((i + rand(0.2, 0.8)) * info.W / count) % info.W) + info.W) % info.W,
        h: rand(70, 140), n: 5 + Math.floor(Math.random() * 4), seed: Math.random() * 10 });
    }
    return list;
  }
  function mmss(sec) { sec = Math.floor(sec); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }

  // Length of a fish on screen (world units). Food is drawn smaller.
  function lenFor(size, shape) {
    if (shape === 'plankton') return 10 + size * 10;
    if (shape === 'krill') return 10 + size * 8;
    return D.fishLen(size);   // v0.12: one length for drawing, reach and the camera (see species.js)
  }

  function hexMix(a, b, t) {
    var pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
    var r = Math.round(((pa >> 16) & 255) * (1 - t) + ((pb >> 16) & 255) * t);
    var g = Math.round(((pa >> 8) & 255) * (1 - t) + ((pb >> 8) & 255) * t);
    var bl = Math.round((pa & 255) * (1 - t) + (pb & 255) * t);
    return '#' + ((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1);
  }

  // The player takes the form of its tier's lead species (evolution).
  function playerDesc() { return run && run.form ? run.form : D.leadOf(run ? run.level : 1); }   // v0.12: your chosen form

  // ---------- canvas setup and background ----------
  function resize() {
    // v0.12: cap the drawing buffer at about 2.2 million pixels. A retina iPad at 2x would otherwise fill 4x the pixels.
    DPR = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(2200000 / Math.max(1, window.innerWidth * window.innerHeight)));
    CW = window.innerWidth;
    CH = window.innerHeight;
    canvas.width = Math.round(CW * DPR);
    canvas.height = Math.round(CH * DPR);
    canvas.style.width = CW + 'px';
    canvas.style.height = CH + 'px';
    // v0.13: marine snow (fine drifting specks, in two depths of parallax) and a few small rising bubbles.
    bubbles = [];
    for (var i = 0; i < 70; i++) {
      bubbles.push({ x: Math.random(), y: Math.random(), r: rand(0.6, 1.8), s: rand(0.004, 0.015), p: Math.random() * 6, z: Math.random() < 0.5 ? 0.35 : 0.7, a: rand(0.18, 0.45) });
    }
    for (i = 0; i < 8; i++) bubbles.push({ x: Math.random(), y: Math.random(), r: rand(1.5, 3.5), s: -rand(0.05, 0.1), p: Math.random() * 6, z: 1, a: 0.5, bubble: true });
  }

  // v0.13: the water darkens with depth. The screen shows the colour of the water at the depth it is looking at,
  // from the zone's surface colour to its seabed colour, so swimming down feels like going deeper.
  function waterAt(z, y) {
    var f = clamp(y / (run ? run.info.H : 2000), 0, 1), zi = D.ZONES.indexOf(z);
    if (LOOK === 'pastel') return hexMix(z.pastel.top, z.pastel.bottom, f);
    if (LOOK === 'ink') return hexMix(hexMix('#eef3f6', '#c4d4df', zi / 4), hexMix('#c9d7e1', '#7f98ac', zi / 4), f);
    var c = hexMix(z.top, z.bottom, f);
    return LOOK === 'dark' ? hexMix(c, '#01040a', darkness(y) * 0.75) : c;
  }
  // Dark look: how dark the water is at depth y, 0 (light) to 1. Light at the surface and on levels 1-3;
  // darker with depth and with the level, darkest by the seabed (fog of war).
  function darkness(y) {
    if (!run) return 0;
    var lv = clamp((run.info.n - 3) / 6, 0, 1), dp = clamp((y - 250) / (run.info.H * 0.7), 0, 1);
    return clamp(lv * (0.25 + 0.75 * dp), 0, 1);
  }
  // A paper texture for the ink look: fibres and specks, made once, tiled over the scene.
  var paperTex = null;
  function paperPattern() {
    if (paperTex) return paperTex;
    var c = document.createElement('canvas'), g, i;
    c.width = c.height = 256; g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 256);
    for (i = 0; i < 900; i++) { g.fillStyle = 'rgba(40,70,100,' + (Math.random() * 0.12).toFixed(3) + ')'; g.fillRect(Math.random() * 256, Math.random() * 256, 1.2, 1.2); }
    g.strokeStyle = 'rgba(40,70,100,0.06)'; g.lineWidth = 1;
    for (i = 0; i < 70; i++) { var x = Math.random() * 256, y = Math.random() * 256, a = Math.random() * 3; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 18, y + Math.sin(a) * 18); g.stroke(); }
    paperTex = ctx.createPattern(c, 'repeat');
    return paperTex;
  }
  function paintSea(z) {
    var y0 = run ? cam.y - CH / 2 / cam.scale : 0, y1 = run ? cam.y + CH / 2 / cam.scale : 2000;
    var g = ctx.createLinearGradient(0, 0, 0, CH);
    g.addColorStop(0, waterAt(z, y0));
    g.addColorStop(1, waterAt(z, y1));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, CW, CH);
  }

  function drawBackground(z, t) {
    paintSea(z);
    // When the zone changes, the old colours fade out over two seconds instead of cutting over.
    if (run && run.bgT < 1 && run.zoneOld) {
      ctx.globalAlpha = 1 - run.bgT;
      paintSea(run.zoneOld);
      ctx.globalAlpha = 1;
    }
    // Marine snow drifts down slowly (two layers, the far one slower and fainter); a few bubbles rise.
    var px = run ? cam.x * cam.scale : 0, py = run ? cam.y * cam.scale : 0, deep = run ? run.info.zoneIndex >= 3 : false;
    if (LOOK === 'pastel') {   // the soft look: a few round outlined bubbles, as before 0.13
      ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 2;
      bubbles.forEach(function (b, i) {
        if (i % 3) return;
        var y = (((b.y - t * 0.04) % 1) + 1) % 1;
        ctx.beginPath(); ctx.arc(b.x * CW + Math.sin(t + b.p) * 10, y * CH, 2 + b.r * 2.5, 0, Math.PI * 2); ctx.stroke();
      });
      return;
    }
    bubbles.forEach(function (b) {
      var y = ((((b.y - t * b.s) * CH - py * b.z * 0.15) % CH) + CH) % CH;
      var x = ((((b.x * CW + Math.sin(t * 0.5 + b.p) * 8) - px * b.z * 0.15) % CW) + CW) % CW;
      if (b.bubble) {
        ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(x, y, b.r, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.beginPath(); ctx.arc(x - b.r * 0.35, y - b.r * 0.35, b.r * 0.3, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = LOOK === 'ink' ? 'rgba(26,42,60,' + (b.a * 0.5).toFixed(2) + ')' : deep ? 'rgba(190,230,255,' + (b.a * 0.8).toFixed(2) + ')' : 'rgba(240,250,255,' + b.a.toFixed(2) + ')';
        ctx.fillRect(x, y, b.r * b.z * 1.6, b.r * b.z * 1.6);
      }
    });
  }

  // v0.13: shafts of sunlight from the surface, fading with depth (shallow zones only). Drawn in world space.
  function drawRays(z, t) {
    if (!z.light || LOOK === 'pastel' || LOOK === 'ink') return;
    var halfW = CW / 2 / cam.scale, x0 = cam.x - halfW - 400, x1 = cam.x + halfW + 400, step = 260, i;
    var depth = 1100 * z.light + 300;
    if (cam.y - CH / 2 / cam.scale > depth) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    var g = ctx.createLinearGradient(0, 0, 0, depth);
    g.addColorStop(0, 'rgba(255,255,235,' + (0.16 * z.light).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(255,255,235,0)');
    ctx.fillStyle = g;
    for (i = Math.floor(x0 / step); i * step < x1; i++) {
      var bx = i * step + 90 * Math.sin(i * 1.7) + 40 * Math.sin(t * 0.25 + i), w = 30 + 40 * (0.5 + 0.5 * Math.sin(i * 2.3 + t * 0.4));
      ctx.beginPath(); ctx.moveTo(bx, 0); ctx.lineTo(bx + w, 0); ctx.lineTo(bx + w + depth * 0.35, depth); ctx.lineTo(bx + depth * 0.3, depth); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  // v0.13 Dark look: fog of war. You see a pool around you; past it the sea fades to black. The pool shrinks with
  // depth and with the level, and is smallest by the seabed. Light at the surface and on levels 1-3.
  function fogRadius() {   // the clear radius in screen pixels, and how dark the rest is
    var f = darkness(run.y), bed = clamp(1 - (bedY(run.x) - run.y) / 500, 0, 1) * clamp((run.info.n - 3) / 6, 0, 1);
    var plen = lenFor(run.size, 'round') * cam.scale, big = Math.hypot(CW, CH) / 2;
    var r0 = plen * 2.2 + (1 - f) * (1 - 0.5 * bed) * big;
    return { r0: r0, r1: r0 + Math.min(CW, CH) * 0.3, a: clamp(0.35 + 0.6 * f + 0.15 * bed, 0, 0.96), f: f, bed: bed };
  }
  function drawFog() {
    if (!run) return;
    var fr = fogRadius(), sx = CW / 2 + dxW(run.x, cam.x) * cam.scale, sy = CH / 2 + (run.y - cam.y) * cam.scale;
    if (fr.f <= 0.01 && fr.bed <= 0.01) {   // the light part of the sea: only a soft vignette
      var r = Math.hypot(CW, CH) / 2, vg = ctx.createRadialGradient(CW / 2, CH / 2, r * 0.5, CW / 2, CH / 2, r);
      vg.addColorStop(0, 'rgba(0,6,16,0)'); vg.addColorStop(1, 'rgba(0,6,16,0.3)');
      ctx.fillStyle = vg; ctx.fillRect(0, 0, CW, CH); return;
    }
    var g = ctx.createRadialGradient(sx, sy, fr.r0, sx, sy, fr.r1);
    g.addColorStop(0, 'rgba(1,4,10,0)'); g.addColorStop(1, 'rgba(1,4,10,' + fr.a.toFixed(3) + ')');
    ctx.fillStyle = g; ctx.fillRect(0, 0, CW, CH);
  }

  // v0.13: the edges of the view fade into the water, and in the dark zones a soft light goes with you.
  function drawVignette(z) {
    if (LOOK === 'pastel') return;
    if (LOOK === 'dark') { drawFog(); return; }
    var r = Math.hypot(CW, CH) / 2, g = ctx.createRadialGradient(CW / 2, CH / 2, r * 0.45, CW / 2, CH / 2, r);
    var deep = z === D.ZONES[4] ? 0.55 : z === D.ZONES[3] ? 0.4 : 0.22;
    g.addColorStop(0, 'rgba(0,10,25,0)'); g.addColorStop(1, 'rgba(0,10,25,' + deep + ')');
    ctx.fillStyle = g; ctx.fillRect(0, 0, CW, CH);
    if (LOOK === 'real' && run && run.info.zoneIndex >= 3) {
      var sx = CW / 2 + dxW(run.x, cam.x) * cam.scale, sy = CH / 2 + (run.y - cam.y) * cam.scale, rr = lenFor(run.size, 'round') * cam.scale * 2.2;
      var lg = ctx.createRadialGradient(sx, sy, 0, sx, sy, rr);
      lg.addColorStop(0, 'rgba(150,220,255,0.14)'); lg.addColorStop(1, 'rgba(150,220,255,0)');
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = lg; ctx.fillRect(sx - rr, sy - rr, rr * 2, rr * 2); ctx.restore();
    }
  }

  // ---------- drawing (local coords: nose to the right, origin = centre) ----------
  // v0.13: every fish, the jellyfish, turtles and squid are drawn by js/fishart.js (FishArt), realistically and with
  // a swimming motion. The shapes below are the creatures and items it leaves to the game.
  function crabShape(len, d, t, lw) {
    var W = len / 2, H = len * 0.3, i, side;
    ctx.lineWidth = lw * 0.7; ctx.strokeStyle = OUT;
    ctx.strokeStyle = d.fin;
    for (side = -1; side <= 1; side += 2) {   // legs: three a side, wiggling as it walks
      for (i = 0; i < 3; i++) {
        var lx = -W * 0.3 + i * W * 0.35, wig = Math.sin(t * 6 + i + side) * 2;
        ctx.beginPath(); ctx.moveTo(lx, side * H * 0.4); ctx.lineTo(lx + wig, side * H * 1.3); ctx.stroke();
      }
    }
    ctx.strokeStyle = OUT; ctx.fillStyle = d.col;
    ctx.beginPath(); ctx.ellipse(0, 0, W * 0.75, H * 0.7, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();   // shell
    for (side = -1; side <= 1; side += 2) {   // claws
      ctx.beginPath(); ctx.moveTo(W * 0.5, side * H * 0.3); ctx.lineTo(W * 0.95, side * H * 0.9); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(W * 1.05, side * H * 1.0, H * 0.4, H * 0.3, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    for (side = -1; side <= 1; side += 2) {   // eyes on stalks
      ctx.beginPath(); ctx.moveTo(W * 0.4, -H * 0.5); ctx.lineTo(W * 0.4 + side * W * 0.05, -H * 1.0); ctx.stroke();
      ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(W * 0.4 + side * W * 0.05, -H * 1.05, lw * 1.6, 0, Math.PI * 2); ctx.fill();
    }
  }

  // Sea birds (v0.11): gulls glide over the surface. They are scenery only, so they do not touch the game.
  function makeBirds(info) {
    var list = [], n = 2 + Math.floor(info.n / 4), i;
    for (i = 0; i < n; i++) {
      var x = rand(0, info.W);
      list.push({ x: x, y: surfY(x) - rand(170, 280), dir: Math.random() < 0.5 ? 1 : -1, speed: rand(40, 70), t: rand(0, 6) });
    }
    return list;
  }
  function updateBirds(dt) {
    (run.birds || []).forEach(function (b) { b.x = wrapX(b.x + b.dir * b.speed * dt); b.t += dt; });
  }
  function drawBirds() {
    (run.birds || []).forEach(function (b) {
      var flap = Math.sin(b.t * 9) * 0.6;
      ctx.save(); ctx.translate(b.x, b.y + Math.sin(b.t * 2) * 5); ctx.scale(b.dir, 1);
      ctx.strokeStyle = '#3a4150'; ctx.lineWidth = 2 / cam.scale; ctx.fillStyle = '#f4f6fa';
      ctx.beginPath(); ctx.moveTo(-16, -4 + flap * 12); ctx.quadraticCurveTo(-7, -2, 0, 0); ctx.quadraticCurveTo(7, -2, 16, -4 + flap * 12); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(0, 0, 6, 2.6, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
    });
  }

  // v0.11 trash: drawn simply, one shape per kind, so it reads at a glance as something that should not be here.
  function trashShape(len, d, t, lw) {
    var L = len / 2, H = len * 0.25, wob = Math.sin(t * 1.5) * H * 0.2;
    ctx.lineWidth = lw * 0.8; ctx.strokeStyle = OUT; ctx.fillStyle = d.col;
    if (d.trashKind === 'sock') {
      ctx.beginPath(); ctx.moveTo(-L * 0.6, -H); ctx.lineTo(L * 0.2, -H); ctx.lineTo(L * 0.25, H * 1.2 + wob); ctx.lineTo(L * 0.7, H * 1.2 + wob);
      ctx.lineTo(L * 0.7, H * 1.9 + wob); ctx.lineTo(-L * 0.6, H * 1.9 + wob); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = d.fin; ctx.lineWidth = lw * 0.6; ctx.beginPath(); ctx.moveTo(-L * 0.6, -H * 0.3); ctx.lineTo(L * 0.2, -H * 0.3); ctx.stroke();
    } else if (d.trashKind === 'underwear') {
      ctx.beginPath(); ctx.moveTo(-L * 0.7, -H * 0.4); ctx.lineTo(L * 0.7, -H * 0.4); ctx.lineTo(L * 0.4, H * 1.6 + wob); ctx.lineTo(0, H * 0.6);
      ctx.lineTo(-L * 0.4, H * 1.6 + wob); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = d.fin; ctx.lineWidth = lw * 0.6; ctx.beginPath(); ctx.moveTo(-L * 0.7, -H * 0.4); ctx.lineTo(L * 0.7, -H * 0.4); ctx.stroke();
    } else if (d.trashKind === 'toycar') {
      ctx.fillRect(-L * 0.7, -H * 0.8, L * 1.4, H * 1.2); ctx.strokeRect(-L * 0.7, -H * 0.8, L * 1.4, H * 1.2);
      ctx.fillStyle = d.fin;
      [-L * 0.45, L * 0.45].forEach(function (x) { ctx.beginPath(); ctx.arc(x, H * 0.6, H * 0.45, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); });
    } else {   // bottle
      ctx.beginPath(); ctx.ellipse(0, 0, L * 0.9, H * 1.1, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = d.fin; ctx.fillRect(-L * 0.25, -H * 1.9, L * 0.5, H * 0.9); ctx.strokeRect(-L * 0.25, -H * 1.9, L * 0.5, H * 0.9);
    }
  }

  // v0.12 background items. Drawn simply, one shape each, so they read at a glance.
  function clamShape(len, d, t, lw) {   // a shell on the sand that opens and shuts slowly
    var L = len / 2, open = 0.5 + 0.5 * Math.sin(t * 0.5), Ry = L * (0.45 + 0.2 * open), i, a;
    ctx.lineWidth = lw * 0.8; ctx.strokeStyle = OUT; ctx.fillStyle = d.col;
    ctx.beginPath(); ctx.ellipse(0, 0, L, Ry, 0, Math.PI, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = d.fin; ctx.lineWidth = lw * 0.6; ctx.beginPath();
    for (i = 1; i <= 3; i++) { a = Math.PI + i * Math.PI / 4; ctx.moveTo(0, 0); ctx.lineTo(L * Math.cos(a), Ry * Math.sin(a)); }
    ctx.stroke();
    ctx.fillStyle = d.fin; ctx.strokeStyle = OUT; ctx.lineWidth = lw * 0.8;
    ctx.beginPath(); ctx.ellipse(0, 0, L, L * 0.12, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  function rockShape(len, d, lw) {
    var L = len / 2, pts = [[-1, 0.3], [-0.6, -0.6], [0.1, -0.9], [0.8, -0.5], [1, 0.2], [0.5, 0.8], [-0.4, 0.85]], i;
    ctx.beginPath();
    for (i = 0; i < pts.length; i++) { if (i) ctx.lineTo(pts[i][0] * L, pts[i][1] * L * 0.6); else ctx.moveTo(pts[i][0] * L, pts[i][1] * L * 0.6); }
    ctx.closePath();
    ctx.fillStyle = d.col; ctx.strokeStyle = OUT; ctx.lineWidth = lw * 0.8; ctx.fill(); ctx.stroke();
    ctx.fillStyle = d.fin; ctx.beginPath(); ctx.arc(-L * 0.2, -L * 0.2, L * 0.18, 0, Math.PI * 2); ctx.fill();
  }
  function boatShape(len, d, t, lw) {   // a rowing boat rocking on the surface
    var L = len / 2, H = len * 0.12, bob = Math.sin(t * 1.2) * H * 0.2;
    ctx.lineWidth = lw * 0.8; ctx.strokeStyle = OUT;
    ctx.fillStyle = d.fin;
    ctx.beginPath(); ctx.moveTo(-L, bob); ctx.lineTo(L, bob); ctx.lineTo(L * 0.7, H + bob); ctx.lineTo(-L * 0.7, H + bob);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = d.col; ctx.fillRect(-L * 0.35, -H * 1.1 + bob, L * 0.7, H * 1.1); ctx.strokeRect(-L * 0.35, -H * 1.1 + bob, L * 0.7, H * 1.1);
    ctx.beginPath(); ctx.moveTo(0, -H * 1.1 + bob); ctx.lineTo(0, -H * 3 + bob); ctx.stroke();   // mast
    ctx.beginPath(); ctx.moveTo(0, -H * 3 + bob); ctx.lineTo(L * 0.5, -H * 1.2 + bob); ctx.lineTo(0, -H * 1.2 + bob);
    ctx.closePath(); ctx.fill(); ctx.stroke();   // sail
  }
  function subShape(len, d, t, lw) {   // a small submarine: hull, conning tower, periscope, porthole, tail
    var L = len / 2, H = len * 0.17;
    ctx.lineWidth = lw * 0.8; ctx.strokeStyle = OUT;
    ctx.fillStyle = d.col;
    ctx.beginPath(); ctx.ellipse(0, 0, L, H, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = d.fin; ctx.fillRect(-L * 0.2, -H * 2.1, L * 0.3, H * 1.2); ctx.strokeRect(-L * 0.2, -H * 2.1, L * 0.3, H * 1.2);
    ctx.beginPath(); ctx.moveTo(0, -H * 2.1); ctx.lineTo(0, -H * 2.8); ctx.lineTo(L * 0.1, -H * 2.8); ctx.stroke();
    ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(L * 0.35, -H * 0.1, Math.max(2, H * 0.3), 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = d.fin; ctx.beginPath(); ctx.moveTo(-L * 0.9, 0); ctx.lineTo(-L * 1.25, -H * 0.9); ctx.lineTo(-L * 1.25, H * 0.9);
    ctx.closePath(); ctx.fill(); ctx.stroke();
  }
  function urchinShape(len, d, t, lw) {   // a round body with spines all round (the spines are the protection)
    var R = len * 0.3, i, a, r2;
    ctx.lineCap = 'round'; ctx.strokeStyle = d.fin; ctx.lineWidth = lw * 0.9;
    for (i = 0; i < 14; i++) {
      a = i * Math.PI * 2 / 14 + Math.sin(t * 0.8 + i) * 0.05; r2 = R * (1.6 + 0.3 * ((i * 7) % 3) / 2);
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * R * 0.8, Math.sin(a) * R * 0.8); ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2); ctx.stroke();
    }
    ctx.fillStyle = d.col; ctx.strokeStyle = OUT; ctx.lineWidth = lw * 0.8;
    ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  function shrimpShape(len, d, t, lw) {   // a curled body with feelers at the head (right)
    var L = len / 2, rad = len * 0.07, i, x, y, hx = L * 0.72, hy = -L * 0.5;
    ctx.lineWidth = lw * 0.6; ctx.strokeStyle = OUT; ctx.fillStyle = d.col;
    for (i = 0; i < 5; i++) {
      x = -L * 0.8 + i * L * 0.38; y = -Math.pow(i / 4, 2) * L * 0.5 + Math.sin(t * 5 + i) * rad * 0.2;
      ctx.beginPath(); ctx.arc(x, y, rad * (1.1 - i * 0.08), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.strokeStyle = d.fin; ctx.lineWidth = lw * 0.5; ctx.beginPath();
    ctx.moveTo(hx, hy); ctx.lineTo(hx + L * 0.33, hy - L * 0.3); ctx.moveTo(hx, hy); ctx.lineTo(hx + L * 0.23, hy - L * 0.4); ctx.stroke();
    ctx.fillStyle = '#1d2a33'; ctx.beginPath(); ctx.arc(hx, hy, rad * 0.35, 0, Math.PI * 2); ctx.fill();
  }

  // v0.11 trash on or off (Settings → Trash in the sea). On by default.
  function trashOn() {
    try { return localStorage.getItem('fish_trash') !== 'off'; } catch (e) { return true; }
  }

  // v0.13: plankton as tiny see-through copepods (a teardrop body, two long feelers), chum as ragged red bits.
  function planktonDraw(len, d) {
    var r = Math.max(1.5, len * 0.28);
    if (d.id === 'chum') {
      ctx.fillStyle = 'rgba(200,70,60,0.85)';
      ctx.beginPath(); ctx.moveTo(-r, -r * 0.4); ctx.lineTo(r * 0.3, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r * 0.8); ctx.closePath(); ctx.fill();
      return;
    }
    ctx.fillStyle = 'rgba(255,236,170,0.75)';
    ctx.beginPath(); ctx.ellipse(0, 0, r, r * 0.55, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,240,200,0.6)';
    ctx.lineWidth = Math.max(0.5, r * 0.15);
    ctx.beginPath(); ctx.moveTo(r * 0.8, 0); ctx.lineTo(r * 2.2, -r * 1.1); ctx.moveTo(r * 0.8, 0); ctx.lineTo(r * 2.2, r * 0.9);
    ctx.moveTo(-r, 0); ctx.lineTo(-r * 1.8, 0); ctx.stroke();
    ctx.fillStyle = 'rgba(255,90,60,0.9)'; ctx.beginPath(); ctx.arc(r * 0.5, 0, Math.max(0.5, r * 0.18), 0, Math.PI * 2); ctx.fill();
  }

  function drawEntity(e, t) {
    if (e.friend && e.joinT !== undefined && e.joinT < JOIN_S) {   // v0.12: a new friend fades in as it joins you
      ctx.globalAlpha = 0.4 + 0.6 * e.joinT / JOIN_S; drawBody(e, e.desc || e.sp, t); ctx.globalAlpha = 1;
      return;
    }
    if (e.morph) {   // v0.12: a school member changing form cross-fades from its old look to its new one
      var p = clamp(e.morph.t / e.morph.dur, 0, 1);
      ctx.globalAlpha = 1 - p; drawBody(e, e.morph.from, t);
      ctx.globalAlpha = p; drawBody(e, e.sp, t);
      ctx.globalAlpha = 1;
      return;
    }
    drawBody(e, e.desc || e.sp, t);
  }
  function drawBody(e, d, t) {
    var len = lenFor(e.size, d.shape), lw = 2.4 / cam.scale;
    var f = e.facing || 1;
    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.scale(f, 1);
    ctx.rotate(clamp((e.vy || 0) / 500, -0.3, 0.3) * f);
    var shape = d.shape;
    // v0.13: swim effort from the fish's speed against its usual speed; the phase advances in the update (swimPhase).
    var spd = Math.hypot(e.vx || 0, e.vy || 0), sw = clamp(spd / Math.max(40, d.speed || 80), 0.15, 1.5);
    if (shape !== 'plankton' && window.FishArt && FishArt.draw(ctx, d, len, { t: t, ph: e.ph || t * 1.5, sw: sw, lw: lw, px: len * cam.scale })) { ctx.restore(); return; }
    if (shape === 'plankton') planktonDraw(len, d);
    else if (shape === 'crab') crabShape(len, d, t, lw);
    else if (shape === 'trash') trashShape(len, d, t, lw);
    else if (shape === 'clam') clamShape(len, d, t, lw);
    else if (shape === 'rock') rockShape(len, d, lw);
    else if (shape === 'boat') boatShape(len, d, t, lw);
    else if (shape === 'sub') subShape(len, d, t, lw);
    else if (shape === 'urchin') urchinShape(len, d, t, lw);
    else if (shape === 'shrimp') shrimpShape(len, d, t, lw);
    ctx.restore();
  }

  // ---------- levels and populations ----------
  // Sea anemones are the safe spots (v0.11): spread around the sea. A fish under one is not hunted there.
  var ANEMONE_R = 90;
  function makeAnemones(info) {
    var count = Math.max(6, Math.round(info.W / ANEMONE_SPACING)), list = [], i;
    for (i = 0; i < count; i++) {
      var ax = ((((i + rand(-0.3, 0.3)) * info.W / count) % info.W) + info.W) % info.W;
      list.push({ x: ax, y: bedY(ax) - 10 });
    }
    return list;
  }

  // v0.12: after a level-up the sea is calm for CALM_S seconds. No new fish swim in, you cannot level up again,
  // and nothing bites your school, so a run of meals cannot jump several levels at once.
  // Your school changes form over morphTime (slow species take longer, quick ones less).
  var CALM_S = 5;
  function morphTime(sp) { return sp.speed < 40 ? 7 : sp.speed >= 100 ? 3.5 : 5; }
  // v0.12 background items (Settings → Background items). On by default.
  function bgOn() { try { return localStorage.getItem('fish_bg') !== 'off'; } catch (e) { return true; } }

  // v0.12 evolution: on each level you become one of its forms (its first species, or one of its five forms),
  // picked at random but weighted towards how you play. Biting leans to biters (atk), swimming to fast forms (spd),
  // time with allies near you to tough ones (hp). The style is a running mix: half this level, half the levels before.
  function styleLvl() { return run.styleLvl || (run.styleLvl = { bite: 0, swim: 0, ally: 0, t: 0 }); }
  function formsOf(n) { var lead = D.leadOf(n); return SPECIES.filter(function (sp) { return sp.tier === n && (sp.form || sp === lead); }); }
  function formWeights(pool, st) {
    return pool.map(function (sp) {
      var dot = st.a * (sp.atk || 1) + st.s * (sp.spd || 1) + st.h * (sp.hp || 1);
      return Math.exp(6 * (dot - (st.a + st.s + st.h)));
    });
  }
  function pickForm(n) {
    var s = styleLvl(), t = Math.max(1, s.t);
    // This level, each against a plain baseline: 12 bites a minute, swimming 60% of the time, 1.5 allies near you.
    var a = s.bite / t * 60 / 12, w = s.swim / t / 0.6, h = s.ally / t / 1.5, sum = a + w + h;
    var now = sum > 0 ? { a: a / sum, s: w / sum, h: h / sum } : null, prev = run.style;
    var st = now && prev ? { a: (now.a + prev.a) / 2, s: (now.s + prev.s) / 2, h: (now.h + prev.h) / 2 } : (now || prev || { a: 0, s: 0, h: 0 });
    run.style = st;
    run.styleLvl = { bite: 0, swim: 0, ally: 0, t: 0 };
    var pool = formsOf(n), ws = formWeights(pool, st), total = ws.reduce(function (x, y) { return x + y; }, 0), roll = Math.random() * total, i;
    for (i = 0; i < pool.length; i++) { roll -= ws[i]; if (roll <= 0) return pool[i]; }
    return pool[pool.length - 1];
  }

  function enterLevel(n) {
    var r = run;
    // Fish keep their places around you: remember each offset, then place them again on the new, larger sea.
    var offs = r.npcs.map(function (o) { return dxW(o.x, r.x); });
    var offY = r.npcs.map(function (o) { return o.y - r.y; });   // v0.11: keep the height too, so allies stay with you
    r.info = D.levelInfo(n);
    r.level = n;
    if (r.stats) r.stats.levelAt[n - 1] = Math.round(r.t * 10) / 10;
    r.goal = r.info.goal;
    r.x = r.info.W / 2;
    r.y = r.info.H / 2;
    r.npcs.forEach(function (o, i) {
      o.x = wrapX(r.x + offs[i]);
      o.y = clamp(r.y + offY[i], 20, bedY(o.x) - 10);
      o.anchor = { x: o.x, y: o.anchor.y + (o.y - (r.y + offY[i])) };
    });
    r.anemones = makeAnemones(r.info);
    r.birds = makeBirds(r.info);
    r.flora = makeFlora(r.info);
    r.reef = makeReef(r.info);
    r.scenery = FishScenery.make(r.info, bedY);   // divers and shipwrecks (js/scenery.js)
    syncForest();
    r.vx = 0;
    r.vy = 0;
    r.inv = CALM_S;   // v0.12: the calm: nothing bites you while it lasts
    r.calmT = CALM_S;
    cam.x = r.x;
    cam.y = r.y;
    // The fish already around you stay. New species only appear far away, gradually (see fillPopulations).
    if (r.zoneFrom !== r.info.zone) { r.zoneOld = r.zoneFrom || r.info.zone; r.zoneFrom = r.info.zone; r.bgT = 0; }
    var lead = pickForm(n), evolved = !!r.form && r.form.id !== lead.id;
    r.form = lead;
    (r.path = r.path || []).push({ n: n, id: lead.id, name: lead.name, build: lead.build || 'all-round' });   // your evolution path
    if (evolved) r.npcs.forEach(function (o) {   // v0.12: your school changes form over a few seconds, not at once
      if (o.pod && !o.dead) o.morph = { from: o.morph ? o.morph.from : o.sp, t: 0, dur: morphTime(lead) };
    });
    var say = lead.build ? D.BUILDS[lead.build].say : 'all-round';
    showBanner(evolved ? 'Evolved into ' + lead.name + '!' : 'Level ' + n + ': ' + r.info.name,
      (evolved ? 'Level ' + n + ': ' + r.info.name + '. ' + lead.name + ': ' + say + '. ' : '') + 'Goal: size ' + Math.round(r.info.goal), 3200);
  }

  // v0.13: a wild fish's size in play. The species list keeps the old sizes (whale shark 100), but since v0.10 you start
  // at 3 and the goals run to 300, so fish are scaled by TUNE.fishScale (3). Without it nothing in the sea was big
  // enough to eat or to fear from level 13 on (measured: 0 edible fish and 0 threats at levels 14 and 18).
  // Food, the creatures and the background items are placed by level, not by size, and keep their sizes.
  function spSize(sp) {
    if (sp.kind === 'food' || sp.trash || sp.bg || sp.id === 'turtle' || sp.id === 'crab' || sp.id === 'moon') return sp.size;
    return sp.size * TUNE.fishScale;
  }

  function spawnNPC(sp, initial) {
    var r = run, W = r.info.W, H = r.info.H, x = 0, y = 0, tries = 0;
    if (r.arriving) {
      // Arrivals come in from the far side of the sea (the sea wraps, so there are no edges).
      x = wrapX(r.x + (Math.random() < 0.5 ? -1 : 1) * rand(W * 0.35, W * 0.5));
      y = rand(40, bedY(x) - 30);
    } else {
      do {
        x = wrapX(r.x + rand(-W / 2, W / 2));
        y = rand(40, bedY(x) - 30);
        tries++;
      } while (distXY(x, y, r.x, r.y) < (initial ? 380 : 520) && tries < 12);
    }
    r.npcs.push({
      sp: sp, x: x, y: y, vx: 0, vy: 0,
      size: sp.kind === 'food' ? sp.size : spSize(sp) * rand(0.9, 1.12),
      spd: rand(0.9, 1.1), facing: Math.random() < 0.5 ? 1 : -1,
      t: rand(0, 6), anchor: { x: x, y: y }, tgt: null, tT: 0,
      cool: rand(0, 2), lunge: 0, lx: 0, ly: 0, locked: false, lockT: 0, dead: false,
      hp: maxHpOf(spSize(sp)), maxHp: maxHpOf(spSize(sp)), biteT: 0,
      arrive: r.arriving ? 6 : 0
    });
    // Kelp: plankton and small fish gather round a patch, ambush fish patrol one (the loop).
    var nn = r.npcs[r.npcs.length - 1], pa = r.flora && r.flora.length ? r.flora[Math.floor(Math.random() * r.flora.length)] : null;
    var gather = !r.arriving && pa && ((sp.kind === 'food' && Math.random() < 0.6) || (sp.kind === 'prey' && Math.random() < 0.6) || (sp.kind === 'ambush' && Math.random() < 0.8));
    if (gather) {
      var ax = wrapX(pa.x + rand(-70, 70)), ay = bedY(ax) - rand(40, 110);
      if (distXY(ax, ay, r.x, r.y) > (initial ? 380 : 520)) {
        nn.anchor = { x: ax, y: ay }; nn.x = ax; nn.y = ay;
        if (sp.kind === 'ambush') nn.patch = pa;
      }
    }
  }

  // ---------- combat: health, bites and chum ----------
  // A bite takes off the attacker's attack value. Small fish have 1 health, so one bite is enough;
  // bigger fish take several bites, with a pause between bites (player 0.6 s, fish 0.9 s).
  // The player's bite timer is at least one second (v0.8), and eating chum or plankton also starts it.
  var BITE_S = TUNE.biteS, STRIKE_S = TUNE.strikeS;
  // Hit points are doubled (v0.8). Fish of size 4 or more take several bites (4 to 10); smaller fish go in two or more.
  // From level 10 on, fish have twice the hit points again (v0.9): several bites to take down a prey.
  function maxHpOf(size) {
    var late = run && run.info.n >= 10 ? TUNE.lateHp : 1;
    return late * 2 * (size >= 4 ? Math.max(2, Math.round(size / 2)) : Math.max(1, Math.round(size / 3)));
  }
  function atkOf(size) { return 1 + Math.floor(size / 8); }
  function playerMaxHp(size) { return TUNE.playerHp * (10 + Math.floor(size / 2)); }
  var CHUM_CAP = 200;
  var CHUM = { id: 'chum', name: 'Chum', kind: 'food', temper: 'docile', shape: 'plankton', size: 0.6, speed: 20, col: '#ffb4a2' };

  // A fish of size 4 or more leaves chum behind when it dies. Chum draws small fish in to feed and school.
  // From level 5 a big fish (relative to you) leaves two big chunks instead: they are drawn larger and you can still eat
  // them. A chunk is BIG_CHUM_SHARE of the dead fish's size (at most BIG_CHUM_MAX of yours), and counts as big while it
  // is at least BIG_CHUM_MIN of your size, so it comes from a fish of at least three quarters your size.
  var BIG_CHUM_SHARE = 0.2, BIG_CHUM_MIN = 0.15, BIG_CHUM_MAX = 0.4;
  function dropChum(n) {
    if (n.sp.kind === 'food' || n.size < 4) return;
    if ((run.chumN || 0) >= CHUM_CAP) return;   // v0.13: the sea holds at most CHUM_CAP bits (it reached thousands later on)
    var bit = Math.min(n.size * BIG_CHUM_SHARE, run.size * BIG_CHUM_MAX);
    var big = run.info.n > FOOD_LAST_LEVEL && bit >= run.size * BIG_CHUM_MIN;
    var count = big ? 2 : Math.min(12, Math.max(1, Math.round(n.size / 4)));   // bits: about a quarter of its size, in pieces
    for (var i = 0; i < count; i++) {
      run.npcs.push({
        sp: CHUM, x: n.x + rand(-40, 40), y: n.y + rand(-40, 40), vx: 0, vy: 0, size: big ? bit : CHUM.size, big: big,
        spd: 1, facing: 1, t: rand(0, 6), anchor: { x: n.x, y: n.y }, tgt: null, tT: 0, cool: 0,
        lunge: 0, lx: 0, ly: 0, locked: false, lockT: 0, dead: false, hp: 1, maxHp: 1, biteT: 0, life: 25
      });
    }
  }

  // A pack hunter that locks on wakes its pack-mates within 500 (v0.9): the pack hunts together.
  function shareLock(n) {
    if (n.pack === undefined) return;
    run.npcs.forEach(function (o) {
      if (o !== n && o.pack === n.pack && !o.dead && !o.locked && distW(o, n) < 500) {
        o.locked = true;
        o.lockT = n.lockT;
      }
    });
  }

  // ---------- your school (from level 10) ----------
  // A pod of your own species follows you, bites smaller fish, and grows with you.
  // Eating chum near the pod has a chance to add a member (up to 12).
  // The school grows with your level, and it does not come back once its members are eaten (v0.8).
  // run.podSpawns counts every member ever added (levels and chum), so a dead member is never replaced.
  // v0.12: the school is at most 5. Any more would drift off, so they are never added.
  function podTarget() { return run.info.n >= 10 ? Math.min(5, 2 + (run.info.n - 10)) : 0; }

  // The school takes on your current species when you evolve (v0.8).
  function podSpecies() {
    if (!run.podSp || run.podFor !== run.form.id) {
      run.podFor = run.form.id;
      run.podSp = Object.assign({}, run.form, { id: run.form.id + '-pod', kind: 'prey', temper: 'docile', school: true });
    }
    return run.podSp;
  }

  // bought: an ally from the ally button (it does not count toward the school's level-based members).
  // v0.12 school cap: school, bought allies and friends together never exceed POD_CAP (5). Each spawn checks it.
  var POD_CAP = 5;
  function podCount() { return run.npcs.filter(function (o) { return o.pod && !o.dead; }).length; }
  function spawnPod(bought) {
    var r = run, a = rand(0, Math.PI * 2);
    if (!bought) r.podSpawns = (r.podSpawns || 0) + 1;
    r.npcs.push({
      sp: podSpecies(), pod: true, ally: !!bought, podA: a, x: r.x + Math.cos(a) * 90, y: r.y + Math.sin(a) * 90,
      vx: 0, vy: 0, size: Math.max(0.5, r.size * 0.5), spd: 1, facing: 1, t: rand(0, 6), anchor: { x: r.x, y: r.y },
      tgt: null, tT: 0, cool: 0, lunge: 0, lx: 0, ly: 0, locked: false, lockT: 0, dead: false,
      hp: 0, maxHp: 0, biteT: 0, arrive: 0
    });
    r.npcs[r.npcs.length - 1].hp = maxHpOf(r.size * 0.5);
    r.npcs[r.npcs.length - 1].maxHp = r.npcs[r.npcs.length - 1].hp;
  }

  function updatePods() {
    var r = run, want = podTarget();
    while ((r.podSpawns || 0) < want && podCount() < POD_CAP) spawnPod();   // only new levels add members; eaten ones stay gone
  }

  // Allies (v0.9): one EXP (size) buys an allied fish. Each living ally adds one to the price,
  // so when allies die the price falls back with them.
  // v0.12 followers: your bought allies and your friends. Their total size may not exceed ALLY_LIMIT x your size.
  // Over the limit, one follower is released at a time (it turns back into a wild fish) until you are under it.
  // Friends (see tendFollowers) are not bought, so they do not raise the price of the next ally.
  var ALLY_LIMIT = 2, RELEASE_S = 0.6;
  function followers() { return run.npcs.filter(function (o) { return o.ally && !o.dead; }); }
  function followerMass() { return followers().reduce(function (a, o) { return a + o.size; }, 0); }
  function liveAllies() { return run.npcs.filter(function (o) { return o.ally && !o.friend && !o.dead; }).length; }
  function allyCost() { return liveAllies() + 1; }

  // v0.12 friends: a fish of your body shape, 90% to 100% of your size, that stays just outside your bite range
  // for FRIEND_S seconds joins you. Touching it (an attack) or moving away starts the wait again.
  // A released friend waits FRIEND_BACK_S before it can be befriended again.
  var FRIEND_S = 3, JOIN_S = 2, FRIEND_BACK_S = 20;
  function joinFriend(o) {
    o.ally = true; o.pod = true; o.friend = true; o.joinT = 0; o.greetT = 0; o.joinRing = 0.8;
    o.podA = Math.random() * Math.PI * 2;   // its place round you, as the school has
    burst(o.x, o.y, '#5fd0c0', 8);
    floatText(o.x, o.y, 'Friend!');
    FishSound.play('eat');
  }
  function releaseFollower(o) {
    o.ally = false; o.pod = false; o.friend = false; o.morph = null; o.joinT = undefined; o.greetT = 0;
    o.friendBackAt = run.t + FRIEND_BACK_S;
    burst(o.x, o.y, '#9aa5ad', 6);
    floatText(o.x, o.y, 'Released');
  }
  function tendFollowers(dt) {
    var r = run, P = r.size, shape = playerDesc().shape;
    r.releaseT = Math.max(0, (r.releaseT || 0) - dt);
    if (followerMass() > ALLY_LIMIT * P && r.releaseT <= 0) {
      var big = null;
      followers().forEach(function (o) { if (!big || o.size > big.size) big = o; });
      if (big) releaseFollower(big);
      r.releaseT = RELEASE_S;
    }
    r.npcs.forEach(function (o) {
      if (o.dead) return;
      var eligible = !o.pod && !o.ally && o.sp.kind === 'prey' && !o.sp.sting && !o.sp.trash && o.sp.shape === shape &&
        o.size >= P * 0.9 && o.size <= P && r.t >= (o.friendBackAt || 0);
      // The same reach as checkContact (contact below 0.36 of the two lengths); the friend band is just outside it.
      var sum = lenFor(P, 'round') + lenFor(o.size, o.sp.shape), d = distW(o, r);
      if (!eligible || d < sum * 0.36 || d > sum * 0.9) { o.greetT = 0; return; }
      o.greetT = (o.greetT || 0) + dt;
      if (o.greetT >= FRIEND_S && followerMass() + o.size <= ALLY_LIMIT * P && podCount() < POD_CAP) joinFriend(o);
    });
  }
  function buyAlly() {
    if (!run || mode !== 'play' || paused) return;
    var cost = allyCost();
    // v0.11: EXP is size. Buying spends the growth of this level, never the levels you have already reached.
    if (run.size - cost < run.info.enterSize) { floatText(run.x, run.y, 'Not enough EXP left on this level'); return; }
    // v0.12: an ally would be as big as half of you; refuse it if the followers would go over the limit.
    if (followerMass() + Math.max(0.5, run.size * 0.5) > ALLY_LIMIT * run.size) { floatText(run.x, run.y, 'Your allies are full'); return; }
    if (podCount() >= POD_CAP) { floatText(run.x, run.y, 'Your school is full (5)'); return; }
    run.size -= cost;
    run.allySpent = (run.allySpent || 0) + cost;   // test hook: what buys have charged in total
    spawnPod(true);
    floatText(run.x, run.y, '-' + cost + ' EXP: ally');
    FishSound.play('eat');
  }

  // v0.11: allies heal like you do. Four seconds without a hit, then they regain a third of their health a second.
  // Eating food heals an ally by 1 at once.
  function healAlly(n, amount) { n.hp = Math.min(n.maxHp, n.hp + amount); }
  // v0.11 Attack: for 8 seconds your allies go for the fish you last bit (or the nearest fish near you), and
  // stop running from bigger ones. Ready again after 20 seconds.
  var CMD_S = 8, CMD_COOL = 20;
  function commandAllies() {
    if (!run || mode !== 'play' || paused) return;
    if (followers().length === 0) { floatText(run.x, run.y, 'No allies'); return; }
    if ((run.cmdCd || 0) > 0) { floatText(run.x, run.y, 'Ready in ' + Math.ceil(run.cmdCd) + 's'); return; }
    var tgt = run.lastBit && !run.lastBit.dead && !run.lastBit.pod && distW(run.lastBit, run) < 400 && podMayBite(run.lastBit) ? run.lastBit : null;
    if (!tgt) {
      var best = 300;
      run.npcs.forEach(function (o) {
        if (o.ally || o.pod || o.dead || o.sp.kind === 'food' || o.sp.kind === 'harmless' || !podMayBite(o)) return;
        var d = distW(o, run);
        if (d < best) { best = d; tgt = o; }
      });
    }
    if (!tgt) { floatText(run.x, run.y, 'No target'); return; }
    run.cmd = { target: tgt, t: CMD_S };
    run.cmdCd = CMD_COOL;
    floatText(tgt.x, tgt.y, 'Attack!');
    FishSound.play('eat');
  }

  // Your school, allies and friends eat only what you could: the same food rule and eating floor, never your own
  // species or a stinger. They may still bite back at a fish that has bitten one of them in the last DEFEND_S seconds
  // (a kill made that way feeds you nothing).
  var DEFEND_S = 4;
  function podEdible(o) {
    if (o.sp.kind === 'food') return canEatFood(o);
    return o.sp.kind !== 'harmless' && !o.sp.sting && o.sp.id !== playerDesc().id && o.size >= run.size * edibleMin();
  }
  function podMayBite(o) { return podEdible(o) || (o.sp.kind !== 'food' && o.foeT !== undefined && run.t - o.foeT < DEFEND_S); }

  // An ally's meal feeds you: half of what you would get from the same meal (v0.10).
  // Growth is checked after the NPC update, not here, so a level change cannot happen mid-loop.
  var ALLY_SHARE = 0.5;
  function allyCredit(meal) {
    var r = run, gain = mealGain(meal) * ALLY_SHARE;
    r.size += gain;
    r.growPending = true;
    floatText(meal.x, meal.y, '+' + gainText(gain));
  }

  // v0.13: advance a fish's tail-beat phase (drawn by FishArt): faster when it swims hard, slower when it is big.
  function swimPhase(o, dt, sp) {
    o.ph = (o.ph || Math.random()) + dt * (window.FishArt ? FishArt.beat(Math.hypot(o.vx, o.vy), lenFor(o.size, sp.shape)) : 2);
  }

  function updatePodMember(n, dt) {
    var r = run, sp = n.sp;
    n.t += dt;
    swimPhase(n, dt, sp);
    n.biteT = Math.max(0, n.biteT - dt);
    if (n.morph) {   // v0.12: the school changes form over a few seconds (the old and new looks cross-fade, see drawEntity)
      n.morph.t += dt;
      if (n.morph.t >= n.morph.dur) { n.sp = podSpecies(); n.morph = null; }
    }
    if (n.friend && n.joinT !== undefined && n.joinT < JOIN_S) n.joinT += dt;   // a new friend fades in as it joins
    if (n.joinRing > 0) n.joinRing = Math.max(0, n.joinRing - dt);
    if (!n.friend) n.size = Math.max(0.5, r.size * 0.5);       // the pod grows as you grow; a friend keeps its own size
    n.hp = Math.min(n.hp, maxHpOf(n.size)); n.maxHp = maxHpOf(n.size);
    if (n.ally) {   // v0.11: heal after a pause without a hit
      if (n.lastHp !== undefined && n.hp < n.lastHp) n.quietT = 0; else n.quietT = (n.quietT || 0) + dt;
      if (n.quietT > 4 && n.hp < n.maxHp) healAlly(n, n.maxHp / 3 * dt);
      n.lastHp = n.hp;
    }
    // Run from a predator four times its size (v0.8). An ally runs from any fish that could eat it (v0.10).
    // Otherwise attack: the nearest fish it can eat within 220 (only fish up to 0.6x its size, so the school is
    // not overpowering). Otherwise an ally eats the nearest chum or plankton. Otherwise keep station beside you.
    // Allies stay near you (v0.10): they only hunt or forage within LEASH of you, and an ally past it heads back.
    var LEASH = 300;
    var nearYou = function (o) { return distW(o, r) < LEASH; };
    var away = n.ally && distW(n, r) > LEASH;
    // v0.10: values decide. Run from a fish that out-fights this one (attack x health); go for one it can beat.
    // The bites come from the fight loop in update(), so this only steers.
    var big = findNear(n, 260, function (o) { return !o.pod && canBite(o.sp) && fightPower(o) > fightPower(n); });
    var prey = big || away ? null : findNear(n, 220, function (o) { return !o.pod && o.sp.kind !== 'food' && o.sp.kind !== 'harmless' && fightPower(o) <= fightPower(n) && podMayBite(o) && (!n.ally || nearYou(o)); });
    var cmd = n.ally && r.cmd && !r.cmd.target.dead ? r.cmd.target : null;   // v0.11: Attack overrides running and foraging
    if (cmd) { big = null; prey = cmd; }
    var food = big || prey || away || !n.ally ? null : findFeed(n, function (o) { return nearYou(o) && podEdible(o); });
    var tx, ty, s;
    if (big) {
      var bdx = dxW(n.x, big.x), bdy = n.y - big.y, bd = Math.hypot(bdx, bdy) || 1;
      tx = n.x + bdx / bd * 260; ty = n.y + bdy / bd * 260; s = 260;
    } else if (prey) {
      tx = prey.x; ty = prey.y; s = 190;
    } else if (food) {
      tx = food.x; ty = food.y; s = 170;
      if (distW(food, n) < 30 && !food.dead) {
        food.dead = true;
        burst(food.x, food.y, food.sp.col || '#ffffff', 4);
        allyCredit(food);
        healAlly(n, 1);
      }
    } else {
      tx = r.x + Math.cos(n.podA + n.t * 0.5) * 90; ty = r.y + Math.sin(n.podA + n.t * 0.5) * 90; s = 200;
    }
    var tdx = dxW(tx, n.x), tdy = ty - n.y, dd = Math.hypot(tdx, tdy) || 1;
    // v0.12: in the tide's pull your school and friends barely steer and swim weakly, so the tide takes them away.
    var pull = tideLevels().pull, hold = 1 - 0.9 * pull;
    s *= 1 - 0.7 * pull;
    n.vx += (tdx / dd * s - n.vx) * Math.min(1, dt * 4 * hold);
    n.vy += (tdy / dd * s - n.vy) * Math.min(1, dt * 4 * hold);
    n.x = wrapX(n.x + n.vx * dt); n.y = clamp(n.y + n.vy * dt, 20, bedY(n.x) - 10);
    tideNudge(n, dt, 1.8);   // v0.12: the tide pulls your school and friends further than you, so they scatter
    if (Math.abs(n.vx) > 3) n.facing = n.vx > 0 ? 1 : -1;
  }

  // A school fish that is bitten calls on its schoolmates. Nearby schoolmates bite back at the attacker.
  function schoolDefend(victim, attacker) {
    if (!victim.sp.school || victim.ball) return;   // bait balls defend by their shape, not by biting
    var r = run, isPlayer = attacker === null;
    var ax = isPlayer ? r.x : attacker.x, ay = isPlayer ? r.y : attacker.y;
    for (var i = 0; i < r.npcs.length; i++) {
      var o = r.npcs[i];
      if (o === victim || o === attacker || o.dead || o.sp !== victim.sp || o.biteT > 0 || o.ball) continue;
      if (distW(o, victim) > 220 || distXY(o.x, o.y, ax, ay) > 260) continue;
      if (isPlayer && o.size < r.size * TUNE.nibbleMin) continue;   // v0.13: too small to take you on
      o.biteT = STRIKE_S;
      if (attacker && attacker.pod) o.foeT = r.t;   // it bit one of yours, so yours may bite it
      var dmg = atkOf(o.size);
      if (isPlayer) { hurt(o, dmg); continue; }
      attacker.hp -= dmg;
      burst(attacker.x, attacker.y, '#d9473a', 3);
      if (attacker.hp <= 0 && !attacker.dead) { attacker.dead = true; dropChum(attacker); }
    }
  }

  // v0.12 spatial grid: each frame the fish are sorted into 300-unit cells, so a search looks at the cells near it
  // instead of every fish (the all-pairs search was most of the frame time). The grid is a little stale while fish
  // move within a frame (well under GRID_SLACK units), so searches reach that much further than their radius.
  // v0.13: the slack was a whole extra cell each way (7 x 7 cells for a 300 search); it is now 40 units (3 x 3 cells),
  // which made the update about three times faster at level 1 (measured with tools/balance.js).
  var GRID = 300, GRID_SLACK = 40;
  function buildGrid() {
    // v0.13: cells are a flat array indexed by number (string keys made garbage on every search).
    var r = run, cols = Math.ceil(r.info.W / GRID), rows = Math.ceil(r.info.H / GRID), g = new Array(cols * rows), i, o, k;
    for (i = 0; i < r.npcs.length; i++) {
      o = r.npcs[i];
      if (o.dead) continue;
      k = (Math.floor(wrapX(o.x) / GRID) % cols) * rows + clamp(Math.floor(o.y / GRID), 0, rows - 1);
      (g[k] = g[k] || []).push(o);
    }
    r.grid = { g: g, cols: cols, rows: rows };
  }
  // Calls fn for each fish that may be within rad of n (a superset: the caller checks the exact distance).
  function eachNear(n, rad, fn) {
    var grid = run.grid, dx, dy, gx, gy, cell, i;
    if (!grid) { for (i = 0; i < run.npcs.length; i++) fn(run.npcs[i]); return; }
    var cx = Math.floor(wrapX(n.x) / GRID), cy = clamp(Math.floor(n.y / GRID), 0, grid.rows - 1), k = Math.ceil((rad + GRID_SLACK) / GRID);
    for (dx = -k; dx <= k; dx++) for (dy = -k; dy <= k; dy++) {
      gx = ((cx + dx) % grid.cols + grid.cols) % grid.cols; gy = cy + dy;
      if (gy < 0 || gy >= grid.rows) continue;
      cell = grid.g[gx * grid.rows + gy];
      if (cell) for (i = 0; i < cell.length; i++) fn(cell[i]);
    }
  }
  function findNear(n, rad, test) {
    var best = null, bd = rad;
    eachNear(n, rad, function (o) {
      if (o === n || o.dead || !test(o)) return;
      var d = distW(o, n);
      if (d < bd) { bd = d; best = o; }
    });
    return best;
  }

  // Food close by: chum first, then plankton and krill.
  function findFeed(n, ok) {
    var keep = ok || function () { return true; };
    return findNear(n, 260, function (o) { return o.sp === CHUM && keep(o); }) ||
      findNear(n, 180, function (o) { return o.sp.kind === 'food' && keep(o); });
  }

  // ---------- bait balls ----------
  // Family request: "at larger levels the smaller bait fish should swim in larger and larger balls, to be more
  // defensive". From level BALL.from the sea holds BALL.count balls of small wild schooling fish (by species data),
  // and a ball holds more fish each level. The spawner's size bands pick almost no schooling fish above level 11, so
  // balls are placed by level, and their members are kept inside what you can eat (edibleMin). Members come out of the
  // normal fish quota: far-off prey swim away to make room. Ball fish do not bite; their defence is the ball itself.
  var BALL = {
    from: 3,          // first level with balls
    count: 2,         // balls in the sea
    base: 4, perLevel: 2, max: 36,   // fish in a ball: base + perLevel x level, at most max
    species: 6,       // a bait species is a schooling prey fish of at most this listed size
    spread: 0.38,     // calm radius = this x fish length x sqrt(fish in the ball)
    tight: 0.55,      // an alert ball draws in to this share of its calm radius
    alert: 300,       // you or a predator within this of the ball's edge alerts it
    hold: 1.5,        // seconds a ball stays alert after the danger leaves
    missPer: 0.012, missMax: 0.45,  // chance a bite on a fish in an alert ball misses: missPer x fish, at most missMax
    spook: 8, spookMiss: 0.9        // after you eat one, the ball is wary for spook seconds and most bites miss
  };
  function ballTarget(n) { return n < BALL.from ? 0 : Math.min(BALL.max, BALL.base + BALL.perLevel * n); }
  function isBait(sp) { return !!sp.school && sp.kind === 'prey' && sp.size <= BALL.species; }
  function ballMiss(b) {
    if (!b || b.n < 5) return 0;
    if (b.spook > 0) return BALL.spookMiss;
    return b.alert > 0 ? Math.min(BALL.missMax, BALL.missPer * b.n) : 0;
  }
  // Does a bite on this fish miss? Only inside an alert ball; a straggler has no protection.
  function ballDodge(o) { var b = o.ball; return !!b && distW(o, b) < b.R * 1.6 && Math.random() < ballMiss(b); }

  // Keep a ball fish edible as you grow (or shrink, after a lost life).
  function ballFit(o) {
    var floor = Math.max(0.25, edibleMin()) * run.size, top = 0.86 * run.size;
    if (o.size >= floor * 1.005 && o.size <= top) return;
    o.size = clamp(o.size, floor * 1.02, top);
    o.maxHp = maxHpOf(o.size); o.hp = Math.min(o.hp, o.maxHp);
  }

  // Once a frame, before the fish move: each ball's centre, size and shared heading. One search a ball for danger.
  function updateBalls(dt) {
    var r = run, balls = r.balls || (r.balls = []), i, o, b;
    if (!balls.length) return;
    for (i = 0; i < balls.length; i++) { b = balls[i]; b.n = 0; b.sx = 0; b.sy = 0; b.len = 0; b.size = 0; }
    for (i = 0; i < r.npcs.length; i++) {
      o = r.npcs[i]; b = o.ball;
      if (o.dead) continue;
      if (!b) {   // a loose fish of the same kind joins a ball it meets
        for (var j = 0; j < balls.length; j++) {
          b = balls[j];
          // Only a fish already of a size you can eat joins: joining must not grow a tiny fish into food.
          if (o.sp === b.sp && !o.pod && !o.ally && o.size >= r.size * Math.max(0.25, edibleMin()) && o.size <= r.size * 0.86 &&
              b.size_ < ballTarget(r.info.n) && distW(o, b) < b.R + 200) { joinBall(o, b); b.size_++; break; }
        }
        b = o.ball;
        if (!b) continue;
      }
      if (o.pod || o.ally) { o.ball = null; continue; }
      ballFit(o);
      if (!b.n) { b.rx = o.x; b.ry = o.y; }
      b.n++; b.sx += dxW(o.x, b.rx); b.sy += o.y - b.ry; b.len += lenFor(o.size, o.sp.shape); b.size += o.size;
    }
    r.balls = balls.filter(function (q) { return q.n > 0; });
    r.balls.forEach(function (q) {
      q.size_ = q.n;
      q.x = wrapX(q.rx + q.sx / q.n); q.y = q.ry + q.sy / q.n;
      var len = q.len / q.n, size = q.size / q.n, fx = 0, fy = 0;
      var calmR = BALL.spread * len * Math.sqrt(q.n), reach = BALL.alert + calmR;
      var danger = function (d) {
        var dx = dxW(q.x, d.x), dy = q.y - d.y, l = Math.hypot(dx, dy) || 1;
        if (l < reach) { fx += dx / l; fy += dy / l; q.alert = BALL.hold; }
      };
      q.alert = Math.max(0, q.alert - dt);
      q.spook = Math.max(0, (q.spook || 0) - dt);
      if (!r.hidden) danger(r);
      eachNear(q, reach, function (p) {
        if (!p.dead && !p.ball && (p.sp.kind === 'hunter' || p.sp.kind === 'ambush') && p.size >= size * 1.15) danger(p);
      });
      q.R = calmR * (q.alert > 0 ? BALL.tight : 1);
      var speed = q.sp.speed * (1 + 0.03 * (r.info.n - 1)) * (1 + Math.min(0.4, size / 250)), wx, wy;
      if (fx || fy) { var fl = Math.hypot(fx, fy) || 1; q.dir = Math.atan2(fy / fl, fx / fl); }
      else q.dir += dt * 0.25;
      var pace = speed * (q.alert > 0 ? 1.15 : 0.35);
      wx = Math.cos(q.dir) * pace; wy = Math.sin(q.dir) * pace * (q.alert > 0 ? 1 : 0.4);
      var low = bedY(q.x) - q.R - 40, high = q.R + 60;   // stay off the seabed and the surface
      if (q.y > low) wy = -pace * 0.6; else if (q.y < high) wy = pace * 0.6;
      var turn = Math.min(1, dt * 4);
      q.vx += (wx - q.vx) * turn; q.vy += (wy - q.vy) * turn;
      q.speed = speed;
      // The ball turns over slowly (quicker when alert), never faster than its fish can swim round it.
      q.turned = (q.turned || 0) + dt * Math.min(q.alert > 0 ? 1.4 : 0.5, speed * 0.5 / Math.max(1, q.R));
    });
  }

  function joinBall(o, b) { o.ball = b; o.ba = rand(0, Math.PI * 2); o.br = Math.sqrt(Math.random()); }

  // Where a ball fish wants to go: the ball's own velocity, plus a pull to its place in the slowly turning ball.
  function ballSteer(n) {
    var b = n.ball, a = n.ba + (b.turned || 0);
    var gx = dxW(b.x, n.x) + Math.cos(a) * n.br * b.R, gy = b.y - n.y + Math.sin(a) * n.br * b.R * 0.75;
    var cx = gx * 2, cy = gy * 2, c = Math.hypot(cx, cy), cap = b.speed * 1.2;
    if (c > cap) { cx *= cap / c; cy *= cap / c; }
    return { x: b.vx + cx, y: b.vy + cy };
  }

  // Half the screen's diagonal in world units.
  function viewR() { return Math.hypot(CW, CH) / 2 / cam.scale; }

  // Add k fish to a ball, round (x, y). Far-off prey swim away first, so the sea does not get fuller.
  function fillBall(b, k, x, y) {
    var r = run, i, o, gone = 0, far = viewR() * 1.2;
    for (i = 0; i < r.npcs.length && gone < k; i++) {
      o = r.npcs[i];
      if (o.dead || o.pod || o.ally || o.ball || o.sp.kind !== 'prey' || distW(o, r) < far) continue;
      o.dead = true; gone++;
    }
    var spread = BALL.spread * lenFor(r.size * 0.6, b.sp.shape) * Math.sqrt(k);
    for (i = 0; i < k; i++) {
      spawnNPC(b.sp, false);
      o = r.npcs[r.npcs.length - 1];
      fitRole(o, 'edible', r.size);
      o.x = wrapX(x + rand(-spread, spread)); o.y = clamp(y + rand(-spread, spread) * 0.7, 40, bedY(o.x) - 30);
      o.anchor = { x: o.x, y: o.y }; o.arrive = 0;
      joinBall(o, b);
    }
  }

  function makeBall(x, y) {
    var r = run, n = r.info.n;
    var bait = SPECIES.filter(function (sp) { return isBait(sp) && sp.tier <= n && sp.tier >= n - 3; });
    // Deeper than any small schooling fish lives, the classic bait fish make the balls.
    if (!bait.length) bait = SPECIES.filter(function (sp) { return sp.id === 'sardine' || sp.id === 'anchovy' || sp.id === 'herring'; });
    var b = { sp: bait[Math.floor(Math.random() * bait.length)], x: x, y: y, vx: 0, vy: 0, dir: rand(0, 6), alert: 0, speed: 90,
      n: ballTarget(n), size_: ballTarget(n), R: 0 };
    (r.balls || (r.balls = [])).push(b);
    fillBall(b, b.n, x, y);
    return b;
  }

  // Every refill: at most one ball is made or topped up, always off the screen.
  function tendBalls() {
    var r = run, n = r.info.n, want = ballTarget(n);
    if (!want) return;
    var balls = r.balls || (r.balls = []), seen = viewR(), W = r.info.W;
    var away = function () { return wrapX(r.x + (Math.random() < 0.5 ? -1 : 1) * Math.min(W * 0.45, seen * rand(1.5, 2.5))); };
    for (var i = 0; i < balls.length; i++) {   // a ball left far behind, or eaten down to a few, breaks up
      var b = balls[i];
      if (b.size_ < 4 || distW(b, r) > seen * 6) {
        r.npcs.forEach(function (o) { if (o.ball === b) o.ball = null; });
        balls.splice(i--, 1);
      }
    }
    if (balls.length < BALL.count) { var x = away(); makeBall(x, rand(200, bedY(x) - 200)); return; }
    for (i = 0; i < balls.length; i++) {
      if (balls[i].size_ < want && distW(balls[i], r) > seen + balls[i].R + 100) {
        fillBall(balls[i], want - balls[i].size_, balls[i].x, balls[i].y);
        balls[i].size_ = want;
        return;
      }
    }
  }

  // ---------- populations: the sea adapts to your size ----------
  // Only a non-docile fish with a damaging temper (hunter or ambusher) can hurt you.
  function canHurt(sp) { return (sp.kind === 'hunter' || sp.kind === 'ambush') && sp.temper !== 'docile'; }
  // v0.10: any fish can fight any fish. Food and harmless fish never bite; every other fish does, docile or not.
  // Fights are decided by the values: each bite takes off the attacker's attack, and a fish is out when its health is gone.
  function canBite(sp) { return sp.kind !== 'food' && sp.kind !== 'harmless'; }
  // A fish's fighting value, attack times the bites it can still take. Allies use it to pick fights they can win.
  function fightPower(o) { return atkOf(o.size) * Math.max(1, o.hp); }
  function isThreat(o, P) { return canHurt(o.sp) && o.size >= P * 1.1; }
  function isEdible(o, P) { return o.sp.kind !== 'harmless' && o.sp.kind !== 'food' && o.size <= P * 0.87 && o.size >= P * edibleMin(); }

  // Fish by tier relative to you: below (prey side), same, above (predator side).
  function spread() {
    var t = run.info.n, out = { below: 0, same: 0, above: 0 };
    run.npcs.forEach(function (o) {
      if (o.dead || o.pod || o.sp.kind === 'food') return;
      var d = o.sp.tier - t;
      if (d < 0) out.below++; else if (d === 0) out.same++; else out.above++;
    });
    return out;
  }

  function census() {
    var P = run.size, c = { fish: 0, threat: 0, edible: 0, harmless: 0, food: 0 };
    run.npcs.forEach(function (o) {
      if (o.dead || o.pod) return;
      if (o.sp.kind === 'food') { c.food++; return; }
      c.fish++;
      if (o.sp.kind === 'harmless') c.harmless++;
      if (isThreat(o, P)) c.threat++;
      if (isEdible(o, P)) c.edible++;
    });
    return c;
  }

  // Share of new fish that are threats: the difficulty ratio, raised by up to 50% as time passes.
  function threatShare() {
    var base = D.DIFFICULTY[run.difficulty].share;
    return Math.min(TUNE.threatCap, base * (1 + TUNE.tensionBoost * run.tension));
  }

  // Pick a species for a role. Predators come from 1–3 tiers above you, prey from 0–3 tiers below.
  // Size still decides who is a threat or edible. If nothing fits that window, any size-fitting species is used.
  function pickSpecies(role, P) {
    var t = run.info.n;
    var inTiers = function (sp) {
      if (role === 'threat') return sp.tier > t && sp.tier <= t + 3;
      if (role === 'harmless') return sp.tier >= t && sp.tier <= t + 3;
      return sp.tier <= t && sp.tier >= t - 3;
    };
    var bg = bgOn();
    var fits = function (sp) {
      if (sp.kind === 'food' || sp.bg) return false;   // v0.12: background items are placed by fillCreatures, by level
      var z = spSize(sp);
      // v0.13: species are matched with room to spare (a fish's size varies 0.9-1.12x), then fitRole sizes the new fish
      // into its role's band. Above level 10 you eat only fish 80-87% of your size, a band so narrow that no species
      // fitted it exactly, and the sea stayed empty (measured at levels 11 and 14).
      if (role === 'threat') return canHurt(sp) && z >= P * 1.15 / 1.12 && z <= P * 1.9;
      if (role === 'harmless') return sp.kind === 'harmless' && z <= P * 1.6;
      return sp.kind !== 'harmless' && z >= P * Math.max(0.25, edibleMin()) / 1.12 && z <= P * 0.85 / 0.9;
    };
    var pool = SPECIES.filter(function (sp) { return fits(sp) && inTiers(sp); });
    if (!pool.length) pool = SPECIES.filter(fits);
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  }

  // v0.13: a new fish is sized into the band of the role it was picked for (edible: what you can eat now; threat: big
  // enough to hunt you), so the predator:prey ratio the difficulty asks for is what you meet.
  function fitRole(o, role, P) {
    var z = o.size;
    if (role === 'edible') z = clamp(z, P * (Math.max(0.25, edibleMin()) + 0.01), P * 0.86);
    else if (role === 'threat') z = clamp(z, P * 1.15, P * 1.9);
    if (z !== o.size) { o.size = z; o.hp = o.maxHp = maxHpOf(z); }
  }

  function pickRole(c) {
    if (c.harmless < 1 + Math.floor(run.info.n / 3) && Math.random() < 0.08) return 'harmless';
    if (threatShare() <= 0) return 'edible';   // v0.12: Calm has no predators. Without this, an empty food count picked a threat.
    var total = c.threat + c.edible;
    return (total === 0 || c.threat / total < threatShare()) ? 'threat' : 'edible';
  }

  // v0.11: the sea is twice as big in each direction, so with the same fish it would be four times as empty.
  // "Denser sea" (on by default) keeps the fish as dense as before the sea grew: four times the fish.
  function denseOn() {
    try { return localStorage.getItem('fish_dense') !== 'off'; } catch (e) { return true; }
  }
  // v0.11: a few turtles, crabs and jellyfish for each level, so the sea is busier than fish alone.
  // Each kind has a target; a new one comes in at most one per refill, and only from its own tier on.
  var CREATURE_TARGETS = [['turtle', function (n) { return 1 + Math.floor(n / 4); }],
    ['crab', function (n) { return 3 + Math.floor(n / 2); }],
    ['moon', function (n) { return 1 + Math.floor(n / 3); }],
    ['sock', function (n) { return 2 + Math.floor(n / 2); }],
    ['underwear', function (n) { return 2 + Math.floor(n / 2); }],
    ['toycar', function (n) { return 2 + Math.floor(n / 2); }],
    ['bottle', function (n) { return 2 + Math.floor(n / 2); }],
    // v0.12 background items, by level (their tier gates them). Scenery and floating things never hunt. Shrimp, squid
    // and urchins are food: they are placed here, not by size, so they are in the sea at the levels where they belong.
    ['clam', function (n) { return 2 + Math.floor(n / 3); }],
    ['rock', function (n) { return 2 + Math.floor(n / 2); }],
    ['boat', function (n) { return 1 + Math.floor(n / 4); }],
    ['sub', function (n) { return 1 + Math.floor(n / 8); }],
    ['lionsmane', function (n) { return 1 + Math.floor(n / 4); }],
    ['shrimp', function (n) { return 3 + Math.floor(n / 2); }],
    ['urchin', function (n) { return 2 + Math.floor(n / 3); }],
    ['longurchin', function (n) { return 1 + Math.floor(n / 4); }],
    ['squid', function (n) { return 2 + Math.floor(n / 3); }]];
  // v0.12 kelp forest: tall, thick seaweed patches. They are on while background items are on, and go when it is off.
  function makeForests(info) {
    var count = Math.max(2, Math.round(info.W / 700)), list = [], i;
    for (i = 0; i < count; i++) {
      list.push({ x: rand(0, info.W), h: rand(170, 260), n: 9 + Math.floor(Math.random() * 4), seed: Math.random() * 10, forest: true });
    }
    return list;
  }
  function syncForest() {
    var r = run, on = bgOn();
    if (!r || !r.flora) return;
    r.flora = r.flora.filter(function (f) { return !f.forest || on; });
    if (on && !r.flora.some(function (f) { return f.forest; })) r.flora = r.flora.concat(makeForests(r.info));
  }
  function fillCreatures() {
    var r = run, n = r.info.n, trash = trashOn(), bg = bgOn();
    if (!trash) r.npcs.forEach(function (o) { if (o.sp.trash) o.dead = true; });   // the room is clean: the trash goes
    if (!bg) r.npcs.forEach(function (o) { if (o.sp.bg) o.dead = true; });        // v0.12: so do the background items
    syncForest();
    CREATURE_TARGETS.forEach(function (c) {
      var sp = SPECIES.filter(function (x) { return x.id === c[0]; })[0];
      if (!sp || sp.tier > n || (sp.trash && !trash) || (sp.bg && !bg)) return;
      var have = r.npcs.filter(function (o) { return !o.dead && o.sp.id === sp.id; }).length;
      if (have < c[1](n)) spawnNPC(sp, false);
    });
  }

  function fillPopulations(initial) {
    var r = run, n = r.info.n, counts = {}, i;
    fillCreatures();
    if (!initial) tendBalls();
    var dense = denseOn() ? 12 : 1;   // v0.12: three times the fish of the old denser sea (4 x 3)
    // Food first: plankton from tier 1, krill from tier 2.
    r.npcs.forEach(function (o) { if (!o.dead) counts[o.sp.id] = (counts[o.sp.id] || 0) + 1; });
    SPECIES.forEach(function (sp) {
      if (sp.kind !== 'food' || sp.tier > n) return;
      // v0.13: after level 4 you no longer eat plankton, so a third as much drifts about (it is there for the fish).
      var target = Math.round(sp.base * (1 + 0.05 * (n - 1)) * dense * (n <= FOOD_LAST_LEVEL ? 1 : 1 / 3));
      var add = Math.min(target - (counts[sp.id] || 0), initial ? target : 4 * dense);
      for (i = 0; i < add; i++) spawnNPC(sp, initial);
    });
    // v0.13: fish far from you that are now too small for you to eat swim off (a few each refill), so the sea makes room
    // for fish of your size. Without it the levels where the eating floor rises (5 and 11) kept the last level's small
    // fish, the sea stayed full, and nothing new came (measured: level 5 took 3-5 minutes).
    if (!initial) {
      var floor = Math.max(0.25, edibleMin()) * r.size, far = 8 * lenFor(r.size, 'round'), gone = 0, keepN = 3 * dense;
      for (i = 0; i < r.npcs.length && gone < keepN; i++) {
        var o = r.npcs[i];
        if (o.dead || o.pod || o.ally || o.ball || o.sp.kind === 'food' || o.sp.kind === 'harmless' || o.sp.bg || o.size >= floor) continue;
        if (distW(o, r) > far) { o.dead = true; gone++; }
      }
    }
    // Fish: a tier-sized population, split into threats and edible fish by the ratio.
    var c = census();
    // v0.13: a harder setting adds predators on top of the same food, rather than swapping food for predators (Hard was
    // slower than Medium but less deadly in tools/balance.js). The sea holds as many edible fish as Medium's.
    var more = Math.max(1, (1 - D.DIFFICULTY.medium.share) / (1 - threatShare()));
    var thin = n === 9 ? TUNE.level9Fish : 1;
    var want = Math.round((TUNE.fishBase + TUNE.fishPerLevel * n) * dense * more * thin);
    // A thinned level also sends the last level's surplus away (far fish only, a few each refill). Fish you can neither
    // eat nor fear go first, making room for edible ones; then threats or edible fish, whichever are over their share.
    if (!initial && thin < 1) {
      var away = 8 * lenFor(r.size, 'round'), left = 3 * dense, share = threatShare();
      var room = Math.max(0, Math.round(want * (1 - share) * 0.8) - c.edible);
      var gone2 = function (x, kind) {
        if (left <= 0 || x.dead || x.pod || x.ally || x.locked || x.sp.kind === 'food' || x.sp.kind === 'harmless' || x.sp.bg || distW(x, r) <= away) return;
        var t = isThreat(x, r.size), e = isEdible(x, r.size);
        if (kind === 'junk' ? (t || e || c.fish <= want - room) : c.fish <= want) return;
        if (kind === 'rest' && !(t ? c.threat > (c.threat + c.edible) * share : c.edible > (c.threat + c.edible) * (1 - share))) return;
        if (t) c.threat--;
        if (e) c.edible--;
        x.dead = true; left--; c.fish--;
      };
      r.npcs.forEach(function (x) { gone2(x, 'junk'); });
      r.npcs.forEach(function (x) { gone2(x, 'rest'); });
    }
    var need = want - c.fish;
    var budget = initial ? 999 : 2 * dense;
    while (need > 0 && budget > 0) {
      var role = pickRole(c), actual = role;
      var sp = pickSpecies(role, r.size);
      if (!sp) { actual = 'edible'; sp = pickSpecies('edible', r.size); }
      if (!sp) break;
      spawnNPC(sp, initial);
      var lead = r.npcs[r.npcs.length - 1], made = 1;
      fitRole(lead, actual, r.size);
      if (sp.kind === 'hunter' && Math.random() < 0.6) {   // hunters often come in packs of 2 to 3 (v0.9)
        var pk = ++r.packSeq, extra = 1 + Math.floor(Math.random() * 2), pi;
        lead.pack = pk;
        for (pi = 0; pi < extra; pi++) {
          spawnNPC(sp, initial);
          var mate = r.npcs[r.npcs.length - 1];
          mate.x = wrapX(lead.x + rand(-120, 120));
          mate.y = clamp(lead.y + rand(-120, 120), 40, bedY(mate.x) - 30);
          mate.anchor = { x: mate.x, y: mate.y };
          mate.arrive = lead.arrive;
          mate.pack = pk;
          fitRole(mate, actual, r.size);
          made++;
        }
      }
      c.fish += made;
      if (actual === 'threat') c.threat += made;
      else if (actual === 'harmless') c.harmless += made;
      else c.edible += made;
      need -= made;
      budget--;
    }
  }

  // ---------- player ----------
  // v0.12: your base speed no longer falls as you grow. It rises 3% a level (see updatePlayer), so level 15 to 20 is faster.
  function speedFor() { return TUNE.playerSpeed; }

  function toWorld(sx, sy) {
    return { x: cam.x + (sx - CW / 2) / cam.scale, y: cam.y + (sy - CH / 2) / cam.scale };
  }

  function updatePlayer(dt) {
    var r = run, dx = 0, dy = 0;
    r.biteT = Math.max(0, (r.biteT || 0) - dt);
    r.maxHp = Math.round(playerMaxHp(r.size) * (r.form.hp || 1));   // v0.12: your form's health
    r.hp = Math.min(r.hp, r.maxHp);
    r.quietT = (r.quietT || 0) + dt;
    if (r.quietT > 4 && r.hp < r.maxHp) r.hp = Math.min(r.maxHp, r.hp + Math.max(3, TUNE.regen * r.maxHp) * dt);
    if (control === 'joystick' && Math.hypot(joy.dx, joy.dy) > 0.15) {
      dx = joy.dx; dy = joy.dy;
      var jm = Math.hypot(dx, dy);
      if (jm > 1) { dx /= jm; dy /= jm; }
    } else if (control === 'tap' && ptr.down) {
      var w = toWorld(ptr.x, ptr.y);
      var ex = dxW(w.x, r.x), ey = w.y - r.y, dist = Math.hypot(ex, ey);
      if (dist > 14) { dx = ex / dist; dy = ey / dist; }
    }
    if (sim.on) { dx = sim.dx; dy = sim.dy; }   // v0.13: the balance bot steers
    var kx = (keys.ArrowRight || keys.d || keys.D ? 1 : 0) - (keys.ArrowLeft || keys.a || keys.A ? 1 : 0);
    var ky = (keys.ArrowDown || keys.s || keys.S ? 1 : 0) - (keys.ArrowUp || keys.w || keys.W ? 1 : 0);
    if (kx || ky) {
      var kl = Math.hypot(kx, ky);
      dx = kx / kl;
      dy = ky / kl;
    }
    var moving = dx !== 0 || dy !== 0;
    var sprint = (sprintHeld || keys.Shift || keys[' '] || (sim.on && sim.sprint)) && moving && r.stamina > 0;
    if (sprint) {
      r.stamina = Math.max(0, r.stamina - 38 * dt);
      r.sprintCd = 0.8;
    } else {
      r.sprintCd -= dt;
      if (r.sprintCd <= 0) r.stamina = Math.min(100, r.stamina + 24 * dt);
    }
    r.sprinting = sprint;
    var sp = speedFor(r.size) * (1 + 0.03 * (r.info.n - 1)) * (r.form.spd || 1) * (sprint ? TUNE.sprint : 1);   // +3% a level; v0.12: your form's speed
    var k = Math.min(1, dt * 7);
    r.vx += (dx * sp - r.vx) * k;
    if (!r.air) r.vy += (dy * sp - r.vy) * k;
    r.x = wrapX(r.x + r.vx * dt + currentAt(r.y) * 0.5 * dt);
    if (!r.air) tideNudge(r, dt, 1);   // v0.12: the tide drags you too
    if (Math.hypot(r.vx, r.vy) > sp * 0.4) styleLvl().swim += dt;   // v0.12: time spent swimming
    if (r.air) {
      // In the air: gravity, then a splash when you land back on the surface.
      r.vy += GRAV * dt;
      r.y += r.vy * dt;
      if (r.y >= 0 && r.vy > 0) {
        r.air = false; r.y = 0; r.vy = 0;
        burst(r.x, 0, '#cfeeff', Math.min(24, 8 + Math.floor(r.size / 2)));
        FishSound.play('eat');
      }
    } else {
      r.y += r.vy * dt;
      if (r.y < 0) {
        // Swimming up through the surface: hop out, higher the bigger the fish.
        r.air = true; r.y = 0; r.vy = -Math.sqrt(2 * GRAV * hopHeight(r.size));
      }
      if (r.y > bedY(r.x) - 10) { r.y = bedY(r.x) - 10; r.vy = Math.min(0, r.vy); }
    }
    r.hidden = !!r.air || (r.anemones || []).some(function (a) { return distXY(a.x, a.y, r.x, r.y) < ANEMONE_R; });
    if (Math.abs(r.vx) > 6) r.facing = r.vx > 0 ? 1 : -1;
    if (r.inv > 0) r.inv -= dt;
    swimPhase(r, dt, r.form);
  }

  // ---------- NPC behaviour ----------
  function wander(n, rad) {
    var r = run;
    if (n.tT <= 0 || !n.tgt) {
      var tx = wrapX(n.anchor.x + rand(-rad, rad));
      n.tgt = { x: tx, y: clamp(n.anchor.y + rand(-rad * 0.6, rad * 0.6), 20, bedY(tx) - 20) };
      n.tT = rand(2, 4);
    }
    return n.tgt;
  }

  // Nearest fish this predator can eat (at least 1.25x smaller), within 240 units.
  function findPrey(n) {
    var r = run, best = null, bd = 240 + 12 * r.info.n;   // v0.11: hunters look further on deeper levels
    eachNear(n, bd, function (o) {   // v0.13: the nearby cells, not the whole sea
      if (o === n || o.dead || o.sp.kind === 'food' || o.sp.kind === 'harmless') return;
      if (o.size * 1.25 > n.size) return;
      var d = distW(o, n);
      if (o.hp < o.maxHp) d *= 0.5;   // once a fish is hurt, others go for it
      if (d < bd) { bd = d; best = o; }
    });
    return best;
  }

  function updateNPC(n, dt) {
    var sp = n.sp, r = run;
    if (n.pod) { updatePodMember(n, dt); return; }
    n.biteT = Math.max(0, (n.biteT || 0) - dt);
    if (n.life !== undefined) { n.life -= dt; if (n.life <= 0) { n.dead = true; return; } }
    n.t += dt;
    n.cool = Math.max(0, n.cool - dt);
    n.tT -= dt;
    var dxp = dxW(r.x, n.x), dyp = r.y - n.y, dp = Math.hypot(dxp, dyp) || 1;
    var speed = sp.speed * n.spd * (1 + 0.03 * (r.info.n - 1)) * (1 + Math.min(0.4, n.size / 250));   // v0.11: bigger fish are faster
    var tx = null, ty = null, s = 0, k = 2.5;

    if (n.ball) {   // bait balls: move as one (see updateBalls)
      var bw0 = ballSteer(n);
      tx = n.x + bw0.x; ty = n.y + bw0.y; s = Math.hypot(bw0.x, bw0.y); k = n.ball.alert > 0 ? 6 : 3;
    } else if (sp.kind === 'food') {
      // v0.11: plankton and krill scatter from any other fish that swims close (you still catch them on contact).
      // v0.13: plankton looks round every quarter second, not every frame (it is most of the sea, so this was most of the cost).
      n.lookT = (n.lookT || 0) - dt;
      if (n.lookT <= 0 || (n.scare && n.scare.dead)) {
        n.lookT = 0.25;
        n.scare = findNear(n, 170, function (o) { return o.sp.kind !== 'food' && o.sp.kind !== 'harmless' && !o.pod; });
      }
      var threatF = n.scare;
      if (threatF) {
        var fx2 = dxW(n.x, threatF.x), fy2 = n.y - threatF.y;
        var fl2 = Math.hypot(fx2, fy2) || 1;
        tx = n.x + fx2 / fl2 * 300; ty = n.y + fy2 / fl2 * 300; s = speed * 1.6; k = 4;
      } else {
        var fw = wander(n, 300);
        tx = fw.x; ty = fw.y; s = speed * 0.5;
      }
    } else if (sp.kind === 'prey') {
      var fx = 0, fy = 0, threat = false, i, pr;
      if (!r.hidden && r.size >= n.size * 1.15 && dp < 320) { threat = true; fx -= dxp / dp; fy -= dyp / dp; }
      var scatter = false;
      var nearPred = [];   // v0.13: only predators in the cells near it (was every predator in the sea)
      eachNear(n, 420, function (o) { if (!o.dead && (o.sp.kind === 'hunter' || o.sp.kind === 'ambush')) nearPred.push(o); });
      for (i = 0; i < nearPred.length; i++) {
        pr = nearPred[i];
        if (pr.size < n.size * 1.15) continue;
        var ddx = dxW(n.x, pr.x), ddy = n.y - pr.y, dd = Math.hypot(ddx, ddy) || 1;
        // A predator 2.5x their size makes prey scatter from further away.
        var huge = pr.size >= n.size * 2.5;
        if (dd < (huge ? 420 : 280)) { threat = true; scatter = scatter || huge; fx += ddx / dd; fy += ddy / dd; }
      }
      if (threat) {
        var fl = Math.hypot(fx, fy) || 1;
        tx = n.x + fx / fl * 400; ty = n.y + fy / fl * 400; s = speed * (scatter ? 2.2 : 1.7); k = 6;
      } else if (findFeed(n)) {
        var fd = findFeed(n); tx = fd.x; ty = fd.y; s = speed * 0.7;
      } else if (sp.school) {
        var cx = 0, cy = 0, c = 0;
        eachNear(n, 260, function (o) {   // v0.13: schoolmates from the nearby cells (was a search of the whole sea)
          if (o === n || o.sp !== sp || o.dead) return;
          var ex = dxW(o.x, n.x), ey = o.y - n.y;
          if (ex * ex + ey * ey < 260 * 260) { cx += ex; cy += ey; c++; }
        });
        if (c > 0) { tx = n.x + cx / c; ty = n.y + cy / c; s = speed * 0.8; }
      }
      if (tx === null) { var pw = wander(n, 350); tx = pw.x; ty = pw.y; s = speed * 0.5; }
    } else if (sp.kind === 'ambush') {
      var range = sp.range || 160;
      if (n.lunge > 0) {
        n.lunge -= dt;
        tx = n.lx; ty = n.ly; s = speed * 3.2; k = 8;
      } else if (sp.temper === 'aggressive' && n.cool <= 0 && !r.hidden && r.size * 1.1 < n.size && dp < range + n.size * 2) {
        n.lunge = 0.9; n.cool = 3.5;
        n.lx = r.x; n.ly = r.y;
        tx = n.lx; ty = n.ly; s = speed * 3.2; k = 8;
      } else {
        var ambushPrey = n.cool <= 0 ? findPrey(n) : null;
        if (ambushPrey) {
          n.lunge = 0.9; n.cool = 3.5; n.lx = ambushPrey.x; n.ly = ambushPrey.y;
          tx = n.lx; ty = n.ly; s = speed * 3.2; k = 8;
        } else {
          if (n.patch) {   // a loop round its kelp: the fish grazes what gathers there
            tx = n.anchor.x + Math.cos(n.t * 0.45) * 100; ty = n.anchor.y + Math.sin(n.t * 0.45) * 30; s = speed * 0.8;
          } else {
            tx = n.anchor.x + Math.sin(n.t * 0.6) * 30; ty = n.anchor.y + Math.cos(n.t * 0.5) * 20; s = speed * 0.35;
          }
        }
      }
    } else if (sp.kind === 'hunter') {
      var canEat = !r.hidden && r.size * 1.1 < n.size;   // the player is prey to this fish (not while hidden under an anemone)
      var playerBig = r.size > n.size * 1.25;  // a bigger fish scares it off
      if (n.locked) {
        n.lockT -= dt;
        if (!canEat || n.lockT <= 0 || dp > sp.sense * 2.2) {
          n.locked = false;
          n.cool = 4;
        } else {
          tx = r.x; ty = r.y; s = sp.speed * (1.1 + 0.3 * r.tension) * n.spd; k = 4;
        }
      }
      if (!n.locked) {
        if (playerBig && dp < 220) {
          tx = n.x - dxp / dp * 400; ty = n.y - dyp / dp * 400; s = speed * 1.2; k = 5;
        } else if (sp.temper === 'aggressive' && canEat && n.cool <= 0 && dp < sp.sense && Math.random() < (TUNE.lockRate + TUNE.lockTension * r.tension) * dt) {
          n.locked = true;
          n.lockT = 7 + 2 * r.tension;
          shareLock(n);
          tx = r.x; ty = r.y; s = sp.speed * (1.1 + 0.3 * r.tension) * n.spd; k = 4;
        } else {
          var chumNear = sp.temper !== 'docile' ? findNear(n, 300, function (o) { return o.sp === CHUM; }) : null;
          var hunted = sp.temper !== 'docile' ? findPrey(n) : null;
          var food = !hunted && sp.temper !== 'docile' ? findNear(n, 260, function (o) { return o.sp.kind === 'food'; }) : null;
          if (chumNear) { tx = chumNear.x; ty = chumNear.y; s = speed * 0.9; k = 3; }
          else if (hunted) { tx = hunted.x; ty = hunted.y; s = speed * 1.1; k = 3; }
          else if (food) { tx = food.x; ty = food.y; s = speed * 0.6; }
          else { var hw = wander(n, 900); tx = hw.x; ty = hw.y; s = speed * 0.6; }
        }
      }
    } else { // harmless
      var bw = wander(n, 600);
      tx = bw.x; ty = bw.y + Math.sin(n.t * 0.7) * 40; s = speed * 0.5;
    }

    if (n.arrive > 0) { n.arrive -= dt; tx = r.x; ty = r.y; s = speed * 0.7; }
    var dvx = 0, dvy = 0;
    if (tx !== null) {
      var ddx2 = dxW(tx, n.x), ddy2 = ty - n.y, dd2 = Math.hypot(ddx2, ddy2);
      if (dd2 > 2) { dvx = ddx2 / dd2 * s; dvy = ddy2 / dd2 * s; }
    }
    var turn = k / (1 + n.size / 120);   // v0.11: bigger fish are less nimble on turns
    n.vx += (dvx - n.vx) * Math.min(1, dt * turn);
    n.vy += (dvy - n.vy) * Math.min(1, dt * turn);
    n.x = wrapX(n.x + n.vx * dt + currentAt(n.y) * dt);
    n.y = clamp(n.y + n.vy * dt, 20, bedY(n.x) - 10);
    if (sp.bed) n.y = bedY(n.x) - 12;   // v0.11: crabs walk the seabed
    if (sp.surf) n.y = surfY(n.x) - 26;   // v0.12: boats float on the surface
    swimPhase(n, dt, sp);
    if (!sp.bed && !sp.surf) tideNudge(n, dt, 1);   // v0.12: the tide drags every fish
    if (Math.abs(n.vx) > 3) n.facing = n.vx > 0 ? 1 : -1;
  }

  // ---------- eating, being eaten, growing ----------
  function burst(x, y, col, count) {
    for (var i = 0; i < count; i++) {
      run.parts.push({ x: x, y: y, vx: rand(-120, 120), vy: rand(-120, 40), life: 0.6, max: 0.6, col: col, r: rand(2, 5) });
    }
  }

  function floatText(x, y, txt) {
    run.parts.push({ x: x, y: y, vx: 0, vy: -60, life: 0.9, max: 0.9, txt: txt });
  }

  function updateParts(dt) {
    run.parts.forEach(function (p) {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.96;
    });
    run.parts = run.parts.filter(function (p) { return p.life > 0; });
  }

  // v0.12: one level at a time. A level-up starts the calm, and no other level-up can happen until it is over.
  // Growth past the goal is kept, so the next level comes when the calm ends (update checks it every frame).
  function checkGrowth() {
    if (!run || mode !== 'play' || (run.calmT || 0) > 0 || run.size < run.goal) return;
    FishSound.play('levelup');
    if (run.info.n >= 20) {
      // Endless (v0.9): no win and no time cap after level 20. The goal keeps rising, and the score goes up.
      run.goal = run.goal * 1.25;
      run.calmT = CALM_S;
      showBanner('Endless', 'Next goal: size ' + run.goal.toFixed(0), 2500);
      return;
    }
    enterLevel(run.info.n + 1);
  }

  function eatNPC(n) {
    var r = run, gain;
    n.dead = true;
    if (n.sp.spiky) {
      r.size = Math.max(0.6, r.size - 2);
      floatText(n.x, n.y, 'Spines! -2');
      FishSound.play('hurt');
    } else {
      gain = mealGain(n);
      r.size += gain;
      floatText(n.x, n.y, '+' + gainText(gain));
      FishSound.play('eat');
    }
    r.eaten++;
    if (r.stats) { if (n.sp.kind === 'food') r.stats.food++; else r.stats.fish++; }
    burst(n.x, n.y, n.sp.col || '#ffffff', 6);
    dropChum(n);
    if (n.sp === CHUM) {
      var pod = run.npcs.filter(function (o) { return o.pod && !o.dead && distW(o, n) < 240; });
      var members = run.npcs.filter(function (o) { return o.pod && !o.dead; }).length;
      if (pod.length && (run.podSpawns || 0) < 5 && podCount() < POD_CAP && Math.random() < 0.5) spawnPod();   // fed chum: the group grows
    }
    checkGrowth();
  }

  function hurt(n, dmg) {
    var r = run;
    if (D.DIFFICULTY[r.difficulty] && D.DIFFICULTY[r.difficulty].calm) return;   // v0.11 Calm: nothing can hurt you
    r.hitBy = n.sp.name;
    if (r.inv > 0) return;
    r.quietT = 0;
    if (r.stats) { r.stats.dmg += Math.min(dmg, r.hp); (r.stats.dmgBy[n.sp.name] = (r.stats.dmgBy[n.sp.name] || 0) + dmg); }
    r.hp = Math.max(0, r.hp - dmg);
    burst(r.x, r.y, '#d9473a', 6 + dmg);
    if (r.hp > 0) { floatText(r.x, r.y, '-' + dmg); return; }
    r.lives--;
    if (r.stats) r.stats.deaths.push({ t: Math.round(r.t), level: r.info.n, by: n.sp.name });
    FishSound.play('hurt');
    r.size = Math.max(r.info.enterSize, r.size * TUNE.deathShrink);
    r.hp = playerMaxHp(r.size);
    if (r.lives <= 0) { r.lives = 0; endRun('eaten'); return; }
    r.x = r.info.W / 2;
    r.y = r.info.H / 2;
    r.vx = 0;
    r.vy = 0;
    r.inv = 3;
    r.npcs.forEach(function (o) { o.locked = false; o.cool = 3; });
    r.npcs = r.npcs.filter(function (o) { return distW(o, r) > 420; });
    cam.x = r.x;
    cam.y = r.y;
    showBanner('Ouch!', r.lives + (r.lives === 1 ? ' life' : ' lives') + ' left. Swim on!', 2200);
  }

  // v0.12: you eat plankton, krill and chum only up to level 4 (the start food). A fish under half your size is not food.
  var FOOD_LAST_LEVEL = 4, EDIBLE_MIN = 0.5;
  // v0.12: fish under this share of your size are not food. Half your size up to level 10, then 80%.
  // v0.12 (family note 2026-11-08: levels 8-10 went up too fast, the EXP per fish was too big): a fish is a smaller
  // share of a level from 8 to 10 (a twelfth of the span, not a ninth).
  function mealDiv(n) { return n >= 20 ? TUNE.mealDivTop : (n >= 8 && n <= 10) ? TUNE.mealDivMid : TUNE.mealDiv; }
  // What a meal grows you by. Plankton, krill and chum: 0.4 of their size. A fish: a quarter of its size, but at least
  // 1/mealDiv of the level's span (a level takes about nine meals at most) and, v0.13, at most 1/mealMin of it. Without
  // that cap a big fish at levels 5-10 gave two levels in one bite (measured: levels 6-9 passed in 5 s each).
  // Every meal is then divided by expFactor^(level-1), so each level takes expFactor times the meals of the one before.
  // A big chum chunk gives at most half of the smallest fish meal.
  function expScale() { return Math.pow(TUNE.expFactor, run.info.n - 1); }
  function mealGain(meal) {
    var span = Math.max(0.5, run.info.meal), gain;
    if (meal.sp.kind !== 'food') gain = clamp(meal.size * 0.25, span / mealDiv(run.info.n), span / TUNE.mealMin);
    else gain = meal.big ? Math.min(meal.size * 0.4, span / mealDiv(run.info.n) / 2) : meal.size * 0.4;
    return gain / expScale();
  }
  function gainText(g) { return g >= 0.1 || g <= 0 ? g.toFixed(1) : String(+g.toPrecision(1)); }
  // The food rule: plankton, krill and chum up to level 4; after that only a big chum chunk.
  function canEatFood(o) {
    if (run.size < o.size * 1.15) return false;
    return run.info.n <= FOOD_LAST_LEVEL || (!!o.big && o.size >= run.size * BIG_CHUM_MIN);
  }
  // Levels 1-4 have no floor: there every wild fish is under half your size, so a floor left only plankton to eat.
  function edibleMin() { return run.info.n > 10 ? 0.8 : run.info.n >= 5 ? EDIBLE_MIN : 0; }
  function checkContact(n) {
    var r = run, sp = n.sp;
    if (n.pod) return;          // your school neither hurts you nor is eaten by you
    if (sp.id === playerDesc().id) return;   // v0.12: you never eat or fight your own species
    if (n.arrive > 0) return;   // arriving fish do not touch you until they have settled
    var d = distW(n, r);
    var reach = (lenFor(r.size, 'round') + lenFor(n.size, sp.shape)) * 0.36;
    if (d > reach) return;
    if (sp.kind === 'food') {   // plankton and chum bits go in one go; they also start the bite timer
      if (canEatFood(n)) { r.biteT = Math.max(r.biteT, BITE_S); eatNPC(n); }
      return;
    }
    // v0.11: a jellyfish stings you on contact, every 1.5 s, and cannot be eaten. Hidden under an anemone, you are safe.
    if (sp.sting) {
      if (n.biteT <= 0 && !r.hidden) { n.biteT = 1.5; hurt(n, 2); if (mode !== 'play' || run !== r) return; }
      return;
    }
    // v0.12: harmless creatures (crabs, turtles, clams, rocks, boats, a submarine) are never food: you touch them and move on.
    if (sp.kind === 'harmless') return;
    // v0.10: a fight with a fish of any size. Each side bites on its own timer, for its attack value.
    // Hidden under an anemone, the fish cannot bite you; you can still bite it.
    // v0.13: a fish under half your size (TUNE.nibbleMin) does not bite you, so fish too small for you to bite cannot
    // wear you down unseen (measured: packs of tuna a third your size took most lives at levels 9-10).
    if (canBite(sp) && !n.ball && !r.hidden && n.biteT <= 0 && n.size >= r.size * TUNE.nibbleMin) {
      n.biteT = STRIKE_S;
      hurt(n, atkOf(n.size));
      if (mode !== 'play' || run !== r) return;   // you may have lost a life (the fish is then reset)
    }
    if (r.biteT <= 0 && n.size >= r.size * edibleMin()) {   // v0.12: you do not bite fish under half your size
      r.biteT = BITE_S;
      r.lastBit = n;   // v0.11: the target your allies join when you use Attack
      if (ballDodge(n)) { floatText(n.x, n.y, 'Missed!'); return; }   // lost in the bait ball
      n.hp -= Math.max(1, Math.round(atkOf(r.size) * TUNE.playerBite * (r.form.atk || 1)));   // v0.12: your form's bite; v0.13 x playerBite
      styleLvl().bite++;
      burst(n.x, n.y, '#d9473a', 5);
      schoolDefend(n, null);
      if (n.hp <= 0) { if (n.ball) { n.ball.spook = BALL.spook; r.ballEaten = (r.ballEaten || 0) + 1; } eatNPC(n); }
    }
  }

  // ---------- rules, timing, ending ----------
  function scoreOf(r) { return r.level * 100 + Math.floor(r.size * 10) + r.eaten * 2; }

  function endRun(reason) {
    var r = run;
    if (!r || mode !== 'play') return;
    mode = 'over';
    r.endReason = reason;   // v0.13: read by tools/balance.js
    var score = scoreOf(r) + (reason === 'win' ? 500 : 0);
    r.score = score;
    if (score > best) {
      best = score;
      try { localStorage.setItem('fish_best', String(best)); } catch (e) { /* private mode */ }
    }
    var title, text;
    if (reason === 'win') {
      title = 'You are the largest fish ever!';
      text = 'From a baby fish to a whale shark in ' + mmss(r.t) + '. Plankton, to the very top.';
      FishSound.play('win');
    } else if (reason === 'quit') {
      title = 'Game ended';
      text = 'You reached level ' + r.level + ' (' + r.info.name + ') at size ' + r.size.toFixed(1) + '.';
    } else if (reason === 'eaten') {
      title = 'Eaten!';
      text = 'Eaten by a ' + (r.hitBy || 'bigger fish') + '. You reached level ' + r.level + ' (' + r.info.name + ') at size ' + r.size.toFixed(1) + '.';
      FishSound.play('lose');
    } else {
      title = "Time's up";
      text = 'Time is up in the sea. You reached level ' + r.level + ' (' + r.info.name + ').';
      FishSound.play('lose');
    }
    if (r.path && r.path.length > 1) text += ' Your path: ' + r.path.map(function (p) { return p.name; }).join(' → ') + '.';   // v0.12
    text += ' Score ' + score + '. Best ' + best + '.';
    showCard(title, text);
  }

  function update(dt) {
    var r = run;
    r.t += dt;
    r.tension = clamp((r.t - CFG.TENSION.start) / (CFG.TENSION.full - CFG.TENSION.start), 0, 1);
    r.bgT = Math.min(1, (r.bgT || 0) + dt / 2);
    r.calmT = Math.max(0, (r.calmT || 0) - dt);   // v0.12: the calm after a level-up
    var limit = (D.DIFFICULTY[r.difficulty] && D.DIFFICULTY[r.difficulty].limit) || CFG.TIME_LIMIT;   // v0.12: Easy is 5 minutes
    if (r.t >= limit && r.info.n < 20) { endRun('time'); return; }   // endless after level 20: no time cap

    updatePlayer(dt);

    updatePods();
    updateBirds(dt);
    updateTide(dt);   // v0.12
    styleLvl().t += dt;   // v0.12: time with your school and allies near you (within 400)
    styleLvl().ally += r.npcs.filter(function (o) { return o.pod && !o.dead && distW(o, r) < 400; }).length * dt;
    if (r.cmd) { r.cmd.t -= dt; if (r.cmd.t <= 0 || r.cmd.target.dead) r.cmd = null; }
    if (r.cmdCd > 0) r.cmdCd = Math.max(0, r.cmdCd - dt);
    r.spawnT = (r.spawnT || 0) - dt;
    // v0.12: no new fish swim in during the calm; the sea you have settles first.
    if (r.spawnT <= 0) { r.spawnT = 1.2; if (r.calmT <= 0) fillPopulations(false); }

    var i;
    r.chumN = 0;
    for (i = 0; i < r.npcs.length; i++) if (r.npcs[i].sp === CHUM && !r.npcs[i].dead) r.chumN++;
    buildGrid();   // v0.12: for the searches in updateNPC
    updateBalls(dt);
    for (i = 0; i < r.npcs.length; i++) {
      if (!r.npcs[i].dead) updateNPC(r.npcs[i], dt);
    }
    // Ally meals add to your size (v0.10). v0.12: growth past the goal waits for the calm to end, then one level.
    if (r.growPending || r.size >= r.goal) { r.growPending = false; checkGrowth(); }

    // Fights between fish (v0.10): any fish bites any fish it touches, except food and its own species.
    // Each bite takes off the attacker's attack value; a fish is out when its health reaches zero.
    // An ally's kill feeds you (half a meal), and an ally that is killed counts as lost, not eaten.
    buildGrid();   // the fish have moved since the grid was built
    var maxLen = 0;   // v0.13: the longest fish this frame bounds every contact reach (0.36 x the two lengths)
    for (i = 0; i < r.npcs.length; i++) if (!r.npcs[i].dead) maxLen = Math.max(maxLen, lenFor(r.npcs[i].size, r.npcs[i].sp.shape));
    for (i = 0; i < r.npcs.length; i++) {
      var eater = r.npcs[i];
      if (eater.dead || eater.biteT > 0 || !canBite(eater.sp)) continue;
      var done = false;   // one meal (or one bite) per fish per frame, as before
      eachNear(eater, (lenFor(eater.size, eater.sp.shape) + maxLen) * 0.36, function (meal) {   // the furthest any contact can reach
        if (done || meal === eater || meal.dead || meal.sp === eater.sp) return;
        // v0.12: your school never fights itself, nothing bites it during the calm, and harmless creatures are not food.
        if (eater.pod && meal.pod) return;
        if (meal.pod && r.calmT > 0) return;
        if (meal.sp.kind === 'harmless') return;
        if (eater.pod && !podMayBite(meal)) return;   // yours eat only what you could (they look on for another meal)
        if (eater.ball && meal.sp.kind !== 'food') return;   // ball fish do not pick fights
        var md = distW(eater, meal);
        if (md < (lenFor(eater.size, eater.sp.shape) + lenFor(meal.size, meal.sp.shape)) * 0.36) {
          done = true;
          if (meal.sp.kind === 'food') {   // v0.11: small fish eat plankton and chum they touch
            meal.dead = true; eater.biteT = Math.max(eater.biteT, 0.3); r.fedFish = (r.fedFish || 0) + 1;
            burst(meal.x, meal.y, meal.sp.col || '#ffffff', 3);
            if (eater.ally) healAlly(eater, 1);
            return;
          }
          eater.biteT = STRIKE_S;
          if (meal.pod) eater.foeT = r.t;
          if (ballDodge(meal)) return;
          meal.hp -= atkOf(eater.size);
          burst(meal.x, meal.y, '#d9473a', 4);
          schoolDefend(meal, eater);
          if (meal.hp <= 0) {
            meal.dead = true;
            if (!meal.pod) r.npcEaten++;
            burst(meal.x, meal.y, meal.sp.col || '#ffffff', 4);
            dropChum(meal);
            if (eater.ally && podEdible(meal)) allyCredit(meal);
          }
        }
      });
    }

    tendFollowers(dt);   // v0.12: friends join, and followers over the limit are released

    var locks = 0;
    for (i = 0; i < r.npcs.length; i++) if (r.npcs[i].locked) locks++;
    if (locks > (r.lockedCount || 0)) FishSound.play('lock');
    r.lockedCount = locks;

    var list = r.npcs.slice();
    var lvl = r.info.n;
    for (i = 0; i < list.length; i++) {
      if (list[i].dead) continue;
      checkContact(list[i]);
      if (mode !== 'play' || run.info.n !== lvl) break;
    }
    if (mode === 'play') r.npcs = r.npcs.filter(function (o) { return !o.dead; });
    updateParts(dt);
    if (r.bannerT > 0) {
      r.bannerT -= dt;
      if (r.bannerT <= 0) hideBanner();
    }
  }

  // ---------- rendering ----------
  // Screen-side x for a world x: the nearest copy of it to the camera (the sea wraps).
  function viewX(x) { return cam.x + dxW(x, cam.x); }

  // The sea surface and the sky above it: a wavy line that tiles with the sea.
  function drawSurface() {
    var halfW = CW / 2 / cam.scale + 60, x0 = cam.x - halfW, x1 = cam.x + halfW, x, top = cam.y - CH / 2 / cam.scale;
    if (top > 260) return;   // v0.13: the surface is out of view
    // v0.13: under the surface the light is brightest (a glowing band that ripples), the sky above is pale blue.
    var lg = ctx.createLinearGradient(0, 0, 0, 220);
    lg.addColorStop(0, 'rgba(255,255,255,0.38)'); lg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = lg; ctx.fillRect(x0, -20, x1 - x0, 240);
    var sky = ctx.createLinearGradient(0, -700, 0, 0);
    sky.addColorStop(0, '#9fd2f2'); sky.addColorStop(1, '#e6f6ff');
    ctx.fillStyle = sky;
    ctx.beginPath();
    ctx.moveTo(x0, -4000);
    for (x = x0; x <= x1; x += 12) ctx.lineTo(x, surfY(x));
    ctx.lineTo(x1, -4000);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 3 / cam.scale;
    ctx.beginPath();
    for (x = x0; x <= x1; x += 12) { if (x === x0) ctx.moveTo(x, surfY(x)); else ctx.lineTo(x, surfY(x)); }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';   // a second, broken highlight just under it: the underside of the waves
    ctx.lineWidth = 2 / cam.scale;
    ctx.beginPath();
    var T = run.t || 0;
    for (x = x0; x <= x1; x += 12) { var y = surfY(x) + 10 + 5 * Math.sin(x / 37 + T * 2); if (Math.sin(x / 90 + T) > 0) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
    ctx.stroke();
  }

  // The seabed: a bumpy line of hills, sand below it. It tiles with the sea.
  function drawSeabed(zone0, t) {
    var halfW = CW / 2 / cam.scale + 60, x0 = cam.x - halfW, x1 = cam.x + halfW, x, H = run.info.H;
    // v0.13 looks: the pastel and ink sands; dark keeps the real sand, darkened by the fog.
    var zone = LOOK === 'pastel' ? { sand: zone0.pastel.sand, bottom: zone0.pastel.bottom, light: 0 }
      : LOOK === 'ink' ? { sand: '#e8eef2', bottom: '#9fb4c4', light: 0 } : zone0;
    if (cam.y + CH / 2 / cam.scale < H - 420) return;   // v0.13: the seabed is out of view
    // v0.13: a far ridge behind the seabed, hazy with the water's colour, moving slower than you (depth).
    ctx.fillStyle = hexMix(zone.sand, zone.bottom, 0.72);
    ctx.beginPath(); ctx.moveTo(x0, H + 4000);
    for (x = x0; x <= x1 + 24; x += 24) { var fx = x * 0.6 + cam.x * 0.4; ctx.lineTo(x, H - 300 + 70 * Math.sin(fx / 410) + 35 * Math.sin(fx / 157 + 1)); }
    ctx.lineTo(x1 + 24, H + 4000); ctx.closePath(); ctx.fill();
    // the seabed: sand lit from above, darker below
    var g = ctx.createLinearGradient(0, H - 200, 0, H + 60);
    g.addColorStop(0, hexMix(zone.sand, '#ffffff', 0.12)); g.addColorStop(1, hexMix(zone.sand, '#000000', 0.35));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x0, H + 4000);
    for (x = x0; x <= x1; x += 12) ctx.lineTo(x, bedY(x));
    ctx.lineTo(x1, H + 4000);
    ctx.closePath();
    ctx.fill();
    // sand ripples and pebbles, fixed to the world
    var k = 1 / cam.scale, step = 46, i;
    ctx.strokeStyle = 'rgba(0,0,0,0.12)'; ctx.lineWidth = 2 * k; ctx.beginPath();
    for (i = Math.floor(x0 / step); i * step < x1; i++) {
      var rx = i * step, ry = bedY(rx) + 14 + 22 * ((i * 7919) % 5) / 5;
      ctx.moveTo(rx - 16, ry); ctx.quadraticCurveTo(rx, ry - 6, rx + 16, ry);
    }
    ctx.stroke();
    ctx.fillStyle = hexMix(zone.sand, '#000000', 0.3);
    for (i = Math.floor(x0 / 73); i * 73 < x1; i++) {
      var pxx = i * 73 + 30 * Math.sin(i * 3.1), pyy = bedY(pxx) + 6 + 10 * Math.abs(Math.sin(i * 1.3));
      ctx.beginPath(); ctx.ellipse(pxx, pyy, 4 + 4 * Math.abs(Math.sin(i * 2.7)), 3, 0, 0, Math.PI * 2); ctx.fill();
    }
    // ripples of sunlight on the sand (caustics), in the lit zones
    if (zone.light > 0.3) {
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(255,255,230,' + (0.12 * zone.light).toFixed(3) + ')'; ctx.lineWidth = 3 * k; ctx.beginPath();
      for (i = Math.floor(x0 / 60); i * 60 < x1; i++) {
        var cx = i * 60, cy = bedY(cx) + 4, ph = t * 1.4 + i * 0.9;
        ctx.moveTo(cx - 20, cy + 6 * Math.sin(ph)); ctx.quadraticCurveTo(cx, cy - 10 + 8 * Math.sin(ph * 1.3), cx + 22, cy + 6 * Math.cos(ph));
      }
      ctx.stroke(); ctx.restore();
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.18)';
    ctx.lineWidth = 2 / cam.scale;
    ctx.beginPath();
    for (x = x0; x <= x1; x += 12) { if (x === x0) ctx.moveTo(x, bedY(x)); else ctx.lineTo(x, bedY(x)); }
    ctx.stroke();
  }

  // Kelp and sea grass, swaying. v0.13: by zone. Sea grass in the shallows and on the reef (thin green blades), giant
  // kelp in open water (golden-brown stalks with leaf blades and gas floats); forests are kelp in every lit zone.
  // In the dark zones, where nothing grows, the patches are drawn as pale sea pens and glass sponges instead.
  function drawFlora(t) {
    var halfW = CW / 2 / cam.scale + 300, z = run.info.zone, k = 1 / cam.scale;
    if (cam.y + CH / 2 / cam.scale < run.info.H - 700) return;
    ctx.lineCap = 'round';
    (run.flora || []).forEach(function (f) {
      var px = viewX(f.x);
      if (px < cam.x - halfW || px > cam.x + halfW) return;
      var base = bedY(f.x), i, j, kind = f.forest && z.kelp !== 'none' ? 'kelp' : z.kelp;
      for (i = 0; i < f.n; i++) {
        var off = (i - (f.n - 1) / 2) * 12, sway = Math.sin(t * 1.1 + f.seed + i * 0.5) * 16;
        var hgt = f.h * (0.75 + 0.25 * (((i * 37) % 5) / 4));
        var tx = px + off + sway, ty = base - hgt, mx = px + off + sway * 0.3, my = base - hgt * 0.5;
        if (kind === 'grass') {
          ctx.strokeStyle = i % 2 ? '#3f8a3a' : '#5aa04a'; ctx.lineWidth = 4 * k;
          ctx.beginPath(); ctx.moveTo(px + off, base + 6); ctx.quadraticCurveTo(mx, my, tx, ty); ctx.stroke();
        } else if (kind === 'kelp') {
          ctx.strokeStyle = '#6a5a1e'; ctx.lineWidth = 3.5 * k;
          ctx.beginPath(); ctx.moveTo(px + off, base + 6); ctx.quadraticCurveTo(mx, my, tx, ty); ctx.stroke();
          ctx.fillStyle = i % 2 ? '#8a7a2a' : '#a08a32';
          for (j = 1; j <= 6; j++) {   // leaf blades along the stalk, and a float at the base of each
            var u = j / 7, bx = (1 - u) * (1 - u) * (px + off) + 2 * u * (1 - u) * mx + u * u * tx, by = (1 - u) * (1 - u) * base + 2 * u * (1 - u) * my + u * u * ty;
            var side = j % 2 ? 1 : -1;
            ctx.beginPath(); ctx.ellipse(bx + side * 9, by, 11, 4, side * 0.6 + Math.sin(t * 1.5 + j) * 0.2, 0, Math.PI * 2); ctx.fill();
          }
        } else {   // twilight and trench: pale sea pens with feathery tops
          ctx.strokeStyle = 'rgba(220,200,230,0.55)'; ctx.lineWidth = 2.5 * k;
          ctx.beginPath(); ctx.moveTo(px + off, base + 6); ctx.lineTo(px + off + sway * 0.2, base - hgt * 0.45); ctx.stroke();
          ctx.fillStyle = 'rgba(240,210,240,0.45)';
          ctx.beginPath(); ctx.ellipse(px + off + sway * 0.2, base - hgt * 0.5, 6, 14, sway * 0.01, 0, Math.PI * 2); ctx.fill();
          if (z === D.ZONES[4] && i % 3 === 0) {   // a faint glow in the trench
            ctx.fillStyle = 'rgba(120,230,255,0.25)'; ctx.beginPath(); ctx.arc(px + off + sway * 0.2, base - hgt * 0.55, 10, 0, Math.PI * 2); ctx.fill();
          }
        }
      }
    });
    drawReef(t);
  }

  // v0.13: things on the seabed, by zone: rocks and starfish in the shallows; brain coral, staghorn, sea fans, table
  // coral and tube sponges on the reef; rocks and fans in open water; glass sponges in the twilight; tube worms and
  // rocks in the trench. Scenery only: the list is made once per level (makeReef) and never touches the game.
  function makeReef(info) {
    var count = Math.round(info.W / 150), list = [], i;
    for (i = 0; i < count; i++) list.push({ x: rand(0, info.W), s: rand(0.7, 1.4), r: Math.random(), seed: Math.random() * 10 });
    return list;
  }
  var CORAL = ['#e8735a', '#f2a65a', '#c86a9a', '#9a6ad8', '#e8c85a', '#5ac8b8'];
  function drawReef(t) {
    var z = run.info.zone, halfW = CW / 2 / cam.scale + 200, k = 1 / cam.scale;
    (run.reef || []).forEach(function (o) {
      var x = viewX(o.x);
      if (x < cam.x - halfW || x > cam.x + halfW) return;
      var y = bedY(o.x) + 4, s = o.s, i, c = CORAL[Math.floor(o.r * 6)];
      var kind = z.reef === 'coral' ? ['brain', 'stag', 'fan', 'table', 'tube', 'brain'][Math.floor(o.seed * 0.6)] :
        z.reef === 'shallow' ? ['rock', 'star', 'rock', 'shell'][Math.floor(o.seed * 0.4)] :
        z.reef === 'open' ? ['rock', 'fan', 'rock'][Math.floor(o.seed * 0.3)] :
        z.reef === 'twilight' ? ['glass', 'rock', 'glass'][Math.floor(o.seed * 0.3)] : ['worms', 'rock', 'worms', 'rock'][Math.floor(o.seed * 0.4)];
      ctx.lineWidth = 2 * k; ctx.strokeStyle = 'rgba(0,0,0,0.25)';
      if (kind === 'rock') {
        ctx.fillStyle = hexMix(z.sand, '#3a3a3a', 0.45 + o.r * 0.2);
        ctx.beginPath(); ctx.moveTo(x - 40 * s, y + 6); ctx.quadraticCurveTo(x - 36 * s, y - 30 * s, x - 5 * s, y - 34 * s);
        ctx.quadraticCurveTo(x + 34 * s, y - 28 * s, x + 42 * s, y + 6); ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.beginPath(); ctx.ellipse(x - 10 * s, y - 24 * s, 16 * s, 6 * s, -0.2, 0, Math.PI * 2); ctx.fill();
      } else if (kind === 'star') {
        ctx.fillStyle = '#e86a3a'; ctx.beginPath();
        for (i = 0; i < 10; i++) { var a = i * Math.PI / 5 - Math.PI / 2, rr = (i % 2 ? 4 : 11) * s; ctx.lineTo(x + Math.cos(a) * rr, y - 5 + Math.sin(a) * rr * 0.5); }
        ctx.closePath(); ctx.fill();
      } else if (kind === 'shell') {
        ctx.fillStyle = '#f2e2c8'; ctx.beginPath(); ctx.ellipse(x, y - 3, 9 * s, 6 * s, 0, Math.PI, 0); ctx.fill(); ctx.stroke();
      } else if (kind === 'brain') {
        ctx.fillStyle = c; ctx.beginPath(); ctx.ellipse(x, y, 34 * s, 26 * s, 0, Math.PI, 0); ctx.fill(); ctx.stroke();
        ctx.strokeStyle = 'rgba(0,0,0,0.22)'; ctx.beginPath();
        for (i = 0; i < 4; i++) { ctx.moveTo(x - 28 * s, y - (5 + i * 5) * s); ctx.bezierCurveTo(x - 10 * s, y - (12 + i * 5) * s, x + 10 * s, y - i * 5 * s, x + 28 * s, y - (6 + i * 5) * s); }
        ctx.stroke();
      } else if (kind === 'stag') {   // staghorn: branching antlers
        ctx.strokeStyle = c; ctx.lineWidth = 6 * s * k + 2;
        var branch = function (bx, by, ang, len, d) {
          var ex = bx + Math.cos(ang) * len, ey = by + Math.sin(ang) * len;
          ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(ex, ey); ctx.stroke();
          if (d > 0) { branch(ex, ey, ang - 0.45, len * 0.7, d - 1); branch(ex, ey, ang + 0.4, len * 0.7, d - 1); }
        };
        branch(x, y, -Math.PI / 2 - 0.2, 26 * s, 2); branch(x + 10 * s, y, -Math.PI / 2 + 0.35, 22 * s, 2);
      } else if (kind === 'fan') {    // a sea fan: a flat net of fine branches that sways
        var sw = Math.sin(t * 0.8 + o.seed) * 0.05;
        ctx.strokeStyle = z.reef === 'coral' ? c : '#c8705a'; ctx.lineWidth = 1.5 * k;
        ctx.beginPath();
        for (i = 0; i < 9; i++) { var fa = -Math.PI / 2 + (i - 4) * 0.17 + sw; ctx.moveTo(x, y); ctx.quadraticCurveTo(x + Math.cos(fa) * 30 * s, y + Math.sin(fa) * 30 * s, x + Math.cos(fa) * 58 * s, y + Math.sin(fa) * 58 * s); }
        for (i = 1; i <= 4; i++) { ctx.moveTo(x - 13 * i * s * 0.75, y - 13 * i * s); ctx.quadraticCurveTo(x, y - 15 * i * s, x + 13 * i * s * 0.75, y - 13 * i * s); }
        ctx.stroke();
      } else if (kind === 'table') {
        ctx.fillStyle = c; ctx.fillRect(x - 3 * s, y - 24 * s, 6 * s, 24 * s);
        ctx.beginPath(); ctx.ellipse(x, y - 26 * s, 40 * s, 7 * s, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      } else if (kind === 'tube') {   // tube sponges: a cluster of open pipes
        for (i = 0; i < 3; i++) {
          var tx2 = x + (i - 1) * 12 * s, th = (28 + 14 * ((i + o.r * 3) % 2)) * s;
          ctx.fillStyle = i % 2 ? '#c86a3a' : '#e08a4a'; ctx.fillRect(tx2 - 5 * s, y - th, 10 * s, th);
          ctx.fillStyle = '#5a2a1a'; ctx.beginPath(); ctx.ellipse(tx2, y - th, 5 * s, 2 * s, 0, 0, Math.PI * 2); ctx.fill();
        }
      } else if (kind === 'glass') {  // a glass sponge: a pale lattice vase
        ctx.strokeStyle = 'rgba(230,240,255,0.55)'; ctx.lineWidth = 1.5 * k; ctx.beginPath();
        ctx.moveTo(x - 6 * s, y); ctx.quadraticCurveTo(x - 16 * s, y - 30 * s, x - 10 * s, y - 60 * s); ctx.lineTo(x + 10 * s, y - 60 * s); ctx.quadraticCurveTo(x + 16 * s, y - 30 * s, x + 6 * s, y);
        for (i = 1; i < 6; i++) { ctx.moveTo(x - 12 * s, y - i * 10 * s); ctx.lineTo(x + 12 * s, y - i * 10 * s); }
        ctx.stroke();
      } else if (kind === 'worms') {  // giant tube worms: white tubes with red plumes, by a vent
        for (i = 0; i < 4; i++) {
          var wx = x + (i - 1.5) * 8 * s, wh = (30 + 12 * Math.sin(i * 2 + o.seed)) * s;
          ctx.strokeStyle = '#e8e2d8'; ctx.lineWidth = 4 * s * k + 1.5; ctx.beginPath(); ctx.moveTo(wx, y); ctx.lineTo(wx + Math.sin(i) * 3, y - wh); ctx.stroke();
          ctx.fillStyle = '#d8302a'; ctx.beginPath(); ctx.ellipse(wx + Math.sin(i) * 3, y - wh - 4 * s, 4 * s, 7 * s, Math.sin(t + i) * 0.2, 0, Math.PI * 2); ctx.fill();
        }
      }
    });
  }

  // A sea anemone: a stout column with a crown of tentacles that wave (a safe spot, see ANEMONE_R).
  // v0.13: drawn like a real magnificent sea anemone: a red-brown column, many pink-violet tentacles with pale tips.
  function drawAnemone(x, y, t) {
    var k = 1 / cam.scale, i;
    ctx.save();
    ctx.lineCap = 'round';
    var col = ctx.createLinearGradient(0, y + 30, 0, y);
    col.addColorStop(0, '#7a2a3a'); col.addColorStop(1, '#b84a5a');
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.moveTo(x - 30, y + 30); ctx.quadraticCurveTo(x - 36, y + 10, x - 42, y + 2); ctx.lineTo(x + 42, y + 2); ctx.quadraticCurveTo(x + 36, y + 10, x + 30, y + 30); ctx.closePath(); ctx.fill();
    for (i = 0; i < 16; i++) {
      var bx = x + (i - 7.5) * 5.4, sway = Math.sin(t * 1.4 + i * 0.6) * 9, h = 30 + 12 * Math.sin(i * 1.7);
      ctx.strokeStyle = i % 2 ? '#e86aa8' : '#f28ac0';
      ctx.lineWidth = 5 * k + 1.5;
      ctx.beginPath(); ctx.moveTo(bx, y + 4); ctx.quadraticCurveTo(bx + sway * 0.5 + (i - 7.5) * 1.5, y - h * 0.5, bx + sway + (i - 7.5) * 2.5, y - h); ctx.stroke();
      ctx.fillStyle = '#ffd8ec'; ctx.beginPath(); ctx.arc(bx + sway + (i - 7.5) * 2.5, y - h, 2.6 * k + 1, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  // Mini map (v0.11): the whole sea, left to right, with the right edge joining the left.
  // Red: big predators that can hurt you. Pink: anemones (safe spots). White: you. The box is what the screen shows.
  var mapCanvas = $('minimap'), mapCtx = mapCanvas ? mapCanvas.getContext('2d') : null;
  function drawMinimap() {
    if (!mapCtx) return;
    // v0.12: drawn in a 170 x 68 space. The canvas is K times that, so the bigger tablet map stays sharp.
    var W = run.info.W, H = run.info.H, K = mapCanvas.width / 170, w = 170, h = 68, P = run.size;
    var mx = function (x) { return ((x % W) + W) % W / W * w; };
    var my = function (y) { return clamp(y / H, 0, 1) * h; };
    mapCtx.setTransform(1, 0, 0, 1, 0, 0);
    mapCtx.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
    mapCtx.setTransform(K, 0, 0, K, 0, 0);
    mapCtx.fillStyle = '#e9fbf5';
    mapCtx.fillRect(0, 0, w, h);
    var halfW = CW / 2 / cam.scale, halfH = CH / 2 / cam.scale, bx = mx(cam.x - halfW), bw = 2 * halfW / W * w;
    mapCtx.strokeStyle = 'rgba(45,58,74,0.5)';
    mapCtx.lineWidth = 1.5;
    [bx - w, bx, bx + w].forEach(function (x0) { mapCtx.strokeRect(x0, my(cam.y - halfH), bw, 2 * halfH / H * h); });
    mapCtx.strokeStyle = 'rgba(45,58,74,0.45)';
    mapCtx.lineWidth = 1;
    mapCtx.beginPath();
    for (var mxp = 0; mxp <= w; mxp += 2) {
      var wx2 = mxp / w * W, yb = my(bedY(wx2));
      if (mxp === 0) mapCtx.moveTo(mxp, yb); else mapCtx.lineTo(mxp, yb);
    }
    mapCtx.stroke();
    mapCtx.fillStyle = '#ff7fb0';
    (run.anemones || []).forEach(function (a) { mapCtx.fillRect(mx(a.x) - 3, my(a.y) - 3, 6, 6); });   // v0.11: bigger dots on the mini map
    mapCtx.fillStyle = '#ff7a6b';
    // v0.13 dark look: the radar reaches only about 3x as far as you can see, and less by the seabed.
    var radar = Infinity;
    if (LOOK === 'dark') {
      var fr = fogRadius();
      if (fr.f > 0.01 || fr.bed > 0.01) {
        radar = 3 * fr.r0 / cam.scale;
        mapCtx.strokeStyle = 'rgba(255,122,107,0.5)'; mapCtx.lineWidth = 1;
        mapCtx.beginPath(); mapCtx.ellipse(mx(run.x), my(run.y), radar / W * w, radar / H * h, 0, 0, Math.PI * 2); mapCtx.stroke();
      }
    }
    run.npcs.forEach(function (o) {
      if (o.dead || o.pod || o.sp.kind === 'food') return;
      if (canHurt(o.sp) && o.size >= P * 1.1 && distW(o, run) < radar) {
        mapCtx.beginPath(); mapCtx.arc(mx(o.x), my(o.y), 4.5, 0, Math.PI * 2); mapCtx.fill();
      }
    });
    mapCtx.fillStyle = '#ffffff';
    mapCtx.strokeStyle = OUT;
    mapCtx.beginPath(); mapCtx.arc(mx(run.x), my(run.y), 5.5, 0, Math.PI * 2); mapCtx.fill(); mapCtx.stroke();
  }
  function render(t) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    var z = run ? run.info.zone : D.ZONES[0];
    drawBackground(z, t);
    if (!run) return;
    drawMinimap();

    ctx.save();
    ctx.translate(CW / 2, CH / 2);
    ctx.scale(cam.scale, cam.scale);
    ctx.translate(-cam.x, -cam.y);

    drawRays(run.info.zone, t);
    drawSurface();
    drawSeabed(run.info.zone, t);
    // Background items: shipwrecks behind the plants, divers behind the fish (js/scenery.js).
    var deco = bgOn() ? { look: LOOK, t: run.t, scale: cam.scale, camX: cam.x, camY: cam.y, halfW: CW / 2 / cam.scale, halfH: CH / 2 / cam.scale,
      viewX: viewX, bedY: bedY, surfY: surfY, darkness: darkness, hexMix: hexMix } : null;
    if (deco) FishScenery.drawWrecks(ctx, run.scenery, deco); else run.scenery.drawn = { wrecks: 0, divers: 0 };
    drawFlora(t);
    (run.anemones || []).forEach(function (a) { drawAnemone(viewX(a.x), a.y, t); });
    drawBirds();
    if (deco) FishScenery.drawDivers(ctx, run.scenery, deco);

    var list = run.npcs.slice();
    var playerVisible = !(run.inv > 0 && Math.floor(t * 10) % 2 === 0);
    if (playerVisible) {
      list.push({ x: run.x, y: run.y, vx: run.vx, vy: run.vy, ph: run.ph, facing: run.facing, size: run.size, desc: playerDesc(), isPlayer: true, hp: run.hp, maxHp: run.maxHp });
    }
    // v0.12: only what is on screen (plus its own length) is drawn. The sea has hundreds of fish, most of them off screen.
    var hw = CW / 2 / cam.scale + 60, hh = CH / 2 / cam.scale + 60;
    list = list.filter(function (e) {
      var m = lenFor(e.size, (e.isPlayer ? e.desc : e.desc || e.sp).shape);
      return Math.abs(dxW(e.x, cam.x)) < hw + m && Math.abs(e.y - cam.y) < hh + m;
    });
    list.sort(function (a, b) { return a.size - b.size; });
    list = list.map(function (e) { return Object.assign({}, e, { x: viewX(e.x) }); });
    list.forEach(function (e) { drawEntity(e, t + (e.t || 0)); });

    var marks = [];
    list.forEach(function (e) {
      var shape = e.isPlayer ? e.desc.shape : e.sp.shape;
      var len = lenFor(e.size, shape);
      if (healthBarsOn() && (e.isPlayer || (e.maxHp > 2 && e.size >= run.size * 0.8))) drawHealthBar(e, len);   // v0.12: no bar under 80% of your size   // v0.11: small fish that die in one bite get no bar
      if (e.ally && !e.isPlayer) {   // v0.11: a dashed teal ring marks your bought allies, apart from the school
        ctx.save(); ctx.strokeStyle = '#5fd0c0'; ctx.lineWidth = 2 / cam.scale; ctx.setLineDash([6 / cam.scale, 5 / cam.scale]);
        ctx.beginPath(); ctx.arc(e.x, e.y, len * 0.6, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
      }
      if (e.isPlayer || (e.sp.kind === 'food' && !e.big) || e.sp.kind === 'harmless') return;
      // Readable at a glance: coral = can hurt you, mint = you can eat it.
      // v0.13: kept as screen points and drawn after the ink toning, so they keep their colours in every look.
      var danger = canHurt(e.sp) && e.size >= run.size * 1.1;
      var edible = e.big ? canEatFood(e) : !danger && run.size >= e.size * 1.15 && e.size >= run.size * edibleMin();
      if (!danger && !edible) return;
      marks.push({ x: CW / 2 + (e.x - cam.x) * cam.scale, y: CH / 2 + (e.y - len * 0.65 - 22 / cam.scale - cam.y) * cam.scale, c: danger ? '#ff7a6b' : '#7fd8a8' });
    });

    // Bite timer: a ring round you that fills up as your next bite comes ready.
    var ready = 1 - clamp(run.biteT / BITE_S, 0, 1);
    var plen = lenFor(run.size, playerDesc().shape);
    ctx.lineWidth = 3 / cam.scale;
    ctx.strokeStyle = 'rgba(45,58,74,0.25)';
    ctx.beginPath(); ctx.arc(viewX(run.x), run.y, plen * 0.75, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = ready >= 1 ? '#8fe0b5' : '#ffb27a';
    ctx.beginPath(); ctx.arc(viewX(run.x), run.y, plen * 0.75, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ready); ctx.stroke();

    list.forEach(function (n) {
      if (!n.locked) return;
      var rad = lenFor(n.size, n.sp.shape) * 0.75 + 6 / cam.scale;
      ctx.setLineDash([8 / cam.scale, 6 / cam.scale]);
      ctx.strokeStyle = '#ff7a6b';
      ctx.lineWidth = 3 / cam.scale;
      ctx.beginPath();
      ctx.arc(n.x, n.y, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    drawTide();
    list.forEach(function (n) {   // v0.12: a new friend: a teal ring grows out and fades as it joins you
      if (!(n.joinRing > 0)) return;
      var k = 1 - n.joinRing / 0.8;
      ctx.strokeStyle = 'rgba(95,208,192,' + (1 - k).toFixed(2) + ')'; ctx.lineWidth = 3 / cam.scale;
      ctx.beginPath(); ctx.arc(n.x, n.y, lenFor(n.size, n.sp.shape) * (0.6 + k), 0, Math.PI * 2); ctx.stroke();
    });
    // v0.12: a teal ring fills round a fish you are befriending. Full, it joins you (FRIEND_S seconds).
    list.forEach(function (n) {
      if (!(n.greetT > 0) || n.ally) return;
      var rad = lenFor(n.size, n.sp.shape) * 0.75 + 8 / cam.scale;
      ctx.strokeStyle = '#5fd0c0'; ctx.lineWidth = 3 / cam.scale;
      ctx.beginPath();
      ctx.arc(n.x, n.y, rad, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(n.greetT / FRIEND_S, 0, 1));
      ctx.stroke();
    });

    run.parts.forEach(function (p) {
      var a = Math.max(0, p.life / p.max);
      if (p.txt) {
        ctx.globalAlpha = a;
        ctx.fillStyle = OUT;
        ctx.font = 'bold ' + (18 / cam.scale) + 'px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(p.txt, viewX(p.x), p.y);
        ctx.globalAlpha = 1;
      } else {
        ctx.globalAlpha = a;
        ctx.fillStyle = p.col;
        ctx.beginPath();
        ctx.arc(viewX(p.x), p.y, p.r / cam.scale * 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    });
    ctx.restore();
    if (LOOK === 'ink') {   // v0.13 ink look: the whole scene in blue ink tones on paper
      ctx.save();
      ctx.globalCompositeOperation = 'saturation'; ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, CW, CH);
      ctx.globalCompositeOperation = 'color'; ctx.globalAlpha = 0.85; ctx.fillStyle = '#3a6a9a'; ctx.fillRect(0, 0, CW, CH);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = paperPattern(); ctx.fillRect(0, 0, CW, CH);
      ctx.restore();
    }
    marks.forEach(function (m) {
      ctx.fillStyle = m.c; ctx.beginPath(); ctx.arc(m.x, m.y, 4, 0, Math.PI * 2); ctx.fill();
      if (LOOK === 'ink') { ctx.strokeStyle = '#1a2a3c'; ctx.lineWidth = 1; ctx.stroke(); }
    });
    drawVignette(z);   // v0.13 (in the dark look, the fog)
  }

  // v0.12 tide: white streaks that churn, then stream with the pull, across the view.
  function drawTide() {
    if (!run.tide) return;
    var L = tideLevels(), a = Math.max(L.churn, L.pull);
    if (a <= 0.01) return;
    var halfW = CW / 2 / cam.scale, halfH = CH / 2 / cam.scale, T = run.t, dir = run.tide.dir, i;
    ctx.save();
    ctx.lineCap = 'round';
    var white = 'rgba(255,255,255,' + (0.75 * a).toFixed(2) + ')', edge = 'rgba(45,58,74,' + (0.18 * a).toFixed(2) + ')';
    for (i = 0; i < 70; i++) {
      var fx = (i * 0.6180339) % 1, fy = (i * 0.4142135) % 1, span = 2 * halfW;
      var x = cam.x - halfW + ((((fx * span + dir * T * 260 * L.pull / Math.max(0.3, cam.scale)) + Math.sin(T + i) * 40 * L.churn) % span) + span) % span;
      var y = cam.y - halfH + fy * 2 * halfH + Math.sin(T * 1.7 + i) * 30 * L.churn / cam.scale;
      var len = (30 + 90 * L.pull) / cam.scale, bend = 14 * L.churn / cam.scale;
      if (y < surfY(x) + 10) continue;   // streaks are in the water, not the sky
      // A thin dark edge under each white streak, so it shows on the pale shallow water as well as the deep blue.
      ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x + dir * len * 0.5, y - bend, x + dir * len, y);
      ctx.strokeStyle = edge; ctx.lineWidth = 5 / cam.scale; ctx.stroke();
      ctx.strokeStyle = white; ctx.lineWidth = 2.5 / cam.scale; ctx.stroke();
    }
    ctx.restore();
  }

  function healthBarsOn() {
    try { return localStorage.getItem('fish_healthbars') !== 'off'; } catch (e) { return true; }
  }

  function drawHealthBar(e, len) {
    var w = Math.max(18, len * 0.9), h = 5 / cam.scale;
    var x = e.x - w / 2, y = e.y - len * 0.65 - 10 / cam.scale;
    ctx.lineWidth = 1.5 / cam.scale;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.strokeStyle = OUT;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = e.isPlayer ? '#8fe0b5' : '#ff9a8a';
    ctx.fillRect(x, y, w * clamp(e.hp / e.maxHp, 0, 1), h);
  }

  // v0.11: on screen, a fish grows 25% from level 1 to level 20, interpolated by level (not by size).
  // The view widens to hold that. The view never shows more than 80% of the sea's width, so the wrapped edges stay out
  // of view; the sea grows 16% a level (species.js) so that holds at level 20 on desktop and phones.
  var FISH_GROWTH = 0.25;
  function updateCamera(dt) {
    var r = run;
    var phone = Math.min(CW, CH) < 600 ? 2.5 : 1;   // phones: everything in play is 2.5x larger
    var ZOOM = 3;                                    // v0.11: the whole world is drawn 3x larger (was 4x: zoomed out 25%); the camera follows the fish
    var t = clamp((r.info.n - 1) / 19, 0, 1);        // 0 at level 1, 1 at level 20
    // At level 1 the short side of the screen shows 930 world units; the scale there is the base. v0.12: it comes from
    // the short side, so the fish is the same size in portrait and landscape (landscape used the height and came out bigger).
    var base = Math.min(CW, CH) / 930 * phone * ZOOM;
    var want = base * lenFor(D.START_SIZE, 'round') / lenFor(r.size, 'round') * (1 + FISH_GROWTH * t);
    var least = CW * phone * ZOOM / (0.9 * r.info.W);   // the smallest scale that keeps the view inside 90% of the sea
    cam.scale = Math.max(want, least);
    var k = Math.min(1, dt * 4);
    cam.x = wrapX(cam.x + dxW(r.x, cam.x) * k);
    cam.y += (r.y - cam.y) * k;
  }

  // ---------- HUD, banner and overlays ----------
  function showBanner(title, sub, ms) {
    run.bannerT = ms / 1000;
    var el = $('banner');
    $('banner-title').textContent = title;
    $('banner-sub').textContent = sub;
    el.hidden = false;
  }

  function hideBanner() { $('banner').hidden = true; }

  function updateHUD() {
    var r = run;
    if (!r) return;
    var span = Math.max(1, r.info.goal - r.info.enterSize);
    var pct = clamp((r.size - r.info.enterSize) / span, 0, 1);
    $('hud-level').textContent = 'Level ' + r.level + ' · ' + r.info.name;
    $('hud-zone').textContent = r.info.zone.name + ' · ' + D.DIFFICULTY[r.difficulty].label;
    $('size-fill').style.width = (pct * 100).toFixed(1) + '%';
    $('size-text').textContent = r.info.n >= 20
      ? 'Score ' + scoreOf(r) + ' · Size ' + r.size.toFixed(1)
      : 'Size ' + r.size.toFixed(expScale() >= 8 ? 2 : 1) + ' / ' + Math.round(r.goal);
    $('ally-cost').textContent = allyCost();
    $('attack-text').textContent = (r.cmdCd || 0) > 0 ? 'Ready in ' + Math.ceil(r.cmdCd) + 's' : 'Attack';
    $('hud-lives').textContent = '❤️'.repeat(r.lives) || '—';
    $('hud-time').textContent = mmss(r.t) + ' / 15:00';
    $('sprint').style.setProperty('--stam', Math.round(r.stamina) + '%');
    $('hp-fill').style.width = (clamp(r.hp / r.maxHp, 0, 1) * 100).toFixed(0) + '%';
    $('lock-pill').hidden = !(r.lockedCount > 0);
  }

  function showCard(title, text) {
    $('card-title').textContent = title;
    $('card-text').textContent = text;
    $('card').hidden = false;
    document.body.setAttribute('data-mode', 'over');
  }

  function hideCard() { $('card').hidden = true; }

  var DIFF_KEY = 'fish_difficulty';
  function getDifficulty() {
    try { var d = localStorage.getItem(DIFF_KEY); if (D.DIFFICULTY[d]) return d; } catch (e) { /* private mode */ }
    return 'medium';
  }
  function refreshDiff() {
    var cur = getDifficulty(), info = D.DIFFICULTY[cur];
    document.querySelectorAll('[data-diff]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-diff') === cur));
    });
    $('diff-ratio').textContent = info.label + ': ' + info.ratio + '. It gets harder after 2:30.';
  }

  function refreshControl() {
    $('control-toggle').textContent = control === 'joystick' ? 'Joystick' : 'Tap and move';
    $('control-toggle').setAttribute('aria-pressed', String(control === 'joystick'));
    $('joy').hidden = control !== 'joystick';
  }

  function showTitle() {
    mode = 'title';
    $('title-version').textContent = 'Fishes v' + CFG.VERSION + ' · ' + CFG.VERSION_DATE + ' · build ' + CFG.BUILD;
    $('panel-version').textContent = 'Fishes v' + CFG.VERSION + ' · ' + CFG.VERSION_DATE + ' · build ' + CFG.BUILD;
    run = null;
    paused = false;
    hideCard();
    hideBanner();
    $('lock-pill').hidden = true;
    $('title-best').textContent = best ? 'Best score: ' + best : 'No best score yet';
    $('title').hidden = false;
    $('panel').hidden = true;
    document.body.setAttribute('data-mode', 'title');
    refreshDbStatus();
    refreshDiff();
    refreshControl();
  }

  function startRun() {
    FishSound.unlock();
    FishSound.play('click');
    hideCard();
    $('title').hidden = true;
    run = {
      level: 1, info: D.levelInfo(1), t: 0, tension: 0,
      lives: CFG.LIVES, eaten: 0, size: D.START_SIZE,
      x: 0, y: 0, vx: 0, vy: 0, facing: 1,
      stamina: 100, sprintCd: 0, sprinting: false, inv: 2.5,
      npcs: [], parts: [], spawnT: 0, bannerT: 0, lockedCount: 0, score: 0,
      difficulty: getDifficulty(), form: D.leadOf(1), path: [{ n: 1, id: D.leadOf(1).id, name: D.leadOf(1).name, build: 'all-round' }], npcEaten: 0, hitBy: '', goal: D.levelInfo(1).goal, packSeq: 0,
      zoneFrom: null, zoneOld: null, bgT: 1,
      hp: playerMaxHp(D.START_SIZE), maxHp: playerMaxHp(D.START_SIZE), biteT: 0, quietT: 0, podSpawns: 0,
      stats: { dmg: 0, dmgBy: {}, deaths: [], food: 0, fish: 0, levelAt: [0] }   // v0.13: read by tools/balance.js
    };
    run.x = run.info.W / 2;
    run.y = run.info.H / 2;
    run.anemones = makeAnemones(run.info);
    run.birds = makeBirds(run.info);
    run.flora = makeFlora(run.info);
    run.reef = makeReef(run.info);
    run.scenery = FishScenery.make(run.info, bedY);
    cam.x = run.x;
    cam.y = run.y;
    mode = 'play';
    paused = false;
    fillPopulations(true);
    showBanner('Level 1: ' + run.info.name, 'Swim with your finger. Eat plankton to grow.', 3200);
    document.body.setAttribute('data-mode', 'play');
    updateHUD();
  }

  // ---------- panel (⚙️) and notes ----------
  function openPanel() {
    $('panel').hidden = false;
    $('control-toggle').textContent = control === 'joystick' ? 'Joystick' : 'Tap and move';
    paused = true;
    $('sound-toggle').setAttribute('aria-pressed', String(FishSound.enabled()));
    $('sound-toggle').textContent = FishSound.enabled() ? 'On' : 'Off';
    $('errors-toggle').setAttribute('aria-pressed', String(showErrors));
    $('errors-toggle').textContent = showErrors ? 'On' : 'Off';
    $('hp-toggle').setAttribute('aria-pressed', String(healthBarsOn()));
    $('hp-toggle').textContent = healthBarsOn() ? 'On' : 'Off';
    $('look-select').value = LOOK;
    $('dense-toggle').setAttribute('aria-pressed', String(denseOn()));
    $('dense-toggle').textContent = denseOn() ? 'On' : 'Off';
    $('trash-toggle').setAttribute('aria-pressed', String(trashOn()));
    $('trash-toggle').textContent = trashOn() ? 'On' : 'Off';
    $('bg-toggle').setAttribute('aria-pressed', String(bgOn()));
    $('bg-toggle').textContent = bgOn() ? 'On' : 'Off';
    refreshNotes();
    refreshDbStatus();
    refreshStatusBoard();
  }

  function closePanel() {
    $('panel').hidden = true;
    paused = false;
  }

  function refreshDbStatus() {
    var s = FishNotes.status();
    var labels = {
      off: 'Database: not connected',
      ready: 'Database: ready',
      saving: 'Database: saving…',
      saved: 'Database: saved',
      'sign-in needed': 'Database: sign in to send notes',
      failed: 'Database: failed'
    };
    var text = labels[s.state] || 'Database: ' + s.state;
    if (s.pending > 0 && s.state !== 'saved') {
      text = s.pending + (s.pending === 1 ? ' note' : ' notes') + ' on this device, not yet in the cloud. ' + (s.state === 'saving' ? 'Sending…' : 'Sign in to send them.');
    }
    var el = $('db-status');
    el.textContent = text;
    el.setAttribute('data-state', s.state);
    if (s.message) el.title = s.message;
    $('title-db').textContent = text;
    $('title-db').setAttribute('data-state', s.state);
  }

  // v0.11: family notes with a status you can change from the panel. Needs the family sign-in.
  var NOTE_STATUS = {
    start: { glyph: '◌', label: 'Start anew' },
    testing: { glyph: '🟡', label: 'Testing' },
    done: { glyph: '✅', label: 'Done' }
  };
  var NEXT_STATUS = { start: 'testing', testing: 'done', done: 'start' };
  // Hide done notes (this device only; the family table is not changed).
  function hideDoneOn() {
    try { return localStorage.getItem('fish_hide_done') === 'on'; } catch (e) { return false; }
  }
  function refreshStatusBoard() {
    var msg = $('status-msg'), box = $('status-list');
    if (!window.FishFamily || !window.FishNotes) return;
    var hideBtn = $('hide-done');
    hideBtn.setAttribute('aria-pressed', String(hideDoneOn()));
    hideBtn.textContent = 'Hide done notes: ' + (hideDoneOn() ? 'On' : 'Off');
    window.FishFamily.token().then(function (token) {
      box.innerHTML = '';
      if (!token) { msg.textContent = 'Sign in to see and change the status of notes.'; return; }
      msg.textContent = 'Loading notes…';
      return window.FishNotes.remoteList(token).then(function (rows) {
        var hidden = hideDoneOn() ? rows.filter(function (n) { return n.status === 'done'; }).length : 0;
        var shown = rows.filter(function (n) { return !(hideDoneOn() && n.status === 'done'); });
        if (!rows.length) msg.textContent = 'No notes in the family table yet.';
        else if (!shown.length) msg.textContent = 'All ' + rows.length + ' notes are done and hidden.';
        else msg.textContent = hidden ? hidden + ' done ' + (hidden === 1 ? 'note is' : 'notes are') + ' hidden.' : '';
        shown.forEach(function (n) { box.appendChild(statusRow(n)); });
      });
    }).catch(function (err) {
      msg.textContent = 'Could not load notes (' + (err && err.message || 'network') + ').';
    });
  }
  $('hide-done').addEventListener('click', function () {
    var on = !hideDoneOn();
    try { localStorage.setItem('fish_hide_done', on ? 'on' : 'off'); } catch (e) { /* private mode */ }
    refreshStatusBoard();
  });
  function statusRow(n) {
    var item = document.createElement('div');
    item.className = 'note-item';
    var meta = document.createElement('small');
    meta.textContent = 'Level ' + n.level + ' · size ' + Number(n.size).toFixed(1) + ' · ' + mmss(n.seconds || 0);
    var text = document.createElement('p');
    text.textContent = n.note;
    var btn = document.createElement('button');
    btn.className = 'status-btn';
    btn.setAttribute('data-status', n.status);
    btn.setAttribute('aria-label', 'Status: ' + NOTE_STATUS[n.status].label + '. Tap to change.');
    btn.textContent = NOTE_STATUS[n.status].glyph + ' ' + NOTE_STATUS[n.status].label;
    btn.addEventListener('click', function () {
      var next = NEXT_STATUS[n.status];
      btn.disabled = true;
      window.FishFamily.token().then(function (token) {
        if (!token) { $('status-msg').textContent = 'Sign in to change the status.'; btn.disabled = false; return; }
        return window.FishNotes.remoteSetStatus(token, n.id, next).then(function (ok) {
          if (!ok) { $('status-msg').textContent = 'Could not change the status. Try again.'; btn.disabled = false; return; }
          n.status = next;
          btn.setAttribute('data-status', next);
          btn.textContent = NOTE_STATUS[next].glyph + ' ' + NOTE_STATUS[next].label;
          btn.setAttribute('aria-label', 'Status: ' + NOTE_STATUS[next].label + '. Tap to change.');
          btn.disabled = false;
        });
      });
    });
    item.appendChild(meta);
    item.appendChild(text);
    item.appendChild(btn);
    return item;
  }

  function refreshNotes() {
    var list = FishNotes.list().slice(0, 5);
    var box = $('note-list');
    box.innerHTML = '';
    if (!list.length) {
      var empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No notes yet.';
      box.appendChild(empty);
      return;
    }
    list.forEach(function (n) {
      var item = document.createElement('div');
      item.className = 'note-item';
      var meta = document.createElement('small');
      meta.textContent = 'Level ' + n.level + ' · size ' + Number(n.size).toFixed(1) + ' · ' + mmss(n.seconds || 0);
      meta.textContent += n.sent ? ' · in the cloud' : ' · on this device only';
      var text = document.createElement('p');
      text.textContent = n.text;
      item.appendChild(meta);
      item.appendChild(text);
      box.appendChild(item);
    });
  }

  function saveNote() {
    var text = $('note-text').value;
    var status = $('note-status');
    var info = run ? { level: run.level, size: run.size, seconds: run.t } : { level: 0, size: 0, seconds: 0 };
    if (!FishNotes.clip(text)) { status.textContent = 'Write a note first.'; return; }
    status.textContent = 'Saving…';
    FishNotes.add(text, info).then(function (res) {
      if (res && res.ok) {
        $('note-text').value = '';
        status.textContent = res.sent
          ? 'Saved to the family database.'
          : 'Saved on this device. It will go to the cloud once you sign in.';
      } else {
        status.textContent = 'Not saved. Write a note first.';
      }
      refreshNotes();
      refreshDbStatus();
    });
  }

  // ---------- errors (bottom of the page, only when opted in) ----------
  function reportError(msg) {
    errorLog.push(String(msg));
    errorLog = errorLog.slice(-5);
    renderErrors();
  }

  function renderErrors() {
    var box = $('errors');
    if (!showErrors || !errorLog.length) { box.hidden = true; return; }
    box.hidden = false;
    box.textContent = errorLog.join('\n');
  }

  window.addEventListener('error', function (e) { reportError(e.message || 'Script error'); });
  window.addEventListener('unhandledrejection', function (e) {
    reportError(e.reason && e.reason.message ? e.reason.message : 'Unhandled promise error');
  });

  // ---------- input ----------
  canvas.addEventListener('pointerdown', function (ev) {
    FishSound.unlock();
    if (mode !== 'play' || paused) return;
    ptr.down = true;
    ptr.x = ev.clientX;
    ptr.y = ev.clientY;
    try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* not supported */ }
    ev.preventDefault();
  });
  canvas.addEventListener('pointermove', function (ev) {
    if (ptr.down) { ptr.x = ev.clientX; ptr.y = ev.clientY; }
  });
  function pointerUp() { ptr.down = false; }
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerUp);

  var sprintBtn = $('sprint');
  sprintBtn.addEventListener('pointerdown', function (ev) {
    ev.preventDefault();
    FishSound.unlock();
    sprintHeld = true;
    try { sprintBtn.setPointerCapture(ev.pointerId); } catch (e) { /* not supported */ }
  });
  ['pointerup', 'pointercancel'].forEach(function (name) {
    sprintBtn.addEventListener(name, function () { sprintHeld = false; });
  });

  window.addEventListener('keydown', function (e) {
    var k = e.key;
    keys[k] = true;
    if (k === ' ' || k.indexOf('Arrow') === 0) e.preventDefault();
    if (k === 'Escape' && mode === 'play') { if ($('panel').hidden) openPanel(); else closePanel(); }
  });
  window.addEventListener('keyup', function (e) { keys[e.key] = false; });
  window.addEventListener('blur', function () { keys = {}; sprintHeld = false; ptr.down = false; });

  // Buttons
  $('btn-play').addEventListener('click', startRun);
  $('ally').addEventListener('click', buyAlly);
  $('attack').addEventListener('click', commandAllies);
  $('control-toggle').addEventListener('click', function () {
    control = control === 'tap' ? 'joystick' : 'tap';
    try { localStorage.setItem('fish_control', control); } catch (e) { /* private mode */ }
    refreshControl();
  });
  $('panel-end').addEventListener('click', function () { closePanel(); endRun('quit'); });
  document.querySelectorAll('[data-diff]').forEach(function (b) {
    b.addEventListener('click', function () {
      try { localStorage.setItem(DIFF_KEY, b.getAttribute('data-diff')); } catch (e) { /* private mode */ }
      refreshDiff();
    });
  });
  $('btn-howto').addEventListener('click', function () { $('howto').hidden = !$('howto').hidden; });
  $('card-again').addEventListener('click', startRun);
  $('card-title-btn').addEventListener('click', showTitle);
  $('card-note').addEventListener('click', function () { hideCard(); openPanel(); });
  $('gear').addEventListener('click', function () { if ($('panel').hidden) openPanel(); else closePanel(); });
  $('panel-close').addEventListener('click', closePanel);
  $('panel-title').addEventListener('click', function () { closePanel(); showTitle(); });
  $('sound-toggle').addEventListener('click', function () {
    var on = !FishSound.enabled();
    FishSound.setEnabled(on);
    $('sound-toggle').setAttribute('aria-pressed', String(on));
    $('sound-toggle').textContent = on ? 'On' : 'Off';
    if (on) FishSound.play('click');
  });
  $('errors-toggle').addEventListener('click', function () {
    showErrors = !showErrors;
    try { localStorage.setItem('fish_show_errors', showErrors ? 'on' : 'off'); } catch (e) { /* private mode */ }
    $('errors-toggle').setAttribute('aria-pressed', String(showErrors));
    $('errors-toggle').textContent = showErrors ? 'On' : 'Off';
    renderErrors();
  });
  $('note-save').addEventListener('click', saveNote);
  $('trash-toggle').addEventListener('click', function () {
    var on = !trashOn();
    try { localStorage.setItem('fish_trash', on ? 'on' : 'off'); } catch (e) { /* private mode */ }
    $('trash-toggle').setAttribute('aria-pressed', String(on));
    $('trash-toggle').textContent = on ? 'On' : 'Off';
    if (run && mode === 'play') fillCreatures();   // takes effect at once: off removes the trash
  });
  $('bg-toggle').addEventListener('click', function () {
    var on = !bgOn();
    try { localStorage.setItem('fish_bg', on ? 'on' : 'off'); } catch (e) { /* private mode */ }
    $('bg-toggle').setAttribute('aria-pressed', String(on));
    $('bg-toggle').textContent = on ? 'On' : 'Off';
    if (run && mode === 'play') fillCreatures();   // takes effect at once: off removes the background items, on brings them back
  });
  $('look-select').addEventListener('change', function () {   // v0.13 Settings → Look
    LOOK = $('look-select').value;
    try { localStorage.setItem('fish_look', LOOK); } catch (e) { /* private mode */ }
    if (window.FishArt) FishArt.setStyle(LOOK);
  });
  $('dense-toggle').addEventListener('click', function () {
    var on = !denseOn();
    try { localStorage.setItem('fish_dense', on ? 'on' : 'off'); } catch (e) { /* private mode */ }
    $('dense-toggle').setAttribute('aria-pressed', String(on));
    $('dense-toggle').textContent = on ? 'On' : 'Off';
  });
  $('hp-toggle').addEventListener('click', function () {
    var on = !healthBarsOn();
    try { localStorage.setItem('fish_healthbars', on ? 'on' : 'off'); } catch (e) { /* private mode */ }
    $('hp-toggle').setAttribute('aria-pressed', String(on));
    $('hp-toggle').textContent = on ? 'On' : 'Off';
  });

  $('family-in').addEventListener('click', function () {
    var email = $('family-email').value.trim(), pass = $('family-pass').value;
    var line = $('family-status');
    if (!email || !pass) { line.textContent = 'Enter the family email and password.'; return; }
    line.textContent = 'Signing in…';
    window.FishFamily.signIn(email, pass).then(function () {
      $('family-pass').value = '';
      line.textContent = 'Signed in. Notes now go to the family database.';
      refreshDbStatus();
    }).catch(function (err) {
      $('family-pass').value = '';
      line.textContent = err.message;
      reportError('Family sign-in: ' + err.message);
    });
  });
  $('family-out').addEventListener('click', function () {
    window.FishFamily.signOut();
    refreshDbStatus();
  });
  window.FishFamily.onChange(function (s) {
    $('family-status').textContent = s.signedIn ? 'Signed in as ' + s.email + '.' : 'Not signed in.';
    $('family-out').hidden = !s.signedIn;
    $('family-in').hidden = s.signedIn;
    if (s.signedIn) {
      FishNotes.sendPending().then(function () { refreshNotes(); refreshDbStatus(); refreshStatusBoard(); });
    }
  });

  window.addEventListener('resize', resize);

  // Joystick (bottom-left, when Controls is set to Joystick in ⚙️).
  var joyEl = $('joy'), knob = $('joy-knob');
  // Knob travel is a share of the stick's on-screen width (one third), so it scales with the stick.
  var joyMax = 1;
  function joyMove(ev) {
    var max = joyMax, x = ev.clientX - joy.cx, y = ev.clientY - joy.cy, d = Math.hypot(x, y);
    if (d > max) { x = x / d * max; y = y / d * max; }
    joy.dx = x / max; joy.dy = y / max;
    knob.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
  }
  joyEl.addEventListener('pointerdown', function (ev) {
    FishSound.unlock();
    joy.id = ev.pointerId;
    var b = joyEl.getBoundingClientRect();
    joy.cx = b.left + b.width / 2; joy.cy = b.top + b.height / 2;
    joyMax = b.width / 3;
    try { joyEl.setPointerCapture(ev.pointerId); } catch (e) { /* not supported */ }
    joyMove(ev);
    ev.preventDefault();
  });
  joyEl.addEventListener('pointermove', function (ev) { if (ev.pointerId === joy.id) joyMove(ev); });
  function joyEnd(ev) {
    if (ev.pointerId !== joy.id) return;
    joy.id = null; joy.dx = 0; joy.dy = 0;
    knob.style.transform = 'translate(0px, 0px)';
  }
  joyEl.addEventListener('pointerup', joyEnd);
  joyEl.addEventListener('pointercancel', joyEnd);

  // No pinch or double-tap zoom on this page: the whole screen has to stay in view.
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (name) {
    document.addEventListener(name, function (e) { e.preventDefault(); }, { passive: false });
  });
  document.addEventListener('touchmove', function (e) { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  document.addEventListener('dblclick', function (e) { e.preventDefault(); });

  // ---------- main loop ----------
  var last = 0;
  function frame(ts) {
    var secs = ts / 1000;
    var dt = Math.min(0.05, last ? (ts - last) / 1000 : 0);
    last = ts;
    try {
      if (sim.on) { /* v0.13: a headless balance run drives the game through debugStep; the page loop waits */ }
      else if (mode === 'play' && !paused && run) {
        update(dt);
        if (mode === 'play') updateCamera(dt);
        hudTimer -= dt;
        if (hudTimer <= 0 && mode === 'play') { hudTimer = 0.1; updateHUD(); }
      } else if (run && mode === 'play' && !paused) {
        updateCamera(dt);
      }
      if (!sim.on) render(secs);
    } catch (err) {
      reportError(err && err.message ? err.message : 'Game loop error');
    }
    requestAnimationFrame(frame);
  }

  resize();
  showTitle();
  requestAnimationFrame(frame);
  // Test hook (used by the headless checks): jump to a size and apply the level rules.
  // Test hook (v0.10): a fish of the given size placed beside you, to check fights. The last one is read back by state().
  var testFish = null, testCreature = null;
  var uidSeq = 0;
  window.FishGame = {
    resize: resize,
    // v0.13 balance hooks (tools/balance.js). debugSim(true) stops the page loop; debugStep advances the game by
    // steps x dt with the steering from debugSteer; debugSense lists what is near you; debugNewRun starts a run.
    debugSim: function (on) { sim.on = !!on; sim.dx = sim.dy = 0; sim.sprint = false; },
    debugMode: function () { return mode; },
    // v0.13: the radar range in the dark look (world units; -1 when the radar sees the whole sea).
    debugRadar: function () { if (!run) return null; if (LOOK !== 'dark') return -1; var fr = fogRadius(); return fr.f > 0.01 || fr.bed > 0.01 ? 3 * fr.r0 / cam.scale : -1; },
    debugSteer: function (dx, dy, sprint) { sim.dx = dx; sim.dy = dy; sim.sprint = !!sprint; },
    debugNewRun: function (diff) { try { localStorage.setItem(DIFF_KEY, diff); } catch (e) { /* private mode */ } startRun(); },
    debugStep: function (dt, steps) {
      var t0 = performance.now(), i;
      for (i = 0; i < (steps || 1) && run && mode === 'play'; i++) update(dt);
      return performance.now() - t0;
    },
    debugSense: function (rad) {
      if (!run || mode !== 'play') return null;
      var r = run, out = [], own = playerDesc().id, P = r.size;
      r.npcs.forEach(function (o) {
        if (o.dead || o.pod) return;
        var dx = dxW(o.x, r.x), dy = o.y - r.y;
        if (dx * dx + dy * dy > rad * rad) return;
        var sp = o.sp, food = sp.kind === 'food';
        var edible = food ? canEatFood(o)
          : sp.kind !== 'harmless' && !sp.sting && sp.id !== own && o.size >= P * edibleMin() && o.size <= P * 0.87;
        // What can bite you: any fish that can bite does (fights, v0.10); a threat can also hunt or lock on.
        var danger = (canBite(sp) && sp.id !== own && atkOf(o.size) >= 2 && o.size > P * 0.9) || isThreat(o, P) || o.locked;
        if (!o.uid) o.uid = ++uidSeq;   // a stable name, so the bot can stay on one target
        out.push({ id: o.uid, dx: dx, dy: dy, size: o.size, edible: edible, food: food, chum: sp === CHUM, gain: edible && !sp.spiky ? mealGain(o) : 0, hp: o.hp, danger: danger, sting: !!sp.sting, locked: !!o.locked,
          spiky: !!sp.spiky, len: lenFor(o.size, sp.shape) });
      });
      return { t: r.t, level: r.info.n, size: P, y: r.y, bed: bedY(r.x), goal: r.goal, hp: r.hp, maxHp: r.maxHp, stamina: r.stamina, lives: r.lives,
        len: lenFor(P, 'round'), calm: r.calmT, inv: r.inv, things: out };
    },
    debugStats: function () {
      if (!run) return null;
      return { mode: mode, end: run.endReason || null, t: run.t, level: run.info.n, size: run.size, lives: run.lives, score: scoreOf(run), stats: run.stats,
        path: (run.path || []).map(function (p) { return p.build; }) };
    },
    // Test hook (v0.11): a creature of the given species id placed beside you. Read back through state().testCreature.
    debugSpawnCreature: function (id, size) {
      if (!run || mode !== 'play') return;
      var sp = SPECIES.filter(function (x) { return x.id === id; })[0];
      if (!sp) return;
      spawnNPC(sp, false);
      var f = run.npcs[run.npcs.length - 1];
      if (size) { f.size = size; f.hp = maxHpOf(size); f.maxHp = f.hp; }   // test hook: a fish of a chosen size
      f.x = run.x + 40; f.y = run.y; f.arrive = 0; f.anchor = { x: f.x, y: f.y };
      testCreature = f;
    },
    debugSpawnBeside: function (size) {
      if (!run || mode !== 'play') return;
      var f = { sp: { id: 'test', name: 'Test fish', tier: run.info.n, kind: 'hunter', temper: 'wary', shape: 'round', size: size, speed: 60, col: '#8a8a8a' },
        x: run.x + 40, y: run.y, vx: 0, vy: 0, size: size, spd: 1, facing: 1, t: 0, anchor: { x: run.x + 40, y: run.y }, tgt: null, tT: 0,
        cool: 0, lunge: 0, lx: 0, ly: 0, locked: false, lockT: 0, dead: false, hp: maxHpOf(size), maxHp: maxHpOf(size), biteT: 0, arrive: 0 };
      f.maxHp = f.hp;
      run.npcs.push(f);
      testFish = f;
    },
    // Test hooks. A still test fish of a chosen size at dx from you (and dy), optionally a chunk of chum or an ally of yours.
    debugPlace: function (o) {
      if (!run || mode !== 'play') return null;
      var x = wrapX(run.x + (o.dx || 0)), y = run.y + (o.dy || 0);
      if (o.ally) {
        spawnPod(true);
        var a = run.npcs[run.npcs.length - 1];
        a.x = x; a.y = y; a.uid = ++uidSeq;
        return a.uid;
      }
      var sp = o.food ? CHUM : { id: o.own ? playerDesc().id : 'test', name: 'Test fish', tier: run.info.n, kind: 'prey', temper: 'docile', shape: 'round', size: o.size, speed: 0, col: '#8a8a8a' };
      var f = { sp: sp, x: x, y: y, vx: 0, vy: 0, size: o.size, big: o.big, spd: 0, facing: 1, t: 0, anchor: { x: x, y: y }, tgt: null, tT: 0,
        cool: 0, lunge: 0, lx: 0, ly: 0, locked: false, lockT: 0, dead: false, hp: o.food ? 1 : maxHpOf(o.size), maxHp: o.food ? 1 : maxHpOf(o.size), biteT: o.biteT || 0, arrive: 0, uid: ++uidSeq };
      run.npcs.push(f);
      return f.uid;
    },
    // Runs one rule alone with the rest of the sea taken out: 'meal' (what you would get), 'contact' (your own eating), or
    // 'refill' (the spawner
    // alone), or 'step' (updates with only the listed fish in the sea, so allies hunt and fight without chance meetings).
    debugTrial: function (o) {
      if (!run || mode !== 'play') return null;
      var r = run, byId = function (id) { return r.npcs.filter(function (n) { return n.uid === id; })[0]; };
      if (o.what === 'meal') return mealGain(byId(o.id));
      var size = r.size, i;
      if (o.what === 'contact') {
        r.biteT = 0;
        var f = byId(o.id), hp = f.hp;
        checkContact(f);
        var out = { ate: f.dead, bit: f.hp < hp, gain: r.size - size };
        if (!o.keep) f.dead = true;
        return out;
      }
      if (o.what === 'refill') {   // the spawner alone, as if many refills had passed
        for (i = 0; i < o.times; i++) fillPopulations(false);
        return census();
      }
      var keep = o.ids.map(byId);
      r.npcs = keep.slice();
      r.spawnT = 1e9; r.inv = 1e9; r.calmT = 0; r.cmd = null;
      for (i = 0; i < o.steps; i++) {
        keep.forEach(function (n) { if (o.hold && !n.pod) { n.vx = n.vy = 0; } });
        update(1 / 30);
      }
      return { gain: r.size - size, fish: keep.map(function (n) { return { dead: !!n.dead, hurt: n.hp < n.maxHp }; }) };
    },
    // Test hooks. debugSetSize skips the calm, so a check can set any size; debugGrow goes through the calm rules.
    debugSetSize: function (s) { if (run && mode === 'play') { run.size = s; while (run && mode === 'play' && run.info.n < 20 && run.size >= run.goal) { run.calmT = 0; checkGrowth(); } } },
    debugGrow: function (s) { if (run && mode === 'play') { run.size = s; checkGrowth(); } },
    // Test hook: the nearest thing you can eat right now and where it is on screen (for a play-test bot), plus how many
    // edible things are in the sea and within 600 of you.
    debugTarget: function () {
      if (!run || mode !== 'play') return null;
      var r = run, best = null, bd = 1e9, own = playerDesc().id, near = 0, all = 0;
      r.npcs.forEach(function (o) {
        if (o.dead || o.pod || o.arrive > 0) return;
        var sp = o.sp, ok;
        if (sp.kind === 'food') ok = canEatFood(o);
        else ok = sp.kind !== 'harmless' && !sp.sting && sp.id !== own && o.size >= r.size * edibleMin() && o.size <= r.size * 0.87;
        if (!ok) return;
        var d = distW(o, r);
        all++; if (d < 600) near++;
        if (d < bd) { bd = d; best = o; }
      });
      return { all: all, near: near, target: best ? { kind: best.sp.kind, id: best.sp.id, dist: Math.round(bd),
        sx: CW / 2 + dxW(best.x, cam.x) * cam.scale, sy: CH / 2 + (best.y - cam.y) * cam.scale } : null };
    },
    // Test hook (v0.12): the grid's nearest-fish search against a brute-force search, for 40 fish in the sea.
    debugGridCheck: function () {
      if (!run) return null;
      buildGrid();
      var bad = 0, n = 0, i;
      for (i = 0; i < run.npcs.length && n < 40; i += Math.max(1, Math.floor(run.npcs.length / 40))) {
        var q = run.npcs[i], best = null, bd = 400;
        run.npcs.forEach(function (o) { if (o === q || o.dead) return; var d = distW(o, q); if (d < bd) { bd = d; best = o; } });
        var g = findNear(q, 400, function () { return true; }), gd = g ? distW(g, q) : 400;
        if (Math.abs(gd - bd) > 1e-6) bad++;
        n++;
      }
      return { checked: n, mismatches: bad, fish: run.npcs.length };
    },
    // Test hooks (bait balls): put a new ball dx to your side; each ball with its members' sizes, spread and heading.
    debugSpawnBall: function (dx) { if (run && mode === 'play' && ballTarget(run.info.n)) { run.balls = []; run.npcs.forEach(function (o) { o.ball = null; }); makeBall(wrapX(run.x + dx), run.y); } },
    debugBalls: function () {
      if (!run) return null;
      return { target: ballTarget(run.info.n), caught: run.ballEaten || 0, floor: edibleMin(), size: run.size, balls: (run.balls || []).map(function (b) {
        var m = run.npcs.filter(function (o) { return o.ball === b && !o.dead; }), sum = 0, len = 0, hx = 0, hy = 0;
        m.forEach(function (o) { sum += distW(o, b); len += lenFor(o.size, o.sp.shape); var v = Math.hypot(o.vx, o.vy) || 1; hx += o.vx / v; hy += o.vy / v; });
        return { species: b.sp.id, n: m.length, alert: b.alert > 0, miss: ballMiss(b), dist: Math.round(distW(b, run)), x: b.x, y: b.y,
          spread: m.length ? sum / len : 0, aligned: m.length ? Math.hypot(hx, hy) / m.length : 0,
          minSize: Math.min.apply(null, m.map(function (o) { return o.size; })), maxSize: Math.max.apply(null, m.map(function (o) { return o.size; })) };
      }) };
    },
    debugTide: function () { if (run && mode === 'play') { run.tideNext = run.t; run.calmT = 0; } },
    // Test hook: each form of level n and its chance for a play style (a = biting, s = swimming, h = allies).
    debugFormOdds: function (n, a, s, h) {
      var pool = formsOf(n), ws = formWeights(pool, { a: a, s: s, h: h }), total = ws.reduce(function (x, y) { return x + y; }, 0), out = {};
      pool.forEach(function (sp, i) { out[sp.id] = { share: +(ws[i] / total).toFixed(3), build: sp.build || 'all-round', atk: sp.atk || 1, spd: sp.spd || 1, hp: sp.hp || 1 }; });
      return out;
    },
    // Read-only: where the divers and shipwrecks are, and how many were drawn in the last frame.
    debugScenery: function () { return run && run.scenery ? JSON.parse(JSON.stringify(run.scenery)) : null; },
    loopErrors: function () { return errorLog.slice(); },
    bedAt: function (x) { return run ? bedY(x) : null; },
    surfAt: function (x) { return run ? surfY(x) : null; },
    debugMove: function (x, y) { if (run && mode === 'play') { run.x = wrapX(x); run.y = y; cam.x = run.x; cam.y = y; } },
    // Test hooks (v0.10): kill every living ally, to check the price falls back; read the ally count and price.
    debugKillAllies: function () { if (run) run.npcs.forEach(function (o) { if (o.ally) o.dead = true; }); },
    // Test hook (v0.11): take health from every living ally, to check that they heal.
    debugHurtAllies: function (d) { if (run) run.npcs.forEach(function (o) { if (o.ally && !o.dead) o.hp = Math.max(0.1, o.hp - d); }); },
    state: function () {
      return {
        mode: mode, look: LOOK, level: run && run.level, size: run && run.size, npcs: run ? run.npcs.length : 0,
        eaten: run ? run.eaten : 0, allySpent: run ? run.allySpent || 0 : 0,
        px: run ? run.x : null, py: run ? run.y : null, W: run ? run.info.W : null, hidden: run ? !!run.hidden : null,
        anemones: run && run.anemones ? run.anemones : null,
        belowBed: run ? Math.max.apply(null, [-9999].concat(run.npcs.filter(function (o) { return !o.dead; }).map(function (o) { return o.y - bedY(o.x); }))) : null,
        air: run ? !!run.air : null, flora: run && run.flora ? run.flora.filter(function (f) { return !f.forest; }).length : null,
        forests: run && run.flora ? run.flora.filter(function (f) { return f.forest; }).length : null,
        calm: run ? +(run.calmT || 0).toFixed(2) : null, bedNear: run ? Math.round(bedY(run.x)) : null,
        morphing: run ? run.npcs.filter(function (o) { return o.morph && !o.dead; }).length : null,
        podDist: run ? (function () { var ps = run.npcs.filter(function (o) { return o.pod && !o.dead; }); return ps.length ? Math.round(ps.reduce(function (a, o) { return a + distW(o, run); }, 0) / ps.length) : null; })() : null,
        H: run ? run.info.H : null, path: run ? (run.path || []).map(function (p) { return p.id; }) : null,
        formBuild: run && run.form ? run.form.build || 'all-round' : null, style: run ? run.style || null : null,
        tide: run && run.tide ? +run.tide.t.toFixed(2) : null,
        allies: run ? run.npcs.filter(function (o) { return o.ally && !o.friend && !o.dead; }).length : 0,
        friends: run ? run.npcs.filter(function (o) { return o.friend && !o.dead; }).length : 0,
        followerMass: run ? +followerMass().toFixed(2) : null, followerLimit: run ? +(ALLY_LIMIT * run.size).toFixed(2) : null,
        allyCost: run ? run.npcs.filter(function (o) { return o.ally && !o.friend && !o.dead; }).length + 1 : null,
        locks: run ? run.lockedCount : 0, lives: run && run.lives,
        npcEaten: run && run.npcEaten, difficulty: run && run.difficulty, form: run && run.form && run.form.id,
        census: run ? census() : null, spread: run ? spread() : null,
        arriving: run ? run.npcs.filter(function (o) { return o.arrive > 0; }).length : 0,
        pods: run ? run.npcs.filter(function (o) { return o.pod && !o.dead; }).length : 0,
        nearestFood: run ? Math.round(Math.min.apply(null, [9999].concat(run.npcs.filter(function (o) { return o.sp.kind === 'food'; }).map(function (o) { return distXY(o.x, o.y, run.x, run.y); })))) : null, foods: run ? run.npcs.filter(function (o) { return o.sp.kind === 'food'; }).length : 0,
        chum: run ? run.npcs.filter(function (o) { return o.sp === CHUM; }).length : 0, hp: run && run.hp, maxHp: run && run.maxHp,
        player: run && { x: run.x, y: run.y }, cam: { x: cam.x, y: cam.y, scale: cam.scale },
        hunters: run ? run.npcs.filter(function (o) { return o.sp.kind === 'hunter'; }).map(function (o) { return { x: o.x, y: o.y, size: o.size, locked: o.locked }; }) : [],
        testFish: testFish ? { x: testFish.x, y: testFish.y, hp: testFish.hp, maxHp: testFish.maxHp, dead: !!testFish.dead } : null,
        allyHp: run ? run.npcs.filter(function (o) { return o.ally && !o.dead; }).reduce(function (a, o) { return a + o.hp; }, 0) : null,
        allyDist: run ? (function () { var d = null; run.npcs.forEach(function (o) { if (o.ally && !o.dead) { var v = distW(o, run); if (d === null || v < d) d = v; } }); return d === null ? null : Math.round(d); })() : null,
        goal: run ? run.goal : null, fedFish: run ? run.fedFish || 0 : null,
        command: run && run.cmd ? { t: run.cmd.t, target: !run.cmd.target.dead } : null,
        commandCooldown: run ? run.cmdCd || 0 : null,
        testCreature: testCreature ? { x: testCreature.x, y: testCreature.y, hp: testCreature.hp, dead: !!testCreature.dead,
          friend: !!testCreature.friend, greetT: testCreature.greetT || 0, size: testCreature.size } : null,
        birds: run && run.birds ? run.birds.length : null,
        creatures: run ? { trash: run.npcs.filter(function (o) { return !o.dead && o.sp.trash; }).length,
          turtle: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'turtle'; }).length,
          crab: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'crab'; }).length,
          moon: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'moon'; }).length,
          bg: run.npcs.filter(function (o) { return !o.dead && o.sp.bg; }).length,   // v0.12 background items (all kinds)
          clam: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'clam'; }).length,
          rock: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'rock'; }).length,
          boat: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'boat'; }).length,
          sub: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'sub'; }).length,
          urchin: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'urchin'; }).length,
          shrimp: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'shrimp'; }).length,
          squid: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'squid'; }).length,
          lionsmane: run.npcs.filter(function (o) { return !o.dead && o.sp.id === 'lionsmane'; }).length } : null
      };
    }
  };
})();
