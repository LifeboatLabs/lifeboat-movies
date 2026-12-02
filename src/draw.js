/* Lifeboat Movies: draws one frame of the movie on a canvas. The same code draws the preview
   and the saved movie, so what you see is what you get. Transitions, effects and titles live here. */
(function (root) {
  'use strict';

  const core = root.LM.core;
  const draw = {};

  // ---------- helpers ----------

  function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  draw.makeCanvas = makeCanvas;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const easeInOut = (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);
  const easeOut = (p) => 1 - Math.pow(1 - clamp(p, 0, 1), 3);
  const bounce = (p) => {
    const n = 7.5625;
    const d = 2.75;
    if (p < 1 / d) return n * p * p;
    if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
    if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
    return n * (p -= 2.625 / d) * p + 0.984375;
  };

  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const filterWorks = new WeakMap();
  function canFilter(c) {
    if (!filterWorks.has(c)) {
      let ok = false;
      try {
        c.filter = 'blur(2px)';
        ok = c.filter === 'blur(2px)';
        c.filter = 'none';
      } catch (e) { ok = false; }
      filterWorks.set(c, ok);
    }
    return filterWorks.get(c);
  }

  function reset(c) {
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    if (canFilter(c)) c.filter = 'none';
    c.shadowColor = 'transparent';
  }

  function luminance(hex) {
    const n = parseInt(String(hex || '#000000').slice(1), 16) || 0;
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  draw.isLight = (hex) => luminance(hex) > 0.4;

  // Spare canvases, reused from frame to frame.
  class Kit {
    constructor(w, h) {
      this.w = w;
      this.h = h;
      this.pool = new Map();
    }
    canvas(name, w = this.w, h = this.h) {
      let c = this.pool.get(name);
      if (!c || c.width !== w || c.height !== h) {
        c = makeCanvas(w, h);
        this.pool.set(name, c);
      }
      const ctx = c.getContext('2d');
      reset(ctx);
      ctx.clearRect(0, 0, w, h);
      return { c, ctx };
    }
  }

  // Draw src (a canvas) into c through a smaller copy: a cheap blur or a pixel look.
  function viaSmall(c, src, w, h, scale, kit, smooth, name) {
    const sw = Math.max(1, Math.round(w * scale));
    const sh = Math.max(1, Math.round(h * scale));
    const s = kit.canvas(name || 'small', sw, sh);
    s.ctx.imageSmoothingEnabled = true;
    s.ctx.drawImage(src, 0, 0, sw, sh);
    c.imageSmoothingEnabled = smooth;
    c.drawImage(s.c, 0, 0, w, h);
    c.imageSmoothingEnabled = true;
  }

  // Blur src over the whole of c. It's drawn a little bigger than the canvas, because a blur
  // fades to nothing at the edges of what it blurs, which would leave dark borders.
  function blurInto(c, src, w, h, radius, kit) {
    if (canFilter(c)) {
      const pad = Math.ceil(radius * 2.5);
      c.filter = 'blur(' + radius.toFixed(1) + 'px)';
      c.drawImage(src, -pad, -pad, w + pad * 2, h + pad * 2);
      c.filter = 'none';
    } else {
      // Two steps down and back up looks close enough to a blur.
      const k = clamp(2 / radius, 0.02, 0.5);
      const mid = kit.canvas('blurmid', Math.max(1, Math.round(w * k * 2)), Math.max(1, Math.round(h * k * 2)));
      viaSmall(mid.ctx, src, mid.c.width, mid.c.height, 0.5, kit, true, 'blursmall');
      c.drawImage(mid.c, 0, 0, w, h);
    }
  }

  // ---------- transitions ----------
  // Each one draws from the outgoing picture A to the incoming picture B at progress p (0 to 1).

  function reveal(c, A, B, shape) {
    c.drawImage(A, 0, 0);
    c.save();
    c.beginPath();
    shape(c);
    c.clip();
    c.drawImage(B, 0, 0);
    c.restore();
  }

  function polygon(c, pts) {
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
    c.closePath();
  }

  function star(c, cx, cy, outer, rot) {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? outer * 0.4 : outer;
      const a = rot - Math.PI / 2 + (i * Math.PI) / 5;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    polygon(c, pts);
  }

  function heart(c, cx, cy, s) {
    const P = (x, y) => [cx + x * s, cy + y * s];
    c.moveTo(...P(0, -0.45));
    c.bezierCurveTo(...P(-0.15, -0.95), ...P(-1, -0.85), ...P(-1, -0.25));
    c.bezierCurveTo(...P(-1, 0.3), ...P(-0.35, 0.62), ...P(0, 1));
    c.bezierCurveTo(...P(0.35, 0.62), ...P(1, 0.3), ...P(1, -0.25));
    c.bezierCurveTo(...P(1, -0.85), ...P(0.15, -0.95), ...P(0, -0.45));
    c.closePath();
  }

  const TRANSITIONS = {
    fade(c, A, B, p) {
      c.drawImage(A, 0, 0);
      c.globalAlpha = p;
      c.drawImage(B, 0, 0);
      c.globalAlpha = 1;
    },
    black(c, A, B, p, w, h) { throughColour(c, A, B, p, w, h, '#000'); },
    white(c, A, B, p, w, h) { throughColour(c, A, B, p, w, h, '#fff'); },
    wipe(c, A, B, p, w, h, kit) {
      const soft = w * 0.08;
      const x = -soft + (w + soft) * p;
      const s = kit.canvas('t1');
      s.ctx.drawImage(B, 0, 0);
      s.ctx.globalCompositeOperation = 'destination-in';
      const g = s.ctx.createLinearGradient(x, 0, x + soft, 0);
      g.addColorStop(0, '#000');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      s.ctx.fillStyle = g;
      s.ctx.fillRect(0, 0, w, h);
      c.drawImage(A, 0, 0);
      c.drawImage(s.c, 0, 0);
    },
    slide(c, A, B, p, w) {
      c.drawImage(A, 0, 0);
      c.drawImage(B, Math.round(w * (1 - p)), 0);
    },
    push(c, A, B, p, w) {
      c.drawImage(A, Math.round(-w * p), 0);
      c.drawImage(B, Math.round(w * (1 - p)), 0);
    },
    split(c, A, B, p, w, h) {
      reveal(c, A, B, (x) => x.rect(w / 2 - (w * p) / 2, 0, w * p, h));
    },
    circle(c, A, B, p, w, h) {
      const R = Math.hypot(w, h) / 2;
      reveal(c, A, B, (x) => x.arc(w / 2, h / 2, Math.max(0.01, R * p), 0, Math.PI * 2));
    },
    star(c, A, B, p, w, h) {
      const R = Math.hypot(w, h) / 2;
      reveal(c, A, B, (x) => star(x, w / 2, h / 2, Math.max(0.01, R * 2.7 * p), p * 0.9));
    },
    heart(c, A, B, p, w, h) {
      const R = Math.hypot(w, h) / 2;
      reveal(c, A, B, (x) => heart(x, w / 2, h / 2 + h * 0.05 * (1 - p), Math.max(0.01, R * 2.5 * p)));
    },
    keyhole(c, A, B, p, w, h) {
      const s = Math.max(0.01, h * 6 * p * p + h * 0.4 * p);
      reveal(c, A, B, (x) => {
        x.arc(w / 2, h / 2 - s * 0.18, s * 0.3, 0, Math.PI * 2);
        polygon(x, [[w / 2 - s * 0.12, h / 2 - s * 0.1], [w / 2 + s * 0.12, h / 2 - s * 0.1], [w / 2 + s * 0.28, h / 2 + s * 0.55], [w / 2 - s * 0.28, h / 2 + s * 0.55]]);
      });
    },
    diamond(c, A, B, p, w, h) {
      const a = Math.max(0.01, (w / 2 + h / 2) * p);
      reveal(c, A, B, (x) => polygon(x, [[w / 2, h / 2 - a], [w / 2 + a, h / 2], [w / 2, h / 2 + a], [w / 2 - a, h / 2]]));
    },
    eye(c, A, B, p, w, h) {
      const H = h * 1.15 * p;
      reveal(c, A, B, (x) => {
        x.moveTo(w / 2 - w, h / 2);
        x.quadraticCurveTo(w / 2, h / 2 - H * 2, w / 2 + w, h / 2);
        x.quadraticCurveTo(w / 2, h / 2 + H * 2, w / 2 - w, h / 2);
        x.closePath();
      });
    },
    checker(c, A, B, p, w, h) {
      const cols = 8;
      const rows = Math.max(2, Math.round((cols * h) / w));
      const cw = w / cols;
      const ch = h / rows;
      reveal(c, A, B, (x) => {
        for (let j = 0; j < rows; j++) {
          for (let i = 0; i < cols; i++) {
            const local = clamp((p - ((i + j) % 2) * 0.5) * 2, 0, 1);
            if (local > 0) x.rect(i * cw, j * ch, cw * local + 0.5, ch + 0.5);
          }
        }
      });
    },
    bars(c, A, B, p, w, h) {
      const n = 12;
      const bw = w / n;
      reveal(c, A, B, (x) => {
        for (let i = 0; i < n; i++) {
          const local = clamp(p * 1.6 - (i / n) * 0.6, 0, 1);
          if (local > 0) x.rect(i * bw, 0, bw * local + 0.5, h);
        }
      });
    },
    zigzag(c, A, B, p, w, h) {
      const amp = w * 0.06;
      const x0 = -amp + (w + amp * 2) * p;
      const teeth = 8;
      reveal(c, A, B, (x) => {
        const pts = [[-1, -1], [x0, -1]];
        for (let i = 0; i <= teeth * 2; i++) pts.push([x0 + (i % 2 ? amp : -amp), (i / (teeth * 2)) * h]);
        pts.push([x0, h + 1], [-1, h + 1]);
        polygon(x, pts);
      });
    },
    clock(c, A, B, p, w, h) {
      const R = Math.hypot(w, h);
      reveal(c, A, B, (x) => {
        x.moveTo(w / 2, h / 2);
        x.arc(w / 2, h / 2, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p);
        x.closePath();
      });
    },
    spin(c, A, B, p, w, h) {
      c.drawImage(A, 0, 0);
      c.save();
      c.translate(w / 2, h / 2);
      c.rotate((1 - p) * Math.PI * 2);
      c.scale(Math.max(0.001, p), Math.max(0.001, p));
      c.drawImage(B, -w / 2, -h / 2);
      c.restore();
    },
    shrink(c, A, B, p, w, h) {
      c.drawImage(B, 0, 0);
      const s = 1 - p;
      if (s <= 0.001) return;
      c.save();
      c.translate(w / 2, h / 2);
      c.scale(s, s);
      c.shadowColor = 'rgba(0,0,0,0.45)';
      c.shadowBlur = h * 0.04;
      c.drawImage(A, -w / 2, -h / 2);
      c.restore();
    },
    zoom(c, A, B, p, w, h) {
      c.drawImage(B, 0, 0);
      c.save();
      c.globalAlpha = 1 - p;
      c.translate(w / 2, h / 2);
      const s = 1 + p * 1.5;
      c.scale(s, s);
      c.drawImage(A, -w / 2, -h / 2);
      c.restore();
    },
    flip(c, A, B, p, w, h) {
      c.fillStyle = '#000';
      c.fillRect(0, 0, w, h);
      const first = p < 0.5;
      const s = Math.max(0.001, first ? 1 - p * 2 : p * 2 - 1);
      c.save();
      c.translate(w / 2, h / 2);
      c.scale(s, 1);
      c.drawImage(first ? A : B, -w / 2, -h / 2);
      c.restore();
    },
    pixelate(c, A, B, p, w, h, kit) {
      const first = p < 0.5;
      const amount = first ? p * 2 : (1 - p) * 2; // 0 sharp, 1 blocky
      const block = 1 + amount * amount * h * 0.06;
      if (block < 1.5) {
        c.drawImage(first ? A : B, 0, 0);
        return;
      }
      viaSmall(c, first ? A : B, w, h, 1 / block, kit, false);
    },
    dissolve(c, A, B, p, w, h, kit) {
      const gw = Math.max(1, Math.round(w / 8));
      const gh = Math.max(1, Math.round(h / 8));
      const key = 'noise' + gw + 'x' + gh;
      if (!kit[key]) {
        const r = rng(gw * 7919 + gh);
        kit[key] = Float32Array.from({ length: gw * gh }, () => r());
      }
      const noise = kit[key];
      const m = kit.canvas('dmask', gw, gh);
      const img = m.ctx.createImageData(gw, gh);
      for (let i = 0; i < noise.length; i++) img.data[i * 4 + 3] = noise[i] < p ? 255 : 0;
      m.ctx.putImageData(img, 0, 0);
      const s = kit.canvas('t1');
      s.ctx.drawImage(B, 0, 0);
      s.ctx.globalCompositeOperation = 'destination-in';
      s.ctx.imageSmoothingEnabled = false;
      s.ctx.drawImage(m.c, 0, 0, w, h);
      c.drawImage(A, 0, 0);
      c.drawImage(s.c, 0, 0);
    },
  };

  function throughColour(c, A, B, p, w, h, colour) {
    const first = p < 0.5;
    c.drawImage(first ? A : B, 0, 0);
    c.fillStyle = colour;
    c.globalAlpha = first ? p * 2 : (1 - p) * 2;
    c.fillRect(0, 0, w, h);
    c.globalAlpha = 1;
  }

  // Some transitions move at an even speed; the rest ease in and out.
  const LINEAR = new Set(['fade', 'black', 'white', 'dissolve', 'pixelate', 'flip']);
  draw.TRANSITIONS = TRANSITIONS;

  draw.transition = function (c, id, A, B, p, w, h, kit) {
    const fn = TRANSITIONS[id] || TRANSITIONS.fade;
    reset(c);
    const q = clamp(p, 0, 1);
    fn(c, A, B, LINEAR.has(id) ? q : easeInOut(q), w, h, kit);
    reset(c);
  };

  // ---------- effects ----------

  let grain = null;
  function grainTile() {
    if (!grain) {
      grain = makeCanvas(256, 256);
      const g = grain.getContext('2d');
      const img = g.createImageData(256, 256);
      const r = rng(1234);
      for (let i = 0; i < 256 * 256; i++) {
        const v = 128 + (r() - 0.5) * 255;
        img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
        img.data[i * 4 + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    }
    return grain;
  }

  function overlay(c, op, colour, alpha, w, h) {
    c.globalCompositeOperation = op;
    c.globalAlpha = alpha;
    c.fillStyle = colour;
    c.fillRect(0, 0, w, h);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
  }

  function vignette(c, w, h, strength) {
    const g = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) / 2);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,' + strength + ')');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  }

  // Effects that change the colours or detail of the whole picture, applied after it's drawn.
  const PAINT = {
    bw(c, w, h) { overlay(c, 'saturation', '#808080', 1, w, h); },
    sepia(c, w, h) {
      overlay(c, 'saturation', '#808080', 1, w, h);
      overlay(c, 'color', '#8a5a2b', 0.62, w, h);
    },
    oldfilm(c, w, h, t, seed, kit) {
      const frame = Math.floor(t * 18);
      const r = rng(seed ^ (frame * 2654435761));
      overlay(c, 'saturation', '#808080', 1, w, h);
      overlay(c, 'color', '#8a6a3b', 0.45, w, h);
      // Flicker.
      const f = r();
      if (f < 0.5) overlay(c, 'screen', '#ffffff', f * 0.1, w, h);
      else overlay(c, 'multiply', '#000000', (f - 0.5) * 0.12, w, h);
      // Grain.
      const tile = grainTile();
      c.save();
      c.globalCompositeOperation = 'overlay';
      c.globalAlpha = 0.28;
      const scale = Math.max(1, h / 540);
      c.translate(-r() * 256 * scale, -r() * 256 * scale);
      c.scale(scale, scale);
      c.fillStyle = c.createPattern(tile, 'repeat');
      c.fillRect(0, 0, (w + 512 * scale) / scale, (h + 512 * scale) / scale);
      c.restore();
      // Scratches and dust.
      c.save();
      const lw = Math.max(1, h / 540);
      for (let i = 0; i < 2; i++) {
        if (r() < 0.55) {
          const x = r() * w;
          c.strokeStyle = 'rgba(255,248,230,' + (0.15 + r() * 0.25).toFixed(2) + ')';
          c.lineWidth = lw * (0.6 + r());
          c.beginPath();
          c.moveTo(x, 0);
          c.lineTo(x + (r() - 0.5) * w * 0.02, h);
          c.stroke();
        }
      }
      for (let i = 0; i < 6; i++) {
        if (r() < 0.5) {
          c.fillStyle = r() < 0.5 ? 'rgba(20,14,8,0.55)' : 'rgba(255,250,240,0.4)';
          c.beginPath();
          c.arc(r() * w, r() * h, lw * (0.8 + r() * 2.2), 0, Math.PI * 2);
          c.fill();
        }
      }
      c.restore();
      vignette(c, w, h, 0.6);
    },
    warm(c, w, h) { overlay(c, 'soft-light', '#ff8a2a', 0.55, w, h); overlay(c, 'multiply', '#fff1dc', 1, w, h); },
    cool(c, w, h) { overlay(c, 'soft-light', '#2f7dff', 0.5, w, h); overlay(c, 'multiply', '#e4f0ff', 1, w, h); },
    rainbow(c, w, h, t) { overlay(c, 'hue', 'hsl(' + Math.round((t * 120) % 360) + ',100%,50%)', 0.85, w, h); },
    brighter(c, w, h) { overlay(c, 'screen', '#ffffff', 0.25, w, h); },
    darker(c, w, h) { overlay(c, 'multiply', '#9a9a9a', 1, w, h); },
    dreamy(c, w, h, t, seed, kit) {
      const s = kit.canvas('fx');
      blurInto(s.ctx, c.canvas, w, h, h * 0.02, kit);
      c.globalCompositeOperation = 'screen';
      c.globalAlpha = 0.6;
      c.drawImage(s.c, 0, 0);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      vignette(c, w, h, 0.25);
    },
    blur(c, w, h, t, seed, kit) {
      const s = kit.canvas('fx');
      s.ctx.drawImage(c.canvas, 0, 0);
      c.clearRect(0, 0, w, h);
      blurInto(c, s.c, w, h, h * 0.012, kit);
    },
    pixelate(c, w, h, t, seed, kit) {
      const s = kit.canvas('fx');
      s.ctx.drawImage(c.canvas, 0, 0);
      viaSmall(c, s.c, w, h, 1 / Math.max(2, h / 45), kit, false);
    },
  };
  draw.PAINT = PAINT;

  function fades(c, item, lt, d, w, h) {
    const len = Math.min(1.5, d / 3);
    for (const id of item.effects) {
      let a = 0;
      if (id === 'fadeinblack' || id === 'fadeinwhite') a = lt < len ? 1 - lt / len : 0;
      if (id === 'fadeoutblack' || id === 'fadeoutwhite') a = lt > d - len ? (lt - (d - len)) / len : 0;
      if (a > 0) overlay(c, 'source-over', id.endsWith('white') ? '#fff' : '#000', clamp(a, 0, 1), w, h);
    }
  }

  // ---------- photos and videos ----------

  const ANCHORS = [[0.5, 0.5], [0.35, 0.35], [0.65, 0.35], [0.35, 0.65], [0.65, 0.65], [0.5, 0.32], [0.5, 0.68]];

  // Slow pan and zoom on photos, different for each photo but the same every time it plays.
  function motion(item, lt, d) {
    let zoom = 1;
    let ax = 0.5;
    let ay = 0.5;
    const p = clamp(lt / d, 0, 1);
    if (item.kind === 'photo' && item.panzoom) {
      const hsh = hash(item.id);
      [ax, ay] = ANCHORS[(hsh >>> 1) % ANCHORS.length];
      zoom = hsh & 1 ? 1.14 - 0.14 * p : 1 + 0.14 * p;
    }
    if (item.effects.includes('zoomin')) zoom *= 1 + 0.25 * p;
    if (item.effects.includes('zoomout')) zoom *= 1.25 - 0.25 * p;
    return { zoom, ax, ay };
  }

  function drawMedia(c, f, w, h, fit, item, lt, d, kit) {
    const rot = f.rot || 0;
    const swap = rot === 90 || rot === 270;
    const iw = swap ? f.h : f.w;
    const ih = swap ? f.w : f.h;
    if (!iw || !ih) return;
    const fits = Math.abs(iw / ih - w / h) < 0.02;
    const cover = Math.max(w / iw, h / ih);
    const contain = Math.min(w / iw, h / ih);
    const put = (ctx, scale, zoom, ax, ay) => {
      const dw = iw * scale * zoom;
      const dh = ih * scale * zoom;
      const cx = ax * w + (w / 2 - ax * w) * zoom;
      const cy = ay * h + (h / 2 - ay * h) * zoom;
      ctx.save();
      ctx.translate(cx, cy);
      if (item.effects.includes('mirror')) ctx.scale(-1, 1);
      if (item.effects.includes('upside')) ctx.rotate(Math.PI);
      if (rot) ctx.rotate((rot * Math.PI) / 180);
      const ddw = swap ? dh : dw;
      const ddh = swap ? dw : dh;
      ctx.drawImage(f.img, -ddw / 2, -ddh / 2, ddw, ddh);
      ctx.restore();
    };
    if (fit === 'blur' && !fits) {
      // The picture fills the screen blurred and darker behind, with the whole picture on top.
      const bw = Math.max(16, Math.round(w / 6));
      const bh = Math.max(9, Math.round(h / 6));
      const small = kit.canvas('bg', bw, bh);
      const k = bw / w;
      small.ctx.setTransform(k, 0, 0, k, 0, 0);
      put(small.ctx, cover, 1, 0.5, 0.5);
      blurInto(c, small.c, w, h, h * 0.03, kit);
      overlay(c, 'source-over', '#000', 0.35, w, h);
    }
    const m = motion(item, lt, d);
    put(c, fit === 'fill' || fits ? cover : contain, m.zoom, m.ax, m.ay);
  }

  // ---------- titles ----------

  const STYLES = {
    classic: { family: 'Gelasio', generic: 'serif', weight: 600, subWeight: 400, size: 0.105, sub: 0.05, light: '#ffffff', dark: '#13233a' },
    bold: { family: 'Anton', generic: 'sans-serif', weight: 400, subWeight: 400, size: 0.15, sub: 0.058, upper: true, spacing: 0.02, light: '#ffffff', dark: '#13233a' },
    clean: { family: 'Montserrat', generic: 'sans-serif', weight: 700, subWeight: 500, size: 0.1, sub: 0.046, light: '#ffffff', dark: '#13233a' },
    fun: { family: 'Comic Relief', generic: 'cursive', weight: 700, subWeight: 700, size: 0.115, sub: 0.052, light: '#ffe066', dark: '#5b3a8e' },
    typewriter: { family: 'Courier Prime', generic: 'monospace', weight: 700, subWeight: 700, size: 0.09, sub: 0.046, light: '#f4ecd8', dark: '#1d1a16' },
    fancy: { family: 'Dancing Script', generic: 'cursive', weight: 700, subWeight: 700, size: 0.15, sub: 0.06, light: '#ffffff', dark: '#7a1f3d' },
    retro: { family: 'Departure Mono', generic: 'monospace', weight: 400, subWeight: 400, size: 0.08, sub: 0.042, upper: true, light: '#8dffb0', dark: '#13233a' },
  };
  draw.STYLES = STYLES;

  const font = (st, weight, px) => weight + ' ' + Math.max(1, Math.round(px)) + 'px "' + st.family + '", ' + st.generic;

  // Load every title font, so the first frame of a saved movie isn't in the wrong one.
  draw.loadFonts = function (fonts) {
    if (!fonts || !fonts.load) return Promise.resolve();
    const jobs = [];
    for (const st of Object.values(STYLES)) {
      jobs.push(fonts.load(font(st, st.weight, 40)).catch(() => null));
      if (st.subWeight !== st.weight) jobs.push(fonts.load(font(st, st.subWeight, 40)).catch(() => null));
    }
    return Promise.all(jobs);
  };

  function setSpacing(c, st, px) {
    if ('letterSpacing' in c) c.letterSpacing = st.spacing ? Math.round(px * st.spacing) + 'px' : '0px';
  }

  // Lay out a title: which lines, how big, where. Shrinks to fit the width.
  function layoutText(c, o, w, h, mode) {
    const st = STYLES[o.style] || STYLES.classic;
    const small = mode === 'caption' ? 0.72 : 1;
    const up = (s) => (st.upper ? s.toUpperCase() : s);
    const lines = up(o.text || '').split('\n');
    const subs = o.sub ? up(o.sub).split('\n') : [];
    let size = h * st.size * small;
    let subSize = h * st.sub * small;
    const widest = (list, weight, px) => {
      c.font = font(st, weight, px);
      setSpacing(c, st, px);
      return Math.max(1, ...list.map((s) => c.measureText(s).width));
    };
    const room = w * 0.86;
    size *= Math.min(1, room / widest(lines, st.weight, size));
    if (subs.length) subSize *= Math.min(1, room / widest(subs, st.subWeight, subSize));
    subSize = Math.min(subSize, size * 0.8);
    const lh = size * 1.12;
    const slh = subSize * 1.3;
    const gap = subs.length ? size * 0.32 : 0;
    const height = lines.length * lh + gap + subs.length * slh;
    let top;
    if (mode === 'caption' && o.place === 'top') top = h * 0.08;
    else if (mode === 'caption' && o.place !== 'middle') top = h * 0.92 - height;
    else top = (h - height) / 2;
    const rows = [];
    lines.forEach((s, i) => rows.push({ s, size, weight: st.weight, y: top + i * lh + lh / 2, title: true }));
    subs.forEach((s, i) => rows.push({ s, size: subSize, weight: st.subWeight, y: top + lines.length * lh + gap + i * slh + slh / 2, title: false }));
    return { st, rows, height, top };
  }

  function textPaint(c, st, mode, bg, size) {
    const light = mode === 'caption' || !draw.isLight(bg);
    c.fillStyle = light ? st.light : st.dark;
    c.textBaseline = 'middle';
    if (mode === 'caption') {
      c.shadowColor = 'rgba(0,0,0,0.75)';
      c.shadowBlur = size * 0.12;
      c.shadowOffsetY = size * 0.03;
    } else {
      c.shadowColor = light ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.25)';
      c.shadowBlur = size * 0.08;
      c.shadowOffsetY = size * 0.025;
    }
  }

  function drawText(c, o, lt, d, w, h, mode, bg) {
    if (!o || !(o.text || o.sub)) return;
    const L = layoutText(c, o, w, h, mode);
    const { st, rows } = L;
    const anim = o.anim || 'fade';
    const inT = Math.min(1, d * 0.3);
    const outT = Math.min(0.8, d * 0.25);
    const pin = inT > 0 ? clamp(lt / inT, 0, 1) : 1;
    const out = outT > 0 ? clamp((d - lt) / outT, 0, 1) : 1;
    const cx = w / 2;
    const cy = L.top + L.height / 2;

    c.save();
    c.textAlign = 'center';
    let alpha = out;
    if (anim === 'fade') alpha *= pin;
    if (anim === 'zoom' || anim === 'spin' || anim === 'fly') alpha *= Math.min(1, pin * 2);
    if (anim === 'none') alpha = 1;
    c.globalAlpha = clamp(alpha, 0, 1);
    if (anim === 'zoom') {
      const s = lt > d - outT ? 1 + (1 - out) * 0.12 : 0.6 + 0.4 * easeOut(pin);
      c.translate(cx, cy);
      c.scale(s, s);
      c.translate(-cx, -cy);
    }
    if (anim === 'spin') {
      const e = easeOut(pin);
      c.translate(cx, cy);
      c.rotate((1 - e) * -Math.PI * 4);
      c.scale(Math.max(0.01, e), Math.max(0.01, e));
      c.translate(-cx, -cy);
    }

    if (anim === 'typewriter' || anim === 'drop') {
      const total = rows.reduce((n, r) => n + r.s.length, 0);
      const typeTime = Math.min(d * 0.6, total * 0.07 + 0.2);
      let shown = anim === 'typewriter' ? Math.floor(total * clamp(lt / typeTime, 0, 1)) : total;
      let index = 0;
      let caret = null;
      for (const r of rows) {
        c.font = font(st, r.weight, r.size);
        setSpacing(c, st, r.size);
        textPaint(c, st, mode, bg, r.size);
        const width = c.measureText(r.s).width;
        const x0 = cx - width / 2;
        c.textAlign = 'left';
        const n = anim === 'typewriter' ? Math.min(r.s.length, Math.max(0, shown)) : r.s.length;
        for (let i = 0; i < n; i++) {
          const x = x0 + c.measureText(r.s.slice(0, i)).width;
          let y = r.y;
          if (anim === 'drop') {
            const start = (index + i) * 0.045;
            const q = clamp((lt - start) / 0.7, 0, 1);
            if (q <= 0) continue;
            y = r.y - (1 - bounce(q)) * h * 0.6;
          }
          c.fillText(r.s[i], x, y);
        }
        if (anim === 'typewriter' && shown >= 0 && shown <= r.s.length) caret = { x: x0 + c.measureText(r.s.slice(0, Math.max(0, shown))).width, y: r.y, size: r.size };
        shown -= r.s.length;
        index += r.s.length;
      }
      if (caret && Math.floor(lt * 2.5) % 2 === 0 && lt < d - outT) {
        c.shadowColor = 'transparent';
        c.fillRect(caret.x + caret.size * 0.06, caret.y - caret.size * 0.4, caret.size * 0.09, caret.size * 0.8);
      }
    } else {
      rows.forEach((r, i) => {
        c.font = font(st, r.weight, r.size);
        setSpacing(c, st, r.size);
        textPaint(c, st, mode, bg, r.size);
        let x = cx;
        if (anim === 'fly') {
          const delay = r.title ? 0 : 0.15;
          const q = easeOut(clamp((lt - delay) / Math.max(0.01, inT), 0, 1));
          x = cx + (r.title ? -1 : 1) * (1 - q) * w;
        }
        c.fillText(r.s, x, r.y);
      });
    }
    c.restore();
  }

  // A title card: the colour, a little lighter in the middle. Black stays plain black.
  function drawCard(c, item, lt, d, w, h) {
    c.fillStyle = item.bg;
    c.fillRect(0, 0, w, h);
    if (item.bg === '#000000') return;
    const light = draw.isLight(item.bg);
    const g = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.2, w / 2, h / 2, Math.hypot(w, h) * 0.6);
    g.addColorStop(0, light ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.08)');
    g.addColorStop(1, light ? 'rgba(0,0,0,0.05)' : 'rgba(0,0,0,0.28)');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  }

  // Credits roll up the screen: the first line of each group is small (a heading), the rest big.
  function drawCredits(c, item, lt, d, w, h) {
    drawCard(c, item, lt, d, w, h);
    const st = STYLES[item.style] || STYLES.classic;
    const up = (s) => (st.upper ? s.toUpperCase() : s);
    const groups = String(item.text || '').split(/\n\s*\n/).map((g) => g.split('\n').map((s) => s.trim()).filter(Boolean)).filter((g) => g.length);
    const head = h * st.sub * 0.95;
    const big = h * st.size * 0.62;
    const rows = [];
    let y = 0;
    for (const g of groups) {
      g.forEach((s, i) => {
        const isHead = g.length > 1 && i === 0;
        const size = isHead ? head : big;
        rows.push({ s: up(s), size, weight: isHead ? st.subWeight : st.weight, head: isHead, y: y + size * 0.65 });
        y += size * (isHead ? 1.5 : 1.25);
      });
      y += big * 0.9;
    }
    const total = Math.max(0, y - big * 0.9);
    const top = h * 0.9 - (lt / d) * (h * 0.9 + total);
    c.save();
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const r of rows) {
      const ry = top + r.y;
      if (ry < -r.size || ry > h + r.size) continue;
      c.font = font(st, r.weight, r.size);
      setSpacing(c, st, r.size);
      textPaint(c, st, 'card', item.bg, r.size);
      c.globalAlpha = r.head ? 0.75 : 1;
      const width = c.measureText(r.s).width;
      const s = Math.min(1, (w * 0.9) / Math.max(1, width));
      c.save();
      c.translate(w / 2, ry);
      c.scale(s, s);
      c.fillText(r.s, 0, 0);
      c.restore();
    }
    c.restore();
  }

  // ---------- one whole frame ----------

  // src.frame(item, localTime) gives {img, w, h, rot} for a photo or video, or null.
  class Compositor {
    constructor(w, h) {
      this.resize(w, h);
    }

    resize(w, h) {
      this.w = Math.max(2, Math.round(w));
      this.h = Math.max(2, Math.round(h));
      this.kit = new Kit(this.w, this.h);
      this.A = makeCanvas(this.w, this.h);
      this.B = makeCanvas(this.w, this.h);
    }

    // Draw the whole movie at time t into c (a canvas context the same size as the compositor).
    render(c, project, lay, t, src) {
      const { w, h } = this;
      reset(c);
      const at = core.at(lay, t);
      if (!at) {
        draw.leader(c, w, h, this.introTime == null ? null : this.introTime);
        return;
      }
      const items = project.items;
      if (at.b == null) {
        this.item(c, project, items[at.a], at.la, lay.durs[at.a], src);
        return;
      }
      const a = this.A.getContext('2d');
      const b = this.B.getContext('2d');
      this.item(a, project, items[at.a], at.la, lay.durs[at.a], src);
      this.item(b, project, items[at.b], at.lb, lay.durs[at.b], src);
      const tr = items[at.b].transition;
      draw.transition(c, tr ? tr.type : 'fade', this.A, this.B, at.p, w, h, this.kit);
    }

    // Draw one storyboard item on its own, at lt seconds into it.
    item(c, project, item, lt, d, src) {
      const { w, h, kit } = this;
      reset(c);
      c.fillStyle = '#000';
      c.fillRect(0, 0, w, h);
      if (item.kind === 'title') {
        drawCard(c, item, lt, d, w, h);
        drawText(c, item, lt, d, w, h, 'card', item.bg);
      } else if (item.kind === 'credits') {
        drawCredits(c, item, lt, d, w, h);
      } else {
        const f = src && src.frame(item, lt);
        if (f) drawMedia(c, f, w, h, project.fit, item, lt, d, kit);
      }
      reset(c);
      const seed = hash(item.id);
      for (const id of item.effects) {
        if (PAINT[id]) {
          PAINT[id](c, w, h, lt, seed, kit);
          reset(c);
        }
      }
      if (item.caption && (item.kind === 'photo' || item.kind === 'video')) {
        drawText(c, item.caption, lt, d, w, h, 'caption', '#000000');
        reset(c);
      }
      fades(c, item, lt, d, w, h);
      reset(c);
    }
  }
  draw.Compositor = Compositor;

  // An old film leader: counts down 3, 2, 1 when the page opens (t in seconds), then rests
  // with a line saying where the movie will play (t null).
  draw.leader = function (c, w, h, t) {
    reset(c);
    const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) / 2);
    g.addColorStop(0, '#141c29');
    g.addColorStop(1, '#070a0f');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) * 0.34;
    const counting = t != null && t < 3;
    c.strokeStyle = counting ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.07)';
    c.lineWidth = Math.max(1, h / 360);
    c.beginPath();
    c.moveTo(0, cy);
    c.lineTo(w, cy);
    c.moveTo(cx, 0);
    c.lineTo(cx, h);
    c.stroke();
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.stroke();
    c.beginPath();
    c.arc(cx, cy, r * 0.84, 0, Math.PI * 2);
    c.stroke();
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    if (counting) {
      const frac = t % 1;
      c.fillStyle = 'rgba(255,255,255,0.08)';
      c.beginPath();
      c.moveTo(cx, cy);
      c.arc(cx, cy, r * 0.84, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      c.closePath();
      c.fill();
      c.fillStyle = 'rgba(236,242,250,0.92)';
      c.font = '800 ' + Math.round(r * 1.05) + 'px "Atkinson Hyperlegible Next", sans-serif';
      c.fillText(String(3 - Math.floor(t)), cx, cy + r * 0.05);
    } else {
      const fade = t == null ? 1 : Math.min(1, (t - 3) / 0.5);
      c.globalAlpha = fade;
      c.fillStyle = '#c3d0e2';
      c.font = '800 ' + Math.round(h * 0.058) + 'px "Atkinson Hyperlegible Next", sans-serif';
      c.fillText('Your movie will play here', cx, cy - h * 0.035);
      c.fillStyle = '#7d8ea8';
      c.font = '700 ' + Math.round(h * 0.036) + 'px "Atkinson Hyperlegible Next", sans-serif';
      c.fillText('Add photos and videos to begin', cx, cy + h * 0.045);
      c.globalAlpha = 1;
    }
  };

  // Small previews for the galleries.
  draw.previewTransition = function (canvas, id, A, B, p) {
    const c = canvas.getContext('2d');
    const kit = canvas._kit || (canvas._kit = new Kit(canvas.width, canvas.height));
    draw.transition(c, id, A, B, p, canvas.width, canvas.height, kit);
  };

  draw.previewEffect = function (canvas, id, img, t) {
    const c = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const kit = canvas._kit || (canvas._kit = new Kit(w, h));
    reset(c);
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, h);
    const item = { id: 'preview', kind: 'photo', panzoom: false, effects: [id] };
    if (img) drawMedia(c, { img, w: img.width, h: img.height, rot: 0 }, w, h, 'fill', item, 0.5, 3, kit);
    reset(c);
    if (PAINT[id]) PAINT[id](c, w, h, t || 0.6, 7, kit);
    reset(c);
    fades(c, item, id.startsWith('fadein') ? 0.6 : 2.4, 3, w, h);
    reset(c);
  };

  draw.easeOut = easeOut;
  draw.hash = hash;

  root.LM = Object.assign(root.LM || {}, { draw });
})(typeof globalThis !== 'undefined' ? globalThis : this);
