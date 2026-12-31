/* Fishes — people scuba diving and shipwrecks (background items, v0.13).
   Scenery only: they are not in the list of creatures, so nothing can eat them, bite them or bump into them.
   They have a fixed size in the world, so a baby fish finds them huge and the largest fish finds them small.
   game.js calls make(info, bedY) once per level, then drawWrecks and drawDivers each frame while
   Settings → Background items is on. */
(function () {
  'use strict';

  var WRECK_EVERY = 4000;   // world units of sea per shipwreck (at least one)
  var DIVER_EVERY = 1200;   // world units of sea per diver
  var DIVER_MIN = 3, DIVER_MAX = 30;
  var WRECK_W = 460;        // length of a wreck at scale 1 (world units)
  var DIVER_LEN = 130;      // a diver from fin tips to outstretched hand, at scale 1
  var BUBBLES = 7;          // bubbles in a diver's trail
  // By level 20 the view is several times wider, so both are drawn somewhat bigger in the world to stay recognisable.
  var WRECK_GROWTH = 0.8, DIVER_GROWTH = 0.4;   // extra size at level 20 (0.8 = 80% bigger)

  function rand(a, b) { return a + Math.random() * (b - a); }

  // How a wreck lies on the bumpy bed: tilted to the slope between its ends, and set low enough that no part hangs
  // over the sand (where the bed is higher, the hull is buried: see the clip in drawWrecks).
  function bedFit(x, w, bedY) {
    var a = bedY(x - w / 2), b = bedY(x + w / 2), slope = (b - a) / w, sink = -1e9, rough = 1e9, i, d, off;
    for (i = 0; i <= 8; i++) {
      off = -w / 2 + i * w / 8;
      d = bedY(x + off) - ((a + b) / 2 + slope * off);
      if (d > sink) sink = d;
      if (d < rough) rough = d;
    }
    return { y: (a + b) / 2 + sink, angle: Math.atan(slope), rough: sink - rough };
  }

  function make(info, bedY) {
    var W = info.W, H = info.H, up = ((info.n || 1) - 1) / 19, i, j, list = { wrecks: [], divers: [], drawn: { wrecks: 0, divers: 0 } };
    var nw = Math.max(1, Math.round(W / WRECK_EVERY));
    for (i = 0; i < nw; i++) {
      var s = rand(0.85, 1.15) * (1 + WRECK_GROWTH * up), best = null;
      for (j = 0; j < 8; j++) {   // of a few places in this stretch of sea, take the smoothest
        var x = ((i + rand(0.15, 0.85)) * W / nw) % W, fit = bedFit(x, WRECK_W * s, bedY);
        if (!best || fit.rough < best.rough) { best = fit; best.x = x; }
      }
      list.wrecks.push({ x: best.x, y: best.y, angle: best.angle, s: s, kind: i % 2 ? 'steamer' : 'sail', dir: Math.random() < 0.5 ? 1 : -1, seed: Math.random() * 10 });
    }
    var nd = Math.max(DIVER_MIN, Math.min(DIVER_MAX, Math.round(W / DIVER_EVERY)));
    for (i = 0; i < nd; i++) {
      var d = { x0: ((i + rand(0.1, 0.9)) * W / nd) % W, y0: rand(260, H * 0.75), dir: Math.random() < 0.5 ? 1 : -1,
        speed: rand(14, 30), s: rand(0.85, 1.15) * (1 + DIVER_GROWTH * up), seed: Math.random() * 10, suit: i % 3, skin: (i * 7) % 3 };
      // The first one starts just beside you (you start in the middle), so they are seen on level 1.
      if (i === 0) { d.x0 = W / 2 + 110; d.y0 = H / 2 - 70; d.dir = 1; d.speed = 14; }
      d.x = d.x0; d.y = d.y0;
      list.divers.push(d);
    }
    return list;
  }

  // ---------- colours for each look (Settings → Look) ----------
  var LOOKS = {
    real: { line: 'rgba(20,14,8,0.55)', hull: '#5b4531', plank: '#38291b', trim: '#806643', sail: '#c9c3a8', metal: '#55646a', rust: '#8a4f32', weed: '#4f7a46', hole: '#1a130d',
      suits: ['#1f2a36', '#173f63', '#5a1f26'], accents: ['#2fb5c8', '#f2a53a', '#e8584a'], skins: ['#e0ac86', '#8d5a3b', '#c68a62'], tank: '#e8c33a', fin: '#f0b429', mask: '#a8e4f2', bubble: 'rgba(235,250,255,0.75)' },
    pastel: { line: '#2d3a4a', hull: '#cda786', plank: '#9c7a60', trim: '#eacda6', sail: '#fff5e8', metal: '#a9bdca', rust: '#e8a58a', weed: '#8fd09c', hole: '#6d5a5a',
      suits: ['#7f93c9', '#6fbfb4', '#e59ab4'], accents: ['#ffe08a', '#ffc3a0', '#c9f0d8'], skins: ['#ffd9b8', '#b98564', '#eab58c'], tank: '#ffdf80', fin: '#ffb8a0', mask: '#e6fbff', bubble: 'rgba(255,255,255,0.9)' },
    ink: { line: '#14222f', hull: '#c3d0da', plank: '#2c4054', trim: '#e2e9ee', sail: '#f7f9fa', metal: '#8ea3b4', rust: '#6d8294', weed: '#5d7688', hole: '#1a2a3c',
      suits: ['#2c4054', '#47627a', '#16283a'], accents: ['#e2e9ee', '#c3d0da', '#f7f9fa'], skins: ['#eef2f5', '#b4c3cf', '#d9e1e7'], tank: '#dbe4ea', fin: '#8ea3b4', mask: '#ffffff', bubble: 'rgba(20,34,47,0.6)' }
  };
  // The dark look uses the real colours, shaded by how dark the water is at that depth.
  function palette(look, dark, hexMix) {
    if (look !== 'dark') return LOOKS[look] || LOOKS.real;
    var f = dark * 0.6, shade = function (c) { return c.charAt(0) === '#' ? hexMix(c, '#01040a', f) : c; }, out = {}, k, v;
    for (k in LOOKS.real) { v = LOOKS.real[k]; out[k] = Array.isArray(v) ? v.map(shade) : shade(v); }
    return out;
  }

  // ---------- shipwrecks ----------
  function poly(ctx, pts, fill, line) {
    ctx.beginPath();
    for (var i = 0; i < pts.length; i += 2) { if (i) ctx.lineTo(pts[i], pts[i + 1]); else ctx.moveTo(pts[0], pts[1]); }
    ctx.closePath();
    ctx.fillStyle = fill; ctx.fill();
    if (line) { ctx.strokeStyle = line; ctx.stroke(); }
  }
  function seg(ctx, x0, y0, x1, y1, col, w) {
    ctx.strokeStyle = col; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }
  // Local coords: the bed is y = 0, up is negative, the bow is at the right. The hull has broken in two.
  function wreckShape(ctx, o, c, lw, t) {
    var steam = o.kind === 'steamer', hull = steam ? c.metal : c.hull, i, x;
    // behind the hull: the mast or the funnel
    ctx.lineCap = 'round';
    if (steam) {
      poly(ctx, [-112, -80, -100, -178, -62, -172, -66, -80], c.rust, c.line);
      poly(ctx, [-101, -170, -100, -178, -62, -172, -63, -163], c.hole);
      seg(ctx, 96, -80, 130, -196, c.plank, 7);
    } else {
      seg(ctx, 80, -70, 128, -262, c.plank, 11);
      seg(ctx, 72, -210, 164, -196, c.plank, 6);
      var f = Math.sin(t * 0.7 + o.seed) * 6;
      poly(ctx, [80, -208, 154, -196, 146 + f, -146, 130 + f, -164, 118 + f, -128, 104 + f, -158, 88 + f, -138], c.sail, c.line);
      seg(ctx, -120, -70, -168, -150, c.plank, 9);   // the snapped second mast
      seg(ctx, 128, -262, 222, -96, c.line, lw);     // a rope to the bow
    }
    // ribs showing where the hull broke
    for (i = 0; i < 4; i++) {
      x = -30 + i * 20;
      ctx.strokeStyle = c.plank; ctx.lineWidth = 7;
      ctx.beginPath(); ctx.moveTo(x, 6); ctx.quadraticCurveTo(x - 16, -34, x + 4, -66 + (i % 2) * 20); ctx.stroke();
    }
    ctx.lineWidth = lw;
    // stern half and bow half
    poly(ctx, [-214, -112, -148, -104, -140, -80, -52, -82, -34, -58, -52, -44, -30, -22, -46, 14, -188, 14], hull, c.line);
    poly(ctx, [34, 14, 52, -18, 36, -36, 60, -52, 50, -76, 150, -80, 158, -100, 232, -112, 184, 14], hull, c.line);
    // deck rails and planks (or rivet lines)
    seg(ctx, -206, -92, -62, -68, c.trim, 7); seg(ctx, 66, -64, 216, -94, c.trim, 7);
    for (i = 0; i < 2; i++) {
      seg(ctx, -200, -50 + i * 28, -52, -42 + i * 26, c.plank, lw * 1.4);
      seg(ctx, 58, -40 + i * 26, 196, -56 + i * 30, c.plank, lw * 1.4);
    }
    for (i = 0; i < 6; i++) {
      x = i < 3 ? -170 + i * 40 : 80 + (i - 3) * 40;
      ctx.fillStyle = c.hole; ctx.strokeStyle = c.trim; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, -60 + (i % 2) * 3, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // an anchor in the sand beyond the bow
    ctx.strokeStyle = c.metal; ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(262, 6); ctx.lineTo(248, -48); ctx.moveTo(236, -38); ctx.lineTo(264, -46);
    ctx.moveTo(236, -10); ctx.quadraticCurveTo(250, 16, 282, -6); ctx.stroke();
    ctx.beginPath(); ctx.arc(246, -55, 7, 0, Math.PI * 2); ctx.stroke();
    // weed that has taken hold
    ctx.strokeStyle = c.weed; ctx.lineWidth = 4;
    ctx.beginPath();
    [-196, -128, -58, 66, 176].forEach(function (wx, n) {
      var sway = Math.sin(t * 1.2 + o.seed + n) * 7, h = 34 + (n * 13) % 26;
      ctx.moveTo(wx, 8); ctx.quadraticCurveTo(wx - sway * 0.5, -h * 0.5, wx + sway, -h);
    });
    ctx.stroke();
  }

  // ---------- divers ----------
  function limb(ctx, pts, col, w, line, lw) {
    var pass, i;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (pass = 0; pass < 2; pass++) {   // the outline, then the colour over it
      ctx.strokeStyle = pass ? col : line; ctx.lineWidth = pass ? w : w + lw * 2;
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      for (i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      ctx.stroke();
    }
  }
  // Local coords: swimming to the right, origin at the middle of the body.
  function diverShape(ctx, o, c, lw, t) {
    var suit = c.suits[o.suit], accent = c.accents[o.suit], skin = c.skins[o.skin], k = t * 4 + o.seed, i;
    for (i = 0; i < 2; i++) {   // legs and long fins, kicking in turn (the far leg first)
      var kick = Math.sin(k + i * Math.PI) * 9, kx = -34, ky = 2 + kick * 0.45, fx = -55, fy = 3 + kick;
      limb(ctx, [-10, 2, kx, ky, fx, fy], suit, 9, c.line, lw);
      ctx.lineWidth = lw;
      poly(ctx, [fx + 3, fy - 4, fx - 26, fy - 9 + kick * 0.5, fx - 23, fy + 9 + kick * 0.5, fx + 2, fy + 4], c.fin, c.line);
    }
    ctx.lineWidth = lw;
    // the air tank on the back, then the body over its straps
    ctx.fillStyle = c.tank; ctx.strokeStyle = c.line;
    ctx.beginPath();
    ctx.moveTo(-9, -21); ctx.lineTo(17, -21); ctx.quadraticCurveTo(25, -15, 17, -9); ctx.lineTo(-9, -9);
    ctx.quadraticCurveTo(-13, -15, -9, -21); ctx.fill(); ctx.stroke();
    ctx.fillStyle = c.metal; ctx.fillRect(21, -18, 6, 6);
    limb(ctx, [-11, 0, 22, -2], suit, 19, c.line, lw);
    seg(ctx, -8, 3, 20, 1, accent, 4);
    seg(ctx, 2, -11, 4, 7, c.line, 3);
    // the hose from the tank to the mouth
    ctx.strokeStyle = c.line; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(25, -16); ctx.quadraticCurveTo(46, -28, 45, -3); ctx.stroke();
    // head, hood and mask
    ctx.lineWidth = lw; ctx.strokeStyle = c.line;
    ctx.fillStyle = skin; ctx.beginPath(); ctx.arc(36, -5, 11, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = suit; ctx.beginPath(); ctx.arc(36, -5, 11, Math.PI * 0.55, Math.PI * 1.75); ctx.closePath(); ctx.fill();
    ctx.fillStyle = c.mask; ctx.strokeStyle = c.line; ctx.lineWidth = Math.max(2, lw * 1.4);
    ctx.beginPath(); ctx.ellipse(44, -8, 6, 7, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = c.metal; ctx.beginPath(); ctx.arc(45, 2, 4, 0, Math.PI * 2); ctx.fill();   // the mouthpiece
    // the near arm, reaching ahead
    var reach = Math.sin(t * 1.3 + o.seed) * 4;
    limb(ctx, [15, 3, 30, 15 + reach, 52, 11 + reach], suit, 7, c.line, lw);
    ctx.fillStyle = skin; ctx.beginPath(); ctx.arc(55, 11 + reach, 4, 0, Math.PI * 2); ctx.fill();
  }

  // env: look, t, scale (screen pixels per world unit), camX, camY, halfW, halfH (world units), viewX, bedY,
  // surfY, darkness(y) and hexMix, all from game.js.
  function drawWrecks(ctx, list, env) {
    var n = 0, lw = Math.min(3, 1.5 / env.scale);
    list.wrecks.forEach(function (o) {
      var x = env.viewX(o.x), r = WRECK_W * o.s * 0.66;
      if (Math.abs(x - env.camX) > env.halfW + r || env.camY + env.halfH < o.y - 280 * o.s) return;
      var p = palette(env.look, env.darkness(o.y), env.hexMix), dx;
      ctx.save();
      ctx.beginPath();   // only what is above the sand shows
      ctx.moveTo(x - r, o.y - 800);
      for (dx = -r; dx < r; dx += 12) ctx.lineTo(x + dx, env.bedY(x + dx) + 5);
      ctx.lineTo(x + r, env.bedY(x + r) + 5);
      ctx.lineTo(x + r, o.y - 800);
      ctx.closePath(); ctx.clip();
      ctx.translate(x, o.y); ctx.rotate(o.angle); ctx.scale(o.s * o.dir, o.s);
      wreckShape(ctx, o, p, lw, env.t);
      ctx.restore();
      n++;
    });
    list.drawn.wrecks = n;
  }

  function drawDivers(ctx, list, env) {
    var n = 0, lw = Math.min(2.5, 1.2 / env.scale), t = env.t;
    list.divers.forEach(function (o) {
      // Where a diver is comes straight from the game clock, so nothing needs updating while off screen.
      o.x = o.x0 + o.dir * o.speed * t;
      o.y = o.y0 + 24 * Math.sin(t * 0.4 + o.seed);
      var x = env.viewX(o.x), reach = DIVER_LEN * o.s;
      if (Math.abs(x - env.camX) > env.halfW + reach || o.y - 340 > env.camY + env.halfH || o.y + reach < env.camY - env.halfH) return;
      var p = palette(env.look, env.darkness(o.y), env.hexMix), i;
      ctx.save();
      if (env.look === 'dark' && env.darkness(o.y) > 0.05) {   // a torch beam ahead of them
        var g = ctx.createLinearGradient(x + o.dir * 55 * o.s, o.y, x + o.dir * 250 * o.s, o.y);
        g.addColorStop(0, 'rgba(255,240,190,0.35)'); g.addColorStop(1, 'rgba(255,240,190,0)');
        ctx.fillStyle = g;
        poly(ctx, [x + o.dir * 55 * o.s, o.y + 10 * o.s, x + o.dir * 250 * o.s, o.y - 26 * o.s, x + o.dir * 250 * o.s, o.y + 64 * o.s], g);
      }
      // bubbles rising from the mouthpiece, wobbling and growing as they go
      ctx.strokeStyle = p.bubble; ctx.lineWidth = Math.max(1, 1 / env.scale);
      ctx.beginPath();
      var bx = x + o.dir * 45 * o.s, by = o.y - 8 * o.s;
      for (i = 0; i < BUBBLES; i++) {
        var u = (t * 0.45 + i / BUBBLES + o.seed) % 1, yy = by - u * 250;
        if (yy < env.surfY(bx) + 6) continue;
        var xx = bx - o.dir * o.speed * u * 2.2 + Math.sin(t * 3 + i * 2.1) * 7 * u, rr = 2 + 4 * u + (i % 3);
        ctx.moveTo(xx + rr, yy); ctx.arc(xx, yy, rr, 0, Math.PI * 2);
      }
      ctx.stroke();
      ctx.translate(x, o.y);
      ctx.scale(o.s * o.dir, o.s);
      ctx.rotate(Math.cos(t * 0.4 + o.seed) * 0.08);
      diverShape(ctx, o, p, lw, t);
      ctx.restore();
      n++;
    });
    list.drawn.divers = n;
  }

  window.FishScenery = { make: make, drawWrecks: drawWrecks, drawDivers: drawDivers };
})();
