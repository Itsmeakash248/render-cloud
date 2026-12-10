/* ============================================================================
   KOLMANSKOP — picture engine
   1920x1080 / 30 fps / 60.000 s / 1800 frames
   Software 3D cinematograph: z-buffered raster, one low sun, static shadow
   maps, analytic portal light for interiors, volumetric shafts, physical sand.
   Every frame is a pure function of film time. All randomness seeded at build.
   ========================================================================== */
(function () {
  'use strict';

  var OUT_W = 1920, OUT_H = 1080;
  var QS = (function () {
    var m = /(?:^|[?&])scale=([0-9.]+)/.exec(window.location.search || '');
    return m ? Math.max(0.3, Math.min(3.2, parseFloat(m[1]))) : 3.0;
  }());
  var W = Math.round(1280 * QS / 2) * 2;
  var H = Math.round(720 * QS / 2) * 2;
  var NX = W * H;
  var CX = W * 0.5, CY = H * 0.5;

  /* ── scalar helpers ───────────────────────────────────────────────────── */
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, u) { return a + (b - a) * u; }
  function smooth(u) { u = u < 0 ? 0 : u > 1 ? 1 : u; return u * u * (3 - 2 * u); }
  function sstep(a, b, x) { return smooth((x - a) / (b - a || 1e-9)); }
  function easeIO(u) { return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2; }
  function len3(x, y, z) { return Math.sqrt(x * x + y * y + z * z); }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var R = mulberry32(0x9e3779b1);
  function gauss() {
    var u = 0, v = 0;
    while (u === 0) u = R();
    while (v === 0) v = R();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283185307 * v);
  }
  function hash2i(x, y, s) {
    var n = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 1442695041)) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    n ^= n >>> 16;
    return (n >>> 0) / 4294967296;
  }
  function vnoise(x, y, s) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    var a = hash2i(xi, yi, s), b = hash2i(xi + 1, yi, s);
    var c = hash2i(xi, yi + 1, s), d = hash2i(xi + 1, yi + 1, s);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function fbm(x, y, s, oct) {
    var a = 0, amp = 0.5, f = 1, n = oct || 4;
    for (var i = 0; i < n; i++) { a += amp * vnoise(x * f, y * f, s + i * 17); amp *= 0.5; f *= 2.03; }
    return a * (1.0 / (1 - Math.pow(0.5, n)) * 0.5);
  }
  var PI = Math.PI, TAU = PI * 2;

  /* ── sun ──────────────────────────────────────────────────────────────── */
  // direction the sunlight travels; the sun sits at -SUN
  var SUN = (function () { var v = [0.663, -0.334, -0.670], l = len3(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; }());
  var SUN_COL = [3.05, 2.28, 1.48];
  var SKY_COL = [0.26, 0.35, 0.48];
  var BOUNCE_COL = [0.50, 0.335, 0.185];

  /* ── scene storage ────────────────────────────────────────────────────── */
  var vX = [], vY = [], vZ = [], vNX = [], vNY = [], vNZ = [], vU = [], vV = [];
  var tA = [], tB = [], tC = [], tM = [];

  function vert(x, y, z, nx, ny, nz, u, v) {
    vX.push(x); vY.push(y); vZ.push(z);
    vNX.push(nx); vNY.push(ny); vNZ.push(nz);
    vU.push(u); vV.push(v);
    return vX.length - 1;
  }
  var NO_SHADOW = 0, tNS = [];
  function tri(a, b, c, m) { tA.push(a); tB.push(b); tC.push(c); tM.push(m); tNS.push(NO_SHADOW); }

  function quadN(p0, p1, p2, p3, nx, ny, nz, m, uscale, matUV) {
    var i0, i1, i2, i3;
    if (matUV === 1) {
      // uv from world position projected on the dominant plane
      var ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz), s = uscale || 1;
      var uv = function (p) {
        if (ay > ax && ay > az) return [p[0] * s, p[2] * s];
        if (ax > az) return [p[2] * s, p[1] * s];
        return [p[0] * s, p[1] * s];
      };
      var a = uv(p0), b = uv(p1), c = uv(p2), d = uv(p3);
      i0 = vert(p0[0], p0[1], p0[2], nx, ny, nz, a[0], a[1]);
      i1 = vert(p1[0], p1[1], p1[2], nx, ny, nz, b[0], b[1]);
      i2 = vert(p2[0], p2[1], p2[2], nx, ny, nz, c[0], c[1]);
      i3 = vert(p3[0], p3[1], p3[2], nx, ny, nz, d[0], d[1]);
    } else {
      i0 = vert(p0[0], p0[1], p0[2], nx, ny, nz, 0, 0);
      i1 = vert(p1[0], p1[1], p1[2], nx, ny, nz, 1, 0);
      i2 = vert(p2[0], p2[1], p2[2], nx, ny, nz, 1, 1);
      i3 = vert(p3[0], p3[1], p3[2], nx, ny, nz, 0, 1);
    }
    tri(i0, i1, i2, m); tri(i0, i2, i3, m);
  }
  function quad(p0, p1, p2, p3, m, uscale) {
    // normal from the polygon itself
    var ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    var bx = p3[0] - p0[0], by = p3[1] - p0[1], bz = p3[2] - p0[2];
    var nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    var l = len3(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    quadN(p0, p1, p2, p3, nx, ny, nz, m, uscale, 1);
  }
  function boxM(x0, y0, z0, x1, y1, z1, m, uscale, faces) {
    faces = faces || 63;
    var s = uscale || 1;
    if (faces & 1) quadN([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], 1, 0, 0, m, s, 1);
    if (faces & 2) quadN([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], -1, 0, 0, m, s, 1);
    if (faces & 4) quadN([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], 0, 1, 0, m, s, 1);
    if (faces & 8) quadN([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], 0, -1, 0, m, s, 1);
    if (faces & 16) quadN([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 0, 0, 1, m, s, 1);
    if (faces & 32) quadN([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], 0, 0, -1, m, s, 1);
  }
  /* ── textures ─────────────────────────────────────────────────────────── */
  var TS = 256, TMASK = 255;
  function pn(x, y, per, s) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    var x0 = ((xi % per) + per) % per, x1 = (x0 + 1) % per;
    var y0 = ((yi % per) + per) % per, y1 = (y0 + 1) % per;
    var a = hash2i(x0, y0, s), b = hash2i(x1, y0, s), c = hash2i(x0, y1, s), d = hash2i(x1, y1, s);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function pfbm(x, y, per, s, oct) {
    var a = 0, amp = 0.5, f = 1, p = per, n = oct;
    for (var i = 0; i < n; i++) { a += amp * pn(x * f, y * f, p, s + i * 31); amp *= 0.5; f *= 2; p *= 2; }
    return a / (1 - Math.pow(0.5, n)) * 0.5;
  }
  // RGBA texture: R large damage, G mid tooth, B fine grain, A cracks
  var TEX = new Float32Array(TS * TS * 4);
  var TEXW = new Float32Array(TS * TS * 2);
  (function buildTextures() {
    var x, y;
    for (y = 0; y < TS; y++) {
      for (x = 0; x < TS; x++) {
        var i = y * TS + x;
        var u = x / TS, v = y / TS;
        var big = pfbm(u * 4, v * 4, 4, 11, 4);
        var mid = pfbm(u * 16, v * 16, 16, 47, 3);
        var fine = pfbm(u * 64, v * 64, 64, 91, 2);
        var cr = pfbm(u * 8 + 3, v * 8, 8, 7, 3);
        var crack = Math.pow(1 - Math.abs(cr * 2 - 1), 10);
        var cr2 = pfbm(u * 12, v * 12 + 5, 12, 23, 3);
        crack = Math.max(crack, Math.pow(1 - Math.abs(cr2 * 2 - 1), 18) * 0.7);
        TEX[i * 4] = big; TEX[i * 4 + 1] = mid; TEX[i * 4 + 2] = fine; TEX[i * 4 + 3] = crack;
        // wood: long streaks along u, fine grain along v
        var warp = pfbm(u * 6, v * 2, 6, 71, 3) * 3;
        var w1 = pn(u * 32 + warp, v * 2.0, 32, 5);
        var w2 = pn(u * 96 + warp * 2, v * 6, 96, 9);
        TEXW[i * 2] = w1 * 0.72 + w2 * 0.28;
        TEXW[i * 2 + 1] = pfbm(u * 24, v * 48, 24, 33, 2);
      }
    }
  }());
  function tex2(t, u, v, ch) {
    var x = u * TS, y = v * TS;
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var x0 = xi & TMASK, y0 = yi & TMASK, x1 = (x0 + 1) & TMASK, y1 = (y0 + 1) & TMASK;
    var i00 = (y0 * TS + x0) * ch, i10 = (y0 * TS + x1) * ch;
    var i01 = (y1 * TS + x0) * ch, i11 = (y1 * TS + x1) * ch;
    var a = t[i00], b = t[i10], c = t[i01], d = t[i11];
    return (a + (b - a) * xf) + ((c + (d - c) * xf) - (a + (b - a) * xf)) * yf;
  }
  var MAT = {
    sand: 0, plaster: 1, wood: 2, glass: 3, metal: 4, paper: 5,
    floor: 6, ceil: 7, roof: 8, brick: 9, cloth: 10,
    pour: 11, dark: 12, plaster2: 13, plaster3: 14, stone: 15,
    trim: 16, sill: 17, room: 18, rust: 19, skycard: 20, slat: 21
  };

  /* ── terrain ──────────────────────────────────────────────────────────── */
  var TOWN_CX = 0, TOWN_CZ = -8;
  function duneProfile(d) {
    // d>0 windward (gentle), d<0 lee (32 degrees)
    if (d >= 0) return 1 - d * 0.17;
    var t = -d;
    var shoulder = 0.62 * t;
    return Math.max(0, 1 - shoulder);
  }
  function duneH(x, z) {
    var zc = 2.4 * Math.sin(x * 0.031 + 0.6) + 1.05 * Math.sin(x * 0.083 + 2.1) + 0.45 * Math.sin(x * 0.19)
      + 0.95 * Math.sin(x * 0.137 + 1.3) + 0.34 * Math.sin(x * 0.39 + 0.2);
    var d = z - zc;
    var base = 8.4 * duneProfile(d);
    // a second dune far to the lee
    base += 7.5 * Math.exp(-Math.pow((d + 52) / 15, 2));
    base += 4.2 * Math.exp(-Math.pow((d - 46) / 19, 2));
    // windward micro relief and large warp
    base += (fbm(x * 0.07, z * 0.07, 3, 4) - 0.5) * 0.55;
    base += (fbm(x * 0.012, z * 0.012, 9, 3) - 0.5) * 3.2;
    return base;
  }
  function townGround(x, z) {
    var dx = x - TOWN_CX, dz = z - TOWN_CZ;
    var r = Math.sqrt(dx * dx + dz * dz);
    var w = sstep(46, 96, r + (fbm(x * 0.02, z * 0.02, 21, 3) - 0.5) * 22);
    var flat = 0.18 + (fbm(x * 0.032, z * 0.032, 33, 4) - 0.5) * 0.7;
    // dunes creep into the town from the west and south
    var creep = 0;
    creep += Math.max(0, (-x - 34) * 0.22) * sstep(80, 110, Math.abs(z));
    creep += Math.max(0, (z - 34) * 0.16) * sstep(60, 95, Math.abs(x));
    var h = lerp(flat + creep, duneH(x, z) + 0.4, w);
    var far = sstep(150, 300, r);
    h += far * (7.5 + 5.5 * Math.sin(x * 0.011 + z * 0.016 + 0.6) + 3.2 * Math.sin(x * 0.026 - z * 0.019 + 2.1));
    return h;
  }
  function ridgeCrestX(z) {
    return 772.0 + 6.4 * Math.sin(z * 0.031 + 0.75)
                 + 2.4 * Math.sin(z * 0.077 + 2.30)
                 + 1.1 * Math.sin(z * 0.181 + 0.20);
  }
  function ridgeH(x, z) {
    // Act I dune: a transverse crest running roughly north-south.
    // Crest line wanders with z; windward slope faces west, slip face east.
    var cx = ridgeCrestX(z);
    var H = 9.55 + 1.15 * Math.sin(z * 0.048 + 0.05)
                  + 0.42 * Math.sin(z * 0.129 + 0.30);
    var d = x - cx;
    var h;
    // smooth windward back, sharp lee brink: one continuous surface, no step
    var uw = clamp(-d / 47.0, 0, 1);
    var hw = H * Math.pow(1 - uw, 1.55);
    var spur = Math.sin(z * 0.082 + Math.sin(x * 0.017) * 2.2 + 0.4);
    hw += spur * 0.62 * uw * (1 - uw) * 1.6;
    hw += Math.sin(z * 0.19 + x * 0.045 + 1.7) * 0.20 * uw;
    hw += Math.sin(z * 0.52 + x * 0.10 + 2.4) * 0.09 * uw;
    hw += Math.sin((z * 0.88 + x * 0.22) + Math.sin(z * 0.11) * 1.8) * 0.05 * uw;
    var uwl = clamp(1 - d / 18.0, 0, 1);
    var hl = H * Math.pow(uwl, 1.06);
    hl += 0.10 * Math.sin(x * 0.07 + 0.8) * uwl;
    var w = 7.5;
    if (d < -w) h = hw;
    else if (d > w) h = hl;
    else {
      var tb = (d + w) / (2 * w);
      tb = tb * tb * (3 - 2 * tb);
      h = hw * (1 - tb) + hl * tb;
    }
    // interdune floor gently rises beyond the slip face
    if (d > 22) h += Math.min(2.4, (d - 22) * 0.055);
    return h;
  }
  var RIDGE_X = 760;
  var TRI_RIDGE0 = 0, TRI_RIDGE1 = 0, TRI_FAR0 = 0, TRI_FAR1 = 0;
  function farDuneH(x, z) {
    var a = Math.sin(z * 0.0215 + Math.sin(x * 0.0042) * 2.3 + 0.8);
    var b = Math.sin(z * 0.051 + Math.sin(x * 0.011) * 1.7 + 2.1);
    var c = Math.sin(z * 0.113 + x * 0.004 + 4.2);
    var h = 9.5 + 7.2 * a + 3.1 * b + 1.2 * c;
    h = h < 0.6 ? 0.6 : h;
    var ex = smooth((x - 600) / 110) * smooth((1010 - x) / 110);
    var ez = smooth((-115 - z) / 55) * smooth((z + 470) / 90);
    return h * ex * ez;
  }

  function terrainMesh(x0, x1, z0, z1, cells, hfun, mat, warp) {
    var n = cells + 1;
    var px = new Float32Array(n * n), py = new Float32Array(n * n), pz = new Float32Array(n * n);
    var nx = new Float32Array(n * n), ny = new Float32Array(n * n), nz = new Float32Array(n * n);
    var i, j, cx, cz, uu, vv;
    for (j = 0; j < n; j++) {
      for (i = 0; i < n; i++) {
        uu = (i / cells) * 2 - 1; vv = (j / cells) * 2 - 1;
        if (warp) { uu = Math.sign(uu) * Math.pow(Math.abs(uu), 1.55); vv = Math.sign(vv) * Math.pow(Math.abs(vv), 1.55); }
        cx = lerp(x0, x1, (uu + 1) * 0.5);
        cz = lerp(z0, z1, (vv + 1) * 0.5);
        var idx = j * n + i;
        px[idx] = cx; pz[idx] = cz;
        py[idx] = hfun(cx, cz);
      }
    }
    // normals from finite differences on the grid
    for (j = 0; j < n; j++) {
      for (i = 0; i < n; i++) {
        var idx2 = j * n + i;
        var iL = Math.max(0, i - 1), iR = Math.min(n - 1, i + 1);
        var jD = Math.max(0, j - 1), jU = Math.min(n - 1, j + 1);
        var ax = px[j * n + iR] - px[j * n + iL], ay = py[j * n + iR] - py[j * n + iL];
        var bx = px[jU * n + i] - px[jD * n + i], by = py[jU * n + i] - py[jD * n + i];
        // cross(b,a) gives +Y
        var tx = by * 0 - 0, ty, tz;
        var nX = ay * 0 - 0;
        // tangent a=(ax,ay,0), b=(bx,by,0) in xz plane
        var nxx = ay * 0 - 0 * by;
        var nyy = 0 * bx - ax * 0;
        var nzz = ax * by - ay * bx;
        // proper cross a x b where a=(ax,ay,0), b=(bx,0,by)... handled below
        nxx = ay * 0 - 0 * 0;
        // use gradient directly: N = (-dh/dx, 1, -dh/dz) scaled
        var dhx = (py[j * n + iR] - py[j * n + iL]) / (px[j * n + iR] - px[j * n + iL] || 1);
        var dhz = (py[jU * n + i] - py[jD * n + i]) / (pz[jU * n + i] - pz[jD * n + i] || 1);
        var ln = Math.sqrt(dhx * dhx + 1 + dhz * dhz);
        nx[idx2] = -dhx / ln; ny[idx2] = 1 / ln; nz[idx2] = -dhz / ln;
      }
    }
    var base = vX.length;
    for (i = 0; i < n * n; i++) {
      vert(px[i], py[i], pz[i], nx[i], ny[i], nz[i], px[i] * 0.2, pz[i] * 0.2);
    }
    for (j = 0; j < cells; j++) {
      for (i = 0; i < cells; i++) {
        var a = base + j * n + i, b = a + 1, c = a + n, d = c + 1;
        tri(a, c, b, mat); tri(b, c, d, mat);
      }
    }
  }
  /* ── architectural helpers ────────────────────────────────────────────── */
  function uniqSorted(arr) {
    arr.sort(function (a, b) { return a - b; });
    var out = [];
    for (var i = 0; i < arr.length; i++) if (i === 0 || arr[i] - out[out.length - 1] > 0.0015) out.push(arr[i]);
    return out;
  }
  function inAnyOp(x, y, ops) {
    for (var i = 0; i < ops.length; i++) {
      var o = ops[i];
      if (x > o.x0 + 0.002 && x < o.x1 - 0.002 && y > o.y0 + 0.002 && y < o.y1 - 0.002) return true;
    }
    return false;
  }
  // vertical wall in the XY plane at z, normal ±Z
  function faceZ(x0, x1, y0, y1, z, nz, m, ops, us) {
    var xs = [x0, x1], ys = [y0, y1], i, j;
    for (i = 0; i < ops.length; i++) { xs.push(ops[i].x0, ops[i].x1); ys.push(ops[i].y0, ops[i].y1); }
    xs = uniqSorted(xs); ys = uniqSorted(ys);
    var s = us || 0.4;
    for (j = 0; j < ys.length - 1; j++) {
      for (i = 0; i < xs.length - 1; i++) {
        var cx = (xs[i] + xs[i + 1]) * 0.5, cy = (ys[j] + ys[j + 1]) * 0.5;
        if (inAnyOp(cx, cy, ops)) continue;
        quadN([xs[i], ys[j], z], [xs[i + 1], ys[j], z], [xs[i + 1], ys[j + 1], z], [xs[i], ys[j + 1], z], 0, 0, nz, m, s, 1);
      }
    }
  }
  // wall in the ZY plane at x, normal ±X
  function faceX(z0, z1, y0, y1, x, nx, m, ops, us) {
    var zs = [z0, z1], ys = [y0, y1], i, j;
    for (i = 0; i < ops.length; i++) { zs.push(ops[i].z0, ops[i].z1); ys.push(ops[i].y0, ops[i].y1); }
    zs = uniqSorted(zs); ys = uniqSorted(ys);
    var s = us || 0.4;
    for (j = 0; j < ys.length - 1; j++) {
      for (i = 0; i < zs.length - 1; i++) {
        var cz = (zs[i] + zs[i + 1]) * 0.5, cy = (ys[j] + ys[j + 1]) * 0.5;
        var skip = false;
        for (var k = 0; k < ops.length; k++) {
          if (cz > ops[k].z0 + 0.002 && cz < ops[k].z1 - 0.002 && cy > ops[k].y0 + 0.002 && cy < ops[k].y1 - 0.002) { skip = true; break; }
        }
        if (skip) continue;
        quadN([x, ys[j], zs[i]], [x, ys[j], zs[i + 1]], [x, ys[j + 1], zs[i + 1]], [x, ys[j + 1], zs[i]], nx, 0, 0, m, s, 1);
      }
    }
  }
  function revealsZ(op, zf, zb, m) {
    var s = 0.5;
    // left jamb +X
    quadN([op.x0, op.y0, zf], [op.x0, op.y0, zb], [op.x0, op.y1, zb], [op.x0, op.y1, zf], 1, 0, 0, m, s, 1);
    quadN([op.x1, op.y0, zb], [op.x1, op.y0, zf], [op.x1, op.y1, zf], [op.x1, op.y1, zb], -1, 0, 0, m, s, 1);
    quadN([op.x0, op.y1, zb], [op.x1, op.y1, zb], [op.x1, op.y1, zf], [op.x0, op.y1, zf], 0, -1, 0, m, s, 1);
    quadN([op.x0, op.y0, zf], [op.x1, op.y0, zf], [op.x1, op.y0, zb], [op.x0, op.y0, zb], 0, 1, 0, m, s, 1);
  }
  function revealsX(op, xf, xb, m) {
    var s = 0.5;
    quadN([xb, op.y0, op.z0], [xf, op.y0, op.z0], [xf, op.y1, op.z0], [xb, op.y1, op.z0], 0, 0, 1, m, s, 1);
    quadN([xf, op.y0, op.z1], [xb, op.y0, op.z1], [xb, op.y1, op.z1], [xf, op.y1, op.z1], 0, 0, -1, m, s, 1);
    quadN([xb, op.y1, op.z0], [xb, op.y1, op.z1], [xf, op.y1, op.z1], [xf, op.y1, op.z0], 0, -1, 0, m, s, 1);
    quadN([xf, op.y0, op.z0], [xf, op.y0, op.z1], [xb, op.y0, op.z1], [xb, op.y0, op.z0], 0, 1, 0, m, s, 1);
  }
  function frameZ(op, z, dir, m, inner) {
    var w = 0.055, d = 0.035 * (inner ? -1 : 1), zz = z + d;
    var x0 = op.x0, x1 = op.x1, y0 = op.y0, y1 = op.y1;
    quadN([x0, y0, zz], [x1, y0, zz], [x1, y0 + w, zz], [x0, y0 + w, zz], 0, 0, inner ? -1 : 1, m, 1, 1);
    quadN([x0, y1 - w, zz], [x1, y1 - w, zz], [x1, y1, zz], [x0, y1, zz], 0, 0, inner ? -1 : 1, m, 1, 1);
    quadN([x0, y0, zz], [x0 + w, y0, zz], [x0 + w, y1, zz], [x0, y1, zz], 0, 0, inner ? -1 : 1, m, 1, 1);
    quadN([x1 - w, y0, zz], [x1, y0, zz], [x1, y1, zz], [x1 - w, y1, zz], 0, 0, inner ? -1 : 1, m, 1, 1);
    var mx = (x0 + x1) * 0.5;
    quadN([mx - 0.02, y0, zz], [mx + 0.02, y0, zz], [mx + 0.02, y1, zz], [mx - 0.02, y1, zz], 0, 0, inner ? -1 : 1, m, 1, 1);
  }
  function glassZ(op, z, m) {
    quadN([op.x0, op.y0, z], [op.x1, op.y0, z], [op.x1, op.y1, z], [op.x0, op.y1, z], 0, 0, 1, m, 1, 1);
  }
  function glassX(op, x, m) {
    quadN([x, op.y0, op.z0], [x, op.y0, op.z1], [x, op.y1, op.z1], [x, op.y1, op.z0], 1, 0, 0, m, 1, 1);
  }
  function frameX(op, x, dir, m, inner) {
    var w = 0.055, d = 0.035 * (inner ? -1 : 1), xx = x + d;
    var z0 = op.z0, z1 = op.z1, y0 = op.y0, y1 = op.y1;
    quadN([xx, y0, z0], [xx, y0, z1], [xx, y0 + w, z1], [xx, y0 + w, z0], dir, 0, 0, m, 1, 1);
    quadN([xx, y1 - w, z0], [xx, y1 - w, z1], [xx, y1, z1], [xx, y1, z0], dir, 0, 0, m, 1, 1);
    quadN([xx, y0, z0], [xx, y0, z0 + w], [xx, y1, z0 + w], [xx, y1, z0], dir, 0, 0, m, 1, 1);
    quadN([xx, y0, z1 - w], [xx, y0, z1], [xx, y1, z1], [xx, y1, z1 - w], dir, 0, 0, m, 1, 1);
    var mz = (z0 + z1) * 0.5;
    quadN([xx, y0, mz - 0.02], [xx, y0, mz + 0.02], [xx, y1, mz + 0.02], [xx, y1, mz - 0.02], dir, 0, 0, m, 1, 1);
  }
  /* ── joinery: deep reveals, sills, architraves, sash frames, niches ────── */
  function architraveZ(op, z, dir, m) {
    var w1 = 0.155, w2 = 0.075, za = z + dir * 0.014, zb = z + dir * 0.040;
    var x0 = op.x0, x1 = op.x1, y0 = op.y0, y1 = op.y1;
    // wide outer band, bedded to the wall
    quadN([x0 - w1, y1, za], [x1 + w1, y1, za], [x1 + w1, y1 + w1, za], [x0 - w1, y1 + w1, za], 0, 0, dir, m, 1.2, 1);
    quadN([x0 - w1, y0, za], [x0, y0, za], [x0, y1, za], [x0 - w1, y1, za], 0, 0, dir, m, 1.2, 1);
    quadN([x1, y0, za], [x1 + w1, y0, za], [x1 + w1, y1, za], [x1, y1, za], 0, 0, dir, m, 1.2, 1);
    // second step, proud of the first
    quadN([x0 - w2, y1 - 0.008, zb], [x1 + w2, y1 - 0.008, zb], [x1 + w2, y1 + w2, zb], [x0 - w2, y1 + w2, zb], 0, 0, dir, m, 1.2, 1);
    quadN([x0 - w2, y0, zb], [x0 + 0.012, y0, zb], [x0 + 0.012, y1, zb], [x0 - w2, y1, zb], 0, 0, dir, m, 1.2, 1);
    quadN([x1 - 0.012, y0, zb], [x1 + w2, y0, zb], [x1 + w2, y1, zb], [x1 - 0.012, y1, zb], 0, 0, dir, m, 1.2, 1);
    // little end blocks at the feet of the jambs
    boxM(x0 - w1, y0 - 0.045, Math.min(z, z + dir * 0.06), x0 - 0.02, y0 + 0.022, Math.max(z, z + dir * 0.06), m, 1.2, 63);
    boxM(x1 + 0.02, y0 - 0.045, Math.min(z, z + dir * 0.06), x1 + w1, y0 + 0.022, Math.max(z, z + dir * 0.06), m, 1.2, 63);
  }
  function architraveX(op, x, dir, m) {
    var w1 = 0.155, w2 = 0.075, xa = x + dir * 0.014, xb = x + dir * 0.040;
    var z0 = op.z0, z1 = op.z1, y0 = op.y0, y1 = op.y1;
    quadN([xa, y1, z0 - w1], [xa, y1, z1 + w1], [xa, y1 + w1, z1 + w1], [xa, y1 + w1, z0 - w1], dir, 0, 0, m, 1.2, 1);
    quadN([xa, y0, z0 - w1], [xa, y0, z0], [xa, y1, z0], [xa, y1, z0 - w1], dir, 0, 0, m, 1.2, 1);
    quadN([xa, y0, z1], [xa, y0, z1 + w1], [xa, y1, z1 + w1], [xa, y1, z1], dir, 0, 0, m, 1.2, 1);
    quadN([xb, y1 - 0.008, z0 - w2], [xb, y1 - 0.008, z1 + w2], [xb, y1 + w2, z1 + w2], [xb, y1 + w2, z0 - w2], dir, 0, 0, m, 1.2, 1);
    quadN([xb, y0, z0 - w2], [xb, y0, z0 + 0.012], [xb, y1, z0 + 0.012], [xb, y1, z0 - w2], dir, 0, 0, m, 1.2, 1);
    quadN([xb, y0, z1 - 0.012], [xb, y0, z1 + w2], [xb, y1, z1 + w2], [xb, y1, z1 - 0.012], dir, 0, 0, m, 1.2, 1);
    boxM(Math.min(x, x + dir * 0.06), y0 - 0.045, z0 - w1, Math.max(x, x + dir * 0.06), y0 + 0.022, z0 - 0.02, m, 1.2, 63);
    boxM(Math.min(x, x + dir * 0.06), y0 - 0.045, z1 + 0.02, Math.max(x, x + dir * 0.06), y0 + 0.022, z1 + w1, m, 1.2, 63);
  }
  function sillZ(op, z, dir, m) {
    var x0 = op.x0 - 0.105, x1 = op.x1 + 0.105, y = op.y0;
    boxM(x0, y - 0.085, Math.min(z - dir * 0.02, z + dir * 0.105), x1, y + 0.014, Math.max(z - dir * 0.02, z + dir * 0.105), m, 1.4, 63);
    // 6 mm chamfer catchlight along the front arris
    var zf = z + dir * 0.106;
    quadN([x0, y + 0.006, zf], [x1, y + 0.006, zf], [x1, y + 0.014, zf - dir * 0.008], [x0, y + 0.014, zf - dir * 0.008], 0, 0.45, dir * 0.9, m, 1.4, 1);
    // a drip shadow under the sill
    quadN([x0 + 0.01, y - 0.088, zf - dir * 0.03], [x1 - 0.01, y - 0.088, zf - dir * 0.03], [x1 - 0.01, y - 0.02, zf - dir * 0.03], [x0 + 0.01, y - 0.02, zf - dir * 0.03], 0, 0, dir, MAT.dark, 1, 1);
  }
  function sillX(op, x, dir, m) {
    var z0 = op.z0 - 0.105, z1 = op.z1 + 0.105, y = op.y0;
    boxM(Math.min(x - dir * 0.02, x + dir * 0.105), y - 0.085, z0, Math.max(x - dir * 0.02, x + dir * 0.105), y + 0.014, z1, m, 1.4, 63);
    var xf = x + dir * 0.106;
    quadN([xf, y + 0.006, z0], [xf, y + 0.006, z1], [xf - dir * 0.008, y + 0.014, z1], [xf - dir * 0.008, y + 0.014, z0], dir * 0.9, 0.45, 0, m, 1.4, 1);
  }
  function sashZ(op, zf, dir, m, seed, missing) {
    var x0 = op.x0, x1 = op.x1, y0 = op.y0, y1 = op.y1;
    var fw = 0.068, fd = 0.030, zA = Math.min(zf, zf + dir * fd), zB = Math.max(zf, zf + dir * fd);
    // outer casing: every member is a real box, so it holds a shadow line
    boxM(x0, y0, zA, x1, y0 + fw, zB, m, 1.4, 63);
    boxM(x0, y1 - fw, zA, x1, y1, zB, m, 1.4, 63);
    boxM(x0, y0, zA, x0 + fw, y1, zB, m, 1.4, 63);
    boxM(x1 - fw, y0, zA, x1, y1, zB, m, 1.4, 63);
    // inner bead, one step inboard
    var zc = zf + dir * 0.036, zdd = zc + dir * 0.014;
    var bw = 0.020;
    boxM(x0 + fw, y0 + fw, Math.min(zc, zdd), x1 - fw, y0 + fw + bw, Math.max(zc, zdd), m, 1.4, 63);
    boxM(x0 + fw, y1 - fw - bw, Math.min(zc, zdd), x1 - fw, y1 - fw, Math.max(zc, zdd), m, 1.4, 63);
    boxM(x0 + fw, y0 + fw, Math.min(zc, zdd), x0 + fw + bw, y1 - fw, Math.max(zc, zdd), m, 1.4, 63);
    boxM(x1 - fw - bw, y0 + fw, Math.min(zc, zdd), x1 - fw, y1 - fw, Math.max(zc, zdd), m, 1.4, 63);
    // mullion and transom
    var mx = (x0 + x1) * 0.5, ty = y0 + (y1 - y0) * 0.585;
    boxM(mx - 0.024, y0 + fw, zA, mx + 0.024, y1 - fw, zB + dir * 0.004, m, 1.4, 63);
    boxM(x0 + fw, ty - 0.021, zA, x1 - fw, ty + 0.021, zB + dir * 0.004, m, 1.4, 63);
    // dirty glass, one pane at a time; a few panes are gone or cracked
    var zg = zf - dir * 0.011;
    var panes = [
      [x0 + fw + 0.004, mx - 0.026, ty + 0.023, y1 - fw - 0.004],
      [mx + 0.026, x1 - fw - 0.004, ty + 0.023, y1 - fw - 0.004],
      [x0 + fw + 0.004, mx - 0.026, y0 + fw + 0.004, ty - 0.023],
      [mx + 0.026, x1 - fw - 0.004, y0 + fw + 0.004, ty - 0.023]
    ];
    for (var pk = 0; pk < 4; pk++) {
      var p = panes[pk];
      var brk = hash2i(seed, pk, 311);
      if (brk < missing) continue;
      // the hero front window keeps one lower pane with a missing quadrant
      if (seed === 11 && pk === 2) {
        var xa = p[0], xb = p[1], ya = p[2], yb = p[3];
        var my2 = lerp(ya, yb, 0.40), my1 = lerp(ya, yb, 0.50);
        var mx = lerp(xa, xb, 0.56), jx = lerp(xa, xb, 0.24);
        quadN([xa, my2, zg], [xb, my2, zg], [xb, yb, zg], [xa, yb, zg], 0, 0, dir, MAT.glass, 1, 0);
        quadN([mx, ya, zg], [xb, ya, zg], [xb, my2, zg], [mx, my2, zg], 0, 0, dir, MAT.glass, 1, 0);
        quadN([jx, my1, zg], [mx, my1, zg], [mx, my2, zg], [jx, my2, zg], 0, 0, dir, MAT.glass, 1, 0);
        var j0 = vert(xa, my1, zg, 0, 0, dir, 0.0, 0.5);
        var j1 = vert(mx, my2, zg, 0, 0, dir, 0.56, 0.4);
        var j2 = vert(mx, my1, zg, 0, 0, dir, 0.56, 0.5);
        tri(j0, j1, j2, MAT.glass);
        // a splinter left hanging from the break
        quadN([mx, my1, zg + dir * 0.001], [mx + 0.055, my1 + 0.035, zg + dir * 0.001],
              [mx + 0.045, my2, zg + dir * 0.001], [mx, my2, zg + dir * 0.001], 0, 0, dir, MAT.glass, 1, 0);
        continue;
      }
      quadN([p[0], p[2], zg], [p[1], p[2], zg], [p[1], p[3], zg], [p[0], p[3], zg], 0, 0, dir, MAT.glass, 1, 0);
      // splinter of glass left in the rebate on a broken pane
      if (brk < missing + 0.16) {
        var gx0 = p[0], gx1 = p[1], gy0 = p[2], gy1 = p[3];
        quadN([gx0, gy0, zg + dir * 0.001], [gx0 + (gx1 - gx0) * 0.42, gy0, zg + dir * 0.001],
              [gx0 + (gx1 - gx0) * 0.20, gy0 + (gy1 - gy0) * 0.55, zg + dir * 0.001],
              [gx0, gy0 + (gy1 - gy0) * 0.28, zg + dir * 0.001], 0, 0, dir, MAT.glass, 1, 0);
      }
    }
  }
  function sashX(op, xf, dir, m, seed, missing) {
    var z0 = op.z0, z1 = op.z1, y0 = op.y0, y1 = op.y1;
    var fw = 0.068, fd = 0.030, xA = Math.min(xf, xf + dir * fd), xB = Math.max(xf, xf + dir * fd);
    boxM(xA, y0, z0, xB, y0 + fw, z1, m, 1.4, 63);
    boxM(xA, y1 - fw, z0, xB, y1, z1, m, 1.4, 63);
    boxM(xA, y0, z0, xB, y1, z0 + fw, m, 1.4, 63);
    boxM(xA, y0, z1 - fw, xB, y1, z1, m, 1.4, 63);
    var xc = xf + dir * 0.036, xd = xc + dir * 0.014, bw = 0.020;
    boxM(Math.min(xc, xd), y0 + fw, z0 + fw, Math.max(xc, xd), y0 + fw + bw, z1 - fw, m, 1.4, 63);
    boxM(Math.min(xc, xd), y1 - fw - bw, z0 + fw, Math.max(xc, xd), y1 - fw, z1 - fw, m, 1.4, 63);
    boxM(Math.min(xc, xd), y0 + fw, z0 + fw, Math.max(xc, xd), y1 - fw, z0 + fw + bw, m, 1.4, 63);
    boxM(Math.min(xc, xd), y0 + fw, z1 - fw - bw, Math.max(xc, xd), y1 - fw, z1 - fw, m, 1.4, 63);
    var mz = (z0 + z1) * 0.5, ty = y0 + (y1 - y0) * 0.585;
    boxM(xA, y0 + fw, mz - 0.024, xB + dir * 0.004, y1 - fw, mz + 0.024, m, 1.4, 63);
    boxM(xA, ty - 0.021, z0 + fw, xB + dir * 0.004, ty + 0.021, z1 - fw, m, 1.4, 63);
    var xg = xf - dir * 0.011;
    var panes = [
      [z0 + fw + 0.004, mz - 0.026, ty + 0.023, y1 - fw - 0.004],
      [mz + 0.026, z1 - fw - 0.004, ty + 0.023, y1 - fw - 0.004],
      [z0 + fw + 0.004, mz - 0.026, y0 + fw + 0.004, ty - 0.023],
      [mz + 0.026, z1 - fw - 0.004, y0 + fw + 0.004, ty - 0.023]
    ];
    for (var pk = 0; pk < 4; pk++) {
      var p = panes[pk];
      var brk = hash2i(seed, pk, 311);
      if (brk < missing) continue;
      quadN([xg, p[2], p[0]], [xg, p[2], p[1]], [xg, p[3], p[1]], [xg, p[3], p[0]], dir, 0, 0, MAT.glass, 1, 0);
    }
  }
  function nicheZ(op, zIn, dir) {
    var d = 0.58, zb = zIn - dir * d;
    var x0 = op.x0, x1 = op.x1, y0 = op.y0, y1 = op.y1;
    quadN([x0, y0, zb], [x1, y0, zb], [x1, y1, zb], [x0, y1, zb], 0, 0, dir, MAT.plaster2, 0.8, 1);
    quadN([x0, y0, zIn], [x0, y0, zb], [x0, y1, zb], [x0, y1, zIn], 1, 0, 0, MAT.plaster3, 0.8, 1);
    quadN([x1, y0, zb], [x1, y0, zIn], [x1, y1, zIn], [x1, y1, zb], -1, 0, 0, MAT.plaster3, 0.8, 1);
    quadN([x0, y1, zIn], [x1, y1, zIn], [x1, y1, zb], [x0, y1, zb], 0, -1, 0, MAT.plaster3, 0.8, 1);
    if (dir > 0) quadN([x0, y0, zIn], [x1, y0, zIn], [x1, y0 + 0.11, zb], [x0, y0 + 0.11, zb], 0, 1, 0, MAT.sand, 0.8, 1);
    else quadN([x1, y0, zIn], [x0, y0, zIn], [x0, y0 + 0.11, zb], [x1, y0 + 0.11, zb], 0, 1, 0, MAT.sand, 0.8, 1);
  }
  function nicheX(op, xIn, dir) {
    var d = 0.58, xb = xIn - dir * d;
    var z0 = op.z0, z1 = op.z1, y0 = op.y0, y1 = op.y1;
    quadN([xb, y0, z0], [xb, y0, z1], [xb, y1, z1], [xb, y1, z0], dir, 0, 0, MAT.plaster2, 0.8, 1);
    quadN([xIn, y0, z0], [xb, y0, z0], [xb, y1, z0], [xIn, y1, z0], 0, 0, 1, MAT.plaster3, 0.8, 1);
    quadN([xb, y0, z1], [xIn, y0, z1], [xIn, y1, z1], [xb, y1, z1], 0, 0, -1, MAT.plaster3, 0.8, 1);
    quadN([xIn, y1, z0], [xb, y1, z0], [xb, y1, z1], [xIn, y1, z1], 0, -1, 0, MAT.plaster3, 0.8, 1);
    quadN([xIn, y0, z0], [xb, y0, z0], [xb, y0 + 0.11, z1], [xIn, y0 + 0.11, z1], 0, 1, 0, MAT.sand, 0.8, 1);
    quadN([xb, y0, z1], [xb, y0, z0], [xIn, y0 + 0.11, z0], [xIn, y0 + 0.11, z1], 0, 1, 0, MAT.sand, 0.8, 1);
  }
  function windowZ(op, zOut, zIn, dir, seed, opts) {
    opts = opts || {};
    var m = opts.trim || MAT.trim;
    revealsZ(op, zOut, zIn, MAT.plaster);
    sillZ(op, zOut, dir, MAT.sill);
    architraveZ(op, zOut, dir, m);
    var depth = Math.abs(zOut - zIn);
    var zf = zOut - dir * Math.min(0.19, depth * 0.55);
    sashZ(op, zf, dir, m, seed, opts.missing == null ? 0.10 : opts.missing);
    if (!opts.room) nicheZ(op, zIn, dir);
    // interior sill board, bedded into the plaster
    boxM(op.x0 - 0.06, op.y0 - 0.018, Math.min(zIn, zIn + dir * 0.055), op.x1 + 0.06, op.y0 + 0.032, Math.max(zIn, zIn + dir * 0.055), m, 1.2, 63);
  }
  function windowX(op, xOut, xIn, dir, seed, opts) {
    opts = opts || {};
    var m = opts.trim || MAT.trim;
    revealsX(op, xOut, xIn, MAT.plaster);
    sillX(op, xOut, dir, MAT.sill);
    architraveX(op, xOut, dir, m);
    var depth = Math.abs(xOut - xIn);
    var xf = xOut - dir * Math.min(0.19, depth * 0.55);
    sashX(op, xf, dir, m, seed, opts.missing == null ? 0.10 : opts.missing);
    if (!opts.room) nicheX(op, xIn, dir);
    boxM(Math.min(xIn, xIn + dir * 0.055), op.y0 - 0.018, op.z0 - 0.06, Math.max(xIn, xIn + dir * 0.055), op.y0 + 0.032, op.z1 + 0.06, m, 1.2, 63);
  }
  function doorTrimZ(op, zOut, zIn, dir, m) {
    revealsZ(op, zOut, zIn, MAT.plaster);
    architraveZ(op, zOut, dir, m);
  }
  function panelDoorLeafZ(x0, x1, y0, y1, z, dir, m) {
    // a real leaf with two raised fields and a knob, seen edge-on enough to hold light
    boxM(x0, y0, Math.min(z, z + dir * 0.045), x1, y1, Math.max(z, z + dir * 0.045), m, 1.2, 63);
    var zb = z + dir * 0.046, p = 0.028;
    var px0 = x0 + 0.13, px1 = x1 - 0.13, py0 = y0 + 0.15, py1 = y0 + (y1 - y0) * 0.47;
    var py2 = y0 + (y1 - y0) * 0.53, py3 = y1 - 0.15;
    quadN([px0, py0, zb], [px1, py0, zb], [px1, py0 + p, zb], [px0, py0 + p, zb], 0, 0, dir, m, 1.2, 1);
    quadN([px0, py1 - p, zb], [px1, py1 - p, zb], [px1, py1, zb], [px0, py1, zb], 0, 0, dir, m, 1.2, 1);
    quadN([px0, py0, zb], [px0 + p, py0, zb], [px0 + p, py1, zb], [px0, py1, zb], 0, 0, dir, m, 1.2, 1);
    quadN([px1 - p, py0, zb], [px1, py0, zb], [px1, py1, zb], [px1 - p, py1, zb], 0, 0, dir, m, 1.2, 1);
    quadN([px0, py2, zb], [px1, py2, zb], [px1, py2 + p, zb], [px0, py2 + p, zb], 0, 0, dir, m, 1.2, 1);
    quadN([px0, py3 - p, zb], [px1, py3 - p, zb], [px1, py3, zb], [px0, py3, zb], 0, 0, dir, m, 1.2, 1);
    quadN([px0, py2, zb], [px0 + p, py2, zb], [px0 + p, py3, zb], [px0, py3, zb], 0, 0, dir, m, 1.2, 1);
    quadN([px1 - p, py2, zb], [px1, py2, zb], [px1, py3, zb], [px1 - p, py3, zb], 0, 0, dir, m, 1.2, 1);
    boxM(x1 - 0.075, y0 + 1.02, zb, x1 - 0.045, y0 + 1.05, zb + dir * 0.032, MAT.metal, 1, 63);
    // rust bleed under the knob
    quadN([x1 - 0.085, y0 + 0.72, zb + dir * 0.001], [x1 - 0.035, y0 + 0.72, zb + dir * 0.001], [x1 - 0.040, y0 + 1.02, zb + dir * 0.001], [x1 - 0.080, y0 + 1.02, zb + dir * 0.001], 0, 0, dir, MAT.rust, 1, 1);
  }
  /* skirting / picture rail / cornice / pilasters, split around openings */
  function bandZ(x0, x1, z, dir, y0, y1, proj, m, ops) {
    var cuts = [x0, x1], i, k;
    for (i = 0; i < ops.length; i++) {
      var o = ops[i];
      if (o.y1 <= y0 + 0.01 || o.y0 >= y1 - 0.01) continue;
      cuts.push(Math.max(x0, o.x0), Math.min(x1, o.x1));
    }
    cuts.sort(function (a, b) { return a - b; });
    for (i = 0; i < cuts.length - 1; i++) {
      if (cuts[i + 1] - cuts[i] < 0.04) continue;
      var za = Math.min(z, z + dir * proj), zb = Math.max(z, z + dir * proj);
      boxM(cuts[i], y0, za, cuts[i + 1], y1, zb, m, 1.3, 63);
    }
  }
  function bandX(z0, z1, x, dir, y0, y1, proj, m, ops) {
    var cuts = [z0, z1], i;
    for (i = 0; i < ops.length; i++) {
      var o = ops[i];
      if (o.y1 <= y0 + 0.01 || o.y0 >= y1 - 0.01) continue;
      cuts.push(Math.max(z0, o.z0), Math.min(z1, o.z1));
    }
    cuts.sort(function (a, b) { return a - b; });
    for (i = 0; i < cuts.length - 1; i++) {
      if (cuts[i + 1] - cuts[i] < 0.04) continue;
      var xa = Math.min(x, x + dir * proj), xb = Math.max(x, x + dir * proj);
      boxM(xa, y0, cuts[i], xb, y1, cuts[i + 1], m, 1.3, 63);
    }
  }
  function pilasterZ(x, z, y0, y1, dir, m, w, proj) {
    w = w || 0.24; proj = proj || 0.055;
    var za = Math.min(z, z + dir * proj), zb = Math.max(z, z + dir * proj);
    boxM(x - w * 0.5, y0, za, x + w * 0.5, y1, zb, m, 1.2, 63);
    var zb2 = Math.min(z, z + dir * (proj + 0.022)), zb3 = Math.max(z, z + dir * (proj + 0.022));
    boxM(x - w * 0.60, y0, zb2, x + w * 0.60, y0 + 0.17, zb3, m, 1.2, 63);
    boxM(x - w * 0.60, y1 - 0.15, zb2, x + w * 0.60, y1, zb3, m, 1.2, 63);
    // capital step catches the raking light
    boxM(x - w * 0.66, y1 - 0.045, zb2, x + w * 0.66, y1 + 0.018, zb3, m, 1.2, 63);
  }
  function pilasterX(z, x, y0, y1, dir, m, w, proj) {
    w = w || 0.24; proj = proj || 0.055;
    var xa = Math.min(x, x + dir * proj), xb = Math.max(x, x + dir * proj);
    boxM(xa, y0, z - w * 0.5, xb, y1, z + w * 0.5, m, 1.2, 63);
    var xb2 = Math.min(x, x + dir * (proj + 0.022)), xb3 = Math.max(x, x + dir * (proj + 0.022));
    boxM(xb2, y0, z - w * 0.60, xb3, y0 + 0.17, z + w * 0.60, m, 1.2, 63);
    boxM(xb2, y1 - 0.15, z - w * 0.60, xb3, y1, z + w * 0.60, m, 1.2, 63);
    boxM(xb2, y1 - 0.045, z - w * 0.66, xb3, y1 + 0.018, z + w * 0.66, m, 1.2, 63);
  }
  function coveZ(x0, x1, z, dir, y, m) {
    var d = 0.105, nz = dir * 0.7071;
    quadN([x0, y - d, z], [x1, y - d, z], [x1, y, z + dir * d], [x0, y, z + dir * d], 0, -0.7071, nz, m, 1.2, 1);
    quadN([x0, y, z + dir * d], [x1, y, z + dir * d], [x1, y + 0.002, z + dir * d], [x0, y + 0.002, z + dir * d], 0, -1, dir * 0.15, m, 1.2, 1);
  }
  function coveX(z0, z1, x, dir, y, m) {
    var d = 0.105, nx = dir * 0.7071;
    quadN([x, y - d, z0], [x, y - d, z1], [x + dir * d, y, z1], [x + dir * d, y, z0], nx, -0.7071, 0, m, 1.2, 1);
  }
  function shutterZ(op, z, dir, m, left, seed, openAmt) {
    var w = (op.x1 - op.x0) * 0.53, h = (op.y1 - op.y0) * 0.96;
    // hinge on the outer jamb; the leaf folds across the opening as it
    // closes and swings out into the sun as it opens
    var xb = left ? op.x0 - 0.02 : op.x1 + 0.02;
    var y0 = op.y0 + 0.02;
    var zz = z + dir * 0.035;
    var r1 = hash2i(seed, 3, 5) - 0.5, r2 = hash2i(seed, 9, 2) - 0.5;
    var co = Math.cos(openAmt), si = Math.sin(openAmt);
    var xe = left ? xb + w * co : xb - w * co;
    var ze = zz + dir * (0.02 + w * si);
    var y1 = y0 + h + r1 * 0.02, y2 = y0 + h * (1 + r2 * 0.02);
    var p0, p1, p2, p3;
    if (left) {
      p0 = [xb, y0, zz]; p1 = [xe, y0, ze];
      p3 = [xb, y1, zz]; p2 = [xe, y2, ze];
    } else {
      p1 = [xb, y0, zz]; p0 = [xe, y0, ze];
      p2 = [xb, y1, zz]; p3 = [xe, y2, ze];
    }
    quad(p0, p1, p2, p3, m);
    // rusted strap hinges on the hinge stile, following the skewed panel
    var cw = w * co;
    for (var hk = 0; hk < 2; hk++) {
      var hy = y0 + h * (hk ? 0.80 : 0.14);
      var d0 = 0.03, d1 = 0.24;
      var t0 = d0 / cw, t1 = d1 / cw;
      var ax0 = left ? xb + d0 : xb - d0, ax1 = left ? xb + d1 : xb - d1;
      var az0 = zz + dir * (w * si * t0 + 0.006);
      var az1 = zz + dir * (w * si * t1 + 0.006);
      quadN([ax0, hy, az0], [ax1, hy, az1],
            [ax1, hy + 0.040, az1], [ax0, hy + 0.040, az0],
            0, 0, dir, MAT.rust, 1, 0);
      // the pintle knuckle and a bolt at the hinge
      var bxx = left ? xb + 0.014 : xb - 0.014;
      var bzz = zz + dir * 0.014;
      quadN([bxx - 0.026, hy + 0.006, bzz], [bxx + 0.026, hy + 0.006, bzz],
            [bxx + 0.026, hy + 0.056, bzz], [bxx - 0.026, hy + 0.056, bzz],
            0, 0, dir, MAT.metal, 1, 0);
    }
    // louvre slats: a real run of shadow lines across the panel
    for (var k = 1; k < 9; k++) {
      var yy = y0 + (h * k) / 9;
      quadN([xb, yy, zz + dir * 0.004], [xe, yy, ze + dir * 0.004],
            [xe, yy + 0.010, ze + dir * 0.004], [xb, yy + 0.010, zz + dir * 0.004],
            0, 0, dir, MAT.slat, 0.5, 1);
    }
  }

  /* ── house ────────────────────────────────────────────────────────────── */
  var HOUSE = {
    x0: -7, x1: 7, z0: -20, z1: 7,
    door: { x0: -0.65, x1: 0.65, y0: 0.55, y1: 2.62 },
    roofY: 7.15, ridgeY: 8.75, ridgeZ: -5.6
  };
  var PORTALS = {}; // room -> list of portal rects
  var ROOMS = [];
  function addRoom(name, x0, y0, z0, x1, y1, z1, amb) {
    var r = { name: name, x0: x0, y0: y0, z0: z0, x1: x1, y1: y1, z1: z1, amb: amb, portals: [] };
    ROOMS.push(r); PORTALS[name] = r.portals; return r;
  }
  function addPortal(room, axis, c, a0, y0, a1, y1, trans) {
    room.portals.push({ axis: axis, c: c, a0: a0, a1: a1, y0: y0, y1: y1, trans: trans == null ? 1 : trans });
  }
  var DOOR = HOUSE.door;
  var hall = addRoom('hall', -6.55, 0, 2.95, 6.55, 4.2, 6.55, 0.26);
  var corridor = addRoom('corridor', -1.1, 0, -10.8, 1.1, 3.3, 2.75, 0.085);
  var stair = addRoom('stair', 1.35, 0, -10.8, 6.55, 6.7, -3.0, 0.15);
  var back = addRoom('back', -6.55, 0, -19.55, 6.55, 3.9, -11.0, 0.22);
  var side = addRoom('side', -6.55, 0, -10.8, -1.35, 3.3, 2.75, 0.06);
  var ROOFHOLE = { x0: 2.62, x1: 5.62, z0: -8.85, z1: -5.15 };
  // The roof break is a torn, wavy void — never a rectangle. The same radial
  // edge function drives the mesh cut, the splintered boards and the rafter stubs.
  var HOLE_CX = 4.02, HOLE_CZ = -6.95;
  var HOLE_RX = 1.20, HOLE_RZ = 1.42;
  function holeEdge(a) {
    // three big torn lobes plus fine splintering, never a machined oval
    return 1.0
      + 0.230 * Math.sin(a * 2.0 + 0.75)
      + 0.150 * Math.sin(a * 3.0 + 2.05)
      + 0.070 * Math.sin(a * 5.0 + 4.40)
      + 0.026 * Math.sin(a * 11.0 + 1.30);
  }
  function holeRim(a, grow) {
    var e = holeEdge(a) + (grow || 0);
    return [HOLE_CX + Math.cos(a) * HOLE_RX * e, HOLE_CZ + Math.sin(a) * HOLE_RZ * e];
  }
  function insideRoofHole(x, z) {
    var dx = (x - HOLE_CX) / HOLE_RX, dz = (z - HOLE_CZ) / HOLE_RZ;
    var r = Math.sqrt(dx * dx + dz * dz);
    var a = Math.atan2(dz, dx);
    return r < holeEdge(a);
  }

  addPortal(hall, 'z', 6.55, -0.65, 0.55, 0.65, 2.62, 1);
  addPortal(hall, 'z', 6.55, -5.0, 0.95, -3.4, 2.55, 0.9);
  addPortal(hall, 'z', 6.55, 3.4, 0.95, 5.0, 2.55, 0.9);
  addPortal(back, 'x', -6.55, -17.4, 1.2, -16.0, 2.9, 0.95);
  addPortal(back, 'x', -6.55, -14.2, 1.2, -12.8, 2.9, 0.95);
  addPortal(back, 'x', 6.55, -16.2, 1.2, -14.8, 2.9, 0.85);
  addPortal(back, 'y', 3.9, 0.5, -17.0, 1.7, -15.8, 1);
  addPortal(stair, 'y', 6.7, 2.85, -8.3, 5.35, -5.55, 1);
  addPortal(stair, 'x', 6.55, -8.0, 4.6, -6.6, 6.2, 0.8);
  addPortal(back, 'z', -19.55, -4.3, 0.55, -3.1, 2.5, 0.35);

  function buildHouse() {
    var i, k;
    /* front facade (south) */
    var frontOps = [
      { x0: -0.65, x1: 0.65, y0: 0.55, y1: 2.62, kind: 'door' },
      { x0: -5.0, x1: -3.4, y0: 0.95, y1: 2.55, kind: 'win', seed: 11 },
      { x0: 3.4, x1: 5.0, y0: 0.95, y1: 2.55, kind: 'win', seed: 12 },
      { x0: -5.5, x1: -4.3, y0: 4.35, y1: 6.05, kind: 'win', seed: 13 },
      { x0: -2.8, x1: -1.6, y0: 4.35, y1: 6.05, kind: 'win', seed: 14 },
      { x0: 1.6, x1: 2.8, y0: 4.35, y1: 6.05, kind: 'win', seed: 15 },
      { x0: 4.3, x1: 5.5, y0: 4.35, y1: 6.05, kind: 'win', seed: 16 }
    ];
    faceZ(-7, 7, 0, 7.15, 7, 1, MAT.plaster, frontOps, 0.36);
    faceZ(-7, 7, 0, 7.15, 6.55, -1, MAT.plaster, frontOps, 0.36);
    for (i = 0; i < frontOps.length; i++) {
      var o = frontOps[i];
      if (o.kind === 'win') {
        windowZ(o, 7, 6.55, 1, o.seed, { room: true, missing: 0.13 });
        shutterZ(o, 7, 1, MAT.wood, true, o.seed, 0.86 + hash2i(o.seed, 1, 1) * 0.22);
        shutterZ(o, 7, 1, MAT.wood, false, o.seed + 7, 0.82 + hash2i(o.seed, 2, 1) * 0.24);
      } else if (o.kind === 'door') {
        doorTrimZ(o, 7, 6.55, 1, MAT.trim);
        // door leaf torn off its hinges, standing against the vestibule wall
        var dx = -1.045, dz0 = 4.62, dz1 = 6.48, dy0 = 0.60, dy1 = 2.52;
        boxM(dx - 0.045, dy0, dz0, dx, dy1, dz1, MAT.wood, 1.2, 63);
        // two raised fields on the visible face
        (function leafPanels() {
          var xf = dx - 0.046, pw = 0.028;
          var pz0 = dz0 + 0.14, pz1 = dz1 - 0.14;
          var pyA = dy0 + 0.14, pyB = dy0 + 0.92;
          var pyC = dy0 + 1.02, pyD = dy1 - 0.14;
          var bands = [[pz0, pz1, pyA, pyB], [pz0, pz1, pyC, pyD]];
          for (var bp = 0; bp < 2; bp++) {
            var b = bands[bp];
            quadN([xf, b[2], b[0]], [xf, b[2], b[1]], [xf, b[2] + pw, b[1]], [xf, b[2] + pw, b[0]], -1, 0, 0, MAT.trim, 1.2, 1);
            quadN([xf, b[3] - pw, b[0]], [xf, b[3] - pw, b[1]], [xf, b[3], b[1]], [xf, b[3], b[0]], -1, 0, 0, MAT.trim, 1.2, 1);
            quadN([xf, b[2], b[0]], [xf, b[2], b[0] + pw], [xf, b[3], b[0] + pw], [xf, b[3], b[0]], -1, 0, 0, MAT.trim, 1.2, 1);
            quadN([xf, b[2], b[1] - pw], [xf, b[2], b[1]], [xf, b[3], b[1]], [xf, b[3], b[1] - pw], -1, 0, 0, MAT.trim, 1.2, 1);
          }
        }());
        // threshold stone
        boxM(-0.72, 0.48, 6.52, 0.72, 0.58, 6.98, MAT.sill, 2, 63);
      }
    }
    // rusticated base + cornices
    faceZ(-7, 7, -1.4, 0.98, 7.012, 1, MAT.brick, [], 0.3);
    boxM(-7.12, 3.66, 6.98, 7.12, 3.82, 7.14, MAT.plaster, 2, 63);
    boxM(-7.16, 6.98, 6.94, 7.16, 7.18, 7.16, MAT.plaster, 2, 63);
    // pilasters and quoins break the 14 m plane into bays
    pilasterZ(-6.14, 7, 0.98, 6.96, 1, MAT.plaster, 0.26, 0.055);
    pilasterZ(-3.02, 7, 0.98, 6.96, 1, MAT.plaster, 0.26, 0.055);
    pilasterZ(3.02, 7, 0.98, 6.96, 1, MAT.plaster, 0.26, 0.055);
    pilasterZ(6.14, 7, 0.98, 6.96, 1, MAT.plaster, 0.26, 0.055);
    for (i = 0; i < 13; i++) {
      var qy = 1.02 + i * 0.47, qw = 0.32 + (i % 2) * 0.10;
      boxM(-7.02, qy, 6.97, -7.02 + qw, qy + 0.40, 7.075, MAT.brick, 1.8, 63);
      boxM(7.02 - qw, qy, 6.97, 7.02, qy + 0.40, 7.075, MAT.brick, 1.8, 63);
    }
    // pediment over the doorway
    var px0 = -2.3, px1 = 2.3, py0 = 7.15, pzy = 7.02, py1 = 9.15;
    quadN([px0, py0, pzy], [px1, py0, pzy], [0, py1, pzy], [0, py1, pzy], 0, 0, 1, MAT.plaster, 0.36, 1);
    quadN([px1, py0, pzy], [px0, py0, pzy], [0, py1, pzy], [0, py1, pzy], 0, 0, -1, MAT.plaster, 0.36, 1);
    // pediment moulding
    quad([px0, py0, pzy + 0.05], [0, py1 + 0.14, pzy + 0.05], [0, py1 + 0.04, pzy], [px0, py0, pzy], MAT.plaster);
    quad([0, py1 + 0.14, pzy + 0.05], [px1, py0, pzy + 0.05], [px1, py0, pzy], [0, py1 + 0.04, pzy], MAT.plaster);

    /* back wall */
    var backOps = [
      { x0: -4.3, x1: -3.1, y0: 0.55, y1: 2.5, kind: 'door' },
      { x0: -1.9, x1: -0.6, y0: 1.15, y1: 2.8, kind: 'win', seed: 21 },
      { x0: 2.4, x1: 3.7, y0: 1.15, y1: 2.8, kind: 'win', seed: 22 },
      { x0: -5.3, x1: -4.1, y0: 4.35, y1: 6.0, kind: 'win', seed: 23 },
      { x0: 4.1, x1: 5.3, y0: 4.35, y1: 6.0, kind: 'win', seed: 24 }
    ];
    faceZ(-7, 7, 0, 7.15, -20, -1, MAT.plaster, backOps, 0.36);
    faceZ(-7, 7, 0, 7.15, -19.55, 1, MAT.paper, backOps, 0.36);
    for (i = 0; i < backOps.length; i++) {
      var bo = backOps[i];
      if (bo.kind === 'win') windowZ(bo, -20, -19.55, -1, bo.seed, { room: true, missing: 0.17 });
      else doorTrimZ(bo, -20, -19.55, -1, MAT.trim);
    }
    faceZ(-7, 7, -1.4, 0.98, -19.99, -1, MAT.brick, [], 0.3);

    /* west wall */
    var westOps = [
      { z0: -17.4, z1: -16.0, y0: 1.2, y1: 2.9, kind: 'win', seed: 31 },
      { z0: -14.2, z1: -12.8, y0: 1.2, y1: 2.9, kind: 'win', seed: 32 },
      { z0: -7.2, z1: -5.8, y0: 1.7, y1: 3.0, kind: 'win', seed: 33 },
      { z0: -1.8, z1: -0.4, y0: 1.5, y1: 2.7, kind: 'win', seed: 34 },
      { z0: -3.0, z1: -1.8, y0: 4.35, y1: 6.0, kind: 'win', seed: 35 },
      { z0: 2.0, z1: 3.2, y0: 4.35, y1: 6.0, kind: 'win', seed: 36 }
    ];
    faceX(-20, 7, 0, 7.15, -7, -1, MAT.plaster, westOps, 0.36);
    faceX(-20, 7, 0, 7.15, -6.55, 1, MAT.paper, westOps, 0.36);
    for (i = 0; i < westOps.length; i++) {
      var wo = westOps[i];
      windowX(wo, -7, -6.55, -1, wo.seed, { room: true, missing: 0.18 });
    }
    faceX(-20, 7, -1.4, 0.98, -6.99, -1, MAT.brick, [], 0.3);

    /* east wall */
    var eastOps = [
      { z0: -16.2, z1: -14.8, y0: 1.2, y1: 2.9, kind: 'win', seed: 41 },
      { z0: -8.0, z1: -6.6, y0: 4.6, y1: 6.2, kind: 'win', seed: 42 },
      { z0: -4.0, z1: -2.8, y0: 4.35, y1: 6.0, kind: 'win', seed: 43 },
      { z0: 1.6, z1: 2.8, y0: 4.35, y1: 6.0, kind: 'win', seed: 44 }
    ];
    faceX(-20, 7, 0, 7.15, 7, 1, MAT.plaster, eastOps, 0.36);
    faceX(-20, 7, 0, 7.15, 6.55, -1, MAT.paper, eastOps, 0.36);
    for (i = 0; i < eastOps.length; i++) {
      windowX(eastOps[i], 7, 6.55, 1, eastOps[i].seed, { room: true, missing: 0.22 });
    }
    faceX(-20, 7, -1.4, 0.98, 6.99, 1, MAT.brick, [], 0.3);

    /* hall / corridor partition at z=2.75..2.95 */
    var partOps = [
      { x0: -1.1, x1: 1.1, y0: 0, y1: 2.9, kind: 'arch' },
      { x0: -5.4, x1: -4.3, y0: 0, y1: 2.3, kind: 'door' }
    ];
    faceZ(-6.55, 6.55, 0, 4.2, 2.95, 1, MAT.plaster, partOps, 0.4);
    faceZ(-6.55, 6.55, 0, 4.2, 2.75, -1, MAT.paper, partOps, 0.4);
    for (i = 0; i < partOps.length; i++) revealsZ(partOps[i], 2.95, 2.75, MAT.plaster);
    for (i = 0; i < partOps.length; i++) {
      architraveZ(partOps[i], 2.95, 1, MAT.trim);
      architraveZ(partOps[i], 2.75, -1, MAT.trim);
    }

    /* corridor walls */
    var corrOpsR = [{ z0: -8.6, z1: -3.4, y0: 0, y1: 2.9, kind: 'arch' }];
    var corrOpsL = [{ z0: -2.2, z1: -1.1, y0: 0, y1: 2.35, kind: 'door' }];
    faceX(-10.8, 2.75, 0, 3.3, 1.13, -1, MAT.paper, corrOpsR, 0.38);
    faceX(-10.8, 2.75, 0, 3.3, 1.35, 1, MAT.plaster, corrOpsR, 0.38);
    for (i = 0; i < corrOpsR.length; i++) {
      var co = corrOpsR[i];
      // reveal between x=1.13 and 1.35
      quadN([1.13, co.y0, co.z0], [1.35, co.y0, co.z0], [1.35, co.y1, co.z0], [1.13, co.y1, co.z0], 0, 0, 1, MAT.plaster, 0.4, 1);
      quadN([1.35, co.y0, co.z1], [1.13, co.y0, co.z1], [1.13, co.y1, co.z1], [1.35, co.y1, co.z1], 0, 0, -1, MAT.plaster, 0.4, 1);
      quadN([1.13, co.y1, co.z0], [1.13, co.y1, co.z1], [1.35, co.y1, co.z1], [1.35, co.y1, co.z0], 0, -1, 0, MAT.plaster, 0.4, 1);
      architraveX(co, 1.13, -1, MAT.trim);
      architraveX(co, 1.35, 1, MAT.trim);
    }
    faceX(-10.8, 2.75, 0, 3.3, -1.13, 1, MAT.plaster2, corrOpsL, 0.38);
    faceX(-10.8, 2.75, 0, 3.3, -1.35, -1, MAT.plaster, corrOpsL, 0.38);
    for (i = 0; i < corrOpsL.length; i++) {
      var cl = corrOpsL[i];
      quadN([-1.35, cl.y0, cl.z0], [-1.13, cl.y0, cl.z0], [-1.13, cl.y1, cl.z0], [-1.35, cl.y1, cl.z0], 0, 0, 1, MAT.plaster, 0.4, 1);
      quadN([-1.13, cl.y0, cl.z1], [-1.35, cl.y0, cl.z1], [-1.35, cl.y1, cl.z1], [-1.13, cl.y1, cl.z1], 0, 0, -1, MAT.plaster, 0.4, 1);
      architraveX(cl, -1.13, 1, MAT.trim);
      architraveX(cl, -1.35, -1, MAT.trim);
    }
    /* side room walls */

    /* back room / corridor partition openings (declared before joinery) */
    var backPartOps = [
      { x0: -1.1, x1: 1.1, y0: 0, y1: 2.9, kind: 'arch' },
      { x0: 3.6, x1: 4.8, y0: 0, y1: 2.4, kind: 'door' }
    ];

    /* ── interior joinery: skirting, picture rails, cornices, pilasters ── */
    (function interiorJoinery() {
      var sk = [0, 0.155], pr = [2.58, 2.652], pr2 = [2.40, 2.47];
      // hall perimeter
      bandZ(-6.55, 6.55, 6.55, -1, sk[0], sk[1], 0.030, MAT.trim, frontOps);
      bandZ(-6.55, 6.55, 6.55, -1, pr[0], pr[1], 0.026, MAT.trim, frontOps);
      bandZ(-6.55, 6.55, 2.95, 1, sk[0], sk[1], 0.030, MAT.trim, partOps);
      bandZ(-6.55, 6.55, 2.95, 1, pr[0], pr[1], 0.026, MAT.trim, partOps);
      bandX(2.95, 6.55, -6.55, 1, sk[0], sk[1], 0.030, MAT.trim, []);
      bandX(2.95, 6.55, -6.55, 1, pr[0], pr[1], 0.026, MAT.trim, []);
      bandX(2.95, 6.55, 6.55, -1, sk[0], sk[1], 0.030, MAT.trim, []);
      bandX(2.95, 6.55, 6.55, -1, pr[0], pr[1], 0.026, MAT.trim, []);
      coveZ(-6.55, 6.55, 6.55, -1, 4.20, MAT.ceil);
      coveZ(-6.55, 6.55, 2.95, 1, 4.20, MAT.ceil);
      coveX(2.95, 6.55, -6.55, 1, 4.20, MAT.ceil);
      coveX(2.95, 6.55, 6.55, -1, 4.20, MAT.ceil);
      // back room perimeter
      bandZ(-6.55, 6.55, -19.55, 1, sk[0], sk[1], 0.030, MAT.trim, backOps);
      bandZ(-6.55, 6.55, -19.55, 1, pr[0], pr[1], 0.026, MAT.trim, backOps);
      bandZ(-6.55, 6.55, -11.0, -1, sk[0], sk[1], 0.030, MAT.trim, backPartOps);
      bandZ(-6.55, 6.55, -11.0, -1, pr[0], pr[1], 0.026, MAT.trim, backPartOps);
      bandX(-19.55, -11.0, -6.55, 1, sk[0], sk[1], 0.030, MAT.trim, westOps);
      bandX(-19.55, -11.0, -6.55, 1, pr[0], pr[1], 0.026, MAT.trim, westOps);
      bandX(-19.55, -11.0, 6.55, -1, sk[0], sk[1], 0.030, MAT.trim, eastOps);
      bandX(-19.55, -11.0, 6.55, -1, pr[0], pr[1], 0.026, MAT.trim, eastOps);
      coveZ(-6.55, 6.55, -19.55, 1, 3.90, MAT.ceil);
      coveZ(-6.55, 6.55, -11.0, -1, 3.90, MAT.ceil);
      coveX(-19.55, -11.0, -6.55, 1, 3.90, MAT.ceil);
      coveX(-19.55, -11.0, 6.55, -1, 3.90, MAT.ceil);
      // corridor and back-corridor walls
      bandX(-10.8, 2.75, 1.13, -1, sk[0], sk[1], 0.028, MAT.trim, corrOpsR);
      bandX(-10.8, 2.75, 1.13, -1, pr2[0], pr2[1], 0.024, MAT.trim, corrOpsR);
      bandX(-10.8, 2.75, -1.13, 1, sk[0], sk[1], 0.028, MAT.trim, corrOpsL);
      bandX(-10.8, 2.75, -1.13, 1, pr2[0], pr2[1], 0.024, MAT.trim, corrOpsL);
      coveX(-10.8, 2.75, 1.13, -1, 3.30, MAT.ceil);
      coveX(-10.8, 2.75, -1.13, 1, 3.30, MAT.ceil);
      // stair hall
      bandX(-10.8, -3.0, 1.35, 1, sk[0], sk[1], 0.028, MAT.trim, []);
      bandX(-10.8, -3.0, 6.55, -1, sk[0], sk[1], 0.028, MAT.trim, eastOps);
      bandZ(1.35, 6.55, -10.8, 1, sk[0], sk[1], 0.028, MAT.trim, backPartOps);
      // pilasters: no wall runs more than about three metres unbroken
      pilasterZ(-3.25, 2.95, 0.16, 3.94, 1, MAT.trim, 0.20, 0.034);
      pilasterZ(3.25, 2.95, 0.16, 3.94, 1, MAT.trim, 0.20, 0.034);
      pilasterZ(-3.35, 6.55, 0.16, 3.94, -1, MAT.trim, 0.20, 0.034);
      pilasterZ(3.35, 6.55, 0.16, 3.94, -1, MAT.trim, 0.20, 0.034);
      pilasterZ(-3.25, -11.0, 0.16, 3.60, -1, MAT.trim, 0.20, 0.034);
      pilasterZ(3.25, -11.0, 0.16, 3.60, -1, MAT.trim, 0.20, 0.034);
      pilasterZ(-3.6, -19.55, 0.16, 3.60, 1, MAT.trim, 0.20, 0.034);
      pilasterZ(3.6, -19.55, 0.16, 3.60, 1, MAT.trim, 0.20, 0.034);
      var cpz = [-9.55, -6.95, -4.35, -0.35, 1.9];
      for (var ci = 0; ci < cpz.length; ci++) {
        pilasterX(cpz[ci], 1.13, 0.16, 3.16, -1, MAT.trim, 0.15, 0.030);
        pilasterX(cpz[ci], -1.13, 0.16, 3.16, 1, MAT.trim, 0.15, 0.030);
      }
      // ceiling beams
      var bz;
      for (bz = 3.62; bz < 6.3; bz += 1.12) {
        boxM(-6.55, 4.02, bz - 0.075, 6.55, 4.20, bz + 0.075, MAT.wood, 1.4, 63);
        quadN([-6.55, 4.196, bz - 0.125], [6.55, 4.196, bz - 0.125], [6.55, 4.196, bz - 0.073], [-6.55, 4.196, bz - 0.073], 0, -1, 0, MAT.dark, 1, 1);
        quadN([-6.55, 4.196, bz + 0.073], [6.55, 4.196, bz + 0.073], [6.55, 4.196, bz + 0.125], [-6.55, 4.196, bz + 0.125], 0, -1, 0, MAT.dark, 1, 1);
      }
      for (bz = -18.7; bz < -11.6; bz += 1.55) {
        boxM(-6.55, 3.72, bz - 0.075, 6.55, 3.90, bz + 0.075, MAT.wood, 1.4, 63);
        quadN([-6.55, 3.896, bz - 0.125], [6.55, 3.896, bz - 0.125], [6.55, 3.896, bz - 0.073], [-6.55, 3.896, bz - 0.073], 0, -1, 0, MAT.dark, 1, 1);
        quadN([-6.55, 3.896, bz + 0.073], [6.55, 3.896, bz + 0.073], [6.55, 3.896, bz + 0.125], [-6.55, 3.896, bz + 0.125], 0, -1, 0, MAT.dark, 1, 1);
      }
      for (bz = -9.0; bz < 2.2; bz += 2.35) {
        boxM(-1.13, 3.16, bz - 0.06, 1.13, 3.30, bz + 0.06, MAT.wood, 1.4, 63);
        quadN([-1.13, 3.296, bz - 0.100], [1.13, 3.296, bz - 0.100], [1.13, 3.296, bz - 0.058], [-1.13, 3.296, bz - 0.058], 0, -1, 0, MAT.dark, 1, 1);
        quadN([-1.13, 3.296, bz + 0.058], [1.13, 3.296, bz + 0.058], [1.13, 3.296, bz + 0.100], [-1.13, 3.296, bz + 0.100], 0, -1, 0, MAT.dark, 1, 1);
      }
    }());

    /* back room / corridor partition at z=-11 .. -10.8 */
    faceZ(-6.55, 6.55, 0, 3.9, -10.8, 1, MAT.paper, backPartOps, 0.4);
    faceZ(-6.55, 6.55, 0, 3.9, -11.0, -1, MAT.paper, backPartOps, 0.4);
    for (i = 0; i < backPartOps.length; i++) revealsZ(backPartOps[i], -10.8, -11.0, MAT.plaster);
    for (i = 0; i < backPartOps.length; i++) {
      architraveZ(backPartOps[i], -10.8, 1, MAT.trim);
      architraveZ(backPartOps[i], -11.0, -1, MAT.trim);
    }

    /* ceilings */
    function ceilZ(x0, x1, z0, z1, y, m, holes) {
      var xs = [x0, x1], zs = [z0, z1], a, b;
      for (a = 0; a < holes.length; a++) { xs.push(holes[a].x0, holes[a].x1); zs.push(holes[a].z0, holes[a].z1); }
      xs = uniqSorted(xs); zs = uniqSorted(zs);
      for (b = 0; b < zs.length - 1; b++) for (a = 0; a < xs.length - 1; a++) {
        var mx = (xs[a] + xs[a + 1]) * 0.5, mz = (zs[b] + zs[b + 1]) * 0.5, skip = false;
        for (var q = 0; q < holes.length; q++) {
          var H = holes[q];
          if (mx > H.x0 + 0.01 && mx < H.x1 - 0.01 && mz > H.z0 + 0.01 && mz < H.z1 - 0.01) { skip = true; break; }
        }
        if (skip) continue;
        quadN([xs[a], y, zs[b]], [xs[a + 1], y, zs[b]], [xs[a + 1], y, zs[b + 1]], [xs[a], y, zs[b + 1]], 0, -1, 0, m, 0.4, 1);
      }
    }
    ceilZ(-6.55, 6.55, 2.95, 7, 4.2, MAT.ceil, []);
    ceilZ(-1.1, 1.1, -10.8, 2.75, 3.3, MAT.ceil, []);
    ceilZ(-6.55, 6.55, -19.55, -11.0, 3.9, MAT.ceil, [{ x0: 0.5, x1: 1.7, z0: -17.0, z1: -15.8 }]);
    ceilZ(-6.55, -1.35, -10.8, 2.75, 3.3, MAT.ceil, []);
    // ceiling hole support / torn edges
    boxM(0.42, 3.86, -17.1, 0.55, 4.0, -15.7, MAT.wood, 2, 63);
    boxM(1.65, 3.86, -17.1, 1.78, 4.0, -15.7, MAT.wood, 2, 63);
    boxM(0.42, 3.86, -17.12, 1.78, 4.0, -17.0, MAT.wood, 2, 63);
    boxM(0.42, 3.86, -15.82, 1.78, 4.0, -15.7, MAT.wood, 2, 63);

    /* floors */
    function floorY(x0, x1, z0, z1, y, m) {
      quadN([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], 0, 1, 0, m, 0.32, 1);
    }
    floorY(-6.55, 6.55, 2.75, 6.55, 0.02, MAT.floor);
    floorY(-1.35, 1.35, -10.8, 2.75, 0.02, MAT.floor);
    floorY(-6.55, 6.55, -19.55, -11.0, 0.02, MAT.floor);
    floorY(-6.55, -1.35, -10.8, 2.75, 0.02, MAT.floor);
    floorY(1.35, 6.55, -10.8, -3.0, 0.02, MAT.floor);

    /* staircase */
    var stX0 = 3.95, stX1 = 5.3, stZ = -4.15, stepD = 0.39, stepH = 0.19;
    for (k = 0; k < 14; k++) {
      var zz = stZ - k * stepD, top = (k + 1) * stepH;
      boxM(stX0, 0, zz - stepD, stX1, top, zz, MAT.floor, 1.1, 63);
      // tread lip
      if (k < 13) boxM(stX0, top - 0.02, zz - stepD, stX1, top + 0.012, zz - stepD + 0.05, MAT.wood, 1.4, 63);
    }
    // landing
    boxM(stX0, 0, -10.1, stX1, 2.72, stZ - 14 * stepD, MAT.floor, 1.1, 63);
    // banister posts and rail on the open side
    for (k = 0; k < 8; k++) {
      var bz = stZ - 0.3 - k * 0.72;
      var by = clamp((stZ - bz) / stepD, 0, 14) * stepH * 0.5;
      boxM(stX0 - 0.06, by, bz - 0.03, stX0 + 0.01, by + 0.98, bz + 0.03, MAT.wood, 2, 63);
    }
    // rail: split into segments following the slope
    for (k = 0; k < 9; k++) {
      var az = stZ - k * 0.72, ay = clamp((stZ - az) / stepD, 0, 14) * stepH + 0.98;
      var bz2 = az - 0.74, by2 = clamp((stZ - bz2) / stepD, 0, 14) * stepH + 0.98;
      quadN([stX0 - 0.075, ay, az], [stX0 - 0.02, ay + 0.02, az], [stX0 - 0.02, by2 + 0.02, bz2], [stX0 - 0.075, by2, bz2], 1, 0.2, 0, MAT.wood, 1.4, 1);
      quadN([stX0 - 0.02, ay + 0.02, az], [stX0 - 0.075, ay, az], [stX0 - 0.075, by2, bz2], [stX0 - 0.02, by2 + 0.02, bz2], -1, -0.2, 0, MAT.wood, 1.4, 1);
      quadN([stX0 - 0.02, ay + 0.02, az], [stX0 - 0.02, by2 + 0.02, bz2], [stX0 - 0.075, by2, bz2], [stX0 - 0.075, ay, az], 0, 1, 0, MAT.wood, 1.4, 1);
    }

    /* roof */
    function roofPoint(x, z) {
      var y;
      if (z >= HOUSE.ridgeZ) y = HOUSE.roofY + (HOUSE.ridgeY - HOUSE.roofY) * (HOUSE.z1 - z) / (HOUSE.z1 - HOUSE.ridgeZ);
      else y = HOUSE.roofY + (HOUSE.ridgeY - HOUSE.roofY) * (z - HOUSE.z0) / (HOUSE.ridgeZ - HOUSE.z0);
      return y;
    }
    var roofCells = 52, rx0 = -7.24, rx1 = 7.24, rz0 = -20.24, rz1 = 7.24;
    var rxs = [], rzs = [];
    for (i = 0; i <= roofCells; i++) {
      rxs.push(lerp(rx0, rx1, i / roofCells));
      rzs.push(lerp(rz0, rz1, i / roofCells));
    }
    for (var jz = 0; jz < rzs.length - 1; jz++) {
      for (var ix = 0; ix < rxs.length - 1; ix++) {
        var qx0 = rxs[ix], qx1 = rxs[ix + 1], qz0 = rzs[jz], qz1 = rzs[jz + 1];
        var cxq = (qx0 + qx1) * 0.5, czq = (qz0 + qz1) * 0.5;
        var inHole = insideRoofHole(cxq, czq);
        if (inHole) continue;
        var y00 = roofPoint(qx0, qz0), y10 = roofPoint(qx1, qz0), y11 = roofPoint(qx1, qz1), y01 = roofPoint(qx0, qz1);
        var sag = 0.02 * Math.sin(qx0 * 2.1 + qz0 * 1.7) + 0.015 * Math.sin(qx0 * 5.3);
        // top surface
        quadN([qx0, y00 + sag, qz0], [qx1, y10 + sag, qz0], [qx1, y11 + sag, qz1], [qx0, y01 + sag, qz1], 0, 1, 0, MAT.roof, 0.75, 1);
        // underside
        quadN([qx0, y00 - 0.09, qz0], [qx0, y01 - 0.09, qz1], [qx1, y11 - 0.09, qz1], [qx1, y10 - 0.09, qz0], 0, -1, 0, MAT.roof, 0.75, 1);
      }
    }
    // gable walls: the side walls rise to the roof underside, eroded at the top
    (function gableWalls() {
      var segs = 54, z0 = -20.3, z1 = 7.3;
      for (var g = 0; g < segs; g++) {
        var za = lerp(z0, z1, g / segs), zb = lerp(z0, z1, (g + 1) / segs);
        var zm = (za + zb) * 0.5;
        var top = roofPoint(0, zm) - 0.03;
        if (top < 7.10) continue;
        var er = hash2i(g, 2, 231);
        var yTop = top;
        if (er < 0.085) yTop = 7.10 + (top - 7.10) * (0.25 + hash2i(g, 3, 232) * 0.45);
        var yb = 6.985;
        // inner faces (into the rooms)
        quadN([6.55, yb, za], [6.55, yb, zb], [6.55, yTop, zb], [6.55, yTop, za], -1, 0, 0, MAT.plaster, 1.0, 1);
        quadN([-6.55, yb, za], [-6.55, yb, zb], [-6.55, yTop, zb], [-6.55, yTop, za], 1, 0, 0, MAT.plaster, 1.0, 1);
        // outer faces
        quadN([7.0, yb, za], [7.0, yb, zb], [7.0, yTop, zb], [7.0, yTop, za], 1, 0, 0, MAT.plaster, 1.0, 1);
        quadN([-7.0, yb, za], [-7.0, yb, zb], [-7.0, yTop, zb], [-7.0, yTop, za], -1, 0, 0, MAT.plaster, 1.0, 1);
        // wall head
        quadN([6.55, yTop, za], [6.55, yTop, zb], [7.0, yTop, zb], [7.0, yTop, za], 0, 1, 0, MAT.plaster, 1.0, 1);
        quadN([-7.0, yTop, za], [-7.0, yTop, zb], [-6.55, yTop, zb], [-6.55, yTop, za], 0, 1, 0, MAT.plaster, 1.0, 1);
      }
    }());
    // fascia boards and eave plates: no sky between wall head and roof
    boxM(-7.4, 7.02, 7.28, 7.4, 7.24, 7.4, MAT.wood, 2, 63);
    boxM(-7.4, 7.02, -20.4, 7.4, 7.24, -20.28, MAT.wood, 2, 63);
    (function eavePlates() {
      NO_SHADOW = 1;
      var zA, yU, yL;
      for (i = 0; i < 14; i++) {
        zA = -19.9 + i * 1.95;
        yU = roofPoint(-6.85, zA + 0.975) - 0.06;
        yL = yU - 0.28;
        boxM(-7.02, yL, zA, -6.86, yU, zA + 1.96, MAT.wood, 2.4, 63);
        yU = roofPoint(6.85, zA + 0.975) - 0.06;
        yL = yU - 0.28;
        boxM(6.86, yL, zA, 7.02, yU, zA + 1.96, MAT.wood, 2.4, 63);
      }
      boxM(-7.0, 7.02, 6.9, 7.0, roofPoint(0, 6.9) + 0.08, 7.24, MAT.wood, 2, 63);
      boxM(-7.0, 7.02, -20.22, 7.0, roofPoint(0, -19.9) + 0.08, -19.90, MAT.wood, 2, 63);
      NO_SHADOW = 0;
    }());
    // the opening: a torn, wavy void fringed with splintered boards and broken
    // rafter ends. No straight frame, no rectangular rim, no regular rake.
    (function brokenHole() {
      // a real broken plank, lying just under the roof skin
      function tornBoard(ang, grow, len, hw) {
        var p = holeRim(ang, grow);
        var ca = Math.cos(ang), sa = Math.sin(ang);
        // inward with a little tangential wander, like a splintered tear
        var inA = ang + Math.PI + (hash2i((ang * 97) | 0, 3, 241) - 0.5) * 0.55;
        var ica = Math.cos(inA), isa = Math.sin(inA);
        var bx = p[0] - ca * 0.06, bz = p[1] - sa * 0.06;
        var tx = bx + ica * len, tz = bz + isa * len;
        var y = roofPoint(bx, bz) - 0.035 - hash2i((ang * 61) | 0, 4, 242) * 0.06;
        var th = 0.035 + hash2i((ang * 43) | 0, 5, 243) * 0.055;
        var px = -isa * hw, pz = ica * hw;
        var taper = 0.28 + hash2i((ang * 31) | 0, 6, 244) * 0.48;
        var tpx = -isa * hw * taper, tpz = ica * hw * taper;
        var tipY = y - 0.045 - hash2i((ang * 23) | 0, 7, 245) * 0.06;
        // underside, top, broken tip and two long cheeks
        quadN([bx - px, y - th, bz - pz], [bx + px, y - th, bz + pz],
              [tx + tpx, tipY - th, tz + tpz], [tx - tpx, tipY - th, tz - tpz], 0, -1, 0, MAT.wood, 1.2, 1);
        quadN([bx - px, y, bz - pz], [bx + px, y, bz + pz],
              [tx + tpx, tipY, tz + tpz], [tx - tpx, tipY, tz - tpz], 0, 1, 0, MAT.wood, 1.2, 1);
        quadN([tx - tpx, tipY - th, tz - tpz], [tx + tpx, tipY - th, tz + tpz],
              [tx + tpx, tipY, tz + tpz], [tx - tpx, tipY, tz - tpz], ica, 0, isa, MAT.wood, 1.2, 1);
        quadN([bx - px, y - th, bz - pz], [tx - tpx, tipY - th, tz - tpz],
              [tx - tpx, tipY, tz - tpz], [bx - px, y, bz - pz], -isa, 0, ica, MAT.wood, 1.2, 1);
        quadN([bx + px, y - th, bz + pz], [tx + tpx, tipY - th, tz + tpz],
              [tx + tpx, tipY, tz + tpz], [bx + px, y, bz + pz], isa, 0, -ica, MAT.wood, 1.2, 1);
      }
      NO_SHADOW = 1;
      for (var tb = 0; tb < 17; tb++) {
        var a = (tb + 0.10 + hash2i(tb, 1, 246) * 0.80) * (Math.PI * 2 / 17);
        if (hash2i(tb, 2, 247) < 0.20) continue;
        var ln = 0.10 + Math.pow(hash2i(tb, 3, 248), 1.8) * 0.62;
        var hw = 0.045 + hash2i(tb, 4, 249) * 0.13;
        tornBoard(a, 0.035 + hash2i(tb, 5, 250) * 0.035, ln, hw);
      }
      // a few longer boards still rooted in the roof, folding into the void
      var loose = [0.55, 1.55, 2.95, 4.05, 5.35];
      for (var tb2 = 0; tb2 < loose.length; tb2++) {
        var a2 = loose[tb2] + hash2i(tb2, 7, 251) * 0.28;
        tornBoard(a2, 0.055, 0.42 + hash2i(tb2, 8, 252) * 0.38, 0.075 + hash2i(tb2, 9, 253) * 0.09);
      }
      NO_SHADOW = 0;
      // broken rafter ends: where a rafter meets the void it is snapped off at
      // a different length and thickness on each run, so the silhouette varies
      var cutX = [3.06, 4.29, 5.52];
      for (var ci = 0; ci < cutX.length; ci++) {
        var bxr = cutX[ci];
        var first = -99, last = -99;
        for (var zz = -9.7; zz <= -4.3; zz += 0.04) {
          if (insideRoofHole(bxr, zz)) { if (first < -90) first = zz; last = zz; }
        }
        if (first < -90) continue;
        var w = 0.135 + hash2i(ci, 1, 261) * 0.065;
        var d = 0.17 + hash2i(ci, 2, 262) * 0.08;
        var lenF = 0.16 + hash2i(ci, 3, 263) * 0.34;
        var lenB = 0.14 + hash2i(ci, 4, 264) * 0.30;
        var yF = roofPoint(bxr, first) - 0.145;
        var yB = roofPoint(bxr, last) - 0.145;
        if (ci !== 2) beamAlong(bxr + (hash2i(ci, 5, 265) - 0.5) * 0.05, last, last - lenB, yB, yB + 0.03, w, d, MAT.wood);
        if (ci !== 0) beamAlong(bxr + (hash2i(ci, 6, 266) - 0.5) * 0.05, first, first + lenF, yF, yF - 0.02, w * 0.92, d * 0.9, MAT.wood);
      }
    }());

    // rafters: two runs to the ridge, each a real beam with four faces
    function beamAlong(xc, zA, zB, yA, yB, w, d, m) {
      var hw = w * 0.5;
      quadN([xc - hw, yA, zA], [xc + hw, yA, zA], [xc + hw, yB, zB], [xc - hw, yB, zB], 0, -1, 0, m, 1.4, 1);
      quadN([xc - hw, yA - d, zA], [xc + hw, yA - d, zA], [xc + hw, yB - d, zB], [xc - hw, yB - d, zB], 0, 1, 0, m, 1.4, 1);
      quadN([xc - hw, yA - d, zA], [xc - hw, yA, zA], [xc - hw, yB, zB], [xc - hw, yB - d, zB], -1, 0, 0, m, 1.4, 1);
      quadN([xc + hw, yA - d, zA], [xc + hw, yA, zA], [xc + hw, yB, zB], [xc + hw, yB - d, zB], 1, 0, 0, m, 1.4, 1);
    }
    for (i = 0; i <= 11; i++) {
      var bx = -6.75 + i * 1.23;
      var yFront = roofPoint(bx, 6.9) - 0.16, yRidge = roofPoint(bx, HOUSE.ridgeZ) - 0.16, yBack = roofPoint(bx, -19.9) - 0.16;
      // find where this rafter run disappears into the torn opening
      var fCut = -99, lCut = -99;
      for (var zc = -9.7; zc <= -4.3; zc += 0.04) {
        if (insideRoofHole(bx, zc)) { if (fCut < -90) fCut = zc; lCut = zc; }
      }
      if (fCut < -90) {
        beamAlong(bx, 6.9, HOUSE.ridgeZ, yFront, yRidge, 0.20, 0.30, MAT.wood);
        beamAlong(bx, HOUSE.ridgeZ, -19.9, yRidge, yBack, 0.20, 0.30, MAT.wood);
      } else {
        // continuous runs stop dead at the break; the snapped ends protrude
        var yL = roofPoint(bx, lCut) - 0.16, yF = roofPoint(bx, fCut) - 0.16;
        if (lCut > HOUSE.ridgeZ) {
          beamAlong(bx, 6.9, HOUSE.ridgeZ, yFront, yRidge, 0.20, 0.30, MAT.wood);
          beamAlong(bx, HOUSE.ridgeZ, lCut, yRidge, yL, 0.20, 0.30, MAT.wood);
        } else {
          beamAlong(bx, 6.9, lCut, yFront, yL, 0.20, 0.30, MAT.wood);
        }
        if (fCut < HOUSE.ridgeZ) {
          beamAlong(bx, fCut, HOUSE.ridgeZ, yF, yRidge, 0.20, 0.30, MAT.wood);
          beamAlong(bx, HOUSE.ridgeZ, -19.9, yRidge, yBack, 0.20, 0.30, MAT.wood);
        } else {
          beamAlong(bx, fCut, -19.9, yF, yBack, 0.20, 0.30, MAT.wood);
        }
      }
    }
    // ridge board and purlins
    beamAlong(0, 6.9, -19.9, roofPoint(0, 6.9) - 0.06, roofPoint(0, -19.9) - 0.06, 0.20, 0.26, MAT.wood);
    var purlZ = [5.2, 1.7, -1.9, -4.6, -6.9, -10.5, -14.2, -17.6];
    for (i = 0; i < purlZ.length; i++) {
      var pz0 = purlZ[i];
      var py0 = roofPoint(0, pz0) - 0.36;
      var xCutA = 99, xCutB = -99;
      for (var xc = 0.5; xc <= 6.8; xc += 0.04) {
        if (insideRoofHole(xc, pz0)) { if (xCutA > 90) xCutA = xc; xCutB = xc; }
      }
      if (xCutA > 90) {
        boxM(-6.85, py0 - 0.16, pz0 - 0.075, 6.85, py0, pz0 + 0.075, MAT.wood, 1.4, 63);
      } else {
        // the purlin is snapped either side of the void, with rough ends
        boxM(-6.85, py0 - 0.16, pz0 - 0.075, xCutA - 0.10, py0, pz0 + 0.075, MAT.wood, 1.4, 63);
        boxM(xCutB + 0.10, py0 - 0.16, pz0 - 0.075, 6.85, py0, pz0 + 0.075, MAT.wood, 1.4, 63);
      }
    }
    // collar ties across the ridge, kept clear of the opening
    for (i = 0; i < 4; i++) {
      var cz = -2.6 - i * 3.1;
      var cxa = 99, cxb = -99;
      for (var xk = 0.4; xk <= 6.7; xk += 0.04) {
        if (insideRoofHole(xk, cz)) { if (cxa > 90) cxa = xk; cxb = xk; }
      }
      if (cxa > 90) boxM(-6.8, 6.98, cz - 0.065, 6.8, 7.14, cz + 0.065, MAT.wood, 1.4, 63);
      else {
        boxM(-6.8, 6.98, cz - 0.065, cxa - 0.12, 7.14, cz + 0.065, MAT.wood, 1.4, 63);
        boxM(cxb + 0.12, 6.98, cz - 0.065, 6.8, 7.14, cz + 0.065, MAT.wood, 1.4, 63);
      }
    }
    /* interior sand drifts */
    function sandPatch(x0, x1, z0, z1, cells, fn, us) {
      var n = cells + 1, px = [], pz = [], py = [], i, j;
      var m = us == null ? 0.3 : us;
      for (j = 0; j < n; j++) for (i = 0; i < n; i++) {
        var xx = lerp(x0, x1, i / cells), zz = lerp(z0, z1, j / cells);
        px.push(xx); pz.push(zz); py.push(fn(xx, zz));
      }
      var base = vX.length;
      for (j = 0; j < n; j++) for (i = 0; i < n; i++) {
        var id = j * n + i;
        var iL = Math.max(0, i - 1), iR = Math.min(n - 1, i + 1);
        var jD = Math.max(0, j - 1), jU = Math.min(n - 1, j + 1);
        var dx = (px[j * n + iR] - px[j * n + iL]) / (iR - iL || 1);
        var dz = (pz[jU * n + i] - pz[jD * n + i]) / (jU - jD || 1);
        // gradient
        var gx = (py[j * n + iR] - py[j * n + iL]) / (px[j * n + iR] - px[j * n + iL] || 1);
        var gz = (py[jU * n + i] - py[jD * n + i]) / (pz[jU * n + i] - pz[jD * n + i] || 1);
        var ln = Math.sqrt(gx * gx + 1 + gz * gz);
        vert(px[id], py[id], pz[id], -gx / ln, 1 / ln, -gz / ln, px[id] * m, pz[id] * m);
      }
      for (j = 0; j < cells; j++) for (i = 0; i < cells; i++) {
        var a = base + j * n + i, b = a + 1, c = a + n, d = c + 1;
        if (py[j * n + i] < 0.012 && py[j * n + i + 1] < 0.012 && py[(j + 1) * n + i] < 0.012 && py[(j + 1) * n + i + 1] < 0.012) continue;
        tri(a, b, c, MAT.sand); tri(b, d, c, MAT.sand);
      }
    }
    var zt = function (x, z, a, b) { return smooth((z - a) / (b - a)); };
    // corridor drift against the west wall
    sandPatch(-1.1, -0.35, -10.6, 2.6, 92, function (x, z) {
      var h = 0.58 * smooth((-x - 0.32) / 0.7);
      h *= sstep(-10.6, -9.6, z) * sstep(2.7, 1.8, z);
      return Math.max(0, h);
    }, 0.32);
    // back-room north drift (swallows the door)
    sandPatch(-6.5, 6.5, -19.5, -15.4, 62, function (x, z) {
      var t = clamp((z + 15.4) / 4.1, 0, 1);
      t = t * t;
      var h = 2.05 * t;
      h *= 0.9 + 0.1 * Math.sin(x * 1.7);
        return h;
    }, 0.32);
    // back-room west drift under the windows
    sandPatch(-6.5, -4.7, -18.2, -11.2, 30, function (x, z) {
      var h = 0.55 * smooth((-x - 4.7) / 1.8);
      h *= sstep(-11.2, -12.2, z) * sstep(-18.2, -17.0, z);
      return h;
    }, 0.32);
    // stair hall drift over the lower steps
    sandPatch(3.4, 5.5, -7.2, -3.4, 28, function (x, z) {
      var h = 1.18 * smooth((z + 7.2) / 3.1);
      if (z < -5.0) h = Math.min(h, 0.85);
      return h * sstep(3.3, 3.7, x) * sstep(5.6, 5.2, x);
    }, 0.3);
    // hall sand fan from the door
    sandPatch(-2.6, 2.6, 2.9, 6.6, 34, function (x, z) {
      var r = Math.sqrt(x * x + (z - 5.4) * (z - 5.4) * 0.4);
      var h = 0.30 * Math.exp(-r * r / 3.2);
      return h * sstep(2.9, 3.4, z);
    }, 0.32);

    /* the pour: a ribbon of sand over the sill into the hall */
    (function pour() {
      var NU = 12, NV = 18, i, j;
      var px = [], py = [], pz = [];
      for (j = 0; j <= NV; j++) {
        var v = j / NV;
        var yy = 1.26 * Math.pow(1 - v, 1.35) + 0.02;
        var zz = 6.86 - 2.05 * Math.pow(v, 0.82);
        var wid = 0.58 + 0.42 * Math.pow(v, 0.7);
        for (i = 0; i <= NU; i++) {
          var u = i / NU * 2 - 1;
          var xx = u * wid;
          var bulge = 0.055 * (1 - u * u) * Math.sin(v * 7.2 + u * 2.1) + 0.02 * Math.sin(v * 17 + u * 5);
          px.push(xx); pz.push(zz + bulge * 0.5); py.push(yy + bulge * 0.7);
        }
      }
      var base = vX.length;
      for (j = 0; j <= NV; j++) for (i = 0; i <= NU; i++) {
        var id = j * (NU + 1) + i;
        var iL = Math.max(0, i - 1), iR = Math.min(NU, i + 1);
        var jD = Math.max(0, j - 1), jU = Math.min(NV, j + 1);
        var tx = px[j * (NU + 1) + iR] - px[j * (NU + 1) + iL];
        var ty = py[j * (NU + 1) + iR] - py[j * (NU + 1) + iL];
        var tz = pz[j * (NU + 1) + iR] - pz[j * (NU + 1) + iL];
        var sx = px[jU * (NU + 1) + i] - px[jD * (NU + 1) + i];
        var sy = py[jU * (NU + 1) + i] - py[jD * (NU + 1) + i];
        var sz = pz[jU * (NU + 1) + i] - pz[jD * (NU + 1) + i];
        var nx = ty * sz - tz * sy, ny = tz * sx - tx * sz, nz = tx * sy - ty * sx;
        var ln = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        // make sure it faces the camera side (+Z / +Y)
        if (nz < 0 && ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
        vert(px[id], py[id], pz[id], nx / ln, ny / ln, nz / ln, px[id], j / NV);
      }
      for (j = 0; j < NV; j++) for (i = 0; i < NU; i++) {
        var a = base + j * (NU + 1) + i, b = a + 1, c = a + NU + 1, d = c + 1;
        tri(a, b, c, MAT.pour); tri(b, d, c, MAT.pour);
      }
    }());

    // fallen door leaf in the hall
    quad([1.6, 0.1, 3.4], [2.5, 0.1, 3.9], [2.55, 0.1, 4.8], [1.65, 0.09, 4.3], MAT.wood);
  }
  buildHouse();

  /* ── town ─────────────────────────────────────────────────────────────── */
  var BLD = [];
  function bld(x, z, w, d, h, bur, roof, seed, tint) {
    BLD.push({ x: x, z: z, w: w, d: d, h: h, bur: bur, roof: roof, seed: seed, tint: tint || 0 });
  }
  bld(-28, -12, 13, 15, 5.6, 2.2, 'gable', 101, 0);
  bld(28, -12, 12, 14, 5.2, 1.6, 'flat', 102, 1);
  bld(-56, -12, 14, 16, 6.0, 2.8, 'gable', 103, 0);
  bld(56, -12, 12, 15, 5.4, 2.4, 'flat', 104, 2);
  bld(-84, -12, 13, 14, 5.0, 3.2, 'flat', 105, 1);
  bld(84, -12, 13, 16, 5.8, 2.0, 'gable', 106, 0);
  bld(-28, -40, 12, 16, 5.8, 1.2, 'flat', 107, 2);
  bld(0, -40, 16, 13, 6.2, 2.6, 'gable', 108, 0);
  bld(28, -40, 13, 15, 5.4, 1.8, 'flat', 109, 1);
  bld(56, -40, 12, 14, 5.0, 3.0, 'flat', 110, 0);
  bld(-56, -40, 14, 15, 6.4, 2.0, 'gable', 111, 1);
  bld(-84, -40, 13, 14, 5.2, 3.4, 'flat', 112, 2);
  bld(84, -40, 14, 15, 5.6, 2.6, 'gable', 113, 0);
  bld(-28, -68, 13, 16, 5.2, 2.2, 'flat', 114, 1);
  bld(0, -68, 14, 14, 6.0, 1.2, 'gable', 115, 0);
  bld(28, -68, 12, 15, 5.6, 2.4, 'flat', 116, 2);
  bld(56, -68, 13, 14, 5.2, 3.0, 'flat', 117, 0);
  bld(-56, -68, 13, 15, 5.8, 1.6, 'gable', 118, 1);
  bld(-28, -96, 14, 15, 5.4, 2.8, 'flat', 119, 0);
  bld(0, -96, 13, 14, 5.8, 2.0, 'gable', 120, 2);
  bld(28, -96, 14, 16, 5.0, 3.2, 'flat', 121, 1);
  bld(-56, 16, 12, 14, 5.2, 2.4, 'flat', 122, 0);
  bld(56, 16, 13, 15, 5.6, 1.8, 'gable', 123, 1);
  bld(84, 16, 12, 14, 5.0, 2.6, 'flat', 124, 0);
  bld(-84, -68, 12, 14, 5.4, 3.6, 'flat', 125, 2);
  bld(84, -68, 13, 15, 5.6, 2.2, 'gable', 126, 0);

  function apron(x, z) {
    var h = -1;
    for (var i = 0; i < BLD.length; i++) {
      var b = BLD[i];
      var dx = Math.max(0, Math.abs(x - b.x) - b.w * 0.5);
      var dz = Math.max(0, Math.abs(z - b.z) - b.d * 0.5);
      var dist = Math.sqrt(dx * dx + dz * dz);
      var v = 0.2 + (b.bur - 0.2) * Math.exp(-dist * 0.55);
      if (v > h) h = v;
    }
    // hero house apron: sand tongue at the door
    if (x > -13 && x < 13 && z > 5.5 && z < 17) {
      var t = clamp((z - 6.5) / 8.0, 0, 1);
      var lip = 1.06 + 0.24 * Math.sin(x * 0.45 + 1.2) + 0.16 * Math.cos(x * 1.3);
      lip -= 0.98 * Math.exp(-(x * x) / 2.2);
      lip *= 1 - smooth(t);
      lip += 0.18;
      lip += 1.45 * Math.exp(-Math.pow((x + 10.2) / 3.5, 2)) * (1 - smooth(t));
      if (lip > h) h = lip;
    }
    return h;
  }
  function townH(x, z) { return Math.max(townGround(x, z), apron(x, z)); }

  function addTownBuilding(b) {
    var x0 = b.x - b.w * 0.5, x1 = b.x + b.w * 0.5;
    var z0 = b.z - b.d * 0.5, z1 = b.z + b.d * 0.5;
    var h = b.h;
    var pm = b.tint === 1 ? MAT.plaster2 : b.tint === 2 ? MAT.plaster3 : MAT.plaster;
    var opsF = [], opsB = [], opsL = [], opsR = [];
    var n = 3, i, k;
    for (i = 0; i < n; i++) {
      var fx0 = lerp(x0 + 1.2, x1 - 1.2, (i + 0.5) / n) - 0.58;
      var fx1 = fx0 + 1.16;
      opsF.push({ x0: fx0, x1: fx1, y0: 1.10, y1: 2.52, kind: 'win', seed: b.seed + i });
      opsB.push({ x0: fx0, x1: fx1, y0: 1.10, y1: 2.52, kind: 'win', seed: b.seed + 10 + i });
      var fz0 = lerp(z0 + 1.2, z1 - 1.2, (i + 0.5) / n) - 0.58;
      var fz1 = fz0 + 1.16;
      opsL.push({ z0: fz0, z1: fz1, y0: 1.10, y1: 2.52, kind: 'win', seed: b.seed + 20 + i });
      opsR.push({ z0: fz0, z1: fz1, y0: 1.10, y1: 2.52, kind: 'win', seed: b.seed + 30 + i });
    }
    // one street door per house, offset off centre
    var dx = b.x + (hash2i(b.seed, 31, 8) - 0.5) * b.w * 0.26;
    var doorOp = { x0: dx - 0.50, x1: dx + 0.50, y0: 0.42, y1: 2.38, kind: 'door' };
    opsF.push(doorOp);

    faceZ(x0, x1, 0, h, z1, 1, pm, opsF, 0.38);
    faceZ(x0, x1, 0, h, z0, -1, pm, opsB, 0.38);
    faceX(z0, z1, 0, h, x0, -1, pm, opsL, 0.38);
    faceX(z0, z1, 0, h, x1, 1, pm, opsR, 0.38);

    // windows sit in 0.42 m reveals with sills, architraves and real sashes
    for (i = 0; i < n; i++) {
      windowZ(opsF[i], z1, z1 - 0.42, 1, opsF[i].seed, { missing: 0.20 + hash2i(b.seed, i, 61) * 0.18 });
      windowZ(opsB[i], z0, z0 + 0.42, -1, opsB[i].seed, { missing: 0.24 + hash2i(b.seed, i, 62) * 0.16 });
      windowX(opsL[i], x0, x0 + 0.42, -1, opsL[i].seed, { missing: 0.22 + hash2i(b.seed, i, 63) * 0.16 });
      windowX(opsR[i], x1, x1 - 0.42, 1, opsR[i].seed, { missing: 0.22 + hash2i(b.seed, i, 64) * 0.16 });
    }
    // door: frame, threshold and a shadowed vestibule with sand on its floor
    architraveZ(doorOp, z1, 1, MAT.trim);
    revealsZ(doorOp, z1, z1 - 0.42, pm);
    nicheZ(doorOp, z1 - 0.42, 1);
    boxM(doorOp.x0 - 0.10, 0.34, z1 - 0.02, doorOp.x1 + 0.10, 0.44, z1 + 0.13, MAT.sill, 1.6, 63);

    // stepped plinth and string course
    faceZ(x0, x1, -1.4, 0.58, z1 + 0.012, 1, MAT.brick, [doorOp], 0.32);
    faceZ(x0, x1, -1.4, 0.58, z0 - 0.012, -1, MAT.brick, [], 0.32);
    faceX(z0, z1, -1.4, 0.58, x0 - 0.012, -1, MAT.brick, [], 0.32);
    faceX(z0, z1, -1.4, 0.58, x1 + 0.012, 1, MAT.brick, [], 0.32);
    boxM(x0 - 0.02, 0.55, z1 + 0.006, x1 + 0.02, 0.64, z1 + 0.055, MAT.brick, 1.4, 63);
    boxM(x0 - 0.02, 2.68, z1 + 0.006, x1 + 0.02, 2.77, z1 + 0.050, pm, 1.4, 63);
    boxM(x0 - 0.02, 2.68, z0 - 0.050, x1 + 0.02, 2.77, z0 - 0.006, pm, 1.4, 63);
    boxM(x0 - 0.050, 2.68, z0 - 0.02, x0 - 0.006, 2.77, z1 + 0.02, pm, 1.4, 63);
    boxM(x1 + 0.006, 2.68, z0 - 0.02, x1 + 0.050, 2.77, z1 + 0.02, pm, 1.4, 63);

    // pilasters (skipped where they would cut a window or the door)
    function clearOfOps(px, list, isZ) {
      for (var q = 0; q < list.length; q++) {
        var o = list[q];
        var a = isZ ? o.x0 : o.z0, bb = isZ ? o.x1 : o.z1;
        if (px > a - 0.22 && px < bb + 0.22) return false;
      }
      return true;
    }
    for (k = 0; k < 5; k++) {
      var px = lerp(x0 + 0.25, x1 - 0.25, k / 4);
      if (clearOfOps(px, opsF, true)) {
        pilasterZ(px, z1, 0.64, h - 0.32, 1, pm, 0.22, 0.050);
        pilasterZ(px, z0, 0.64, h - 0.32, -1, pm, 0.22, 0.050);
      }
      var pz = lerp(z0 + 0.25, z1 - 0.25, k / 4);
      if (clearOfOps(pz, opsL, false)) {
        pilasterX(pz, x0, 0.64, h - 0.32, -1, pm, 0.22, 0.050);
        pilasterX(pz, x1, 0.64, h - 0.32, 1, pm, 0.22, 0.050);
      }
    }

    // roof
    if (b.roof === 'flat') {
      quadN([x0 - 0.25, h + 0.02, z1 + 0.25], [x1 + 0.25, h + 0.02, z1 + 0.25], [x1 + 0.25, h + 0.02, z0 - 0.25], [x0 - 0.25, h + 0.02, z0 - 0.25], 0, 1, 0, MAT.roof, 0.6, 1);
      // eroded parapet, made from short runs with missing pieces
      function parRun(ax, az, bx, bz, thickX, thickZ) {
        var len = Math.hypot(bx - ax, bz - az), seg = len / 8;
        for (var q = 0; q < 8; q++) {
          if (q > 0 && q < 7 && hash2i(b.seed, q, 702) < 0.13) continue;
          var t0 = q / 8, t1 = (q + 1) / 8;
          var sx0 = ax + (bx - ax) * t0, sx1 = ax + (bx - ax) * t1;
          var sz0 = az + (bz - az) * t0, sz1 = az + (bz - az) * t1;
          var hh = 0.28 + hash2i(b.seed, q, 703) * 0.46;
          boxM(Math.min(sx0, sx1) - thickX, h, Math.min(sz0, sz1) - thickZ, Math.max(sx0, sx1) + thickX, h + hh, Math.max(sz0, sz1) + thickZ, pm, 1.2, 63);
          boxM(Math.min(sx0, sx1) - thickX - 0.025, h + hh, Math.min(sz0, sz1) - thickZ - 0.025, Math.max(sx0, sx1) + thickX + 0.025, h + hh + 0.055, Math.max(sz0, sz1) + thickZ + 0.025, MAT.sill, 1.2, 63);
        }
      }
      parRun(x0 - 0.28, z1, x1 + 0.28, z1, 0, 0.14);
      parRun(x0 - 0.28, z0, x1 + 0.28, z0, 0, 0.14);
      parRun(x0, z0 + 0.28, x0, z1 - 0.28, 0.14, 0);
      parRun(x1, z0 + 0.28, x1, z1 - 0.28, 0.14, 0);
      // two tall broken fins per flat-roof ruin: gable stubs, flue stacks
      for (k = 0; k < 2; k++) {
        var finH = 0.75 + hash2i(b.seed, k, 705) * 1.05;
        var finL = 0.55 + hash2i(b.seed, k, 706) * 1.45;
        var finX = (k === 0) ? x0 - 0.10 : x1 - 0.10;
        var finZ = lerp(z0 + 0.6, z1 - 0.6, hash2i(b.seed, k, 707));
        boxM(finX, h, finZ - finL * 0.5, finX + 0.30, h + finH, finZ + finL * 0.5, pm, 1.2, 63);
        boxM(finX - 0.03, h + finH, finZ - finL * 0.5, finX + 0.33, h + finH + 0.06, finZ + finL * 0.5, MAT.sill, 1.2, 63);
      }
    } else {
      var ridgeAlongX = b.w >= b.d;
      var ry = h + Math.min(1.9, (ridgeAlongX ? b.d : b.w) * 0.16);
      if (ridgeAlongX) {
        var rz = (z0 + z1) * 0.5;
        quadN([x0 - 0.3, h, z1 + 0.3], [x1 + 0.3, h, z1 + 0.3], [x1 + 0.3, ry, rz], [x0 - 0.3, ry, rz], -0.1, 1, 0.1, MAT.roof, 0.6, 1);
        quadN([x1 + 0.3, h, z0 - 0.3], [x0 - 0.3, h, z0 - 0.3], [x0 - 0.3, ry, rz], [x1 + 0.3, ry, rz], 0.1, 1, -0.1, MAT.roof, 0.6, 1);
        quadN([x0 - 0.3, h, z0 - 0.3], [x0 - 0.3, h, z1 + 0.3], [x0 - 0.3, ry, rz], [x0 - 0.3, ry, rz], -1, 0, 0, pm, 0.5, 1);
        quadN([x0, h, z1], [x1, h, z1], [x1, ry, rz], [x0, ry, rz], 0, 0, 1, pm, 0.5, 1);
        // raised seams: shading ribs; they do not cast (no long diagonal bars)
        NO_SHADOW = 1;
        for (k = 0; k < 15; k++) {
          var rx = lerp(x0 - 0.2, x1 + 0.2, k / 14);
          var zA = z1 + 0.28, zB = z0 - 0.28;
          var yA = h + (ry - h) * (z1 + 0.3 - zA) / (z1 + 0.3 - rz);
          var yB = h + (ry - h) * (zA - z0 + 0.3) / (rz - z0 + 0.3);
          // windward sheet
          var za = rz, zb = z1 + 0.28;
          var ya = ry, yb = h;
          quadN([rx - 0.016, ya + 0.020, za], [rx + 0.016, ya + 0.020, za], [rx + 0.016, yb + 0.020, zb], [rx - 0.016, yb + 0.020, zb], 0, 1, 0.12, MAT.roof, 1, 1);
          quadN([rx - 0.016, ya - 0.016, za], [rx - 0.016, ya + 0.020, za], [rx - 0.016, yb + 0.020, zb], [rx - 0.016, yb - 0.016, zb], -1, 0, 0, MAT.roof, 1, 1);
          quadN([rx + 0.016, ya - 0.016, za], [rx + 0.016, ya + 0.020, za], [rx + 0.016, yb + 0.020, zb], [rx + 0.016, yb - 0.016, zb], 1, 0, 0, MAT.roof, 1, 1);
          // lee sheet
          za = z0 - 0.28; zb = rz; ya = h; yb = ry;
          quadN([rx - 0.016, ya + 0.020, za], [rx + 0.016, ya + 0.020, za], [rx + 0.016, yb + 0.020, zb], [rx - 0.016, yb + 0.020, zb], 0, 1, -0.12, MAT.roof, 1, 1);
          quadN([rx - 0.016, ya - 0.016, za], [rx - 0.016, ya + 0.020, za], [rx - 0.016, yb + 0.020, zb], [rx - 0.016, yb - 0.016, zb], -1, 0, 0, MAT.roof, 1, 1);
          quadN([rx + 0.016, ya - 0.016, za], [rx + 0.016, ya + 0.020, za], [rx + 0.016, yb + 0.020, zb], [rx + 0.016, yb - 0.016, zb], 1, 0, 0, MAT.roof, 1, 1);
        }
        // ridge cap
        boxM(x0 - 0.34, ry - 0.05, rz - 0.11, x1 + 0.34, ry + 0.10, rz + 0.11, MAT.roof, 1.4, 63);
        NO_SHADOW = 0;
      } else {
        var rxm = (x0 + x1) * 0.5;
        quadN([x1 + 0.3, h, z0 - 0.3], [x1 + 0.3, h, z1 + 0.3], [rxm, ry, z1 + 0.3], [rxm, ry, z0 - 0.3], 1, 1, 0, MAT.roof, 0.6, 1);
        quadN([x0 - 0.3, h, z1 + 0.3], [x0 - 0.3, h, z0 - 0.3], [rxm, ry, z0 - 0.3], [rxm, ry, z1 + 0.3], -1, 1, 0, MAT.roof, 0.6, 1);
        quadN([x0 - 0.3, h, z0], [x1 + 0.3, h, z0], [rxm, ry, z0], [rxm, ry, z0], 0, 0, -1, pm, 0.5, 1);
        quadN([x1, h, z0], [x0, h, z0], [rxm, ry, z0], [rxm, ry, z0], 0, 0, -1, pm, 0.5, 1);
        for (k = 0; k < 15; k++) {
          var rz2 = lerp(z0 - 0.2, z1 + 0.2, k / 14);
          var xA = x0 - 0.28, xB = x1 + 0.28;
          var za2 = xA, zb2 = rxm, ya2 = h, yb2 = ry;
          quadN([za2, ya2 + 0.020, rz2 - 0.016], [zb2, yb2 + 0.020, rz2 - 0.016], [zb2, yb2 + 0.020, rz2 + 0.016], [za2, ya2 + 0.020, rz2 + 0.016], -1, 1, 0, MAT.roof, 1, 1);
          quadN([za2, ya2 - 0.016, rz2 - 0.016], [zb2, yb2 - 0.016, rz2 - 0.016], [zb2, yb2 + 0.020, rz2 - 0.016], [za2, ya2 + 0.020, rz2 - 0.016], 0, 0, -1, MAT.roof, 1, 1);
          quadN([za2, ya2 - 0.016, rz2 + 0.016], [zb2, yb2 - 0.016, rz2 + 0.016], [zb2, yb2 + 0.020, rz2 + 0.016], [za2, ya2 + 0.020, rz2 + 0.016], 0, 0, 1, MAT.roof, 1, 1);
          za2 = rxm; zb2 = xB; ya2 = ry; yb2 = h;
          quadN([za2, ya2 + 0.020, rz2 - 0.016], [zb2, yb2 + 0.020, rz2 - 0.016], [zb2, yb2 + 0.020, rz2 + 0.016], [za2, ya2 + 0.020, rz2 + 0.016], 1, 1, 0, MAT.roof, 1, 1);
          quadN([za2, ya2 - 0.016, rz2 - 0.016], [zb2, yb2 - 0.016, rz2 - 0.016], [zb2, yb2 + 0.020, rz2 - 0.016], [za2, ya2 + 0.020, rz2 - 0.016], 0, 0, -1, MAT.roof, 1, 1);
          quadN([za2, ya2 - 0.016, rz2 + 0.016], [zb2, yb2 - 0.016, rz2 + 0.016], [zb2, yb2 + 0.020, rz2 + 0.016], [za2, ya2 + 0.020, rz2 + 0.016], 0, 0, 1, MAT.roof, 1, 1);
        }
        boxM(rxm - 0.11, ry - 0.05, z0 - 0.34, rxm + 0.11, ry + 0.10, z1 + 0.34, MAT.roof, 1.4, 63);
      }
    }

    // roof furniture: the town is not a row of empty boxes
    if (b.roof === 'flat') {
      var rr = hash2i(b.seed, 21, 9);
      if (rr < 0.62) {
        var ox = b.x + (hash2i(b.seed, 22, 1) - 0.5) * b.w * 0.46;
        var oz = b.z + (hash2i(b.seed, 23, 2) - 0.5) * b.d * 0.44;
        var ow = 0.62 + hash2i(b.seed, 24, 3) * 0.55;
        // stair bulkhead / caretaker's room
        boxM(ox - ow, h, oz - ow * 0.7, ox + ow, h + 0.85 + hash2i(b.seed, 25, 4) * 0.55, oz + ow * 0.7, pm, 1.2, 63);
        boxM(ox - ow - 0.10, h + 0.85, oz - ow * 0.8, ox + ow + 0.10, h + 0.94, oz + ow * 0.8, MAT.sill, 1.2, 63);
      }
      // a collapsed roof sheet: dark, with two or three exposed rafters
      if (rr > 0.30 && rr < 0.82) {
        var cx0 = b.x + (hash2i(b.seed, 26, 5) - 0.5) * b.w * 0.50;
        var cz0 = b.z + (hash2i(b.seed, 27, 6) - 0.5) * b.d * 0.46;
        var cw = 0.75 + hash2i(b.seed, 28, 7) * 1.15;
        var cd = 0.60 + hash2i(b.seed, 29, 8) * 0.95;
        quadN([cx0 - cw, h + 0.035, cz0 - cd], [cx0 + cw, h + 0.035, cz0 - cd],
              [cx0 + cw, h + 0.035, cz0 + cd], [cx0 - cw, h + 0.035, cz0 + cd], 0, 1, 0, MAT.dark, 1, 1);
        for (var cr = 0; cr < 3; cr++) {
          var cy = h + 0.06 + cr * 0.055;
          boxM(cx0 - cw, cy, cz0 - cd + (cr + 0.5) * (2 * cd / 3) - 0.045,
               cx0 + cw, cy + 0.08, cz0 - cd + (cr + 0.5) * (2 * cd / 3) + 0.045, MAT.wood, 1.2, 63);
        }
      }
    }
    // drifted sand against the base: breaks the cardboard model line
    for (k = 0; k < 7; k++) {
      var sx = lerp(x0 + 0.25, x1 - 0.25, k / 6);
      var sw = (x1 - x0) / 6 * 1.12;
      var sh3 = 0.16 + hash2i(b.seed, 30 + k, 10) * 0.34;
      quadN([sx, 0.01, z1 + 0.02], [sx + sw, 0.01, z1 + 0.02],
            [sx + sw * 0.92, sh3, z1 + 0.52], [sx, sh3 * 0.82, z1 + 0.40],
            0, 1, 0.28, MAT.sand, 0.2, 1);
    }
    for (k = 0; k < 4; k++) {
      var sz = lerp(z0 + 0.4, z1 - 0.4, k / 3);
      var sd = (z1 - z0) / 3 * 1.10;
      var sh4 = 0.14 + hash2i(b.seed, 40 + k, 11) * 0.30;
      quadN([x0 - 0.02, 0.01, sz], [x0 - 0.02, 0.01, sz + sd],
            [x0 - 0.42, sh4, sz + sd * 0.92], [x0 - 0.34, sh4 * 0.80, sz],
            1, 0.3, 0, MAT.sand, 0.2, 1);
    }

    // windward sand ramps: the town is being swallowed from the south-west
    var dh1 = 0.9 + hash2i(b.seed, 11, 3) * 1.9;
    var dh2 = 0.6 + hash2i(b.seed, 12, 4) * 1.5;
    quadN([x0 - 0.4, 0, z1 + 3.4], [x1 + 0.4, 0, z1 + 3.4], [x1 + 0.4, dh1, z1 - 0.06], [x0 - 0.4, dh1, z1 - 0.06], 0, 1, 0.22, MAT.sand, 0.22, 1);
    quadN([x0 - 2.8, 0, z0 - 0.4], [x0 - 2.8, 0, z1 + 0.4], [x0 - 0.06, dh2, z1 + 0.4], [x0 - 0.06, dh2, z0 - 0.4], 0, 1, 0, MAT.sand, 0.22, 1);
    var ap = 0.22 + hash2i(b.seed, 13, 5) * 0.35;
    quadN([x0 - 1.2, 0, z0 - 1.2], [x1 + 1.2, 0, z0 - 1.2], [x1 + 1.2, ap, z0], [x0 - 1.2, ap, z0], 0, 1, 0, MAT.sand, 0.2, 1);

    // chimneys: weathered stacks with pots and a rust bleed
    var nch = hash2i(b.seed, 4, 4) < 0.42 ? 2 : 1;
    for (k = 0; k < nch; k++) {
      var chx = b.x + (hash2i(b.seed, 8 + k, 1) - 0.5) * b.w * 0.55;
      var chz = b.z + (hash2i(b.seed, 9 + k, 2) - 0.5) * b.d * 0.44;
      var baseY = (b.roof === 'flat') ? h : h + 0.55;
      var topY = baseY + 1.30 + hash2i(b.seed, 14 + k, 6) * 0.45;
      boxM(chx - 0.40, baseY - 0.45, chz - 0.40, chx + 0.40, topY, chz + 0.40, MAT.brick, 1.2, 63);
      boxM(chx - 0.50, topY, chz - 0.50, chx + 0.50, topY + 0.10, chz + 0.50, MAT.sill, 1.2, 63);
      boxM(chx - 0.30, topY + 0.10, chz - 0.20, chx - 0.04, topY + 0.40, chz + 0.06, MAT.brick, 1.2, 63);
      boxM(chx + 0.06, topY + 0.10, chz - 0.04, chx + 0.32, topY + 0.34, chz + 0.22, MAT.brick, 1.2, 63);
      quadN([chx - 0.34, topY - 0.55, chz + 0.401], [chx - 0.16, topY - 0.55, chz + 0.401], [chx - 0.13, topY + 0.05, chz + 0.401], [chx - 0.31, topY + 0.05, chz + 0.401], 0, 0, 1, MAT.rust, 1, 1);
    }
  }

  /* street kerbs and rails: the ghost plan */
  function addTownGroundDetail() {
    var i, k, x, z;
    for (k = -3; k <= 3; k++) {
      x = k * 28 + 14;
      for (i = -4; i < 4; i++) {
        z = i * 28 + 14;
        for (var s = 0; s < 9; s++) {
          var lx = x + 2.2, lz = z + s * 3.0;
          var buried = 0.28 + 0.25 * Math.sin(s * 1.7 + k);
          boxM(lx - 0.12, buried, lz, lx + 0.12, buried + 0.16, lz + 2.0, MAT.brick, 1.4, 63);
          boxM(lx - 1.9, buried, lz, lx - 1.66, buried + 0.16, lz + 2.0, MAT.brick, 1.4, 63);
        }
      }
    }

  }

  /* ── build the world ──────────────────────────────────────────────────── */
  function terrainSkip(x, z) {
    return x > -7.35 && x < 7.35 && z > -20.35 && z < 7.35;
  }
  (function buildWorld() {
    var i;
    // town terrain with a hole under the hero house
    (function townTerrain() {
      var cells = 220, x0 = -560, x1 = 560, z0 = -560, z1 = 560;
      var n = cells + 1;
      var px = new Float32Array(n * n), py = new Float32Array(n * n), pz = new Float32Array(n * n);
      var nx = new Float32Array(n * n), ny = new Float32Array(n * n), nz = new Float32Array(n * n);
      var j, k;
      for (j = 0; j < n; j++) for (k = 0; k < n; k++) {
        var uu = (k / cells) * 2 - 1, vv = (j / cells) * 2 - 1;
        uu = Math.sign(uu) * Math.pow(Math.abs(uu), 1.55);
        vv = Math.sign(vv) * Math.pow(Math.abs(vv), 1.55);
        var cx = lerp(x0, x1, (uu + 1) * 0.5), cz = lerp(z0, z1, (vv + 1) * 0.5);
        var id = j * n + k;
        px[id] = cx; pz[id] = cz; py[id] = townH(cx, cz);
      }
      for (j = 0; j < n; j++) for (k = 0; k < n; k++) {
        var id2 = j * n + k;
        var kL = Math.max(0, k - 1), kR = Math.min(n - 1, k + 1);
        var jD = Math.max(0, j - 1), jU = Math.min(n - 1, j + 1);
        var dhx = (py[j * n + kR] - py[j * n + kL]) / (px[j * n + kR] - px[j * n + kL] || 1);
        var dhz = (py[jU * n + k] - py[jD * n + k]) / (pz[jU * n + k] - pz[jD * n + k] || 1);
        var ln = Math.sqrt(dhx * dhx + 1 + dhz * dhz);
        nx[id2] = -dhx / ln; ny[id2] = 1 / ln; nz[id2] = -dhz / ln;
      }
      var base = vX.length;
      for (i = 0; i < n * n; i++) vert(px[i], py[i], pz[i], nx[i], ny[i], nz[i], px[i] * 0.22, pz[i] * 0.22);
      for (j = 0; j < cells; j++) for (k = 0; k < cells; k++) {
        var a = base + j * n + k, b = a + 1, c = a + n, d = c + 1;
        var mx = (px[j * n + k] + px[j * n + k + 1]) * 0.5;
        var mz = (pz[j * n + k] + pz[(j + 1) * n + k]) * 0.5;
        if (terrainSkip(mx, mz)) continue;
        tri(a, c, b, MAT.sand); tri(b, c, d, MAT.sand);
      }
    }());
    for (i = 0; i < BLD.length; i++) addTownBuilding(BLD[i]);
    // ridge terrain (act I), far east of the town so the two worlds never touch
    TRI_RIDGE0 = tA.length;
    terrainMesh(RIDGE_X - 62, RIDGE_X + 62, -96, 96, 420, ridgeH, MAT.sand, true);
    // a fine ribbon along the brink: the coarse grid is ~0.6 m in z and the
    // silhouette against the sky must be a dune line, not a staircase
    (function crestRibbon() {
      var z0 = 30.0, z1 = 94.0, dz = 0.075;
      var offs = [-0.45, -0.36, -0.28, -0.20, -0.13, -0.07, -0.02,
                  0.03, 0.08, 0.14, 0.21, 0.29, 0.38, 0.48, 0.60,
                  0.74, 0.90, 1.08, 1.28, 1.50, 1.75];
      var nz = Math.round((z1 - z0) / dz) + 1, no = offs.length;
      var base = vX.length;
      var e = 0.06;
      for (var j = 0; j < nz; j++) {
        var z = z0 + j * dz;
        var cxx = ridgeCrestX(z);
        for (var i = 0; i < no; i++) {
          var x = cxx + offs[i];
          var y = ridgeH(x, z) + 0.012 + (i === 0 ? 0.03 : 0);
          var dhx = (ridgeH(x + e, z) - ridgeH(x - e, z)) / (2 * e);
          var dhz = (ridgeH(x, z + e) - ridgeH(x, z - e)) / (2 * e);
          var ln = Math.sqrt(dhx * dhx + 1 + dhz * dhz);
          vert(x, y, z, -dhx / ln, 1 / ln, -dhz / ln, x * 0.2, z * 0.2);
          if (j > 0 && i > 0) {
            var a = base + (j - 1) * no + (i - 1), b = a + 1;
            var c = base + j * no + (i - 1), d = c + 1;
            tri(a, c, b, MAT.sand); tri(b, c, d, MAT.sand);
          }
        }
      }
    }());
    TRI_RIDGE1 = tA.length;
    // ridge marker: where act I looks
    RIDGE_INFO = { x: RIDGE_X, z: -2, y: ridgeH(RIDGE_X, -2) };
  }());
  var RIDGE_INFO = { x: RIDGE_X, z: -2, y: 8 };
    /* ═══════════════════════════════════════════════════════════════════════
     MATERIALS
     ═══════════════════════════════════════════════════════════════════════ */
  var MATS = [];
  function defMat(id, kind, r, g, b, amb, spec, gloss) {
    MATS[id] = { kind: kind, r: r, g: g, b: b, amb: amb, spec: spec == null ? 0.04 : spec, gloss: gloss == null ? 12 : gloss };
  }
  defMat(MAT.sand, 'sand', 0.615, 0.530, 0.410, 1.00, 0.03, 10);
  defMat(MAT.plaster, 'plaster', 0.760, 0.700, 0.590, 0.30, 0.02, 8);
  defMat(MAT.plaster2, 'plaster', 0.735, 0.665, 0.545, 0.30, 0.02, 8);
  defMat(MAT.plaster3, 'plaster', 0.690, 0.655, 0.590, 0.30, 0.02, 8);
  defMat(MAT.wood, 'wood', 0.330, 0.245, 0.165, 0.26, 0.04, 24);
  defMat(MAT.glass, 'glass', 0.115, 0.135, 0.145, 0.55, 0.55, 180);
  defMat(MAT.metal, 'metal', 0.300, 0.245, 0.195, 0.26, 0.30, 70);
  defMat(MAT.paper, 'paper', 0.640, 0.600, 0.510, 0.34, 0.02, 9);
  defMat(MAT.floor, 'floor', 0.420, 0.335, 0.245, 0.30, 0.03, 10);
  defMat(MAT.ceil, 'ceil', 0.610, 0.565, 0.480, 0.38, 0.02, 8);
  defMat(MAT.roof, 'roof', 0.520, 0.440, 0.345, 0.40, 0.10, 34);
  defMat(MAT.brick, 'brick', 0.505, 0.380, 0.270, 0.42, 0.02, 9);
  defMat(MAT.cloth, 'plaster', 0.400, 0.350, 0.290, 0.30, 0.02, 8);
  defMat(MAT.pour, 'pour', 0.545, 0.455, 0.340, 0.85, 0.02, 16);
  defMat(MAT.dark, 'dark', 0.020, 0.019, 0.018, 0.10, 0.00, 6);
  defMat(MAT.stone, 'brick', 0.560, 0.510, 0.430, 0.42, 0.02, 9);
  defMat(MAT.trim, 'wood', 0.470, 0.395, 0.305, 0.34, 0.03, 16);
  defMat(MAT.sill, 'stone', 0.620, 0.575, 0.495, 0.50, 0.04, 20);
  defMat(MAT.room, 'room', 0.180, 0.150, 0.118, 0.16, 0.00, 5);
  defMat(MAT.rust, 'rust', 0.330, 0.175, 0.085, 0.30, 0.02, 5);
  defMat(MAT.skycard, 'skycard', 1.00, 1.00, 1.00, 1.00, 0.00, 1);
  defMat(MAT.slat, 'wood', 0.126, 0.099, 0.073, 0.26, 0.05, 26);

  /* openings that pour warm light into the interior (for the vertex bake) */
  var OPENINGS = [
    [0.00, 1.70, 6.40, 1.00],
    [-4.20, 1.75, 6.40, 0.85],
    [4.20, 1.75, 6.40, 0.85],
    [-6.50, 2.05, -16.70, 1.00],
    [-6.50, 2.05, -13.50, 1.00],
    [-3.70, 1.55, -19.50, 0.60],
    [-1.25, 2.00, -19.50, 0.85],
    [3.05, 2.00, -19.50, 0.85],
    [4.10, 6.95, -6.90, 1.35],
    [6.50, 5.40, -7.30, 0.80],
    [1.10, 3.88, -16.40, 0.75]
  ];

  function insideHouse(x, y, z) {
    return x > -7.2 && x < 7.2 && z > -20.2 && z < 7.2 && y < 7.3;
  }
  var vAO = null, vGLOW = null;
  function bakeVertexLight() {
    var n = vX.length;
    vAO = new Float32Array(n);
    vGLOW = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var x = vX[i], y = vY[i], z = vZ[i], ny = vNY[i];
      var ao, glow = 0;
      if (insideHouse(x, y, z)) {
        var open = 0;
        for (var k = 0; k < OPENINGS.length; k++) {
          var o = OPENINGS[k];
          var dx = x - o[0], dy = y - o[1], dz = z - o[2];
          var d2 = dx * dx + dy * dy + dz * dz;
          open += o[3] * Math.exp(-d2 * 0.055);
        }
        var ceil = 1 - sstep(5.2, 7.0, y) * 0.5;
        ao = (0.200 + 0.58 * clamp(open, 0, 1)) * ceil;
        glow = clamp(open * 0.62, 0, 0.72);
      } else {
        ao = 0.70 + 0.30 * clamp(ny * 0.5 + 0.5, 0, 1);
        // a little warm spill just outside the door and the west windows
        var g = 0;
        for (var q = 0; q < OPENINGS.length; q++) {
          var oo = OPENINGS[q];
          var ddx = x - oo[0], ddy = y - oo[1], ddz = z - oo[2];
          g += oo[3] * Math.exp(-(ddx * ddx + ddy * ddy + ddz * ddz) * 0.45);
        }
        glow = clamp(g * 0.30, 0, 0.55);
      }
      vAO[i] = ao;
      vGLOW[i] = glow;
    }
  }
  /* ═══════════════════════════════════════════════════════════════════════
     SUN & SHADOW MAPS — one static bake per light rig
     ═══════════════════════════════════════════════════════════════════════ */
  function norm3(x, y, z) { var l = Math.sqrt(x * x + y * y + z * z) || 1; return [x / l, y / l, z / l]; }
  function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

  var TO_SUN_MAIN = norm3(-0.704, 0.285, 0.710); // 16 deg, south-west, low and raking
  var TO_SUN_RIDGE = norm3(-0.50, 0.175, -0.85); // 10 deg, behind the Act I crest
  var TO_SUN_DUSK = norm3(-0.86, 0.092, -0.50); // 5.3 deg, west-north-west
  var TO_SUN = TO_SUN_MAIN;

  function buildSunMap(size, tri0, tri1, toSun, bx0, bx1, by0, by1, bz0, bz1) {
    var L = norm3(toSun[0], toSun[1], toSun[2]);
    var ax = norm3(L[2], 0, -L[0]);
    var ay = cross3(L, ax);
    var corners = [];
    for (var ci = 0; ci < 8; ci++) {
      var px = (ci & 1) ? bx1 : bx0;
      var py = (ci & 2) ? by1 : by0;
      var pz = (ci & 4) ? bz1 : bz0;
      corners.push([px * ax[0] + py * ax[1] + pz * ax[2], px * ay[0] + py * ay[1] + pz * ay[2]]);
    }
    var minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (ci = 0; ci < 8; ci++) {
      if (corners[ci][0] < minX) minX = corners[ci][0];
      if (corners[ci][0] > maxX) maxX = corners[ci][0];
      if (corners[ci][1] < minY) minY = corners[ci][1];
      if (corners[ci][1] > maxY) maxY = corners[ci][1];
    }
    var cxL = (minX + maxX) * 0.5, cyL = (minY + maxY) * 0.5;
    var range = Math.max(maxX - minX, maxY - minY) * 1.02;
    minX = cxL - range * 0.5; minY = cyL - range * 0.5;
    var sc = size / range;

    var map = {
      size: size, ax: ax, ay: ay, L: L, minX: minX, minY: minY, invRange: 1 / range,
      texel: range / size, soft: range / size * 1.6,
      maxD: new Float32Array(size * size).fill(-1e30), bias: 0.085
    };
    var nv = vX.length;
    var LX = new Float32Array(nv), LY = new Float32Array(nv), LD = new Float32Array(nv);
    var i, a, b, c;
    for (i = 0; i < nv; i++) {
      var x = vX[i], y = vY[i], z = vZ[i];
      LX[i] = (x * ax[0] + y * ax[1] + z * ax[2] - minX) * sc;
      LY[i] = (y * ay[1] + z * ay[2] + x * ay[0] - minY) * sc;
      LD[i] = x * L[0] + y * L[1] + z * L[2];
    }
    var buf = map.maxD, S = size;
    for (var ti = tri0; ti < tri1; ti++) {
      if (tM[ti] === MAT.glass || tNS[ti]) continue;
      a = tA[ti]; b = tB[ti]; c = tC[ti];
      var x0 = LX[a], y0 = LY[a], x1 = LX[b], y1 = LY[b], x2 = LX[c], y2 = LY[c];
      var area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (area > -0.001 && area < 0.001) continue;
      if (area < 0) { var tt = b; b = c; c = tt; tt = x1; x1 = x2; x2 = tt; tt = y1; y1 = y2; y2 = tt; }
      var minPX = Math.floor(Math.min(x0, x1, x2)), maxPX = Math.ceil(Math.max(x0, x1, x2));
      var minPY = Math.floor(Math.min(y0, y1, y2)), maxPY = Math.ceil(Math.max(y0, y1, y2));
      if (maxPX < 0 || maxPY < 0 || minPX >= S || minPY >= S) continue;
      if (minPX < 0) minPX = 0; if (minPY < 0) minPY = 0;
      if (maxPX >= S) maxPX = S - 1; if (maxPY >= S) maxPY = S - 1;
      var d0 = LD[a], d1 = LD[b], d2 = LD[c];
      var e0 = (x2 - x1) * (minPY + 0.5 - y1) - (y2 - y1) * (minPX + 0.5 - x1);
      var e1 = (x0 - x2) * (minPY + 0.5 - y2) - (y0 - y2) * (minPX + 0.5 - x2);
      var e2 = (x1 - x0) * (minPY + 0.5 - y0) - (y1 - y0) * (minPX + 0.5 - x0);
      var de0x = -(y2 - y1), de1x = -(y0 - y2), de2x = -(y1 - y0);
      var de0y = (x2 - x1), de1y = (x0 - x2), de2y = (x1 - x0);
      var invArea = 1 / area;
      for (var py = minPY; py <= maxPY; py++) {
        var E0 = e0, E1 = e1, E2 = e2;
        var row = py * S;
        for (var px = minPX; px <= maxPX; px++) {
          if (E0 >= 0 && E1 >= 0 && E2 >= 0) {
            var d = (E0 * d0 + E1 * d1 + E2 * d2) * invArea;
            if (d > buf[row + px]) buf[row + px] = d;
          }
          E0 += de0x; E1 += de1x; E2 += de2x;
        }
        e0 += de0y; e1 += de1y; e2 += de2y;
      }
    }
    return map;
  }

  var SM_MAIN = null, SM_HOUSE = null, SM_DUSK = null, SM_RIDGE = null, SM = null;

  function buildAllSunMaps() {
    SM_MAIN = buildSunMap(4096, 0, TRI_RIDGE0, TO_SUN_MAIN, -120, 120, -2, 14, -140, 60);
    SM_HOUSE = buildSunMap(4096, 0, TRI_RIDGE0, TO_SUN_MAIN, -42, 40, -2, 16, -46, 32);
    SM_HOUSE.bias = 0.035;
    SM_HOUSE.soft = 0.030;
    SM_DUSK = buildSunMap(2048, 0, TRI_RIDGE0, TO_SUN_DUSK, -120, 120, -2, 14, -140, 60);
    SM_RIDGE = buildSunMap(2048, TRI_RIDGE0, TRI_RIDGE1, TO_SUN_RIDGE, RIDGE_X - 80, RIDGE_X + 80, -6, 26, -95, 90);
    // the ridge is a low, grazing sun on a 0.3 m mesh: needs a deep slope bias
    SM_RIDGE.bias = 0.46;
    SM_RIDGE.soft = 0.32;
    SM_DUSK.bias = 0.30;
    SM_DUSK.soft = 0.30;
  }
  /* ═══════════════════════════════════════════════════════════════════════
     LIGHT STATE, SKY, SHADOWS, SHADING
     ═══════════════════════════════════════════════════════════════════════ */
  var LGT = {
    L: [0, 1, 0], lx: 0, ly: 0, lz: 0,
    sunR: 1.78, sunG: 1.42, sunB: 0.96,
    skyR: 0.150, skyG: 0.225, skyB: 0.455,
    bounceR: 0.255, bounceG: 0.160, bounceB: 0.085,
    warmR: 0.56, warmG: 0.325, warmB: 0.145,
    fogR: 0.600, fogG: 0.575, fogB: 0.545, fogD: 0.0009,
    expo: 1.0, actExpo: 1.0, skyGain: 1.0, dusk: 0
  };
  var SKR = 0, SKG = 0, SKB = 0;

  function skyAt(dx, dy, dz) {
    var h = dy > 1 ? 1 : (dy < -1 ? -1 : dy);
    var up = h > 0 ? h : 0;
    var dk = LGT.dusk;
    var horizonR = 1.22 + (1.02 - 1.22) * dk;
    var horizonG = 1.13 + (0.430 - 1.13) * dk;
    var horizonB = 0.97 + (0.205 - 0.97) * dk;
    var zenR = 0.30 + (0.040 - 0.30) * dk;
    var zenG = 0.41 + (0.068 - 0.41) * dk;
    var zenB = 0.59 + (0.205 - 0.59) * dk;
    if (ACT_NUM === 1) {
      horizonR = 1.36; horizonG = 1.19; horizonB = 0.90;
      zenR = 0.335; zenG = 0.445; zenB = 0.625;
    }
    var t = Math.pow(up, 0.34);
    var r = horizonR + (zenR - horizonR) * t;
    var g = horizonG + (zenG - horizonG) * t;
    var b = horizonB + (zenB - horizonB) * t;
    // below the horizon: the desert haze
    if (h < 0) {
      var k = Math.min(1, -h * 3.2);
      r = r * (1 - k) + (0.52 + dk * 0.16) * k;
      g = g * (1 - k) + (0.44 + dk * 0.02) * k;
      b = b * (1 - k) + (0.34 - dk * 0.05) * k;
    }
    var sd = dx * LGT.lx + dy * LGT.ly + dz * LGT.lz;
    if (sd > 0) {
      var s2 = sd * sd, s4 = s2 * s2, s8 = s4 * s4, s16 = s8 * s8, s32 = s16 * s16;
      var tight = s32 * s16 * s8;
      var broad = s4 * s2;
      var gl2 = s2 * s2 * 0.05 * (1 - 0.70 * dk);
      var glow = (tight * 1.05 + broad * 0.26) * (1 - 0.74 * dk);
      var sr0 = 2.6 + (2.2 - 2.6) * dk;
      var sg0 = 1.9 + (1.15 - 1.9) * dk;
      var sb0 = 1.1 + (0.45 - 1.1) * dk;
      r += glow * sr0 + gl2 * (0.9 + 0.3 * dk);
      g += glow * sg0 + gl2 * (0.6 - 0.05 * dk);
      b += glow * sb0 + gl2 * (0.3 - 0.1 * dk);
    }
    // distant dune ranges in the Act I haze: pale silhouettes just over the crest
    if (ACT_NUM === 1) {
      var azm = Math.atan2(dz, dx);
      var t2 = 0.176 + 0.020 * Math.sin(azm * 1.7 + 2.0) + 0.011 * Math.sin(azm * 4.9 + 0.3)
             + 0.008 * (vnoise(azm * 3.0 + 6.0, 0.5, 92) - 0.5);
      var t1 = 0.140 + 0.016 * Math.sin(azm * 2.9 + 1.1) + 0.008 * Math.sin(azm * 7.7 + 2.6)
             + 0.006 * (vnoise(azm * 7.0 + 2.0, 1.5, 93) - 0.5);
      var k2 = smooth((t2 - h) * 110);
      var k1 = smooth((t1 - h) * 150);
      if (k2 > 0.001) {
        r *= 1 - k2 * 0.150; g *= 1 - k2 * 0.155; b *= 1 - k2 * 0.120;
      }
      if (k1 > 0.001) {
        r *= 1 - k1 * 0.085; g *= 1 - k1 * 0.110; b *= 1 - k1 * 0.135;
      }
      // a single soft ridge line catches the sun on its windward shoulder
      var rim = smooth((t2 + 0.006 - h) * 300) * (1 - smooth((t2 + 0.013 - h) * 300));
      r += rim * 0.085; g += rim * 0.055; b += rim * 0.024;
    }
    // Act IV: looking up through the break, the sky is not blue — it is hot,
    // warm daylight, blown out at the centre and falling away at the torn rim
    if (ACT_NUM === 4) {
      var kb = smooth((h - 0.02) * 3.0);
      var hx4 = HOLE_CX - CAMPX, hy4 = 7.22 - CAMPY, hz4 = HOLE_CZ - CAMPZ;
      var hl4 = Math.sqrt(hx4 * hx4 + hy4 * hy4 + hz4 * hz4) || 1;
      var hd4 = clamp((dx * hx4 + dy * hy4 + dz * hz4) / hl4, 0, 1);
      var ang4 = Math.acos(Math.min(1, hd4));
      var hf4 = clamp(1 - ang4 / 0.245, 0, 1);
      hf4 = hf4 * hf4 * (3 - 2 * hf4);
      var core4 = hf4 * hf4;
      // blend the whole upward hemisphere to warm cream daylight, kept
      // below clipping so the torn rim still carries tone and haze
      r = r * (1 - kb * 0.90) + kb * 0.90 * 1.02;
      g = g * (1 - kb * 0.90) + kb * 0.90 * 0.96;
      b = b * (1 - kb * 0.90) + kb * 0.90 * 0.80;
      r += kb * core4 * 1.02; g += kb * core4 * 0.88; b += kb * core4 * 0.60;
    }
    // broad aureole of dust around the sun's azimuth
    var az = dx * LGT.lx + dz * LGT.lz;
    if (az > 0 && h < 0.35) {
      var az2 = az * az;
      var w = az2 * az2 * (0.35 - h * 0.700) * (1 + dk * 0.35);
      if (w > 0) { r += w * 0.36; g += w * (0.24 - 0.08 * dk); b += w * (0.12 - 0.04 * dk); }
    }
    // high cirrus, very faint, stretched with the wind
    if (h > 0.035) {
      var cp = 1 / (h + 0.10);
      var cxn = dx * cp * 0.55 + dz * cp * 0.10;
      var czn = dz * cp * 1.85 - dx * cp * 0.05;
      var c1 = vnoise(cxn * 1.3 + 8.0, czn * 0.55 + 0.4, 83);
      var c2 = vnoise(cxn * 3.4 + 2.0, czn * 1.5 + 6.0, 89);
      var cir = Math.max(0, c1 * 0.65 + c2 * 0.35 - 0.48) * (ACT_NUM === 1 ? 3.6 : 2.6);
      cir *= Math.min(1, (h - 0.035) * 9);
      var cw = 0.085 * (1 - dk * 0.30);
      r += cir * cw * (1.15 + dk * 0.55); g += cir * cw * (1.02 - dk * 0.10); b += cir * cw * (0.95 - dk * 0.18);
    }
    // low dust haze riding on the horizon
    var hz = Math.exp(-Math.abs(h) * 30) * (1 - dk * 0.3);
    r += hz * 0.070; g += hz * 0.048; b += hz * 0.030;
    var band = Math.exp(-Math.abs(h) * 11.0) * dk;
    r += band * 0.12; g += band * 0.060; b += band * 0.018;
    var rose = Math.exp(-Math.abs(h - 0.10) * 11.0) * dk;
    r += rose * 0.06; g += rose * 0.020; b += rose * 0.032;
    var g2 = LGT.skyGain;
    SKR = r * g2; SKG = g * g2; SKB = b * g2;
  }

  function sunVis(wx, wy, wz, slopeB) {
    var map = SM;
    var lx = wx * map.ax[0] + wy * map.ax[1] + wz * map.ax[2];
    var ly = wx * map.ay[0] + wy * map.ay[1] + wz * map.ay[2];
    var u = (lx - map.minX) * map.invRange * map.size;
    var v = (ly - map.minY) * map.invRange * map.size;
    if (u < 1 || v < 1 || u >= map.size - 1 || v >= map.size - 1) return 1;
    var d = wx * map.L[0] + wy * map.L[1] + wz * map.L[2] + map.bias + (slopeB || 0);
    var iu = u | 0, iv = v | 0, fu = u - iu, fv = v - iv;
    var buf = map.maxD, S = map.size, row = iv * S + iu;
    var s = 0;
    var w00 = (1 - fu) * (1 - fv), w10 = fu * (1 - fv), w01 = (1 - fu) * fv, w11 = fu * fv;
    var soft = map.soft || 0.02, invs = 1 / soft;
    var b0 = buf[row], b1 = buf[row + 1], b2 = buf[row + S], b3 = buf[row + S + 1];
    s += (b0 < -1e20 ? 1 : clamp((d - b0) * invs, 0, 1)) * w00;
    s += (b1 < -1e20 ? 1 : clamp((d - b1) * invs, 0, 1)) * w10;
    s += (b2 < -1e20 ? 1 : clamp((d - b2) * invs, 0, 1)) * w01;
    s += (b3 < -1e20 ? 1 : clamp((d - b3) * invs, 0, 1)) * w11;
    return s;
  }

  var SR = 0, SG = 0, SB = 0;
  function shade(wx, wy, wz, nx, ny, nz, u, v, ao, glow, mt, tx, ty, tz) {
    var nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    var vd = nx * tx + ny * ty + nz * tz;
    if (vd > 0) { nx = -nx; ny = -ny; nz = -nz; vd = -vd; }
    var ar = mt.r, ag = mt.g, ab = mt.b;
    var specMask = 0.0;
    var kind = mt.kind;
    var qu = u, qv = v;   // local quad UVs, kept for glass
    // material detail is authored in metres, not in the quad's 0..1 UVs
    var aux = Math.abs(nx), auy = Math.abs(ny), auz = Math.abs(nz);
    if (auy >= aux && auy >= auz) { u = wx; v = wz; }
    else if (aux >= auz) { u = wz; v = wy; }
    else { u = wx; v = wy; }
    var dxp0 = wx - CAMPX, dyp0 = wy - CAMPY, dzp0 = wz - CAMPZ;
    var dist = Math.sqrt(dxp0 * dxp0 + dyp0 * dyp0 + dzp0 * dzp0);
    var detail = 1 / (1 + dist * 0.050);

    if (kind === 'sand' || kind === 'pour') {
      // wind blows from the south-west; ripples and streaks follow it
      var wdx = -0.946, wdz = 0.324;
      var along = wx * wdx + wz * wdz;
      var across = -wx * wdz + wz * wdx;
      // on a steep face the horizontal projection compresses: stretch the
      // along-wind coordinate back to surface arc length so nothing smears
      var slopeS = 1 / Math.max(0.42, Math.min(1, ny));
      var alongS = along * slopeS;
      var big = tex2(TEX, alongS * 0.043 + 0.31, across * 0.021 + 0.77, 4);
      var big2 = tex2(TEX, across * 0.026 + 4.1, alongS * 0.016 + 0.008, 4);
      var warp = vnoise(across * 0.11 + 0.6, alongS * 0.043 + 1.7, 41);
      var streak = vnoise(across * 0.47 + 3.1, alongS * 0.021 + 0.4, 19);
      var oc = vnoise(wx * 0.014 + wy * 0.006 + 2.4, wz * 0.010 + wy * 0.008 + 5.1, 71);
      // wind streaks belong on gentle sand: a steep slip face is isotropic grain
      var isoK = smooth((ny - 0.55) * 2.2);
      var grainIso = vnoise(wx * 7.0 + wy * 4.5 + 9.0, wz * 7.0 + wy * 5.5 + 2.0, 76);
      var act1Tone = ACT_NUM === 1 ? 0.30 : 1.0;
      // on the Act I slip face, variation must be isotropic grain, not
      // streaks pulled down the fall line
      var isoM = (vnoise(wx * 0.31 + wy * 0.19 + 4.0, wz * 0.29 + wy * 0.15 + 1.0, 220) - 0.5)
               * (ACT_NUM === 1 ? 0.085 : 0.0);
      var tone = 0.815 + (big - 0.5) * (0.18 * isoK * isoK) * act1Tone
               + (big2 - 0.5) * (0.12 * isoK * isoK) * act1Tone
               + (streak * 0.10) * isoK * act1Tone + (oc - 0.5) * 0.040
               + (grainIso - 0.5) * 0.055 + isoM;
      var lobe = vnoise(alongS * 0.055 + 1.3, across * 0.26 + 4.7, 72);
      var lobe2 = vnoise(alongS * 0.17 + 5.2, across * 0.62 + 1.9, 73);
      var lobeK = ACT_NUM === 1 ? 0.30 : 1.0;
      tone *= 1 + ((lobe - 0.5) * 0.075 * isoK + (lobe2 - 0.5) * 0.035 * isoK) * lobeK;
      // dry grain, wind combing and the fine tooth of disturbed sand
      var toothA = vnoise(wx * 2.3 + 0.7, wz * 2.3 + 2.9, 66);
      var toothB = vnoise(wx * 6.0 + 3.2, wz * 6.0 + 1.4, 67);
      var comb = vnoise(across * 4.1 + 5.0 + vnoise(alongS * 0.21, across * 0.9, 69) * 2.0, alongS * 0.19 + 8.2, 68);
      var fA = 1 / (1 + dist * 0.020);
      var fB = clamp(1 - dist / 26, 0, 1);
      var fC = clamp(1 - dist / 20, 0, 1);
      tone *= 1 + (toothA - 0.5) * 0.22 * fA + (toothB - 0.5) * 0.16 * fB
                 + (comb - 0.5) * 0.038 * fC * isoK;
      // fall-line wind combing on the steep face
      var fallN = vnoise(across * 11.0 + 3.0, wy * 3.0 + 1.0, 78);
      tone *= 1 + (fallN - 0.5) * (ACT_NUM === 1 ? 0.016 : 0.032) * clamp((0.80 - ny) * 2.6, 0, 1) * fB;
      if (kind === 'pour') {
        var pg = vnoise(wx * 13.0 + 1.0, wz * 13.0 + 5.0, 218) - 0.5;
        var pg2 = vnoise(wx * 31.0 + 4.0, wz * 31.0 + 2.0, 219) - 0.5;
        var pg3 = vnoise(wx * 71.0 + 2.0, wz * 71.0 + 8.0, 223) - 0.5;
        var pg4 = vnoise(wx * 137.0 + 6.0, wz * 137.0 + 3.0, 226) - 0.5;
        var pFade = clamp(1 - dist / 14, 0, 1);
        var pFine = clamp(1 - dist / 9, 0, 1);
        ar *= 1 + (pg * 0.55 + pg2 * 0.36 + (pg3 * 0.26 + pg4 * 0.12) * pFine) * pFade;
        ag *= 1 + (pg * 0.52 + pg2 * 0.34 + (pg3 * 0.24 + pg4 * 0.11) * pFine) * pFade;
        ab *= 1 + (pg * 0.45 + pg2 * 0.29 + (pg3 * 0.20 + pg4 * 0.09) * pFine) * pFade;
        var pn2 = (vnoise(wx * 11.0 + 2.0, wz * 11.0 + 7.0, 224) - 0.5) * 0.050
                + (vnoise(wx * 29.0 + 4.0, wz * 29.0 + 1.0, 225) - 0.5) * 0.028;
        pn2 *= clamp(1 - dist / 9, 0, 1);
        nx += pn2 * 0.7; ny += pn2 * 0.55; nz += pn2 * 0.7;
        var prl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= prl; ny /= prl; nz /= prl;
        tone *= 0.94;
      }
      // wind ripples: two robust families, crests across the wind, bifurcating
      if (kind === 'sand') {
        var facing = -vd;
        // Act I: the slip face is isotropic avalanche grain, never contour lines
        var steepNoRip = ACT_NUM === 1 && ny < 0.62;
        if (facing > 0.03 && dist < 60 && !steepNoRip) {
          var slopeFade = clamp((ny - 0.30) * 2.2, 0, 1);
          if (ACT_NUM === 1) slopeFade *= 0.55 + 0.45 * clamp(ny, 0, 1);
          var vdx = CAMPX - wx, vdz = CAMPZ - wz;
          var vl = Math.sqrt(vdx * vdx + vdz * vdz) || 1;
          vdx /= vl; vdz /= vl;
          var alignV = Math.abs(vdx * wdx + vdz * wdz);
          var slantK = 1 - 0.42 * alignV;
          var patch = vnoise(across * 0.11 + 7.3, along * 0.050 + 2.0, 53);
          var patch2 = vnoise(across * 0.46 + 1.7, along * 0.17 + 5.2, 57);
          var patch3 = vnoise(across * 1.05 + 3.3, along * 0.34 + 8.4, 59);
          var warpPh = (vnoise(across * 0.62 + 4.4, alongS * 0.26 + 6.1, 55) - 0.5) * 2.6
                     + (vnoise(across * 1.90 + 1.2, alongS * 0.85 + 3.3, 56) - 0.5) * 0.9
                     + (vnoise(across * 4.20 + 1.0, alongS * 2.30 + 7.0, 210) - 0.5) * 0.7;
          // ripple trains veer by up to ~25 degrees, so adjacent trains cross
          var ripAng = (patch3 - 0.5) * 0.90;
          var fade = clamp(1 - dist / 55, 0, 1);
          var lod1 = clamp(1 - dist / 34, 0, 1);
          var lod2 = clamp(1 - dist / 19, 0, 1);
          // 50-80 cm family: the readable mid-ground ripple
          var lam = 0.34 + 0.42 * patch + 0.22 * patch3;
          var alongR = alongS * Math.cos(ripAng) + across * Math.sin(ripAng);
          var ph = alongR * (6.28318 / lam) + warpPh * (ACT_NUM === 1 ? 1.15 : 1.7) + patch * (ACT_NUM === 1 ? 3.4 : 4.6);
          // crests offset and terminate at defects instead of ringing forever
          var jl = vnoise(across * 3.1 + 2.0, alongS * 0.90 + 8.0, 214);
          ph += smooth((jl - 0.56) * 9.0) * 1.15;
          var rip = Math.sin(ph);
          var sharp = rip > 0 ? Math.pow(rip, 0.45) : -Math.pow(-rip, 1.90);
          var brk = vnoise(across * 1.7 + 11.0, alongS * 0.60 + 2.0, 64);
          var ampP = (0.15 + 0.85 * smooth((patch2 - 0.40) * 2.8))
                   * smooth((vnoise(across * 0.80 + 2.0, alongS * 0.30 + 9.0, 208) - 0.30) * 2.4)
                   * (0.55 + 0.45 * smooth((brk - 0.26) * 2.8))
                   * (0.06 + 0.94 * smooth((vnoise(across * 2.60 + 5.0, alongS * 1.40 + 2.0, 209) - 0.42) * 5.0))
                   * smooth((vnoise(across * 4.30 + 1.0, alongS * 3.10 + 6.0, 216) - 0.40) * 5.0);
          var solar = nx * LGT.lx + ny * LGT.ly + nz * LGT.lz;
          var shadeFade = solar < 0.08 ? 0.55 : 1.0;
          var nearFade = 0.78 + 0.22 * clamp((dist - 2.2) / 6.0, 0, 1);
          var nearCut = ACT_NUM === 1 ? smooth((dist - 1.5) / 2.8) : 1;
          var ripT = ACT_NUM === 1 ? 0.40 : 1.0;
          var slipK = ACT_NUM === 1 ? (0.10 + 0.90 * clamp((ny - 0.66) * 3.0, 0, 1)) : 1.0;
          var amp = (ACT_NUM === 1 ? 0.190 : 0.560) * (0.55 + 0.45 * ny) * slipK * slopeFade * slantK * fade * ampP * shadeFade * nearFade * nearCut * (0.25 + 0.75 * lod1);
          // tilt along the surface tangent, not along the horizontal wind:
          // on a steep slip face the ridges must follow the face, not saw into it
          var wdn = wdx * nx + wdz * nz;
          var txr = wdx - nx * wdn, tyr = -ny * wdn, tzr = wdz - nz * wdn;
          var tl = Math.sqrt(txr * txr + tyr * tyr + tzr * tzr) || 1;
          txr /= tl; tyr /= tl; tzr /= tl;
          nx += txr * sharp * amp;
          ny += tyr * sharp * amp;
          nz += tzr * sharp * amp;
          tone *= 1 + (rip > 0 ? 0.055 : -0.020) * slopeFade * ampP * ripT;
          // the lee of each crest holds its own shadow, so the ripples read
          var lee = smooth((-rip - 0.02) * 2.8);
          tone *= 1 - lee * 0.135 * ampP * slopeFade * ripT;
          var litCrest = smooth((rip - 0.30) * 3.2);
          tone *= 1 + litCrest * 0.045 * ampP * slopeFade * ripT;
          // 9-15 cm family, splitting where the wind veers
          var alongW = alongS + (vnoise(across * 1.4 + 2.0, alongS * 0.20 + 7.0, 63) - 0.5) * 0.26;
          var ph2 = alongW * (6.28318 / (0.155 + 0.045 * patch3)) + warpPh * 1.4 + patch3 * 6.0;
          var r2b = Math.sin(ph2);
          var sharp2 = r2b > 0 ? Math.pow(r2b, 0.55) : -Math.pow(-r2b, 1.8);
          var amp2 = 0.046 * (ACT_NUM === 1 ? 0.60 : 1) * slopeFade * fade * smooth((patch3 - 0.30) * 2.6) * lod2;
          var wdn2 = wdx * nx + wdz * nz;
          var tx2 = wdx - nx * wdn2, ty2 = -ny * wdn2, tz2 = wdz - nz * wdn2;
          var tl2 = Math.sqrt(tx2 * tx2 + ty2 * ty2 + tz2 * tz2) || 1;
          tx2 /= tl2; ty2 /= tl2; tz2 /= tl2;
          nx += tx2 * sharp2 * amp2;
          ny += ty2 * sharp2 * amp2;
          nz += tz2 * sharp2 * amp2;
          tone *= 1 + (r2b > 0 ? 0.016 : -0.010) * slopeFade * fade * ripT;
          // a third, oblique family: crests that meet and split instead of combing
          var obA = vnoise(across * 0.55 + 8.0, alongS * 0.22 + 3.0, 211);
          var obPh = (across * 0.62 + alongS * 0.34) * (6.28318 / 0.41) + warpPh * 1.1 + obA * 2.2;
          var ob = Math.sin(obPh);
          var amp3 = 0.016 * slopeFade * fade * lod2 * smooth((obA - 0.34) * 2.2);
          var onx = -wdz, onz = wdx;
          nx += onx * (ob > 0 ? Math.pow(ob, 0.6) : -Math.pow(-ob, 1.7)) * amp3;
          nz += onz * (ob > 0 ? Math.pow(ob, 0.6) : -Math.pow(-ob, 1.7)) * amp3;
          tone *= 1 + (ob > 0 ? 0.018 : -0.012) * slopeFade * fade * ripT;
          // crest lines catch the dusty light
          var crestLine = Math.pow(clamp(rip, 0, 1), 5) * slopeFade * fade * ampP;
          tone *= 1 + crestLine * 0.020 * ripT;
        }
        var microFade = clamp(1 - dist / 22, 0, 1);
        // never jitter the normal across a lighting terminator: that speckles
        var nSun = nx * LGT.lx + ny * LGT.ly + nz * LGT.lz;
        var termK = smooth(Math.abs(nSun) / 0.20);
        var mN = ((vnoise(wx * 9.0 + 1.0, wz * 9.0 + 4.0, 212) - 0.5) * 0.13
               + (vnoise(wx * 23.0 + 5.0, wz * 23.0 + 2.0, 213) - 0.5) * 0.07) * microFade * termK;
        nx += mN; ny += mN * 0.35; nz += mN;
        var rl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= rl; ny /= rl; nz /= rl;
      }
      // the sun grazes over the crest and catches the first hands of the slip face
      var crestRim = 0;
      if (ACT_NUM === 1 && kind === 'sand') {
        var cxx = ridgeCrestX(wz);
        var dd = wx - cxx;
        if (dd > -3.5) {
          var cy = ridgeH(cxx, wz);
          var dh = cy - wy;
          if (dh < 1.10 && dh > -0.05) {
            // grazing sun spills over the brink in broken fingers of light,
            // with one hot thread right on the edge
            var below = clamp(1 - dh / 1.10, 0, 1);
            var puff = vnoise(wz * 1.30 + 3.0, dh * 1.60 + 1.1, 74);
            crestRim = Math.pow(below, 2.8) * smooth((puff - 0.50) * 4.5) * 1.22
                     + Math.pow(below, 14.0) * 0.34;
          }
        }
      }
      // calcrete crust and a scatter of dark clasts
      var crust = smooth((vnoise(wx * 0.52 + 3.0, wz * 0.60 + 1.0, 92) - 0.55) * 4.0)
                * smooth((vnoise(wx * 2.1 + 1.0, wz * 2.4 + 4.0, 93) - 0.40) * 2.6);
      tone *= 1 + crust * 0.075;
      // grain and sparse quartz
      var gx = Math.floor(wx * 260), gz = Math.floor(wz * 260);
      var grain = hash2i(gx, gz, 5);
      var grainFade = 1 / (1 + dist * 0.42);
      tone *= 1 - 0.03 * grainFade + grain * 0.075 * grainFade;
      var cm = vnoise(wx * 13.0 + 2.0, wz * 13.0 + 7.0, 220) - 0.5;
      var cm2 = vnoise(wx * 37.0 + 5.0, wz * 37.0 + 1.0, 221) - 0.5;
      var cm3 = vnoise(wx * 112.0 + 8.0, wz * 112.0 + 3.0, 222) - 0.5;
      var cmF = clamp(1 - dist / 26, 0, 1);
      var cmC = clamp(1 - dist / 7, 0, 1);
      ar *= 1 + (cm * 0.13 + cm2 * 0.085 + cm3 * 0.055 * cmC) * cmF;
      ag *= 1 + (cm * 0.125 + cm2 * 0.080 + cm3 * 0.050 * cmC) * cmF;
      ab *= 1 + (cm * 0.105 + cm2 * 0.070 + cm3 * 0.045 * cmC) * cmF;
      var sparkle = hash2i(gx >> 1, gz >> 1, 77);
      var spark = (sparkle > 0.997 ? (sparkle - 0.997) * 46 : 0) * Math.max(0, 1 - dist * 0.10);
      ar *= tone + spark * 0.55; ag *= tone + spark * 0.48; ab *= tone + spark * 0.36;
      specMask = 0.0;
    } else if (kind === 'plaster') {
      // lime wash: broad damp, tide marks, a web of hairline cracks, fine tooth
      var pb = vnoise(u * 0.085 + 3.1, v * 0.085 + 0.4, 101);
      var pbig = vnoise(u * 1.05 + 8.3, v * 0.95 + 6.4, 110);
      var pmid = vnoise(u * 4.4 + 1.7, v * 4.2 + 5.2, 102);
      var pfine = vnoise(u * 16.0 + 0.4, v * 16.0 + 2.1, 103);
      var ptooth = vnoise(u * 58.0 + 3.0, v * 58.0 + 6.0, 118);
      var tone = 0.80 + (pb - 0.5) * 0.38 + (pbig - 0.5) * 0.27
               + (pmid - 0.5) * 0.155 + (pfine - 0.5) * 0.074
               + (ptooth - 0.5) * 0.070;
      // trowel sweep and uneven lime wash at arm's length
      var trowel = Math.sin(u * 7.5 + v * 0.9 + vnoise(u * 0.6 + 2.0, v * 0.5 + 7.0, 119) * 4.0);
      tone *= 1 + trowel * 0.034 * (0.4 + 0.6 * pbig);
      // broad grime and sun-bleach patina, survives distance and defocus
      var pgrime = vnoise(u * 0.33 + 11.0, v * 0.31 + 5.0, 133);
      tone *= 1 - smooth((pgrime - 0.40) * 1.9) * 0.100;
      var pbleach = vnoise(u * 0.21 + 4.0, v * 0.27 + 9.0, 134);
      tone *= 1 + smooth((pbleach - 0.58) * 2.2) * 0.055;
      // damp rises from the ground; the tide mark is the hard edge, not a blob
      var dField = vnoise(u * 0.32 + 8.0, v * 0.50 + 2.0, 104)
                 + 0.35 * vnoise(u * 1.3 + 1.0, v * 2.0 + 4.0, 105)
                 - (0.60 + 0.15 * clamp(wy / 3.4, 0, 1));
      var damp = clamp(dField * 3.2, 0, 1);
      tone *= 1 - damp * 0.075;
      var baseD = clamp((1.20 - wy) / 1.20, 0, 1);
      tone *= 1 - baseD * (0.085 + 0.055 * vnoise(u * 0.7 + 3.0, 1.0, 130));
      tone *= 1 - Math.exp(-Math.abs(wy - 1.06) * 9.0) * 0.045;
      var tide = Math.exp(-Math.abs(dField - 0.055) * 125.0)
               * smooth((1.55 - wy) / 1.55)
               * smooth((vnoise(u * 2.4 + 1.0, v * 3.1 + 4.0, 131) - 0.34) * 2.4);
      tone *= 1 - tide * 0.055;
      // rain runs from the string course; a soft tide line below it
      var rain = vnoise(u * 8.0 + 4.0, v * 0.30 + 1.0, 128);
      tone *= 1 - smooth((rain - 0.60) * 4.0) * 0.055;
      var sillTide = Math.exp(-Math.abs(wy - 3.52) * 4.5)
                   * smooth((vnoise(u * 0.8 + 2.0, 1.0, 129) - 0.34) * 2.4);
      tone *= 1 - sillTide * 0.045;
      // cracks: narrow, dark, branching where the warp fields cross
      var cw1 = vnoise(u * 1.15 + 2.0, v * 1.15 + 4.0, 106) * 0.45;
      var cw2 = vnoise(u * 1.15 + 6.0, v * 1.15 + 1.0, 107) * 0.45;
      var n1 = vnoise(u * 13.0 + cw1, v * 0.85 + cw2, 108);
      var n2 = vnoise(u * 7.5 - cw2, v * 2.60 + cw1, 109);
      var n3 = vnoise(u * 22.0 + 1.0, v * 7.5 + 5.0, 112);
      var crack = smooth((0.0058 - Math.abs(n1 - 0.5)) / 0.0058) * 1.00
                + smooth((0.0034 - Math.abs(n2 - 0.5)) / 0.0034) * 0.42
                + smooth((0.0020 - Math.abs(n3 - 0.5)) / 0.0020) * 0.16;
      // branch roots: the web closes and opens instead of running as a loop
      crack *= 0.34 + 0.66 * smooth((vnoise(u * 2.7 + 1.0, v * 7.5 + 3.0, 126) - 0.40) * 3.4);
      var crackZone = smooth((vnoise(u * 0.22 + 5.0, v * 0.22 + 1.0, 119) - 0.30) * 2.6);
      crack *= (0.35 + 0.65 * crackZone) * (0.55 + 0.45 * smooth((vnoise(u * 4.2 + 7.0, v * 5.4 + 2.0, 127) - 0.34) * 3.0)) * (1 / (1 + dist * 0.070));
      var ck = clamp(crack, 0, 1) * 0.88;
      ar *= 1 - ck; ag *= 1 - ck; ab *= 1 - ck;
      // a few blown patches where the render has fallen away
      var blow = smooth((vnoise(u * 2.6 + 12.0, v * 3.1 + 4.0, 105) - 0.905) * 26.0)
               * smooth((vnoise(u * 9.0 + 2.0, v * 10.0 + 1.0, 108) - 0.42) * 3.0);
      if (blow > 0.01) {
        ar = ar * (1 - blow * 0.50) + 0.44 * blow * 0.50;
        ag = ag * (1 - blow * 0.50) + 0.39 * blow * 0.50;
        ab = ab * (1 - blow * 0.50) + 0.33 * blow * 0.50;
        ar *= 1 - blow * 0.10; ag *= 1 - blow * 0.10; ab *= 1 - blow * 0.10;
      }
      // lime tooth: a shallow normal break so raking light finds the surface
      var bmp = (vnoise(u * 24.0 + 2.0, v * 13.0 + 7.0, 124) - 0.5) * 0.040
              + (vnoise(u * 68.0 + 1.0, v * 52.0 + 3.0, 125) - 0.5) * 0.018;
      nx += bmp * 0.80; ny += bmp * 0.18; nz += bmp * 0.50;
      var pn = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= pn; ny /= pn; nz /= pn;
      specMask = 0.0;
    } else if (kind === 'wood') {
      // boards run vertically; every board its own umber, grain and silvering
      var pitch = 0.138;
      var bi = Math.floor(u / pitch);
      var bf = u / pitch - bi;
      var btint = 0.90 + hash2i(bi, 3, 301) * 0.20;
      var bnear = Math.min(bf, 1 - bf);
      var gap = smooth((0.022 - bnear) / 0.022);
      var grain = vnoise(u * 30.0 + bi * 7.3, v * 1.1, 111);
      var grain2 = vnoise(u * 78.0 + bi * 3.1, v * 5.5, 112);
      var knotN = vnoise(u * 2.8 + bi * 1.7, v * 6.0, 113);
      var knot = smooth((0.040 - Math.abs(knotN - 0.5)) / 0.040)
               * smooth((vnoise(u * 0.9 + bi * 5.0, v * 0.9 + 2.0, 114) - 0.62) * 5.0);
      var splitN = Math.abs(vnoise(u * 4.6 + bi * 2.0, v * 0.22 + 1.0, 116) - 0.5);
      var split = smooth((0.010 - splitN) / 0.010)
                * smooth((vnoise(u * 0.3 + 9.0, v * 0.3 + 3.0, 117) - 0.55) * 4.0);
      var wd = btint * (0.86 + (grain - 0.5) * 0.20 + (grain2 - 0.5) * 0.09);
      wd *= 1 - gap * 0.52;
      wd *= 1 - knot * 0.35;
      wd *= 1 - split * 0.55;
      // deep gaps read almost black; board faces keep a warm umber
      ar *= wd * (1 - gap * 0.25); ag *= wd * (1 - gap * 0.28); ab *= wd * (1 - gap * 0.30);
      // sun-silvered timber: grey fibres over the umber
      var silver = clamp((vnoise(u * 0.50 + 1.0, v * 0.19 + 4.0, 115) - 0.46) * 1.2, 0, 0.24);
      ar = ar * (1 - silver) + 0.335 * silver;
      ag = ag * (1 - silver) + 0.310 * silver;
      ab = ab * (1 - silver) + 0.278 * silver;
      // a dark stain in the sheltered bottoms of boards
      var darkst = clamp((vnoise(u * 0.62 + 6.0, v * 0.33 + 8.0, 118) - 0.56) * 2.4, 0, 1);
      ar *= 1 - darkst * 0.18; ag *= 1 - darkst * 0.17; ab *= 1 - darkst * 0.15;
      specMask = 0.10;
    } else if (kind === 'glass') {
      // dirty transmission: green-grey, dark room behind, grime at the rebate
      var gu = clamp(qu, 0, 1), gv = clamp(qv, 0, 1);
      var gd = vnoise(gu * 4.5 + 1.0, gv * 4.5 + 3.0, 141);
      var streak = vnoise(gu * 1.6 + 4.0, gv * 22.0, 142);
      var dustg = vnoise(gu * 9.0 + 2.0, gv * 2.5 + 5.0, 143);
      var eg = Math.min(Math.min(gu, 1 - gu), Math.min(gv, 1 - gv));
      var edge = smooth((0.10 - eg) / 0.10);
      var dirt = clamp(0.40 + (gd - 0.5) * 0.55 + (streak - 0.5) * 0.35 + edge * 0.40, 0, 1);
      ar = 0.115 + dustg * 0.055 + dirt * 0.070;
      ag = 0.130 + dustg * 0.060 + dirt * 0.074;
      ab = 0.118 + dustg * 0.052 + dirt * 0.066;
      // the lower half of a pane holds the dark room, the top catches more sky
      var roomk = 0.58 + gv * 0.38;
      ar *= roomk; ag *= roomk; ab *= roomk;
      // grime gathers in the rebate: darker, slightly green, broken by runs
      ar = ar * (1 - edge * 0.42) + 0.040 * edge * 0.42;
      ag = ag * (1 - edge * 0.38) + 0.055 * edge * 0.38;
      ab = ab * (1 - edge * 0.36) + 0.048 * edge * 0.36;
      // a faint cool wash from the sky in the upper glass
      var skyWash = smooth((gv - 0.58) / 0.42) * 0.018;
      ar += skyWash * 0.85; ag += skyWash * 1.00; ab += skyWash * 1.10;
      specMask = 1.0;
    } else if (kind === 'metal' || kind === 'roof') {
      var m1 = vnoise(u * 1.4 + 3.0, v * 1.4 + 1.0, 131);
      var m2 = vnoise(u * 4.2 + 0.7, v * 4.2 + 5.0, 132);
      var m3 = vnoise(u * 0.9 + 5.0, v * 2.3 + 3.0, 134);
      var rust = clamp((m1 - 0.46) * 1.9, 0, 1) * clamp(1.25 - m2 * 0.7, 0, 1);
      var mtone = 0.78 + m2 * 0.24 + m3 * 0.10;
      if (kind === 'roof') {
        // mill-finish sheet, dusty and stained; the ribs are geometry, not paint
        var dustK = clamp((vnoise(u * 0.42 + 2.0, v * 0.42 + 8.0, 133) - 0.38) * 1.6, 0, 0.72);
        ar = ar * mtone * (1 - dustK) + 0.60 * dustK;
        ag = ag * mtone * (1 - dustK) + 0.52 * dustK;
        ab = ab * mtone * (1 - dustK) + 0.40 * dustK;
        rust *= 0.62;
      } else {
        ar *= mtone; ag *= mtone; ab *= mtone;
      }
      ar = ar * (1 - rust * 0.50) + 0.285 * rust;
      ag = ag * (1 - rust * 0.50) + 0.150 * rust;
      ab = ab * (1 - rust * 0.50) + 0.072 * rust;
      specMask = 0.25;
    } else if (kind === 'rust') {
      var r1 = vnoise(u * 3.4 + 2.0, v * 3.4 + 7.0, 135);
      var r2 = vnoise(u * 12.0 + 1.0, v * 12.0 + 6.0, 136);
      var r3 = vnoise(u * 34.0 + 5.0, v * 34.0 + 2.0, 137);
      var rk = 0.72 + r1 * 0.44 + r2 * 0.16 + (r3 - 0.5) * 0.20;
      ar *= rk; ag *= rk * 0.96; ab *= rk * 0.90;
    } else if (kind === 'paper') {
      // faded lining paper: vertical sheet seams and damp, no printed stripe
      var qbig = vnoise(u * 0.95 + 2.0, v * 0.95 + 6.0, 151);
      var qmid = vnoise(u * 4.2 + 0.5, v * 4.2 + 3.0, 154);
      var qstain = vnoise(u * 0.30 + 7.0, v * 0.46 + 2.0, 152);
      var seamU = u / 0.53;
      var seam = Math.abs(seamU - Math.floor(seamU + 0.5));
      var qt = 0.80 + qbig * 0.17 + qmid * 0.05;
      if (seam < 0.006) qt *= 0.86;
      ar *= qt; ag *= qt; ab *= qt * 0.97;
      if (qstain > 0.56) {
        var sk = clamp((qstain - 0.58) * 0.55, 0, 0.14);
        ar *= 1 - sk * 0.26; ag *= 1 - sk * 0.30; ab *= 1 - sk * 0.34;
      }
      // torn edges at the bottom of sheets
      var tear = vnoise(u * 3.2 + 1.0, v * 0.4 + 8.0, 153);
      if (tear > 0.68 && wy < 2.4) {
        var tk = smooth((tear - 0.68) * 6.0);
        ar = ar * (1 - tk) + 0.30 * tk; ag = ag * (1 - tk) + 0.24 * tk; ab = ab * (1 - tk) + 0.17 * tk;
      }
      specMask = 0.0;
    } else if (kind === 'room') {
      // unlit interior: only a little bounce, with damp bloom near the floor
      var ri = vnoise(u * 0.55 + 4.0, v * 0.70 + 1.0, 137);
      var rt = 0.52 + ri * 0.34;
      ar *= rt; ag *= rt * 0.97; ab *= rt * 0.93;
      specMask = 0.0;
    } else if (kind === 'skycard') {
      // emissive blown-out sky behind the roof hole
      ar = 1.22; ag = 1.20; ab = 1.12;
      specMask = 0.0;
    } else if (kind === 'stone') {
      var sbig = vnoise(u * 1.6 + 2.0, v * 1.6 + 4.0, 138);
      var sfine = vnoise(u * 12.0, v * 12.0, 139);
      var st = 0.84 + sbig * 0.20 + sfine * 0.08;
      ar *= st; ag *= st; ab *= st;
      specMask = 0.0;
    } else if (kind === 'brick') {
      var bbig = vnoise(u * 0.9 + 1.0, v * 0.9 + 3.0, 161);
      var bgrit = vnoise(u * 9.0, v * 9.0, 162);
      var bt = 0.78 + bbig * 0.26 + bgrit * 0.12;
      ar *= bt; ag *= bt; ab *= bt;
      specMask = 0.0;
    } else if (kind === 'floor') {
      var pw = 0.192;
      var prow = Math.floor(v / pw);
      var pf = (v / pw) - prow;
      var poff = hash2i(prow, 0, 171) * 3.0;
      var pal = u + poff;
      var pend = Math.abs(pal / 2.3 - Math.floor(pal / 2.3 + 0.5)) * 2.3;
      var pboard = 0.935 + hash2i(prow, 7, 172) * 0.065;
      var pgrain = vnoise(pal * 1.4, v * 18.0, 173) * 0.075 + vnoise(pal * 7.0, v * 60.0, 176) * 0.035;
      var pwear = vnoise(u * 0.55 + 2.0, v * 0.55 + 4.0, 174);
      var ft = pboard * (0.78 + pgrain + pwear * 0.16);
      if (pf < 0.022 || pf > 0.978) ft *= 0.58;
      if (pend < 0.012) ft *= 0.62;
      // sand dust settles in the boards
      var dust = clamp((vnoise(u * 0.9 + 5.0, v * 0.9 + 1.0, 175) - 0.45) * 1.8, 0, 1);
      ar = ar * ft * (1 - dust * 0.45) + 0.58 * dust * 0.45;
      ag = ag * ft * (1 - dust * 0.45) + 0.50 * dust * 0.45;
      ab = ab * ft * (1 - dust * 0.45) + 0.38 * dust * 0.45;
      specMask = 0.05;
    } else if (kind === 'ceil') {
      var cbig = vnoise(u * 0.55 + 1.0, v * 0.55 + 6.0, 181);
      var cstain = vnoise(u * 0.3 + 4.0, v * 0.3 + 2.0, 182);
      var ct = 0.76 + cbig * 0.26;
      ar *= ct; ag *= ct; ab *= ct;
      if (cstain > 0.58) {
        var ck = (cstain - 0.58) * 1.5;
        ar *= 1 - ck * 0.22; ag *= 1 - ck * 0.24; ab *= 1 - ck * 0.24;
      }
    } else if (kind === 'dark') {
      ar *= 0.6; ag *= 0.6; ab *= 0.6;
    } else {
      var o1 = vnoise(u * 1.1 + 1.0, v * 1.1 + 3.0, 191);
      var ot = 0.78 + o1 * 0.26;
      ar *= ot; ag *= ot; ab *= ot;
    }

    // global weathering: every opaque surface carries dust and age
    if (kind !== 'glass' && kind !== 'dark' && kind !== 'sand' && kind !== 'pour') {
      var wA = vnoise(u * 0.42 + 3.3, v * 0.42 + 7.1, 121);
      var wB = vnoise(u * 1.9 + 2.0, v * 1.9 + 0.8, 122);
      var wf = 0.82 + wA * 0.26 + wB * 0.06;
      var baseDamp = clamp(1 - wy / 1.35, 0, 1) * 0.14;
      ar *= wf * (1 - baseDamp) ; ag *= wf * (1 - baseDamp * 1.15); ab *= wf * (1 - baseDamp * 1.25);
    }

    var ndl0 = nx * LGT.lx + ny * LGT.ly + nz * LGT.lz;
    if (ndl0 < 0) ndl0 = 0;
    var soff = (SM ? SM.texel : 0.08) * 2.4;
    var slopeB = SM ? SM.texel * 2.4 * Math.sqrt(Math.max(0, 1 - ndl0 * ndl0)) / Math.max(0.30, ndl0) : 0;
    if (kind === 'sand' || kind === 'pour') slopeB = Math.max(slopeB, ACT_NUM === 1 ? 0.42 : 0.62);
    var vis = sunVis(wx + nx * soff, wy + ny * soff, wz + nz * soff, slopeB);
    if (kind === 'sand' && ACT_NUM === 3) vis = 1.0;
    var ndl = ndl0;
    var sun = ndl * vis;
    var sky = ao * (0.58 + 0.42 * (ny * 0.5 + 0.5));
    var bounce = ao * (0.55 - 0.45 * ny);
    if (wx > -6.9 && wx < 6.9 && wz > -20.2 && wz < 6.9 && wy < 6.9) {
      // interior: a low neutral fill, not a warm wash
      sky *= 0.55; bounce *= 0.95;
    }

    var sunK = kind === 'glass' ? 0.16 : 1.0;
    if (inside) {
      sun *= 0.95;
      // sand heaped against an interior wall is lit by the room, never by
      // direct sun: its steep faces must not flash white
      if (kind === 'sand' || kind === 'pour') sun *= 0.55;
      if (kind === 'sand' && ny < 0.25) sun *= 0.16;
    }
    var litR = LGT.sunR * sun * sunK + LGT.skyR * sky + LGT.bounceR * bounce + LGT.warmR * glow;
    var litG = LGT.sunG * sun * sunK + LGT.skyG * sky + LGT.bounceG * bounce + LGT.warmG * glow;
    var litB = LGT.sunB * sun * sunK + LGT.skyB * sky + LGT.bounceB * bounce + LGT.warmB * glow;

    var r = ar * litR, g = ag * litG, b = ab * litB;
    // low Act II sun: the open sand keeps its ochre rather than going olive
    if (kind === 'sand' && ACT_NUM === 2) { r *= 1.18; g *= 1.12; b *= 1.02; }
    if ((kind === 'sand' || kind === 'pour') &&
        wx > -6.9 && wx < 6.9 && wz > -20.2 && wz < 6.9 && wy < 6.9) {
      var sAmb = (0.55 + 0.45 * ao) * (ACT_NUM === 3 ? 1.22 : 1.15);
      r += 0.098 * sAmb; g += 0.080 * sAmb; b += 0.060 * sAmb;
    }
    if (kind !== 'skycard') {
      r += 0.014; g += 0.014; b += 0.017;
      // cool window light pooling in the sheltered rooms
      var inK = clamp(1 - ao * 1.65, 0, 1);
      if (inK > 0.01) {
        r += LGT.skyR * inK * 0.14 + LGT.bounceR * inK * 0.10;
        g += LGT.skyG * inK * 0.15 + LGT.bounceG * inK * 0.10;
        b += LGT.skyB * inK * 0.18 + LGT.bounceB * inK * 0.10;
      }
      // warm sand bounce on the undersides of beams and ceilings
      var under = clamp(-ny * 1.15, 0, 1);
      if (under > 0.01) {
        r += LGT.bounceR * under * 0.26;
        g += LGT.bounceG * under * 0.26;
        b += LGT.bounceB * under * 0.26;
      }
      // interiors get a real base ambient. Skylight through the openings is
      // cool, sand bounce is warm; together they must read bone, not navy.
      var inside = wx > -6.9 && wx < 6.9 && wz > -20.2 && wz < 6.9 && wy < 6.9;
      if (inside) {
        var ambK = 0.60 + 0.40 * ao;
        var ambA = ACT_NUM === 3 ? 2.05 : (ACT_NUM === 2 ? 1.32 : (ACT_NUM === 4 ? 1.12 : 1.0));
        r += 0.084 * ambK * ambA; g += 0.077 * ambK * ambA; b += 0.068 * ambK * ambA;
        if (ny < -0.20) {
          var bu = -ny * (ACT_NUM === 2 ? 0.052 : 0.036);
          r += bu; g += bu * 0.82; b += bu * 0.62;
        }
        var wSide = clamp(nx * 0.80 - nz * 0.20, 0, 1) * ao;
        var lowW = clamp(1 - wy / 3.15, 0, 1);
        var wN = 0.72 + 0.56 * vnoise(wy * 1.1 + 0.5, wz * 0.55 + 2.0, 221);
        r += (0.105 * lowW + 0.014) * wSide * wN;
        g += (0.068 * lowW + 0.010) * wSide * wN;
        b += (0.034 * lowW + 0.007) * wSide * wN;
      }
      // Act III: warm light from the eastern arch spills onto the corridor's
      // dead near-left wall; the far wall stays cooler, so the space reads in depth
      if (ACT_NUM === 3 && inside) {
        var b3x = 1.13 - wx, b3y = 1.40 - wy, b3z = -6.0 - wz;
        var b3d2 = b3x * b3x * 0.55 + b3z * b3z * 0.35 + b3y * b3y * 0.10;
        var b3k = 0.22 / (1 + b3d2 * 0.12);
        r += (LGT.warmR * 0.75 + LGT.skyR * 0.35) * b3k;
        g += (LGT.warmG * 0.75 + LGT.skyG * 0.35) * b3k;
        b += (LGT.warmB * 0.75 + LGT.skyB * 0.35) * b3k;
      }
    }
    // grazing sun along the Act I brink: a hot, thin line that survives the grade
    if (crestRim > 0.002) {
      r += crestRim * 1.80;
      g += crestRim * 1.06;
      b += crestRim * 0.48;
    }

    // blown-out sky card behind the roof hole ignores scene light
    if (kind === 'skycard') {
      SR = 2.55; SG = 2.46; SB = 2.24;
      return;
    }

    // contact shadow where walls, trims and joinery meet the ground
    if (Math.abs(ny) < 0.72 && wy < 0.78) {
      var cs = 0.58 + 0.42 * clamp(wy / 0.78, 0, 1);
      r *= cs; g *= cs; b *= cs;
    }

    if (specMask > 0) {
      var sp = specMask * (kind === 'glass' ? 0.46 : 0.12);
      // sky reflection, strongest at grazing angles
      var fres = Math.pow(1 + vd, kind === 'glass' ? 2.2 : 4);
      skyAt(-tx + 2 * nx * vd, -ty + 2 * ny * vd, -tz + 2 * nz * vd);
      var rf = (kind === 'glass' ? 0.12 + 0.88 * fres : 0.05 + 0.95 * fres) * sp * (kind === 'glass' ? 1.10 : 1.0);
      r += SKR * rf; g += SKG * rf; b += SKB * rf;
      if (vis > 0.01 && ndl > 0) {
        var ph = Math.pow(Math.max(0, -vd * 0.0 + ndl), 28) * vis * 1.4;
        r += LGT.sunR * ph * 0.6 * specMask;
        g += LGT.sunG * ph * 0.55 * specMask;
        b += LGT.sunB * ph * 0.45 * specMask;
      }
      if (kind === 'glass') {
        // dark interior seen through the pane, and a soft sky band in the upper glass
        r += 0.010; g += 0.012; b += 0.014;
        var gvv = clamp(qv, 0, 1);
        var skyBand = smooth((gvv - 0.58) / 0.42) * 0.045;
        r += LGT.skyR * skyBand * 1.3; g += LGT.skyG * skyBand * 1.3; b += LGT.skyB * skyBand * 1.3;
        // a second, tighter reflection streak near the top edge
        var glint = smooth((gvv - 0.86) / 0.14) * 0.022;
        r += LGT.skyR * glint * 1.6; g += LGT.skyG * glint * 1.6; b += LGT.skyB * glint * 1.6;
      }
    }

    // dust haze, thicker near the ground, tinted by the sky behind
    var dxp = wx - CAMPX, dyp = wy - CAMPY, dzp = wz - CAMPZ;
    var dist = Math.sqrt(dxp * dxp + dyp * dyp + dzp * dzp);
    var haze = 1 - Math.exp(-dist * LGT.fogD * (1.0 + 0.9 * Math.exp(-Math.max(0, wy) * 0.16)));
    if (haze > 0.002) {
      var hz = haze * 0.94;
      r = r * (1 - hz) + LGT.fogR * hz * 0.66;
      g = g * (1 - hz) + LGT.fogG * hz * 0.66;
      b = b * (1 - hz) + LGT.fogB * hz * 0.66;
    }
    SR = r; SG = g; SB = b;
  }
  /* ═══════════════════════════════════════════════════════════════════════
     CAMERA — five continuous moves, hard cuts only at 9.2 / 21.4 / 37.2 / 47.0
     ═══════════════════════════════════════════════════════════════════════ */
  function smoother(u) { u = u < 0 ? 0 : u > 1 ? 1 : u; return u * u * u * (u * (u * 6 - 15) + 10); }
  function keyed3(keys, u, out) {
    var n = keys.length, i;
    if (u <= keys[0][0]) { out[0] = keys[0][1]; out[1] = keys[0][2]; out[2] = keys[0][3]; return out; }
    for (i = 0; i < n - 1; i++) {
      if (u <= keys[i + 1][0]) {
        var a = keys[i], b = keys[i + 1];
        var s = smoother((u - a[0]) / (b[0] - a[0] || 1));
        out[0] = a[1] + (b[1] - a[1]) * s;
        out[1] = a[2] + (b[2] - a[2]) * s;
        out[2] = a[3] + (b[3] - a[3]) * s;
        return out;
      }
    }
    var l = keys[n - 1];
    out[0] = l[1]; out[1] = l[2]; out[2] = l[3];
    return out;
  }
  function keyed1(keys, u) {
    var n = keys.length, i;
    if (u <= keys[0][0]) return keys[0][1];
    for (i = 0; i < n - 1; i++) {
      if (u <= keys[i + 1][0]) {
        var a = keys[i], b = keys[i + 1];
        return a[1] + (b[1] - a[1]) * smoother((u - a[0]) / (b[0] - a[0] || 1));
      }
    }
    return keys[n - 1][1];
  }

  var CAM_P = [0, 2, 30], CAM_T = [0, 2, 0], CAM_FOV = 33, CAM_UPZ = 0;
  var ACT1_POS = [
    [0.000, 0, 0, 63.0],
    [0.450, 0, 0, 61.0],
    [1.000, 0, 0, 58.6]
  ];
  var ACT1_TGT = [
    [0.000, 0, 0, 31.0],
    [1.000, 0, 0, 29.0]
  ];
  function act1Rig() {
    var z = CAM_P[2];
    var cx = ridgeCrestX(z) + 4.5;
    CAM_P[0] = cx;
    CAM_P[1] = ridgeH(cx, z) + 1.65;
    var tz = CAM_T[2];
    var tcx = ridgeCrestX(tz) + 5.0;
    CAM_T[0] = tcx;
    CAM_T[1] = CAM_P[1] - 3.0;
  }

  var ACT2_POS = [
    [0.000, -2.9, 1.86, 36.0],
    [0.250, -2.4, 1.83, 28.0],
    [0.450, -1.2, 1.79, 14.0],
    [0.540, -0.30, 1.76, 10.4],
    [0.630, 0.02, 1.72, 9.6],
    [0.780, 0.06, 1.68, 4.9],
    [1.000, 0.10, 1.64, 1.2]
  ];
  var ACT2_TGT = [
    [0.000, -0.4, 3.55, 6.8],
    [0.250, -0.3, 3.10, 6.7],
    [0.450, -0.15, 2.25, 6.6],
    [0.540, 0.0, 1.95, 5.2],
    [0.630, 0.0, 1.72, 0.5],
    [0.780, 0.0, 1.66, -3.5],
    [1.000, 0.0, 1.58, -8.0]
  ];

  var ACT3_POS = [
    [0.000, 0.05, 1.58, 2.3],
    [0.197, 0.10, 1.57, -2.6],
    [0.467, 0.15, 1.56, -8.0],
    [0.689, 0.10, 1.55, -11.4],
    [0.852, -0.20, 1.55, -13.2],
    [1.000, -0.60, 1.63, -15.2]
  ];
  var ACT3_TGT = [
    [0.000, 0.0, 1.50, -12.0],
    [0.300, -0.4, 1.55, -13.0],
    [0.500, -3.0, 1.75, -14.5],
    [0.689, -4.5, 1.35, -19.5],
    [0.850, -2.0, 2.6, -18.0],
    [1.000, 1.10, 3.6, -16.4]
  ];

  var ACT4_POS = [
    [0.000, 1.55, 1.70, -0.60],
    [0.283, 1.85, 1.95, -1.55],
    [0.521, 2.20, 2.20, -2.60],
    [0.764, 2.55, 2.45, -3.40],
    [1.000, 2.85, 2.65, -3.95]
  ];
  var ACT4_TGT = [
    [0.000, 3.70, 6.30, -6.90],
    [0.400, 3.85, 6.60, -6.95],
    [0.750, 4.05, 6.90, -7.00],
    [1.000, 4.15, 7.05, -7.10]
  ];

  var ACT5_POS = [
    [0.000, 4.15, 9.60, -6.80],
    [0.170, 9.00, 13.20, 4.00],
    [0.380, 20.00, 21.00, 30.00],
    [0.620, 38.00, 33.50, 72.00],
    [0.850, 60.00, 44.50, 112.0],
    [1.000, 76.00, 52.20, 142.0]
  ];
  var ACT5_TGT = [
    [0.000, 0.0, 5.50, -40.0],
    [0.170, -1.0, 5.40, -48.0],
    [0.380, -3.0, 6.20, -52.0],
    [0.620, -5.0, 8.20, -55.0],
    [0.850, -7.0, 9.60, -58.0],
    [1.000, -9.0, 10.80, -60.0]
  ];

  function cameraAt(t) {
    var p, q, u, fov;
    if (t < 9.2) {
      u = t / 9.2;
      keyed3(ACT1_POS, u, CAM_P); keyed3(ACT1_TGT, u, CAM_T); fov = 34.5; CAM_UPZ = 0;
      act1Rig();
      CAM_P[1] += Math.sin(t * 0.41 + 0.2) * 0.004;
      CAM_T[1] += Math.sin(t * 0.33 + 1.4) * 0.006;
    } else if (t < 21.4) {
      u = (t - 9.2) / 12.2;
      keyed3(ACT2_POS, u, CAM_P); keyed3(ACT2_TGT, u, CAM_T); fov = 33.0; CAM_UPZ = 0;
      // hold the facade off-centre through the approach; settle on the door at the cut
      CAM_T[0] += Math.sin(u * Math.PI) * 0.55;
    } else if (t < 37.2) {
      u = (t - 21.4) / 15.8;
      keyed3(ACT3_POS, u, CAM_P); keyed3(ACT3_TGT, u, CAM_T); fov = 41.5; CAM_UPZ = 0;
    } else if (t < 47.0) {
      u = (t - 37.2) / 9.8;
      keyed3(ACT4_POS, u, CAM_P); keyed3(ACT4_TGT, u, CAM_T); fov = 54.0; CAM_UPZ = 0;
    } else {
      u = (t - 47.0) / 13.0;
      keyed3(ACT5_POS, u, CAM_P); keyed3(ACT5_TGT, u, CAM_T);
      fov = keyed1([[0, 27.0], [0.423, 28.6], [0.654, 30.0], [0.885, 30.8], [1, 31.2]], u);
      CAM_UPZ = 0;
    }
    // a heavy tripod in wind: sub-pixel breath, never a shake
    var br = 0.0034;
    CAM_P[0] += Math.sin(t * 0.63 + 0.7) * br;
    CAM_P[1] += Math.sin(t * 0.47 + 2.1) * br * 0.8;
    CAM_T[0] += Math.sin(t * 0.41 + 1.1) * br * 0.6;
    CAM_T[1] += Math.sin(t * 0.53 + 0.2) * br * 0.7;
    CAM_FOV = fov;
  }

  /* ── projection ───────────────────────────────────────────────────────── */
  var NV = 0;
  var PCX, PCY, PCZ, PSX, PSY, PIZ;
  var CAM_R = [1, 0, 0], CAM_U = [0, 1, 0], CAM_F = [0, 0, -1];
  var CAMPX = 0, CAMPY = 0, CAMPZ = 0;
  var FOCAL = 900, CXS = 0, CYS = 0;

  function allocCam() {
    NV = vX.length;
    PCX = new Float32Array(NV); PCY = new Float32Array(NV); PCZ = new Float32Array(NV);
    PSX = new Float32Array(NV); PSY = new Float32Array(NV); PIZ = new Float32Array(NV);
  }

  function setupCamera() {
    CAMPX = CAM_P[0]; CAMPY = CAM_P[1]; CAMPZ = CAM_P[2];
    var fx = CAM_T[0] - CAMPX, fy = CAM_T[1] - CAMPY, fz = CAM_T[2] - CAMPZ;
    var fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;
    var ux = 0, uy = 1, uz = 0;
    if (CAM_UPZ) { ux = 0; uy = 0; uz = -1; }
    var rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
    var rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (rl < 1e-4) { rx = 1; ry = 0; rz = 0; rl = 1; }
    rx /= rl; ry /= rl; rz /= rl;
    var upx = ry * fz - rz * fy, upy = rz * fx - rx * fz, upz = rx * fy - ry * fx;
    CAM_R[0] = rx; CAM_R[1] = ry; CAM_R[2] = rz;
    CAM_U[0] = upx; CAM_U[1] = upy; CAM_U[2] = upz;
    CAM_F[0] = fx; CAM_F[1] = fy; CAM_F[2] = fz;
    FOCAL = (H * 0.5) / Math.tan(CAM_FOV * 0.5 * Math.PI / 180);
    CXS = W * 0.5; CYS = H * 0.5;
    // roll: the faintest gate lean, < 1 px
    var roll = Math.sin(ACT_NUM * 2.1 + 0.4) * 0.0009;
    var cr = Math.cos(roll), sr = Math.sin(roll);
    var nrx = CAM_R[0] * cr + CAM_U[0] * sr, nry = CAM_R[1] * cr + CAM_U[1] * sr, nrz = CAM_R[2] * cr + CAM_U[2] * sr;
    var nux = CAM_U[0] * cr - CAM_R[0] * sr, nuy = CAM_U[1] * cr - CAM_R[1] * sr, nuz = CAM_U[2] * cr - CAM_R[2] * sr;
    CAM_R[0] = nrx; CAM_R[1] = nry; CAM_R[2] = nrz;
    CAM_U[0] = nux; CAM_U[1] = nuy; CAM_U[2] = nuz;
  }

  function projectAll() {
    var n = vX.length;
    var rx = CAM_R[0], ry = CAM_R[1], rz = CAM_R[2];
    var ux = CAM_U[0], uy = CAM_U[1], uz = CAM_U[2];
    var fx = CAM_F[0], fy = CAM_F[1], fz = CAM_F[2];
    var px = CAMPX, py = CAMPY, pz = CAMPZ, F = FOCAL, cx = CXS, cy = CYS;
    for (var i = 0; i < n; i++) {
      var dx = vX[i] - px, dy = vY[i] - py, dz = vZ[i] - pz;
      var cz = dx * fx + dy * fy + dz * fz;
      PCZ[i] = cz;
      var ccx = dx * rx + dy * ry + dz * rz;
      var ccy = dx * ux + dy * uy + dz * uz;
      PCX[i] = ccx; PCY[i] = ccy;
      if (cz > 0.08) {
        PSX[i] = cx + F * ccx / cz;
        PSY[i] = cy - F * ccy / cz;
        PIZ[i] = 1 / cz;
      } else {
        PIZ[i] = 0;
      }
    }
  }
  /* ═══════════════════════════════════════════════════════════════════════
     RASTERISER — z-buffered, two-sided, perspective-correct
     ═══════════════════════════════════════════════════════════════════════ */
  var COL = null, COLB = null, ZB = null, RAY = null;
  var RS = new Float64Array(4 * 13);
  var CL = new Float64Array(3 * 13);
  var CL2 = new Float64Array(4 * 13);
  var _c = 0, _sr = 0, _sg = 0, _sb = 0;

  function allocFrameBuffers() {
    COL = new Float32Array(NX * 3);
    COLB = new Float32Array(NX * 3);
    ZB = new Float32Array(NX);
    RAY = new Float32Array(NX * 3);
  }

  function gatherVert(dstArr, dstOff, i) {
    dstArr[dstOff] = PCX[i]; dstArr[dstOff + 1] = PCY[i]; dstArr[dstOff + 2] = PCZ[i];
    dstArr[dstOff + 3] = vX[i]; dstArr[dstOff + 4] = vY[i]; dstArr[dstOff + 5] = vZ[i];
    dstArr[dstOff + 6] = vNX[i]; dstArr[dstOff + 7] = vNY[i]; dstArr[dstOff + 8] = vNZ[i];
    dstArr[dstOff + 9] = vU[i]; dstArr[dstOff + 10] = vV[i];
    dstArr[dstOff + 11] = vAO[i]; dstArr[dstOff + 12] = vGLOW[i];
  }

  function putRS(dst, i) {
    var iz = PIZ[i], o = dst * 13;
    RS[o] = PSX[i]; RS[o + 1] = PSY[i]; RS[o + 2] = iz;
    RS[o + 3] = vX[i] * iz; RS[o + 4] = vY[i] * iz; RS[o + 5] = vZ[i] * iz;
    RS[o + 6] = vNX[i] * iz; RS[o + 7] = vNY[i] * iz; RS[o + 8] = vNZ[i] * iz;
    RS[o + 9] = vU[i] * iz; RS[o + 10] = vV[i] * iz;
    RS[o + 11] = vAO[i] * iz; RS[o + 12] = vGLOW[i] * iz;
  }

  function clipNearPlane() {
    var out = 0, i, k;
    for (i = 0; i < 3; i++) {
      var j = i === 2 ? 0 : i + 1;
      var ci = CL[i * 13 + 2], cj = CL[j * 13 + 2];
      var ini = ci >= 0.08, inj = cj >= 0.08;
      if (ini) {
        for (k = 0; k < 13; k++) CL2[out * 13 + k] = CL[i * 13 + k];
        out++;
      }
      if (ini !== inj) {
        var t = (0.08 - ci) / (cj - ci);
        for (k = 0; k < 13; k++) CL2[out * 13 + k] = CL[i * 13 + k] + (CL[j * 13 + k] - CL[i * 13 + k]) * t;
        out++;
      }
    }
    return out;
  }

  function projectClipped(cnt) {
    for (var i = 0; i < cnt; i++) {
      var o = i * 13;
      var cx = CL2[o], cy = CL2[o + 1], cz = CL2[o + 2];
      if (cz < 0.079) cz = 0.079;
      var iz = 1 / cz;
      RS[o] = CXS + FOCAL * cx / cz;
      RS[o + 1] = CYS - FOCAL * cy / cz;
      RS[o + 2] = iz;
      RS[o + 3] = CL2[o + 3] * iz; RS[o + 4] = CL2[o + 4] * iz; RS[o + 5] = CL2[o + 5] * iz;
      RS[o + 6] = CL2[o + 6] * iz; RS[o + 7] = CL2[o + 7] * iz; RS[o + 8] = CL2[o + 8] * iz;
      RS[o + 9] = CL2[o + 9] * iz; RS[o + 10] = CL2[o + 10] * iz;
      RS[o + 11] = CL2[o + 11] * iz; RS[o + 12] = CL2[o + 12] * iz;
    }
  }

  function rasterReady(cnt, mt) {
    for (var i = 1; i + 1 < cnt; i++) rasterOne(0, i, i + 1, mt);
  }

  function rasterOne(ia, ib, ic, mt) {
    var oa = ia * 13, ob = ib * 13, oc = ic * 13;
    var x0 = RS[oa], y0 = RS[oa + 1], iz0 = RS[oa + 2];
    var x1 = RS[ob], y1 = RS[ob + 1], iz1 = RS[ob + 2];
    var x2 = RS[oc], y2 = RS[oc + 1], iz2 = RS[oc + 2];
    var area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (area > -0.05 && area < 0.05) return;
    var sg = area < 0 ? -1 : 1;
    if (sg < 0) area = -area;
    var minX = Math.floor(Math.min(x0, x1, x2)); if (minX < 0) minX = 0;
    var maxX = Math.ceil(Math.max(x0, x1, x2)); if (maxX > W - 1) maxX = W - 1;
    var minY = Math.floor(Math.min(y0, y1, y2)); if (minY < 0) minY = 0;
    var maxY = Math.ceil(Math.max(y0, y1, y2)); if (maxY > H - 1) maxY = H - 1;
    if (minX > maxX || minY > maxY) return;
    var e0 = ((x2 - x1) * (minY + 0.5 - y1) - (y2 - y1) * (minX + 0.5 - x1)) * sg;
    var e1 = ((x0 - x2) * (minY + 0.5 - y2) - (y0 - y2) * (minX + 0.5 - x2)) * sg;
    var de0x = -(y2 - y1) * sg, de0y = (x2 - x1) * sg;
    var de1x = -(y0 - y2) * sg, de1y = (x0 - x2) * sg;
    var de2x = -de0x - de1x, de2y = -de0y - de1y;
    var a_wx0 = RS[oa + 3], a_wy0 = RS[oa + 4], a_wz0 = RS[oa + 5];
    var a_nx0 = RS[oa + 6], a_ny0 = RS[oa + 7], a_nz0 = RS[oa + 8];
    var a_u0 = RS[oa + 9], a_v0 = RS[oa + 10], a_ao0 = RS[oa + 11], a_gl0 = RS[oa + 12];
    var a_wx1 = RS[ob + 3], a_wy1 = RS[ob + 4], a_wz1 = RS[ob + 5];
    var a_nx1 = RS[ob + 6], a_ny1 = RS[ob + 7], a_nz1 = RS[ob + 8];
    var a_u1 = RS[ob + 9], a_v1 = RS[ob + 10], a_ao1 = RS[ob + 11], a_gl1 = RS[ob + 12];
    var a_wx2 = RS[oc + 3], a_wy2 = RS[oc + 4], a_wz2 = RS[oc + 5];
    var a_nx2 = RS[oc + 6], a_ny2 = RS[oc + 7], a_nz2 = RS[oc + 8];
    var a_u2 = RS[oc + 9], a_v2 = RS[oc + 10], a_ao2 = RS[oc + 11], a_gl2 = RS[oc + 12];
    var den = e0 * iz0 + e1 * iz1 + (area - e0 - e1) * iz2;
    var nwx = e0 * a_wx0 + e1 * a_wx1 + (area - e0 - e1) * a_wx2;
    var nwy = e0 * a_wy0 + e1 * a_wy1 + (area - e0 - e1) * a_wy2;
    var nwz = e0 * a_wz0 + e1 * a_wz1 + (area - e0 - e1) * a_wz2;
    var nnx = e0 * a_nx0 + e1 * a_nx1 + (area - e0 - e1) * a_nx2;
    var nny = e0 * a_ny0 + e1 * a_ny1 + (area - e0 - e1) * a_ny2;
    var nnz = e0 * a_nz0 + e1 * a_nz1 + (area - e0 - e1) * a_nz2;
    var nu = e0 * a_u0 + e1 * a_u1 + (area - e0 - e1) * a_u2;
    var nv = e0 * a_v0 + e1 * a_v1 + (area - e0 - e1) * a_v2;
    var nao = e0 * a_ao0 + e1 * a_ao1 + (area - e0 - e1) * a_ao2;
    var ngl = e0 * a_gl0 + e1 * a_gl1 + (area - e0 - e1) * a_gl2;
    var ix0 = iz0, ix1 = iz1, ix2 = iz2;
    var dd_x = de0x * ix0 + de1x * ix1 + (-de0x - de1x) * ix2;
    var dnwx = de0x * a_wx0 + de1x * a_wx1 + (-de0x - de1x) * a_wx2;
    var dnwy = de0x * a_wy0 + de1x * a_wy1 + (-de0x - de1x) * a_wy2;
    var dnwz = de0x * a_wz0 + de1x * a_wz1 + (-de0x - de1x) * a_wz2;
    var dnnx = de0x * a_nx0 + de1x * a_nx1 + (-de0x - de1x) * a_nx2;
    var dnny = de0x * a_ny0 + de1x * a_ny1 + (-de0x - de1x) * a_ny2;
    var dnnz = de0x * a_nz0 + de1x * a_nz1 + (-de0x - de1x) * a_nz2;
    var dnu = de0x * a_u0 + de1x * a_u1 + (-de0x - de1x) * a_u2;
    var dnv = de0x * a_v0 + de1x * a_v1 + (-de0x - de1x) * a_v2;
    var dnao = de0x * a_ao0 + de1x * a_ao1 + (-de0x - de1x) * a_ao2;
    var dngl = de0x * a_gl0 + de1x * a_gl1 + (-de0x - de1x) * a_gl2;
    var rowE0 = e0, rowE1 = e1;
    var rowDen = den, rowNwx = nwx, rowNwy = nwy, rowNwz = nwz;
    var rowNnx = nnx, rowNny = nny, rowNnz = nnz, rowNu = nu, rowNv = nv;
    var rowNao = nao, rowNgl = ngl;
    var E0, E1, E2, D, NWX, NWY, NWZ, NNX, NNY, NNZ, NU, NV, NAO, NGL;
    var invArea = 1 / area;
    for (var py = minY; py <= maxY; py++) {
      E0 = rowE0; E1 = rowE1; E2 = area - rowE0 - rowE1;
      D = rowDen; NWX = rowNwx; NWY = rowNwy; NWZ = rowNwz;
      NNX = rowNnx; NNY = rowNny; NNZ = rowNnz; NU = rowNu; NV = rowNv;
      NAO = rowNao; NGL = rowNgl;
      var rowOff = py * W;
      for (var px = minX; px <= maxX; px++) {
        if (E0 >= 0 && E1 >= 0 && E2 >= 0 && D > 1e-8) {
          var zz = area / D;
          var qi = rowOff + px;
          if (zz < ZB[qi]) {
            var inv = 1 / D;
            var tx = RAY[qi * 3], ty = RAY[qi * 3 + 1], tz = RAY[qi * 3 + 2];
            shade(NWX * inv, NWY * inv, NWZ * inv,
                  NNX * inv, NNY * inv, NNZ * inv,
                  NU * inv, NV * inv, NAO * inv, NGL * inv, mt, tx, ty, tz);
            var c3 = qi * 3;
            COL[c3] = SR; COL[c3 + 1] = SG; COL[c3 + 2] = SB;
            ZB[qi] = zz;
          }
        }
        E0 += de0x; E1 += de1x; E2 += de2x;
        D += dd_x; NWX += dnwx; NWY += dnwy; NWZ += dnwz;
        NNX += dnnx; NNY += dnny; NNZ += dnnz;
        NU += dnu; NV += dnv; NAO += dnao; NGL += dngl;
      }
      rowE0 += de0y; rowE1 += de1y;
      rowDen += (de0y * ix0 + de1y * ix1 + (-de0y - de1y) * ix2);
      rowNwx += de0y * a_wx0 + de1y * a_wx1 + (-de0y - de1y) * a_wx2;
      rowNwy += de0y * a_wy0 + de1y * a_wy1 + (-de0y - de1y) * a_wy2;
      rowNwz += de0y * a_wz0 + de1y * a_wz1 + (-de0y - de1y) * a_wz2;
      rowNnx += de0y * a_nx0 + de1y * a_nx1 + (-de0y - de1y) * a_nx2;
      rowNny += de0y * a_ny0 + de1y * a_ny1 + (-de0y - de1y) * a_ny2;
      rowNnz += de0y * a_nz0 + de1y * a_nz1 + (-de0y - de1y) * a_nz2;
      rowNu += de0y * a_u0 + de1y * a_u1 + (-de0y - de1y) * a_u2;
      rowNv += de0y * a_v0 + de1y * a_v1 + (-de0y - de1y) * a_v2;
      rowNao += de0y * a_ao0 + de1y * a_ao1 + (-de0y - de1y) * a_ao2;
      rowNgl += de0y * a_gl0 + de1y * a_gl1 + (-de0y - de1y) * a_gl2;
    }
  }
  /* ═══════════════════════════════════════════════════════════════════════
     LIGHT RIG / SCENE DRAW / SKY
     ═══════════════════════════════════════════════════════════════════════ */
  var ACT_NUM = 1;

  function setLight(t) {
    var dk = clamp((t - 42.0) / 5.0, 0, 1);
    LGT.dusk = dk;
    if (t >= 47.0) {
      // review-a golden dusk: low amber sun, warm dust haze, neutral-cool shadow
      LGT.L = TO_SUN_DUSK; LGT.dusk = 1; SM = SM_DUSK;
      LGT.sunR = 2.15; LGT.sunG = 0.98; LGT.sunB = 0.46;
      LGT.skyR = 0.105; LGT.skyG = 0.125; LGT.skyB = 0.200;
      LGT.bounceR = 0.240; LGT.bounceG = 0.140; LGT.bounceB = 0.078;
      LGT.warmR = 0.42; LGT.warmG = 0.27; LGT.warmB = 0.15;
      LGT.fogR = 0.50; LGT.fogG = 0.345; LGT.fogB = 0.265;
      LGT.fogD = 0.00085; LGT.expo = 0.96; LGT.actExpo = 0.82; LGT.skyGain = 0.94;
    } else {
      // review-a daylight: hard, warm sun with a low, warm-grey sky fill
      LGT.L = (t < 9.2) ? TO_SUN_RIDGE : TO_SUN_MAIN;
      SM = (t < 9.2) ? SM_RIDGE : (ACT_NUM === 5 ? SM_MAIN : SM_HOUSE);
      LGT.sunR = 2.16 + (1.95 - 2.16) * dk;
      LGT.sunG = 1.78 + (1.24 - 1.78) * dk;
      LGT.sunB = 1.28 + (0.60 - 1.28) * dk;
      LGT.skyR = 0.205 + (0.115 - 0.205) * dk;
      LGT.skyG = 0.270 + (0.135 - 0.270) * dk;
      LGT.skyB = 0.370 + (0.205 - 0.370) * dk;
      LGT.bounceR = 0.345 + (0.235 - 0.345) * dk;
      LGT.bounceG = 0.228 + (0.140 - 0.228) * dk;
      LGT.bounceB = 0.130 + (0.080 - 0.130) * dk;
      LGT.warmR = 0.60 + (0.46 - 0.60) * dk;
      LGT.warmG = 0.40 + (0.28 - 0.40) * dk;
      LGT.warmB = 0.22 + (0.14 - 0.22) * dk;
      LGT.fogR = 0.80 + (0.62 - 0.80) * dk;
      LGT.fogG = 0.73 + (0.45 - 0.73) * dk;
      LGT.fogB = 0.60 + (0.32 - 0.60) * dk;
      LGT.fogD = t < 9.2 ? 0.0016 : 0.0012;
      LGT.expo = 0.94;
      LGT.actExpo = ACT_NUM === 1 ? 0.86 : ACT_NUM === 2 ? 0.74 : ACT_NUM === 3 ? 0.74 : (0.57 + 0.39 * dk);
      LGT.skyGain = 1.0;
      if (ACT_NUM === 1) {
        LGT.skyR = 0.26; LGT.skyG = 0.31; LGT.skyB = 0.42;
        LGT.bounceR = 0.40; LGT.bounceG = 0.255; LGT.bounceB = 0.145;
      }
    }
    LGT.lx = LGT.L[0]; LGT.ly = LGT.L[1]; LGT.lz = LGT.L[2];
  }

  var CREST_E = null;
  function buildCrestElevation() {
    if (!CREST_E) CREST_E = new Float32Array(W);
    var F = FOCAL, rx = CAM_R[0], rz = CAM_R[2], fx = CAM_F[0], fz = CAM_F[2];
    for (var x = 0; x < W; x++) {
      var cx = (x + 0.5) - CXS;
      var dx = rx * cx + fx * F, dz = rz * cx + fz * F;
      var il = 1 / (Math.sqrt(dx * dx + dz * dz) || 1);
      dx *= il; dz *= il;
      var best = -1.4;
      for (var q = 3; q < 210; q += 3) {
        var px = CAMPX + dx * q, pz = CAMPZ + dz * q;
        var hh = 0;
        if (px > 698 && px < 822 && pz > -96 && pz < 96) hh = ridgeH(px, pz);
        var e = Math.atan2(hh - CAMPY, q);
        if (e > best) best = e;
      }
      CREST_E[x] = best;
    }
  }

  function fillSky() {
    var F = FOCAL, rx = CAM_R[0], ry = CAM_R[1], rz = CAM_R[2];
    var ux = CAM_U[0], uy = CAM_U[1], uz = CAM_U[2];
    var fx = CAM_F[0], fy = CAM_F[1], fz = CAM_F[2];
    var p = 0;
    for (var y = 0; y < H; y++) {
      var cy = CYS - (y + 0.5);
      for (var x = 0; x < W; x++) {
        var cx = (x + 0.5) - CXS;
        var dx = rx * cx + ux * cy + fx * F;
        var dy = ry * cx + uy * cy + fy * F;
        var dz = rz * cx + uz * cy + fz * F;
        var il = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
        dx *= il; dy *= il; dz *= il;
        RAY[p * 3] = dx; RAY[p * 3 + 1] = dy; RAY[p * 3 + 2] = dz;
        skyAt(dx, dy, dz);
        if (ACT_NUM === 1) {
          var ce = CREST_E[x];
          var el = Math.asin(dy > 1 ? 1 : dy < -1 ? -1 : dy);
          var dr = el - ce;
          if (dr > -0.004 && dr < 0.055) {
            var rk = 1 - dr / 0.055;
            rk = rk * rk * (1 - smooth((ce + 0.02) / 0.30));
            var hay = Math.exp(-Math.max(0, dr) * 34) * 0.22 + Math.exp(-Math.max(0, dr) * 9.0) * 0.045;
            SKR += hay * 0.60 + rk * 0.035;
            SKG += hay * 0.36 + rk * 0.020;
            SKB += hay * 0.16 + rk * 0.009;
          }
        }
        COL[p * 3] = SKR; COL[p * 3 + 1] = SKG; COL[p * 3 + 2] = SKB;
        ZB[p] = 1e9;
        p++;
      }
    }
  }

  function drawScene(t0, t1) {
    for (var ti = t0; ti < t1; ti++) {
      var a = tA[ti], b = tB[ti], c = tC[ti];
      var pa = PIZ[a], pb = PIZ[b], pc = PIZ[c];
      if (pa === 0 && pb === 0 && pc === 0) continue;
      var mt = MATS[tM[ti]];
      if (pa > 0 && pb > 0 && pc > 0) {
        var ax = PSX[a], ay = PSY[a], bx = PSX[b], by = PSY[b], cx2 = PSX[c], cy2 = PSY[c];
        if ((ax < -2 && bx < -2 && cx2 < -2) || (ax > W + 2 && bx > W + 2 && cx2 > W + 2)) continue;
        if ((ay < -2 && by < -2 && cy2 < -2) || (ay > H + 2 && by > H + 2 && cy2 > H + 2)) continue;
        putRS(0, a); putRS(1, b); putRS(2, c);
        rasterReady(3, mt);
      } else {
        gatherVert(CL, 0, a); gatherVert(CL, 13, b); gatherVert(CL, 26, c);
        var cnt = clipNearPlane();
        if (cnt < 3) continue;
        projectClipped(cnt);
        rasterReady(cnt, mt);
      }
    }
  }
  /* ═══════════════════════════════════════════════════════════════════════
     POST — depth of field, halation, tone map, filmic resample, grain
     ═══════════════════════════════════════════════════════════════════════ */
  var SMALL = null, BLOOM = null, BW = 0, BH = 0;
  var OUT_IMG = null, OUT_D = null, AA_BUF = null;

  function allocPost() {
    SMALL = new Uint8ClampedArray(NX * 4);
    BW = Math.max(2, W >> 2); BH = Math.max(2, H >> 2);
    BLOOM = new Float32Array(BW * BH * 3);
  }
  var BLOOM2 = null;
  function ensureBloom2() { if (!BLOOM2) BLOOM2 = new Float32Array(BW * BH * 3); }

  function dofPass(focus, amp, maxR) {
    if (amp <= 0.01) return;
    var src = COL, dst = COLB;
    var i, p;
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        p = y * W + x;
        var z = ZB[p];
        var c3 = p * 3;
        if (z > 1e8) {
          dst[c3] = src[c3]; dst[c3 + 1] = src[c3 + 1]; dst[c3 + 2] = src[c3 + 2];
          continue;
        }
        var invz = 1 / z;
        var coc = Math.abs(invz - 1 / focus) * amp;
        if (coc > maxR) coc = maxR;
        if (coc < 0.4) {
          dst[c3] = src[c3]; dst[c3 + 1] = src[c3 + 1]; dst[c3 + 2] = src[c3 + 2];
          continue;
        }
        var rad = coc;
        var r = 0, g = 0, b = 0, ws = 0;
        for (var k = 0; k < 6; k++) {
          var ang = k * 1.0472 + 0.35;
          var ox = Math.round(Math.cos(ang) * rad), oy = Math.round(Math.sin(ang) * rad * 0.94);
          var xx = x + ox, yy = y + oy;
          if (xx < 0) xx = 0; if (xx >= W) xx = W - 1;
          if (yy < 0) yy = 0; if (yy >= H) yy = H - 1;
          var q = (yy * W + xx) * 3;
          var wz = 1 / Math.max(0.01, ZB[yy * W + xx]);
          var w = 1 / (1 + Math.abs(wz - invz) * 2.5);
          r += src[q] * w; g += src[q + 1] * w; b += src[q + 2] * w; ws += w;
        }
        r /= ws; g /= ws; b /= ws;
        dst[c3] = src[c3] + (r - src[c3]) * 0.9;
        dst[c3 + 1] = src[c3 + 1] + (g - src[c3 + 1]) * 0.9;
        dst[c3 + 2] = src[c3 + 2] + (b - src[c3 + 2]) * 0.9;
      }
    }
    COL = dst; COLB = src;
  }

  function acesFit(x) {
    if (x < 0) x = 0;
    return (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  }

  function toneMap() {
    var expo = LGT.expo * LGT.actExpo;
    var lift = 0.012;
    for (var i = 0; i < NX; i++) {
      var c3 = i * 3;
      var r = COL[c3] * expo, g = COL[c3 + 1] * expo, b = COL[c3 + 2] * expo;
      r = acesFit(r); g = acesFit(g); b = acesFit(b);
      // review-a filmic S-curve: lifted, warm highlights, neutral-cool shadows
      r = 0.455 + (r - 0.455) * 1.13; g = 0.455 + (g - 0.455) * 1.13; b = 0.455 + (b - 0.455) * 1.13;
      if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0;
      r = lift + r * 0.992;
      g = lift * 0.98 + g * 0.992;
      b = lift * 1.06 + b * 0.992;
      var lum = r * 0.2126 + g * 0.7152 + b * 0.0722;
      var sh = (0.30 - lum); if (sh > 0) { b += sh * 0.035; g += sh * 0.008; }
      var hi = (lum - 0.55); if (hi > 0) { r += hi * 0.038; g += hi * 0.015; }
      var sat = 1.055;
      r = lum + (r - lum) * sat; g = lum + (g - lum) * sat; b = lum + (b - lum) * sat;
      if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0;
      var o = i * 4;
      SMALL[o] = r * 255; SMALL[o + 1] = g * 255; SMALL[o + 2] = b * 255; SMALL[o + 3] = 255;
    }
  }

  function makeBloom() {
    ensureBloom2();
    var i, x, y;
    BLOOM.fill(0);
    for (y = 0; y < BH; y++) {
      for (x = 0; x < BW; x++) {
        var r = 0, g = 0, b = 0;
        for (var yy = 0; yy < 4; yy++) {
          var sy = y * 4 + yy; if (sy >= H) sy = H - 1;
          for (var xx = 0; xx < 4; xx++) {
            var sx = x * 4 + xx; if (sx >= W) sx = W - 1;
            var q = (sy * W + sx) * 4;
            r += SMALL[q]; g += SMALL[q + 1]; b += SMALL[q + 2];
          }
        }
        r /= 16; g /= 16; b /= 16;
        var p = (y * BW + x) * 3;
        BLOOM[p] = Math.max(0, r - 158) * 0.62;
        BLOOM[p + 1] = Math.max(0, g - 150) * 0.58;
        BLOOM[p + 2] = Math.max(0, b - 140) * 0.50;
      }
    }
    // separable blur, two passes of [1 4 6 4 1]
    var wts = [1, 4, 6, 4, 1];
    for (var pass = 0; pass < 2; pass++) {
      for (y = 0; y < BH; y++) {
        for (x = 0; x < BW; x++) {
          var rr = 0, gg = 0, bb = 0;
          for (i = -2; i <= 2; i++) {
            var sx2 = x + i; if (sx2 < 0) sx2 = 0; if (sx2 >= BW) sx2 = BW - 1;
            var p2 = (y * BW + sx2) * 3;
            rr += BLOOM[p2] * wts[i + 2]; gg += BLOOM[p2 + 1] * wts[i + 2]; bb += BLOOM[p2 + 2] * wts[i + 2];
          }
          var p3 = (y * BW + x) * 3;
          BLOOM2[p3] = rr / 16; BLOOM2[p3 + 1] = gg / 16; BLOOM2[p3 + 2] = bb / 16;
        }
      }
      for (y = 0; y < BH; y++) {
        for (x = 0; x < BW; x++) {
          var r4 = 0, g4 = 0, b4 = 0;
          for (i = -2; i <= 2; i++) {
            var sy2 = y + i; if (sy2 < 0) sy2 = 0; if (sy2 >= BH) sy2 = BH - 1;
            var p4 = (sy2 * BW + x) * 3;
            r4 += BLOOM2[p4] * wts[i + 2]; g4 += BLOOM2[p4 + 1] * wts[i + 2]; b4 += BLOOM2[p4 + 2] * wts[i + 2];
          }
          var p5 = (y * BW + x) * 3;
          BLOOM[p5] = r4 / 16; BLOOM[p5 + 1] = g4 / 16; BLOOM[p5 + 2] = b4 / 16;
        }
      }
    }
  }

  function sampleSmall(sx, sy, out) {
    var x0 = Math.floor(sx), y0 = Math.floor(sy);
    var fx = sx - x0, fy = sy - y0;
    var x1 = x0 + 1, y1 = y0 + 1;
    if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0;
    if (x1 < 0) x1 = 0; if (y1 < 0) y1 = 0;
    if (x0 > W - 1) x0 = W - 1; if (y0 > H - 1) y0 = H - 1;
    if (x1 > W - 1) x1 = W - 1; if (y1 > H - 1) y1 = H - 1;
    var a = (y0 * W + x0) * 4, b = (y0 * W + x1) * 4;
    var c = (y1 * W + x0) * 4, d = (y1 * W + x1) * 4;
    var top_r = SMALL[a] + (SMALL[b] - SMALL[a]) * fx;
    var top_g = SMALL[a + 1] + (SMALL[b + 1] - SMALL[a + 1]) * fx;
    var top_b = SMALL[a + 2] + (SMALL[b + 2] - SMALL[a + 2]) * fx;
    var bot_r = SMALL[c] + (SMALL[d] - SMALL[c]) * fx;
    var bot_g = SMALL[c + 1] + (SMALL[d + 1] - SMALL[c + 1]) * fx;
    var bot_b = SMALL[c + 2] + (SMALL[d + 2] - SMALL[c + 2]) * fx;
    out[0] = top_r + (bot_r - top_r) * fy;
    out[1] = top_g + (bot_g - top_g) * fy;
    out[2] = top_b + (bot_b - top_b) * fy;
  }

  var _sa = [0, 0, 0], _sb = [0, 0, 0], _sc = [0, 0, 0];

  /* ── atmosphere: dust motes, shafts, pouring sand ─────────────────────── */
  function addPixelGlow(sx, sy, rad, cr, cg, cb, inten) {
    if (rad < 0.6) rad = 0.6;
    if (rad > 90) rad = 90;
    var x0 = Math.floor(sx - rad), x1 = Math.ceil(sx + rad);
    var y0 = Math.floor(sy - rad), y1 = Math.ceil(sy + rad);
    if (x1 < 0 || y1 < 0 || x0 >= W || y0 >= H) return;
    if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0;
    if (x1 > W - 1) x1 = W - 1; if (y1 > H - 1) y1 = H - 1;
    var inv = 1 / (rad * rad);
    var k = inten;
    for (var y = y0; y <= y1; y++) {
      var dy = y + 0.5 - sy;
      var row = y * W;
      for (var x = x0; x <= x1; x++) {
        var dx = x + 0.5 - sx;
        var d2 = (dx * dx + dy * dy) * inv;
        if (d2 >= 1) continue;
        var a = 1 - d2;
        a *= a;
        var p = (row + x) * 3;
        COL[p] += cr * k * a; COL[p + 1] += cg * k * a; COL[p + 2] += cb * k * a;
      }
    }
  }

  function addMote(wx, wy, wz, radW, cr, cg, cb, inten, soft) {
    var dx = wx - CAMPX, dy = wy - CAMPY, dz = wz - CAMPZ;
    var cz = dx * CAM_F[0] + dy * CAM_F[1] + dz * CAM_F[2];
    if (cz < 0.25) return;
    var ccx = dx * CAM_R[0] + dy * CAM_R[1] + dz * CAM_R[2];
    var ccy = dx * CAM_U[0] + dy * CAM_U[1] + dz * CAM_U[2];
    var sx = CXS + FOCAL * ccx / cz, sy = CYS - FOCAL * ccy / cz;
    if (sx < -100 || sy < -100 || sx > W + 100 || sy > H + 100) return;
    var ix = sx | 0, iy = sy | 0;
    if (ix < 0) ix = 0; if (iy < 0) iy = 0; if (ix > W - 1) ix = W - 1; if (iy > H - 1) iy = H - 1;
    if (ZB[iy * W + ix] < cz - 0.08) return;
    var rad = radW * FOCAL / cz;
    // real dust is sub-pixel; anything larger is a lens artefact we do not want
    if (rad > 3.2) rad = 3.2;
    addPixelGlow(sx, sy, rad * (soft || 1), cr, cg, cb, inten);
  }

  function addBeam(x0, y0, z0, x1, y1, z1, rad0, rad1, cr, cg, cb, inten, n) {
    n = n || 18;
    for (var i = 0; i < n; i++) {
      var f = i / (n - 1);
      var sway = Math.sin(f * 3.1) * 0.03;
      addMote(x0 + (x1 - x0) * f + sway, y0 + (y1 - y0) * f, z0 + (z1 - z0) * f,
        rad0 + (rad1 - rad0) * f, cr, cg, cb, inten / n * 1.5, 1.0);
    }
  }

  // A real volumetric shaft: a cone around a 3D segment, tested against the
  // depth buffer, so it is cut by walls, arches and rafters instead of being
  // pasted over them. This is what makes a window shaft read as light in air.
  function addShaftVolume(ax, ay, az, bx, by, bz, r0, r1, cr, cg, cb, inten) {
    var za = (ax - CAMPX) * CAM_F[0] + (ay - CAMPY) * CAM_F[1] + (az - CAMPZ) * CAM_F[2];
    var zb = (bx - CAMPX) * CAM_F[0] + (by - CAMPY) * CAM_F[1] + (bz - CAMPZ) * CAM_F[2];
    // never draw the part of the cone that is almost at the lens: it would
    // fill the frame with a flat wash
    if (zb < 2.0) return;
    if (za < 2.0) {
      var ca = (2.0 - za) / (zb - za);
      ax += (bx - ax) * ca; ay += (by - ay) * ca; az += (bz - az) * ca;
      r0 = r0 + (r1 - r0) * ca;
      za = 2.0;
    }
    var dax = ax - CAMPX, day = ay - CAMPY, daz = az - CAMPZ;
    var dbx = bx - CAMPX, dby = by - CAMPY, dbz = bz - CAMPZ;
    var sx0 = CXS + FOCAL * (dax * CAM_R[0] + day * CAM_R[1] + daz * CAM_R[2]) / za;
    var sy0 = CYS - FOCAL * (dax * CAM_U[0] + day * CAM_U[1] + daz * CAM_U[2]) / za;
    var sx1 = CXS + FOCAL * (dbx * CAM_R[0] + dby * CAM_R[1] + dbz * CAM_R[2]) / zb;
    var sy1 = CYS - FOCAL * (dbx * CAM_U[0] + dby * CAM_U[1] + dbz * CAM_U[2]) / zb;
    var radA = r0 * FOCAL / za, radB = r1 * FOCAL / zb;
    if (radA > 300) radA = 300; if (radB > 300) radB = 300;
    var m = Math.max(radA, radB) + 4;
    var x0 = Math.floor(Math.min(sx0, sx1) - m), x1 = Math.ceil(Math.max(sx0, sx1) + m);
    var y0 = Math.floor(Math.min(sy0, sy1) - m), y1 = Math.ceil(Math.max(sy0, sy1) + m);
    if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0;
    if (x1 > W - 1) x1 = W - 1; if (y1 > H - 1) y1 = H - 1;
    if (x1 < x0 || y1 < y0) return;
    var ex = bx - ax, ey = by - ay, ez = bz - az;
    var el2 = ex * ex + ey * ey + ez * ez || 1;
    var w0x = CAMPX - ax, w0y = CAMPY - ay, w0z = CAMPZ - az;
    var fcx = CAMPX * CAM_F[0] + CAMPY * CAM_F[1] + CAMPZ * CAM_F[2];
    var px, py, qi;
    for (py = y0; py <= y1; py++) {
      for (px = x0; px <= x1; px++) {
        qi = py * W + px;
        var ddx = RAY[qi * 3], ddy = RAY[qi * 3 + 1], ddz = RAY[qi * 3 + 2];
        var be = ddx * ex + ddy * ey + ddz * ez;
        var de = ddx * w0x + ddy * w0y + ddz * w0z;
        var ee = ex * w0x + ey * w0y + ez * w0z;
        var den = el2 - be * be;
        var ss, tt;
        if (den > 1e-5) {
          ss = (be * ee - el2 * de) / den;
          tt = (ee - be * de) / den;
        } else {
          ss = -de; tt = ee / el2;
        }
        if (tt < 0) { tt = 0; ss = -de; }
        else if (tt > 1) { tt = 1; ss = be - de; }
        if (ss < 0.45) continue;
        var qx = CAMPX + ddx * ss, qy = CAMPY + ddy * ss, qz = CAMPZ + ddz * ss;
        var ox = qx - (ax + ex * tt), oy = qy - (ay + ey * tt), oz = qz - (az + ez * tt);
        var d2 = ox * ox + oy * oy + oz * oz;
        var rad = r0 + (r1 - r0) * tt;
        var f = 1 - d2 / (rad * rad);
        if (f <= 0) continue;
        var cz = qx * CAM_F[0] + qy * CAM_F[1] + qz * CAM_F[2] - fcx;
        if (cz > ZB[qi] - 0.03) continue;
        f = f * f;
        var att = (0.45 + 0.55 / (1 + Math.max(0, cz - 2.0) * 0.18)) * smooth((cz - 2.0) / 1.3);
        if (att <= 0) continue;
        var k = inten * f * att;
        var c3 = qi * 3;
        COL[c3] += cr * k; COL[c3 + 1] += cg * k; COL[c3 + 2] += cb * k;
      }
    }
  }

  function moteAt(i, t, x0, x1, y0, y1, z0, z1, drift) {
    var a = hash2i(i, 1, 401), b = hash2i(i, 2, 402), c = hash2i(i, 3, 403);
    var x = x0 + (x1 - x0) * a + Math.sin(t * 0.23 + a * 6.28) * drift;
    var y = y0 + (y1 - y0) * ((b + t * 0.0045) % 1) + Math.sin(t * 0.31 + c * 6.28) * drift * 0.5;
    var z = z0 + (z1 - z0) * c + Math.cos(t * 0.19 + b * 6.28) * drift;
    return [x, y, z];
  }

  function drawAtmosphere(t) {
    var act = ACT_NUM;
    var i, m, I;
    if (act === 1) {
      // wind combing the crest: loose sand streaming off the lip
      for (i = 0; i < 26; i++) {
        var ph = hash2i(i, 7, 411) * 6.283;
        var f = ((t * 0.16 + hash2i(i, 8, 412)) % 1);
        var zz = 26 - f * 46 + Math.sin(ph) * 1.2;
        var xx = 766.0 + (hash2i(i, 9, 413) - 0.5) * 5.0 + (1 - f) * 2.2;
        var yy = ridgeH(xx + 4, zz) + 0.15 + f * 0.9;
        var s = 0.10 + hash2i(i, 10, 414) * 0.10;
        addMote(xx, yy, zz, s, 1.25, 1.02, 0.70, 0.055, 1.4);
      }
    } else if (act === 2) {
      // low sun in front of the facade: motes and the door cascade
      for (i = 0; i < 90; i++) {
        m = moteAt(i, t, -7.0, 7.0, 0.25, 5.2, 7.6, 20.0, 0.12);
        I = 0.10 + hash2i(i, 4, 421) * 0.16;
        addMote(m[0], m[1], m[2], 0.010 + hash2i(i, 5, 422) * 0.012, 1.10, 0.92, 0.66, I, 1.0);
      }
      // the stream: a curtain of grains over the sill
      for (i = 0; i < 80; i++) {
        var fx = hash2i(i, 11, 431) - 0.5;
        var fv = ((t * (0.42 + hash2i(i, 12, 432) * 0.22) + hash2i(i, 13, 433)) % 1);
        var py = 2.45 - fv * 2.45;
        var pz = 6.72 + fv * 0.55 + hash2i(i, 14, 434) * 0.16;
        addMote(fx * 1.05 + 0.02, py, pz, 0.030 + hash2i(i, 15, 435) * 0.030, 1.35, 1.08, 0.68, 0.10, 1.0);
      }
      // the sheet of sand slipping over the sill
      addMote(0.02, 0.62, 6.42, 0.62, 1.20, 0.97, 0.62, 0.028, 1.25);
      // a hard shaft off the front-window jamb, cutting the corridor
      if (t > 14.2) {
        var sk = smooth((t - 14.2) / 2.1);
        // one hard doorway shaft: the sun comes through the front door, over the
        // camera and down through the arch, so the air in front is a lit column
        addShaftVolume(0.00, 2.46, 6.52, 0.85, 0.02, 3.95, 0.22, 0.52, 1.24, 1.01, 0.73, 0.48 * sk);
        addShaftVolume(0.02, 2.45, 6.50, 0.55, 0.02, 4.10, 0.08, 0.24, 1.30, 1.08, 0.80, 0.26 * sk);
        // a narrower secondary blade from the front-right window
        addShaftVolume(0.45, 2.35, 6.40, 1.95, 0.03, 4.55, 0.12, 0.30, 1.14, 0.92, 0.64, 0.07 * sk);
        for (i = 0; i < 96; i++) {
          m = moteAt(i + 40, t, -0.35, 0.65, 0.05, 2.55, 2.0, 5.8, 0.05);
          I = 0.05 + hash2i(i, 9, 437) * 0.12;
          addMote(m[0], m[1], m[2], 0.008 + hash2i(i, 15, 438) * 0.007, 1.20, 1.00, 0.75, I * sk, 1.0);
        }
      }
      if (t > 17.9) {
        for (i = 0; i < 50; i++) {
          m = moteAt(i, t, -0.9, 0.9, 0.25, 2.6, 2.0, 6.3, 0.06);
          addMote(m[0], m[1], m[2], 0.010, 1.10, 0.90, 0.64, 0.06 + hash2i(i, 6, 436) * 0.05, 1.0);
        }
      }
      var ground = 0.30 + Math.sin(t * 2.2) * 0.02;
      addMote(-0.1, 0.035, 6.25, 0.55, 1.15, 0.92, 0.60, 0.02 * ground, 1.2);
    } else if (act === 3) {
      // shafts through the east window and the corridor end, with darkness between
      var pulse = 0.80 + 0.20 * Math.sin(t * 0.31);
      addShaftVolume(-0.35, 2.10, -12.02, -0.55, 0.03, -9.55, 0.15, 0.52, 1.20, 0.99, 0.78, 0.42 * pulse);
      addShaftVolume(-0.30, 1.95, -12.10, -0.20, 0.03, -10.40, 0.09, 0.30, 1.12, 0.94, 0.72, 0.10 * pulse);
      addShaftVolume(-0.92, 2.72, -19.40, -0.62, 0.03, -13.30, 0.14, 0.44, 1.16, 0.99, 0.80, 0.12);
      // motes suspended in the beams
      for (i = 0; i < 130; i++) {
        m = moteAt(i, t, -6.2, 6.2, 0.2, 3.1, -19.0, 6.0, 0.10);
        var lit = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(m[0] * 1.7 + m[2] * 0.9 + t * 0.6));
        I = (0.05 + hash2i(i, 6, 441) * 0.11) * lit;
        addMote(m[0], m[1], m[2], 0.008 + hash2i(i, 7, 442) * 0.010, 1.15, 0.96, 0.72, I, 1.0);
      }
      // concentrated dust in the east shaft
      for (i = 0; i < 70; i++) {
        var u = hash2i(i, 31, 471);
        var v = hash2i(i, 32, 472), w = hash2i(i, 33, 473);
        var axs = 6.88 + (1.42 - 6.88) * u, ays = 4.88 + (0.03 - 4.88) * u, azs = -3.40 + (-7.15 + 3.40) * u;
        var rr = 0.10 + 0.45 * u;
        m = [axs + (v - 0.5) * rr * 2, ays + (w - 0.5) * rr * 1.2, azs + (hash2i(i, 34, 474) - 0.5) * rr * 2];
        addMote(m[0], m[1], m[2], 0.007 + hash2i(i, 35, 475) * 0.008, 1.18, 0.99, 0.76, 0.06 + hash2i(i, 36, 476) * 0.10, 1.0);
      }
    } else if (act === 4) {
      var gold = clamp((t - 42.2) / 3.0, 0, 1);
      addShaftVolume(4.08, 7.15, -6.98, 4.95, 0.02, -9.30, 0.68, 1.55, 1.34 + gold * 0.60, 1.06 + gold * 0.30, 0.68 + gold * 0.06, 0.62);
      // slow falling grains through the shaft
      for (i = 0; i < 120; i++) {
        var gx = 2.95 + hash2i(i, 21, 461) * 2.30;
        var gz = -8.20 + hash2i(i, 22, 462) * 2.55;
        var gy = ((t * (0.055 + hash2i(i, 23, 463) * 0.05) + hash2i(i, 24, 464)) % 1);
        var yy2 = 7.0 - gy * 6.4;
        var s2 = 0.007 + hash2i(i, 25, 465) * 0.010;
        addMote(gx, yy2, gz, s2, 1.35 + gold * 0.6, 1.05 + gold * 0.25, 0.66, 0.22, 1.0);
      }
      for (i = 0; i < 60; i++) {
        m = moteAt(i, t, 2.8, 5.5, 0.4, 6.8, -8.4, -5.4, 0.08);
        addMote(m[0], m[1], m[2], 0.009, 1.10, 0.90, 0.62, 0.05 + hash2i(i, 26, 466) * 0.07, 1.0);
      }
    } else {
      // a few wind-borne grains over the town at dusk
      for (i = 0; i < 40; i++) {
        var q = moteAt(i, t, -40, 40, 2, 18, -60, 20, 0.4);
        addMote(q[0], q[1], q[2], 0.035, 1.10, 0.80, 0.55, 0.012, 1.2);
      }
    }
  }

  /* ── ray-marched volumetric haze: sun-lit air, one pass per frame ─────── */
  var VOL = null, VW = 0, VH = 0;
  function volumetricPass() {
    var act = ACT_NUM;
    VW = W >> 2; VH = H >> 2;
    if (!VOL) VOL = new Float32Array(VW * VH * 3);
    // Act V is one deep, sun-lit dust haze over the whole town, sky included
    var strength = act === 1 ? 0.12 : act === 2 ? 0.55 : act === 3 ? 0.45 : act === 5 ? 0.60 : 1.30;
    var Lx = LGT.lx, Ly = LGT.ly, Lz = LGT.lz;
    var fx = CAM_F[0], fy = CAM_F[1], fz = CAM_F[2];
    var steps = act === 5 ? 15 : 13, s, f, tt;
    for (var vy = 0; vy < VH; vy++) {
      for (var vx = 0; vx < VW; vx++) {
        var px0 = vx * 4 + 2, py0 = vy * 4 + 2;
        var qi = py0 * W + px0;
        var rdx = RAY[qi * 3], rdy = RAY[qi * 3 + 1], rdz = RAY[qi * 3 + 2];
        var z = ZB[qi];
        var dist;
        if (z > 1e8) {
          if (act !== 5) {
            var oz0 = (vy * VW + vx) * 3;
            VOL[oz0] = 0; VOL[oz0 + 1] = 0; VOL[oz0 + 2] = 0;
            continue;
          }
          dist = 55;
        } else {
          var denom = rdx * fx + rdy * fy + rdz * fz;
          if (denom < 0.12) denom = 0.12;
          dist = z / denom;
        }
        if (dist > 60) dist = 60;
        if (dist < 1.0) dist = 1.0;
        var acc = 0;
        for (s = 0; s < steps; s++) {
          f = (s + 0.5) / steps;
          tt = 0.45 + (dist - 0.45) * Math.pow(f, 1.45);
          var wx = CAMPX + rdx * tt, wy = CAMPY + rdy * tt, wz = CAMPZ + rdz * tt;
          var v = sunVis(wx, wy, wz);
          if (v > 0.015) {
            var ph = rdx * Lx + rdy * Ly + rdz * Lz;
            ph = ph > 0 ? Math.pow(ph, 5) : 0;
            var dens = 0.55 + 0.85 * Math.exp(-Math.max(0, wy) * 0.30);
            acc += v * (ph * 1.25 + 0.11) * dens;
          }
          // the roof-hole column in act IV reads as a soft, sky-fed shaft
          if (act === 4 && wy > 0.05 && wy < 7.45) {
            var hf = (7.45 - wy) / 7.45;
            var cx4 = 4.15 + 1.05 * hf, cz4 = -6.90 - 2.15 * hf;
            var ddx4 = wx - cx4, ddz4 = wz - cz4;
            var rad4 = 0.60 + 1.85 * hf;
            acc += 1.15 * Math.exp(-(ddx4 * ddx4 + ddz4 * ddz4) / (rad4 * rad4) * 2.4);
          }
        }
        acc *= (dist / steps) * 0.055 * strength;
        var o = (vy * VW + vx) * 3;
        if (act === 4) {
          VOL[o] = acc * 1.34; VOL[o + 1] = acc * 0.96; VOL[o + 2] = acc * 0.58;
        } else if (act === 3) {
          VOL[o] = acc * 1.10; VOL[o + 1] = acc * 0.98; VOL[o + 2] = acc * 0.84;
        } else if (act === 5) {
          VOL[o] = acc * 1.32; VOL[o + 1] = acc * 0.94; VOL[o + 2] = acc * 0.55;
        } else {
          VOL[o] = acc * 1.18; VOL[o + 1] = acc * 1.00; VOL[o + 2] = acc * 0.78;
        }
      }
    }
    // bilinear upsample, add
    var scx = VW / W, scy = VH / H;
    for (var y = 0; y < H; y++) {
      var sy = y * scy - 0.5;
      var yi = sy | 0; var yf = sy - yi;
      if (yi < 0) { yi = 0; yf = 0; }
      if (yi > VH - 2) { yi = VH - 2; yf = 1; }
      for (var x = 0; x < W; x++) {
        var sx = x * scx - 0.5;
        var xi = sx | 0; var xf = sx - xi;
        if (xi < 0) { xi = 0; xf = 0; }
        if (xi > VW - 2) { xi = VW - 2; xf = 1; }
        var i00 = (yi * VW + xi) * 3, i10 = i00 + 3, i01 = i00 + VW * 3, i11 = i01 + 3;
        var w00 = (1 - xf) * (1 - yf), w10 = xf * (1 - yf), w01 = (1 - xf) * yf, w11 = xf * yf;
        var c3 = (y * W + x) * 3;
        COL[c3] += VOL[i00] * w00 + VOL[i10] * w10 + VOL[i01] * w01 + VOL[i11] * w11;
        COL[c3 + 1] += VOL[i00 + 1] * w00 + VOL[i10 + 1] * w10 + VOL[i01 + 1] * w01 + VOL[i11 + 1] * w11;
        COL[c3 + 2] += VOL[i00 + 2] * w00 + VOL[i10 + 2] * w10 + VOL[i01 + 2] * w01 + VOL[i11 + 2] * w11;
      }
    }
  }

  function outputPass(frame) {
    if (!AA_BUF) AA_BUF = new Float32Array(OUT_W * OUT_H * 3);
    var invW = 1 / OUT_W, invH = 1 / OUT_H;
    var weaveX = Math.sin(frame * 0.031) * 0.45 + Math.sin(frame * 0.011 + 1.0) * 0.3;
    var weaveY = Math.cos(frame * 0.024 + 0.5) * 0.35;
    var bloomW = BW / W, bloomH = BH / H;
    var kbar = 0.0085;
    var ss = W / OUT_W;
    var k = 0, k3 = 0;
    for (var oy = 0; oy < OUT_H; oy++) {
      var ny = (oy + 0.5) * invH * 2 - 1;
      for (var ox = 0; ox < OUT_W; ox++) {
        var nx = (ox + 0.5) * invW * 2 - 1;
        var r2 = nx * nx + ny * ny;
        var bar = 1 + kbar * r2;
        var sx = ((nx * bar) * 0.5 + 0.5) * W - 0.5 + weaveX;
        var sy = ((ny * bar) * 0.5 + 0.5) * H - 0.5 + weaveY;
        var r, g, b;
        if (ss > 1.7) {
          r = 0; g = 0; b = 0;
          for (var sy4 = -1.5; sy4 <= 1.5; sy4 += 1.0) {
            for (var sx4 = -1.5; sx4 <= 1.5; sx4 += 1.0) {
              sampleSmall(sx + sx4 * ss * 0.25, sy + sy4 * ss * 0.25, _sa);
              r += _sa[0]; g += _sa[1]; b += _sa[2];
            }
          }
          r *= 0.0625; g *= 0.0625; b *= 0.0625;
        } else if (ss > 1.18) {
          var w3a = [0.25, 0.5, 0.25];
          r = 0; g = 0; b = 0;
          for (var sy3 = 0; sy3 < 3; sy3++) {
            for (var sx3 = 0; sx3 < 3; sx3++) {
              sampleSmall(sx + (sx3 - 1) * ss * 0.5, sy + (sy3 - 1) * ss * 0.5, _sa);
              var ww = w3a[sx3] * w3a[sy3];
              r += _sa[0] * ww; g += _sa[1] * ww; b += _sa[2] * ww;
            }
          }
        } else {
          sampleSmall(sx, sy, _sa);
          r = _sa[0]; g = _sa[1]; b = _sa[2];
        }
        // halation
        var bx = sx * bloomW, by = sy * bloomH;
        var bxi = bx | 0, byi = by | 0;
        if (bxi < 0) bxi = 0; if (byi < 0) byi = 0;
        if (bxi > BW - 2) bxi = BW - 2; if (byi > BH - 2) byi = BH - 2;
        var bf = (by - byi), bfx = (bx - bxi);
        var bi = (byi * BW + bxi) * 3;
        var bl_r = BLOOM[bi] * (1 - bfx) * (1 - bf) + BLOOM[bi + 3] * bfx * (1 - bf) + BLOOM[bi + BW * 3] * (1 - bfx) * bf + BLOOM[bi + BW * 3 + 3] * bfx * bf;
        var bl_g = BLOOM[bi + 1] * (1 - bfx) * (1 - bf) + BLOOM[bi + 4] * bfx * (1 - bf) + BLOOM[bi + BW * 3 + 1] * (1 - bfx) * bf + BLOOM[bi + BW * 3 + 4] * bfx * bf;
        var bl_b = BLOOM[bi + 2] * (1 - bfx) * (1 - bf) + BLOOM[bi + 5] * bfx * (1 - bf) + BLOOM[bi + BW * 3 + 2] * (1 - bfx) * bf + BLOOM[bi + BW * 3 + 5] * bfx * bf;
        var bloomK = ACT_NUM === 4 ? 0.80 : 1.0;
        r += (bl_r * 0.9 + bl_g * 0.18) * bloomK;
        g += (bl_g * 0.55 + bl_r * 0.10) * bloomK;
        b += (bl_b * 0.30) * bloomK;
        // dirty lens / print mottle
        var mot = vnoise(ox * 0.0021 + 3.0, oy * 0.0021 + 7.0, 88);
        var mot2 = vnoise(ox * 0.0075 + 1.0, oy * 0.0075 + 2.0, 90);
        var mk = 0.92 + mot * 0.15 + mot2 * 0.05;
        r *= mk; g *= mk; b *= mk;
        // vignette
        var vig = 1 - 0.20 * Math.max(0, r2 - 0.25);
        r *= vig; g *= vig; b *= vig;
        if (r < 0) r = 0; else if (r > 255) r = 255;
        if (g < 0) g = 0; else if (g > 255) g = 255;
        if (b < 0) b = 0; else if (b > 255) b = 255;
        AA_BUF[k3] = r; AA_BUF[k3 + 1] = g; AA_BUF[k3 + 2] = b;
        k3 += 3;
      }
    }

    // edge-aware AA after the 1.5x downsample: a conservative 5-tap FXAA
    var OW = OUT_W, OH = OUT_H;
    for (oy = 0; oy < OH; oy++) {
      var oyN = oy > 0 ? oy - 1 : 0, oyS = oy < OH - 1 ? oy + 1 : OH - 1;
      for (ox = 0; ox < OW; ox++) {
        var c3 = (oy * OW + ox) * 3;
        var r0 = AA_BUF[c3], g0 = AA_BUF[c3 + 1], b0 = AA_BUF[c3 + 2];
        var lM = r0 * 0.299 + g0 * 0.587 + b0 * 0.114;
        var oxW = ox > 0 ? ox - 1 : 0, oxE = ox < OW - 1 ? ox + 1 : OW - 1;
        var iN = (oyN * OW + ox) * 3, iS = (oyS * OW + ox) * 3;
        var iW = (oy * OW + oxW) * 3, iE = (oy * OW + oxE) * 3;
        var lN = AA_BUF[iN] * 0.299 + AA_BUF[iN + 1] * 0.587 + AA_BUF[iN + 2] * 0.114;
        var lS = AA_BUF[iS] * 0.299 + AA_BUF[iS + 1] * 0.587 + AA_BUF[iS + 2] * 0.114;
        var lW = AA_BUF[iW] * 0.299 + AA_BUF[iW + 1] * 0.587 + AA_BUF[iW + 2] * 0.114;
        var lE = AA_BUF[iE] * 0.299 + AA_BUF[iE + 1] * 0.587 + AA_BUF[iE + 2] * 0.114;
        var gx = Math.abs(lE - lW), gy = Math.abs(lN - lS);
        var contrast = gx > gy ? gx : gy;
        var r = r0, g = g0, b = b0;
        if (contrast > 7) {
          var acrossX = gx >= gy;
          var iA, iB;
          if (acrossX) {
            var ax = ox > 1 ? ox - 2 : (ox > 0 ? ox - 1 : 0);
            var bx2 = ox < OW - 2 ? ox + 2 : (ox < OW - 1 ? ox + 1 : OW - 1);
            iA = (oy * OW + ax) * 3; iB = (oy * OW + bx2) * 3;
          } else {
            var ay = oy > 1 ? oy - 2 : (oy > 0 ? oy - 1 : 0);
            var by2 = oy < OH - 2 ? oy + 2 : (oy < OH - 1 ? oy + 1 : OH - 1);
            iA = (ay * OW + ox) * 3; iB = (by2 * OW + ox) * 3;
          }
          var mix = 0.46 * Math.min(1, (contrast - 7) / 34);
          var ra = AA_BUF[iA], ga = AA_BUF[iA + 1], ba = AA_BUF[iA + 2];
          var rb = AA_BUF[iB], gb = AA_BUF[iB + 1], bb = AA_BUF[iB + 2];
          r = r0 * (1 - mix) + (ra + rb) * 0.5 * mix;
          g = g0 * (1 - mix) + (ga + gb) * 0.5 * mix;
          b = b0 * (1 - mix) + (ba + bb) * 0.5 * mix;
        }
        // grain and blue-noise dither
        var gr = hash2i(ox, oy, 17) - 0.5;
        var gr2 = hash2i(ox + 37, oy + 11, 29) - 0.5;
        var lum01 = (r + g + b) * (1 / 765);
        var amp = 7.2 * (1 - Math.abs(lum01 - 0.45) * 1.05);
        var grn = (gr * 0.7 + gr2 * 0.5) * amp;
        r += grn; g += grn * 0.94; b += grn * 1.06;
        var dth = (hash2i(ox + frame * 17, oy - frame * 7, 991) - 0.5) * 4.2;
        r += dth; g += dth; b += dth;
        if (r < 0) r = 0; else if (r > 255) r = 255;
        if (g < 0) g = 0; else if (g > 255) g = 255;
        if (b < 0) b = 0; else if (b > 255) b = 255;
        OUT_D[k] = r; OUT_D[k + 1] = g; OUT_D[k + 2] = b; OUT_D[k + 3] = 255;
        k += 4;
      }
    }
    ctx.putImageData(OUT_IMG, 0, 0);
  }
  /* ═══════════════════════════════════════════════════════════════════════
     FILM — frame assembly
     ═══════════════════════════════════════════════════════════════════════ */
  var canvas = null, ctx = null;
  var elMain = null, elSub = null, elBlack = null;

  function setupDom() {
    canvas = document.getElementById('pic');
    ctx = canvas.getContext('2d');
    OUT_IMG = ctx.createImageData(1920, 1080);
    OUT_D = OUT_IMG.data;
    elMain = document.getElementById('ti-main');
    elSub = document.getElementById('ti-sub');
    elBlack = document.getElementById('blackout');
  }

  function fadeWin(t, a, b, c, d) {
    if (t < a || t > d) return 0;
    if (t < b) return smoother((t - a) / (b - a));
    if (t <= c) return 1;
    return 1 - smoother((t - c) / (d - c));
  }

  function renderAt(t) {
    if (t < 0) t = 0; if (t > 60) t = 60;
    var frame = Math.round(t * 30);
    if (frame > 1799) frame = 1799;
    ACT_NUM = t < 9.2 ? 1 : t < 21.4 ? 2 : t < 37.2 ? 3 : t < 47.0 ? 4 : 5;

    cameraAt(t);
    setupCamera();
    projectAll();
    setLight(t);
    if (ACT_NUM === 1) buildCrestElevation();
    fillSky();
    if (ACT_NUM === 1) drawScene(TRI_RIDGE0, TRI_RIDGE1);
    else drawScene(0, TRI_RIDGE0);
    drawAtmosphere(t);
    volumetricPass();

    var fdx = CAM_T[0] - CAMPX, fdy = CAM_T[1] - CAMPY, fdz = CAM_T[2] - CAMPZ;
    var focus = Math.sqrt(fdx * fdx + fdy * fdy + fdz * fdz);
    var dofAmp = ACT_NUM === 1 ? 0.6 : ACT_NUM === 2 ? 2.4 : ACT_NUM === 3 ? 3.6 : ACT_NUM === 4 ? 3.0 : 1.4;
    dofPass(focus, dofAmp, ACT_NUM === 1 ? 1.2 : 2.8);

    toneMap();
    makeBloom();
    outputPass(frame);

    var om = fadeWin(t, 52.50, 53.70, 57.05, 57.80) * 0.92;
    var os = fadeWin(t, 55.20, 55.55, 57.05, 57.80) * 0.97;
    elMain.style.opacity = om.toFixed(4);
    elSub.style.opacity = os.toFixed(4);
    var black = 0;
    if (t < 1.05) black = 1 - smoother(t / 1.05);
    if (t > 57.80) black = smoother((t - 57.80) / 1.55);
    elBlack.style.opacity = black.toFixed(4);
  }


  function initFilm() {
    setupDom();
    allocCam();
    allocFrameBuffers();
    allocPost();
    bakeVertexLight();
    buildAllSunMaps();
    // Readiness is build-only: the capture pipeline seeks before every frame,
    // so the expensive first 2x frame is rendered on demand, not at boot.
    window.__kolReady = true;
    window.__kolRender = renderAt;
  }
  /* ═══════════════════════════════════════════════════════════════════════
     BOOT
     ═══════════════════════════════════════════════════════════════════════ */
  initFilm();

  // HyperFrames capture bridge. The film is a software 3D engine, not a DOM
  // animation: expose a synchronous seek so the render pipeline drives every
  // frame directly instead of relying on a GSAP tween to move pixels.
  window.__hf = window.__hf || {};
  try {
    Object.defineProperty(window.__hf, 'duration', {
      configurable: true,
      enumerable: true,
      get: function () { return window.__kolReady ? 60 : 0; }
    });
  } catch (e) { /* runtime may own the property */ }
  window.__hf.seek = function (t) {
    if (window.__kolReady) renderAt(Number(t) || 0);
  };

  window.addEventListener('hf-seek', function (e) {
    renderAt(e.detail && typeof e.detail.time === 'number' ? e.detail.time : 0);
  });

  if (typeof gsap !== 'undefined') {
    var tl = gsap.timeline({ paused: true });
    var dummy = { v: 0 };
    tl.to(dummy, { v: 1, duration: 60, ease: 'none' }, 0);
    // Keep the authored timeline truthful too: if the runtime seeks the GSAP
    // timeline (preview, studio scrub, bridge player), paint the matching frame.
    tl.eventCallback('onUpdate', function () {
      if (window.__kolReady) renderAt(tl.time());
    });
    window.__timelines = window.__timelines || {};
    window.__timelines['main'] = tl;
  }

}());
