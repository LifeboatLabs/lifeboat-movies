/* Lifeboat Movies: plays the movie in the monitor. Videos and songs play in hidden media
   elements kept in step with the clock; every frame is drawn by the same code that saves. */
(function (root) {
  'use strict';

  const { core, draw } = root.LM;
  const MAX_ELEMENTS = 6;

  class Player {
    constructor(canvas, lib, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.lib = lib;
      this.onTime = opts.onTime || (() => {});
      this.onState = opts.onState || (() => {});
      this.project = core.newProject();
      this.lay = core.layout(this.project);
      this.time = 0;
      this.playing = false;
      this.videos = new Map(); // item id: <video>
      this.songs = new Map(); // music id: <audio>
      this.photos = new Map(); // media id: ImageBitmap
      this.loading = new Set();
      this.comp = new draw.Compositor(canvas.width, canvas.height);
      this.draft = null;
      this.frameRequest = 0;
      this.loop = this.loop.bind(this);
    }

    get duration() { return this.lay.total; }

    setProject(project) {
      this.project = project;
      this.lay = core.layout(project);
      if (this.time > this.lay.total) this.time = this.lay.total;
      const ids = new Set(project.items.map((x) => x.id));
      for (const [id, el] of this.videos) if (!ids.has(id)) this.drop(this.videos, id, el);
      const songIds = new Set(project.music.map((x) => x.id));
      for (const [id, el] of this.songs) if (!songIds.has(id)) this.drop(this.songs, id, el);
      for (const [id, el] of this.videos) if (el.dataset.media !== this.itemMedia(id)) this.drop(this.videos, id, el);
      this.sync();
      this.requestRender();
      this.onTime(this.time);
    }

    itemMedia(itemId) {
      const it = this.project.items.find((x) => x.id === itemId);
      return it ? it.mediaId : '';
    }

    setSize(w, h) {
      w = Math.max(2, Math.round(w / 2) * 2);
      h = Math.max(2, Math.round(h / 2) * 2);
      if (this.canvas.width === w && this.canvas.height === h) return;
      this.canvas.width = w;
      this.canvas.height = h;
      this.comp.resize(w, h);
      this.requestRender();
    }

    play() {
      if (this.lay.total <= 0) return;
      this.draft = null;
      if (this.time >= this.lay.total - 0.05) this.time = 0;
      this.playing = true;
      this.startPerf = performance.now();
      this.startTime = this.time;
      this.sync();
      this.onState(true);
      cancelAnimationFrame(this.frameRequest);
      this.frameRequest = requestAnimationFrame(this.loop);
    }

    pause() {
      if (!this.playing) return;
      this.playing = false;
      for (const el of [...this.videos.values(), ...this.songs.values()]) if (!el.paused) el.pause();
      this.onState(false);
      this.requestRender();
    }

    toggle() {
      if (this.playing) this.pause(); else this.play();
    }

    seek(t) {
      this.time = core.clamp(t, 0, this.lay.total);
      if (this.playing) {
        this.startPerf = performance.now();
        this.startTime = this.time;
      }
      this.sync();
      this.requestRender();
      this.onTime(this.time);
    }

    // Show one title on its own, playing over and over, while it's being written.
    showDraft(item, project) {
      this.pause();
      this.draft = item ? { item, project: project || this.project, start: performance.now() } : null;
      cancelAnimationFrame(this.frameRequest);
      this.frameRequest = requestAnimationFrame(this.loop);
    }

    loop(now) {
      if (this.draft) {
        const d = core.duration(this.draft.item);
        const lt = (((now - this.draft.start) / 1000) % (d + 0.8));
        this.comp.item(this.ctx, this.draft.project, this.draft.item, Math.min(lt, d - 0.001), d, this);
        this.frameRequest = requestAnimationFrame(this.loop);
        return;
      }
      if (this.playing) {
        this.time = this.startTime + (now - this.startPerf) / 1000;
        if (this.time >= this.lay.total) {
          this.time = this.lay.total;
          this.render();
          this.pause();
          this.onTime(this.time);
          return;
        }
        this.sync();
        this.onTime(this.time);
      }
      this.render();
      if (this.playing) this.frameRequest = requestAnimationFrame(this.loop);
    }

    // A film leader counting down 3, 2, 1 on an empty monitor, once, when the page opens.
    intro() {
      if (this.lay.total > 0) return;
      const start = performance.now();
      const step = (now) => {
        const t = (now - start) / 1000;
        if (this.lay.total > 0 || this.playing || this.draft || t >= 3.5) {
          this.comp.introTime = null;
          this.requestRender();
          return;
        }
        this.comp.introTime = t;
        this.render();
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }

    requestRender() {
      if (this.playing || this.draft) return;
      cancelAnimationFrame(this.frameRequest);
      this.frameRequest = requestAnimationFrame(this.loop);
    }

    render() {
      this.comp.render(this.ctx, this.project, this.lay, this.time, this);
    }

    // The compositor asks for each clip's picture here.
    frame(item) {
      if (item.kind === 'photo') {
        const bmp = this.photos.get(item.mediaId);
        if (bmp) return { img: bmp, w: bmp.width, h: bmp.height, rot: 0 };
        this.loadPhoto(item.mediaId);
        return this.thumb(item.mediaId);
      }
      if (item.kind === 'video') {
        const el = this.videos.get(item.id);
        if (el && el.readyState >= 2 && el.videoWidth) return { img: el, w: el.videoWidth, h: el.videoHeight, rot: 0 };
        return this.thumb(item.mediaId);
      }
      return null;
    }

    thumb(mediaId) {
      const img = this.lib.thumbImage(mediaId);
      if (!img) setTimeout(() => this.requestRender(), 100);
      return img ? { img, w: img.naturalWidth, h: img.naturalHeight, rot: 0 } : null;
    }

    loadPhoto(id) {
      if (this.loading.has(id) || !this.lib.has(id)) return;
      this.loading.add(id);
      this.lib.bitmap(id).then((bmp) => {
        this.loading.delete(id);
        if (!bmp) return;
        this.photos.set(id, bmp);
        while (this.photos.size > 8) this.photos.delete(this.photos.keys().next().value);
        this.requestRender();
      }, () => this.loading.delete(id));
    }

    makeElement(tag, mediaId) {
      const el = document.createElement(tag);
      el.preload = 'auto';
      el.playsInline = true;
      el.dataset.media = mediaId;
      el.src = this.lib.url(mediaId) || '';
      el.addEventListener('seeked', () => this.requestRender());
      el.addEventListener('loadeddata', () => this.requestRender());
      return el;
    }

    drop(map, id, el) {
      el.pause();
      el.removeAttribute('src');
      el.load();
      map.delete(id);
    }

    // Keep the hidden videos and songs at the right place, playing or paused, at the right volume.
    sync() {
      const p = this.project;
      const lay = this.lay;
      const gains = core.gains(p.balance);
      const at = core.at(lay, this.time);
      const want = new Map();
      if (at) {
        want.set(at.a, at.la);
        if (at.b != null) want.set(at.b, at.lb);
        // Get the next video ready before it's needed.
        const last = at.b != null ? at.b : at.a;
        const next = p.items[last + 1];
        if (next && next.kind === 'video' && lay.starts[last + 1] - this.time < 3) want.set(last + 1, null);
      }
      const active = new Set();
      for (const [i, local] of want) {
        const it = p.items[i];
        if (!it || it.kind !== 'video' || !this.lib.has(it.mediaId)) continue;
        active.add(it.id);
        let el = this.videos.get(it.id);
        if (!el) {
          el = this.makeElement('video', it.mediaId);
          this.videos.set(it.id, el);
        }
        if (local == null) {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - it.in) > 0.05 && el.readyState >= 1) el.currentTime = it.in;
          continue;
        }
        const expected = it.in + local;
        const volume = core.clamp(it.volume * gains.video * core.clipFade(lay, i, local), 0, 1);
        el.volume = volume;
        el.muted = volume <= 0;
        this.keep(el, expected);
      }
      for (const [id, el] of this.videos) {
        if (!active.has(id) && !el.paused) el.pause();
      }
      // Too many elements slow the browser down; let go of the ones not needed.
      if (this.videos.size > MAX_ELEMENTS) {
        for (const [id, el] of this.videos) if (!active.has(id) && this.videos.size > MAX_ELEMENTS) this.drop(this.videos, id, el);
      }

      for (const seg of core.musicLayout(p, lay.total)) {
        const mu = seg.music;
        let el = this.songs.get(mu.id);
        const on = this.time >= seg.start && this.time < seg.end;
        if (!on) {
          if (el && !el.paused) el.pause();
          continue;
        }
        if (!this.lib.has(mu.mediaId)) continue;
        if (!el) {
          el = this.makeElement('audio', mu.mediaId);
          this.songs.set(mu.id, el);
        }
        const volume = core.clamp(mu.volume * gains.music * core.musicFade(lay.total, this.time), 0, 1);
        el.volume = volume;
        el.muted = volume <= 0;
        this.keep(el, seg.in + (this.time - seg.start));
      }
    }

    keep(el, expected) {
      if (el.readyState < 1) return;
      const drift = Math.abs(el.currentTime - expected);
      if (this.playing) {
        if (el.paused) {
          if (drift > 0.05) el.currentTime = expected;
          const p = el.play();
          if (p && p.catch) p.catch(() => {});
        } else if (drift > 0.3) {
          el.currentTime = expected;
        }
      } else {
        if (!el.paused) el.pause();
        if (drift > 0.02) el.currentTime = expected;
      }
    }

    destroy() {
      this.pause();
      for (const [id, el] of this.videos) this.drop(this.videos, id, el);
      for (const [id, el] of this.songs) this.drop(this.songs, id, el);
      this.photos.clear();
    }
  }

  root.LM = Object.assign(root.LM || {}, { Player });
})(typeof globalThis !== 'undefined' ? globalThis : this);
