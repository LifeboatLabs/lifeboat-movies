/* Lifeboat Movies: the screen. Tasks, clips, the storyboard, the panels and the dialogs. */
(function () {
  'use strict';

  const { core, draw, media, store, save, Player } = window.LM;
  const $ = (id) => document.getElementById(id);
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- building bits of page ----------

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name);
    svg.append(use);
    return svg;
  }

  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
  const secs = (s) => (Math.round(s * 10) / 10).toFixed(1) + ' s';

  // ---------- state ----------

  let project = core.newProject();
  const lib = new media.Library();
  let selected = -1; // the storyboard item that's chosen
  let gap = -1; // the gap (before item gap) that's chosen, for transitions
  let chosenClip = null; // a clip chosen in "Your clips"
  let mode = 'clips'; // what the middle pane shows
  let titleForm = null;
  const undos = [];
  const redos = [];
  let busy = false; // saving a movie

  const player = new Player($('canvas'), lib, {
    onTime: showTime,
    onState: (playing) => {
      const b = $('play');
      b.replaceChildren(icon(playing ? 'pause' : 'play'));
      b.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    },
  });

  // ---------- changes, undo and saving to the browser ----------

  function change(fn, message) {
    const before = JSON.stringify(project);
    const result = fn(project);
    if (result === false) return false;
    if (JSON.stringify(project) !== before) {
      undos.push(before);
      if (undos.length > 200) undos.shift();
      redos.length = 0;
    }
    fixSelection();
    refresh();
    if (message) say(message, true);
    return result;
  }

  function restoreTo(json) {
    project = core.cleanProject(JSON.parse(json));
    fixSelection();
    titleForm = null;
    if (mode === 'titles') mode = selected >= 0 ? 'clip' : 'clips';
    refresh();
  }

  function undo() {
    if (!undos.length) return;
    redos.push(JSON.stringify(project));
    restoreTo(undos.pop());
    say('Undone');
  }

  function redo() {
    if (!redos.length) return;
    undos.push(JSON.stringify(project));
    restoreTo(redos.pop());
    say('Done again');
  }

  function fixSelection() {
    if (selected >= project.items.length) selected = project.items.length - 1;
    if (gap >= project.items.length || gap < 1) gap = -1;
    if (chosenClip && !project.media[chosenClip]) chosenClip = null;
  }

  let persistTimer = 0;
  let storageWorks = true;
  function persistSoon() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(async () => {
      try {
        const ok = await store.saveProject(JSON.stringify(project));
        storageWorks = ok;
        setSaved(ok ? 'Saved in this browser' : 'Not kept: this browser won\'t let pages keep files');
      } catch (e) {
        setSaved('Couldn\'t keep a copy in this browser');
      }
    }, 400);
  }

  async function keepFile(id, blob, thumb) {
    if (!storageWorks) return;
    setSaved('Keeping a copy of your files…');
    try {
      await store.saveFile(id, blob, thumb);
      setSaved('Saved in this browser');
    } catch (e) {
      setSaved('Not enough space to keep your files in this browser');
    }
  }

  function setSaved(text) {
    $('saved').textContent = text + '. Nothing leaves your computer.';
  }

  let sayTimer = 0;
  function say(text, withUndo) {
    const m = $('message');
    m.replaceChildren(text);
    if (withUndo && undos.length) m.append(' ', h('button', { type: 'button', onclick: undo, text: 'Undo' }));
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => m.replaceChildren(), 7000);
  }

  function refresh() {
    player.setProject(project);
    sizeCanvas();
    renderBoard();
    renderSongs();
    renderPane();
    renderSummary();
    $('undo').disabled = !undos.length;
    $('redo').disabled = !redos.length;
    $('docname').textContent = project.name;
    document.title = project.name + ' – Lifeboat Movies';
    renderLook();
    $('balance').value = Math.round(project.balance * 100);
    fill($('balance'));
    persistSoon();
  }

  // ---------- adding files ----------

  async function addFiles(fileList, at) {
    const files = [...fileList].filter((f) => f && f.size !== undefined);
    if (!files.length) return;
    say(files.length === 1 ? 'Adding ' + files[0].name + '…' : 'Adding ' + files.length + ' files…');
    const added = [];
    const problems = [];
    let back = 0;
    for (const file of files) {
      const missing = Object.values(project.media).find((m) => !lib.has(m.id) && m.name === file.name && m.size === file.size);
      try {
        const { info, thumb } = await lib.probe(file, missing ? missing.id : undefined);
        lib.attach(info.id, file, thumb);
        keepFile(info.id, file, thumb);
        if (missing) back++;
        else added.push(info);
      } catch (e) {
        problems.push(e && e.friendly ? e.message : file.name + ' couldn\'t be added.');
        if (!(e && e.friendly)) console.error(e);
      }
    }
    if (added.length || back) {
      const visuals = added.filter((m) => m.kind !== 'audio');
      const songs = added.filter((m) => m.kind === 'audio');
      change((p) => {
        for (const info of added) core.addMedia(p, info);
        const items = visuals.map((m) => core.makeItem(p, m.id));
        if (items.length) core.insertItems(p, at == null ? p.items.length : at, items);
        for (const m of songs) core.addMusic(p, m.id);
      });
      if (visuals.length && mode === 'clips') renderPane();
      const parts = [];
      const photos = visuals.filter((m) => m.kind === 'photo').length;
      const videos = visuals.length - photos;
      if (photos) parts.push(plural(photos, 'photo'));
      if (videos) parts.push(plural(videos, 'video'));
      if (songs.length) parts.push(plural(songs.length, 'song'));
      let text = parts.length ? 'Added ' + parts.join(' and ') + ' to your movie.' : '';
      if (back) text += ' Found ' + plural(back, 'missing file') + '.';
      say(text.trim() + (problems.length ? ' ' + problems[0] : ''), parts.length > 0);
      if (problems.length > 1) console.warn(problems);
    } else if (problems.length) {
      say(problems[0]);
    }
  }

  for (const [task, input] of [['videos', 'pick-videos'], ['photos', 'pick-photos'], ['music', 'pick-music']]) {
    $(input).addEventListener('change', (e) => {
      addFiles(e.target.files, insertPoint());
      e.target.value = '';
    });
  }
  $('pick-any').addEventListener('change', (e) => {
    addFiles(e.target.files, insertPoint());
    e.target.value = '';
  });

  // New clips go after the chosen one, or at the end.
  function insertPoint() {
    return selected >= 0 ? selected + 1 : project.items.length;
  }

  // ---------- the tasks on the left ----------

  document.querySelector('.tasks').addEventListener('click', (e) => {
    const b = e.target.closest('[data-task]');
    if (!b) return;
    const task = b.dataset.task;
    if (task === 'videos') $('pick-videos').click();
    if (task === 'photos') $('pick-photos').click();
    if (task === 'music') $('pick-music').click();
    if (task === 'titles') openTitles();
    if (task === 'transitions') setMode('transitions');
    if (task === 'effects') setMode('effects');
    if (task === 'auto') openAuto();
    if (task === 'save') openSave();
  });

  function setMode(m) {
    if (mode === 'titles' && m !== 'titles') {
      titleForm = null;
      player.showDraft(null);
    }
    mode = m;
    renderPane();
  }

  $('back').addEventListener('click', () => {
    selected = -1;
    gap = -1;
    setMode('clips');
    renderBoard();
  });

  // Show which task the middle pane is doing.
  function markTask() {
    for (const b of document.querySelectorAll('.task')) {
      const t = b.dataset.task;
      const on = (t === 'titles' && mode === 'titles') || (t === 'transitions' && mode === 'transitions') || (t === 'effects' && mode === 'effects');
      if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    }
  }

  // ---------- the middle pane ----------

  function renderPane() {
    const body = $('pane');
    const titles = { clips: 'Your clips', transitions: 'Transitions', effects: 'Effects', titles: 'Titles and credits', clip: 'Clip settings' };
    if (mode === 'clip' && selected < 0) mode = 'clips';
    $('pane-title').textContent = titles[mode];
    $('back').hidden = mode === 'clips';
    stopTileAnimation();
    body.replaceChildren();
    if (mode === 'clips') renderClips(body);
    if (mode === 'transitions') renderTransitions(body);
    if (mode === 'effects') renderEffects(body);
    if (mode === 'titles') renderTitles(body);
    if (mode === 'clip') renderClip(body);
    markTask();
  }

  function thumbFor(id, cls) {
    const m = project.media[id];
    if (!m) return h('span', { class: cls + ' missing', text: 'Missing' });
    if (m.kind === 'audio') return h('span', { class: cls + ' audio' }, icon('music'));
    if (!lib.has(id)) return h('span', { class: cls + ' missing', text: 'File missing' });
    const url = lib.thumbUrl(id);
    return h('span', { class: cls }, url ? h('img', { src: url, alt: '', draggable: 'false' }) : null);
  }

  function renderClips(body) {
    const ids = project.order.filter((id) => project.media[id]);
    if (!ids.length) {
      body.append(h('div', { class: 'empty welcome' },
        h('img', { src: 'images/welcome.svg', alt: '', width: '260', height: '150' }),
        h('h3', { text: 'Make a movie from your photos and videos' }),
        h('p', { text: 'Drop them anywhere on this page, or choose them from your computer. Add music, titles and transitions, then save it to share.' }),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn primary', onclick: () => $('pick-any').click() }, icon('plus'), 'Choose files'),
          h('button', { type: 'button', class: 'btn', id: 'try-example', onclick: loadExample }, icon('play'), 'Try an example'),
        ),
        h('p', { class: 'small' }, icon('lock'), 'Nothing is uploaded. Your files stay on your computer.'),
      ));
      return;
    }
    const missing = ids.filter((id) => !lib.has(id)).length;
    body.append(h('p', { class: 'hint', text: missing
      ? plural(missing, 'file is', 'files are') + ' missing from this browser. Add ' + (missing === 1 ? 'it' : 'them') + ' again and ' + (missing === 1 ? 'it goes' : 'they go') + ' straight back in place.'
      : 'Double-click a clip, or drag it down, to put it on the storyboard.' }));
    const list = h('ul', { class: 'clips' });
    for (const id of ids) {
      const m = project.media[id];
      const isSong = m.kind === 'audio';
      const li = h('li', { class: 'clip' + (chosenClip === id ? ' selected' : '') });
      const main = h('button', {
        type: 'button', class: 'clip-main', draggable: 'true',
        'aria-label': m.name + ', ' + (isSong ? 'song' : m.kind) + (m.duration ? ', ' + core.friendlyLength(m.duration) : ''),
        onclick: () => {
          chosenClip = id;
          for (const x of list.querySelectorAll('.clip')) x.classList.toggle('selected', x === li);
        },
        ondblclick: () => useClip(id),
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); useClip(id); } },
        ondragstart: (e) => {
          e.dataTransfer.setData('text/x-lbm-media', id);
          e.dataTransfer.effectAllowed = 'copy';
        },
      }, thumbFor(id, 'clip-thumb'), h('span', { class: 'clip-name', text: core.baseName(m.name) }));
      if (m.duration) main.querySelector('.clip-thumb').append(h('span', { class: 'badge', text: core.timecode(m.duration) }));
      li.append(main, h('span', { class: 'clip-tools' },
        h('button', { type: 'button', class: 'mini add', title: isSong ? 'Add to the music' : 'Add to the storyboard', 'aria-label': (isSong ? 'Add to the music: ' : 'Add to the storyboard: ') + m.name, onclick: () => useClip(id) }, icon('plus')),
        h('button', { type: 'button', class: 'mini', title: 'Remove from your clips', 'aria-label': 'Remove from your clips: ' + m.name, onclick: () => removeClip(id) }, icon('close')),
      ));
      list.append(li);
    }
    body.append(list);
    body.append(h('div', { class: 'bar-row' }, h('button', { type: 'button', class: 'btn small', onclick: () => $('pick-any').click() }, icon('plus'), 'Add more')));
  }

  // The example movie: free sample photos and an original tune, packed in examples/launch-day.js.
  // It's a script because the page may load its own scripts but not fetch files.
  let exampleLoading = false;
  async function loadExample() {
    if (exampleLoading) return;
    exampleLoading = true;
    const button = $('try-example');
    if (button) button.disabled = true;
    say('Getting the example ready…');
    try {
      if (!window.LM_EXAMPLE) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'examples/launch-day.js?v=' + core.VERSION;
          script.onload = resolve;
          script.onerror = () => reject(new Error('The example didn\'t load'));
          document.head.append(script);
        });
      }
      const ex = window.LM_EXAMPLE;
      const morning = new Date(2026, 6, 18, 9, 0).getTime();
      const files = ex.files.map((f) => {
        const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
        return new File([bytes], f.name, { type: f.type, lastModified: morning + f.minutes * 60000 });
      });
      await addFiles(files, project.items.length);
      change((p) => {
        if (p.name === 'My movie') p.name = ex.title;
        core.autoMovie(p, { style: 'party', title: ex.title, credits: ex.credits });
        for (const it of p.items) {
          const m = it.mediaId && p.media[it.mediaId];
          const f = m && ex.files.find((x) => x.name === m.name && x.words);
          if (f) it.caption = core.makeCaption({ text: f.words, style: 'fun', anim: 'fade' });
        }
      }, 'Here\'s an example movie. Change anything you like, or choose New movie to make your own.');
      selected = -1;
      setMode('clips');
      renderBoard();
      player.seek(0);
      player.play();
    } catch (e) {
      console.error(e);
      say('The example couldn\'t be loaded. Please try again.');
    } finally {
      exampleLoading = false;
      if (button) button.disabled = false;
    }
  }

  function useClip(id) {
    const m = project.media[id];
    if (!m) return;
    if (m.kind === 'audio') {
      change((p) => { core.addMusic(p, id); }, 'Added ' + core.baseName(m.name) + ' to the music.');
      return;
    }
    const at = insertPoint();
    change((p) => { core.insertItems(p, at, [core.makeItem(p, id)]); }, 'Added ' + core.baseName(m.name) + ' to the storyboard.');
    selectItem(at, { keepMode: true });
  }

  function removeClip(id) {
    const m = project.media[id];
    const used = project.items.filter((x) => x.mediaId === id).length + project.music.filter((x) => x.mediaId === id).length;
    change((p) => core.removeMedia(p, id), 'Removed ' + core.baseName(m.name) + (used ? ' and took it off your movie.' : '.'));
  }

  // Sample pictures for the galleries: your first two clips, or two plain cards.
  function samples(w, hgt) {
    const pics = project.items.filter((x) => x.kind === 'photo' || x.kind === 'video').map((x) => lib.thumbImage(x.mediaId)).filter(Boolean);
    const make = (img, colours, letter) => {
      const c = draw.makeCanvas(w, hgt);
      const x = c.getContext('2d');
      if (img) {
        const s = Math.max(w / img.naturalWidth, hgt / img.naturalHeight);
        x.drawImage(img, (w - img.naturalWidth * s) / 2, (hgt - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s);
      } else {
        const g = x.createLinearGradient(0, 0, w, hgt);
        g.addColorStop(0, colours[0]);
        g.addColorStop(1, colours[1]);
        x.fillStyle = g;
        x.fillRect(0, 0, w, hgt);
        x.fillStyle = 'rgba(255,255,255,0.92)';
        x.font = '800 ' + Math.round(hgt * 0.55) + 'px "Atkinson Hyperlegible Next", sans-serif';
        x.textAlign = 'center';
        x.textBaseline = 'middle';
        x.fillText(letter, w / 2, hgt / 2 + hgt * 0.03);
      }
      return c;
    };
    return [make(pics[0], ['#2f6fc0', '#13233a'], 'A'), make(pics[1] || null, ['#ffb347', '#e8590c'], 'B')];
  }

  let tileAnim = 0;
  function stopTileAnimation() {
    cancelAnimationFrame(tileAnim);
    tileAnim = 0;
  }

  function transitionTarget() {
    if (gap >= 1) return { kind: 'gap', index: gap };
    if (selected >= 1) return { kind: 'gap', index: selected };
    return { kind: 'all' };
  }

  function renderTransitions(body) {
    const target = transitionTarget();
    const items = project.items;
    let current = null;
    if (target.kind === 'gap') current = items[target.index] && items[target.index].transition;
    const len = current ? current.duration : (items.find((x, i) => i > 0 && x.transition) || { transition: { duration: core.DEFAULT.transition } }).transition.duration;
    if (items.length < 2) {
      body.append(h('p', { class: 'hint', text: 'Transitions go between two clips. Put at least two clips on the storyboard first.' }));
    } else if (target.kind === 'gap') {
      body.append(h('p', { class: 'hint', text: 'Between ' + core.label(project, items[target.index - 1]) + ' and ' + core.label(project, items[target.index]) + '. Point at a transition to see it move.' }));
    } else {
      body.append(h('p', { class: 'hint', text: 'Nothing chosen, so the transition you pick goes between every clip. To change just one, click a circle between two clips on the storyboard. Point at a transition to see it move.' }));
    }
    const out = h('output', { text: secs(len) });
    const step = (d) => {
      const v = Math.min(3, Math.max(0.25, Math.round((len + d) * 4) / 4));
      change((p) => {
        if (target.kind === 'gap') {
          if (p.items[target.index].transition) core.setTransition(p, target.index, p.items[target.index].transition.type, v);
        } else {
          for (let i = 1; i < p.items.length; i++) if (p.items[i].transition) core.setTransition(p, i, p.items[i].transition.type, v);
        }
      });
    };
    body.append(h('div', { class: 'bar-row' },
      h('span', { class: 'check', text: 'Length' }),
      h('span', { class: 'stepper' },
        h('button', { type: 'button', 'aria-label': 'Shorter', onclick: () => step(-0.25), text: '−' }), out,
        h('button', { type: 'button', 'aria-label': 'Longer', onclick: () => step(0.25), text: '+' })),
    ));

    const W = 192;
    const H = 108;
    const [A, B] = samples(W, H);
    const list = h('ul', { class: 'gallery' });
    const tiles = [];
    const pick = (id) => {
      const name = id ? core.transition(id).name : 'No transition';
      if (items.length < 2) return say('Put at least two clips on the storyboard first.');
      if (target.kind === 'gap') {
        change((p) => core.setTransition(p, target.index, id, len), id ? name + ' between these two clips.' : 'Took the transition away.');
        player.seek(Math.max(0, core.layout(project).starts[target.index] - 0.6));
        player.play();
      } else {
        change((p) => core.setAllTransitions(p, id, len), id ? name + ' between every clip.' : 'Took every transition away.');
      }
    };
    const none = h('button', { type: 'button', class: 'tile none' + (target.kind === 'gap' && !current ? ' on' : ''), onclick: () => pick(null) },
      h('canvas', { width: W, height: H, 'aria-hidden': 'true' }), h('span', { text: 'No transition' }), h('i', { class: 'tick' }, icon('check')));
    list.append(h('li', {}, none));
    for (const t of core.TRANSITIONS) {
      const c = h('canvas', { width: W, height: H, 'aria-hidden': 'true' });
      const on = target.kind === 'gap' && current && current.type === t.id;
      const b = h('button', { type: 'button', class: 'tile' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', onclick: () => pick(t.id) },
        c, h('span', { text: t.name }), h('i', { class: 'tick' }, icon('check')));
      draw.previewTransition(c, t.id, A, B, 0.45);
      const animate = () => {
        if (reduceMotion) return;
        stopTileAnimation();
        const start = performance.now();
        const frame = (now) => {
          const k = ((now - start) / 1000) % 2.2;
          draw.previewTransition(c, t.id, A, B, Math.min(1, Math.max(0, (k - 0.3) / 1.4)));
          tileAnim = requestAnimationFrame(frame);
        };
        tileAnim = requestAnimationFrame(frame);
      };
      const still = () => {
        stopTileAnimation();
        draw.previewTransition(c, t.id, A, B, 0.45);
      };
      b.addEventListener('mouseenter', animate);
      b.addEventListener('focus', animate);
      b.addEventListener('mouseleave', still);
      b.addEventListener('blur', still);
      tiles.push(b);
      list.append(h('li', {}, b));
    }
    body.append(list);
  }

  function effectTargets() {
    if (selected >= 0) return [selected];
    return project.items.map((x, i) => (x.kind === 'photo' || x.kind === 'video' ? i : -1)).filter((i) => i >= 0);
  }

  function renderEffects(body) {
    const targets = effectTargets();
    const items = project.items;
    if (!items.length) body.append(h('p', { class: 'hint', text: 'Effects change how a clip looks. Put some clips on the storyboard first.' }));
    else if (selected >= 0) body.append(h('p', { class: 'hint', text: 'For ' + core.label(project, items[selected]) + '. Click an effect to turn it on or off.' }));
    else body.append(h('p', { class: 'hint', text: 'Nothing chosen, so an effect goes on every photo and video. To change just one, click it on the storyboard.' }));

    const W = 192;
    const H = 108;
    const base = selected >= 0 && items[selected] && items[selected].mediaId ? items[selected].mediaId : (items.find((x) => x.mediaId && lib.has(x.mediaId)) || {}).mediaId;
    const img = base ? lib.thumbImage(base) : null;
    const sample = img || sampleScene(W * 2, H * 2);
    const list = h('ul', { class: 'gallery' });
    for (const e of core.EFFECTS) {
      const on = targets.length > 0 && targets.every((i) => items[i].effects.includes(e.id));
      const c = h('canvas', { width: W, height: H, 'aria-hidden': 'true' });
      draw.previewEffect(c, e.id, sample, 0.6);
      const b = h('button', { type: 'button', class: 'tile' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', onclick: () => {
        if (!targets.length) return say('Put some clips on the storyboard first.');
        const turnOn = !on;
        change((p) => {
          for (const i of targets) {
            const it = p.items[i];
            if (it.effects.includes(e.id) !== turnOn) core.toggleEffect(it, e.id);
          }
        }, (turnOn ? e.name + ' on' : e.name + ' off') + (targets.length > 1 ? ' for every clip.' : '.'));
        if (targets.length === 1) {
          player.seek(core.showTime(core.layout(project), targets[0]));
        }
      } }, c, h('span', { text: e.name }), h('i', { class: 'tick' }, icon('check')));
      list.append(h('li', {}, b));
    }
    body.append(list);
    if (!img && base) setTimeout(() => mode === 'effects' && renderPane(), 300);
  }

  // A simple made-up picture (sky, sun, hills) for effect previews before any clips are added.
  let scene = null;
  function sampleScene(w, hgt) {
    if (scene) return scene;
    const c = draw.makeCanvas(w, hgt);
    const x = c.getContext('2d');
    const sky = x.createLinearGradient(0, 0, 0, hgt);
    sky.addColorStop(0, '#5aa9e6');
    sky.addColorStop(1, '#cfe8ff');
    x.fillStyle = sky;
    x.fillRect(0, 0, w, hgt);
    x.fillStyle = '#ffd84d';
    x.beginPath();
    x.arc(w * 0.72, hgt * 0.3, hgt * 0.13, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = '#5fae5b';
    x.beginPath();
    x.moveTo(0, hgt * 0.7);
    x.quadraticCurveTo(w * 0.3, hgt * 0.45, w * 0.6, hgt * 0.68);
    x.quadraticCurveTo(w * 0.8, hgt * 0.8, w, hgt * 0.62);
    x.lineTo(w, hgt);
    x.lineTo(0, hgt);
    x.fill();
    x.fillStyle = '#e8590c';
    x.fillRect(w * 0.18, hgt * 0.55, w * 0.1, hgt * 0.14);
    x.fillStyle = '#7a1f3d';
    x.beginPath();
    x.moveTo(w * 0.16, hgt * 0.56);
    x.lineTo(w * 0.23, hgt * 0.45);
    x.lineTo(w * 0.3, hgt * 0.56);
    x.fill();
    scene = c;
    return c;
  }

  // ---------- titles ----------

  function openTitles(edit) {
    const items = project.items;
    const it = edit && items[edit.index];
    if (edit && edit.kind === 'item' && it) {
      titleForm = { editing: { kind: 'item', id: it.id }, where: it.kind === 'credits' ? 'end' : 'start', text: it.kind === 'credits' ? '' : it.text, sub: it.sub || '', credits: it.kind === 'credits' ? it.text : core.DEFAULT_CREDITS, style: it.style, anim: it.anim, bg: it.bg, place: 'bottom', duration: it.duration };
    } else if (edit && edit.kind === 'caption' && it) {
      const c = it.caption || core.makeCaption({ text: '' });
      titleForm = { editing: { kind: 'caption', id: it.id }, where: 'on', text: c.text, sub: c.sub, credits: '', style: c.style, anim: c.anim, bg: '#000000', place: c.place, duration: 4 };
    } else {
      const sel = items[selected];
      titleForm = {
        editing: null,
        where: !items.length || selected < 0 ? 'start' : sel && (sel.kind === 'photo' || sel.kind === 'video') ? 'on' : 'after',
        text: items.length ? '' : project.name, sub: '', credits: core.DEFAULT_CREDITS,
        style: 'classic', anim: 'fade', bg: core.BACKGROUNDS[0], place: 'bottom', duration: core.DEFAULT.title,
      };
      if (titleForm.where === 'start' && !items.some((x) => x.kind === 'title')) titleForm.text = project.name === 'My movie' ? '' : project.name;
    }
    mode = 'titles';
    renderPane();
    previewTitle();
    const first = $('pane').querySelector('textarea, input[type="text"]');
    if (first) first.focus();
  }

  function draftItem() {
    const f = titleForm;
    if (!f) return null;
    const items = project.items;
    if (f.where === 'on') {
      const id = f.editing ? f.editing.id : items[selected] && items[selected].id;
      const base = items.find((x) => x.id === id);
      if (!base) return null;
      return { ...base, caption: core.makeCaption({ text: f.text, sub: f.sub, style: f.style, anim: f.anim, place: f.place }) };
    }
    if (f.where === 'end') return core.makeCredits({ text: f.credits, style: f.style, bg: f.bg, duration: f.editing ? f.duration : undefined });
    return core.makeTitle({ text: f.text || ' ', sub: f.sub, style: f.style, anim: f.anim, bg: f.bg, duration: f.duration });
  }

  let draftTimer = 0;
  function previewTitle() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      if (mode !== 'titles') return;
      const it = draftItem();
      player.showDraft(it, project);
    }, 60);
  }

  function renderTitles(body) {
    const f = titleForm;
    if (!f) return;
    const items = project.items;
    const sel = items[selected];
    const selIsMedia = sel && (sel.kind === 'photo' || sel.kind === 'video');
    const form = h('form', { class: 'titles-form', onsubmit: (e) => { e.preventDefault(); applyTitle(); } });

    if (!f.editing) {
      const options = [
        ['start', 'At the start of the movie', true],
        ['before', 'Before the chosen clip', selected >= 0],
        ['on', 'On the chosen clip', selIsMedia],
        ['after', 'After the chosen clip', selected >= 0],
        ['end', 'Credits at the end', true],
      ];
      const radios = h('div', { class: 'radios' });
      for (const [value, label, ok] of options) {
        radios.append(h('label', { class: 'radio' + (ok ? '' : ' disabled') },
          h('input', { type: 'radio', name: 'where', value, checked: f.where === value, disabled: !ok, onchange: () => { f.where = value; renderPane(); previewTitle(); } }), label));
      }
      form.append(h('fieldset', {}, h('legend', { text: 'Where should it go?' }), radios));
      if (selected < 0 && items.length) form.append(h('p', { class: 'hint', text: 'To put words on a clip, or before or after it, click the clip on the storyboard first.' }));
    }

    const credits = f.where === 'end';
    if (credits) {
      form.append(h('label', { class: 'field' }, 'Credits',
        h('textarea', { rows: '6', oninput: (e) => { f.credits = e.target.value; previewTitle(); } }, f.credits),
        h('small', { text: 'Leave an empty line between groups. The first line of a group is small, like a heading.' })));
    } else {
      form.append(h('label', { class: 'field' }, f.where === 'on' ? 'Words on the clip' : 'Title',
        h('textarea', { rows: '2', maxlength: '300', oninput: (e) => { f.text = e.target.value; previewTitle(); } }, f.text)));
      form.append(h('label', { class: 'field' }, 'Smaller line (if you like)',
        h('input', { type: 'text', maxlength: '300', value: f.sub, oninput: (e) => { f.sub = e.target.value; previewTitle(); } })));
    }

    const styles = h('div', { class: 'styles' });
    // Each look is shown on the background that's chosen (words on a clip: on a dark picture).
    const paintStyles = () => {
      const bg = f.where === 'on' ? '#26313f' : f.bg;
      for (const b of styles.children) {
        const st = draw.STYLES[b.dataset.style];
        b.style.setProperty('--sample-bg', bg);
        b.style.setProperty('--sample-ink', draw.isLight(bg) ? st.dark : st.light);
      }
    };
    for (const s of core.TITLE_STYLES) {
      styles.append(h('button', { type: 'button', class: 'style', 'data-style': s.id, 'aria-pressed': f.style === s.id ? 'true' : 'false', onclick: (e) => {
        f.style = s.id;
        for (const b of styles.children) b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false');
        previewTitle();
      } }, h('b', { class: 'f-' + s.id, text: 'Aa' }), h('span', { text: s.name })));
    }
    paintStyles();
    form.append(h('fieldset', {}, h('legend', { text: 'Look' }), styles));

    if (!credits) {
      const anims = h('div', { class: 'chips' });
      for (const a of core.TITLE_ANIMS) {
        anims.append(h('button', { type: 'button', class: 'chip', 'aria-pressed': f.anim === a.id ? 'true' : 'false', onclick: (e) => {
          f.anim = a.id;
          for (const b of anims.children) b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false');
          previewTitle();
        } }, a.name));
      }
      form.append(h('fieldset', {}, h('legend', { text: 'How it appears' }), anims));
    }

    if (f.where === 'on') {
      const places = h('div', { class: 'chips' });
      for (const [id, name] of Object.entries(core.PLACES)) {
        places.append(h('button', { type: 'button', class: 'chip', 'aria-pressed': f.place === id ? 'true' : 'false', onclick: (e) => {
          f.place = id;
          for (const b of places.children) b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false');
          previewTitle();
        } }, name));
      }
      form.append(h('fieldset', {}, h('legend', { text: 'Where on the clip' }), places));
    } else {
      const sw = h('div', { class: 'swatches' });
      const names = { '#13233a': 'Navy', '#000000': 'Black', '#7a1f3d': 'Berry', '#2d6a4f': 'Green', '#e8590c': 'Orange', '#5b3a8e': 'Purple', '#f4ecd8': 'Cream', '#ffffff': 'White' };
      for (const c of core.BACKGROUNDS) {
        const b = h('button', { type: 'button', class: 'swatch', 'aria-label': names[c] || c, title: names[c] || c, 'aria-pressed': f.bg === c ? 'true' : 'false', onclick: (e) => {
          f.bg = c;
          for (const x of sw.children) x.setAttribute('aria-pressed', x === e.currentTarget ? 'true' : 'false');
          paintStyles();
          previewTitle();
        } });
        b.style.background = c;
        sw.append(b);
      }
      form.append(h('fieldset', {}, h('legend', { text: 'Background' }), sw));
    }

    const go = f.editing ? 'Save changes' : credits ? 'Add credits' : f.where === 'on' ? 'Add words to the clip' : 'Add title';
    form.append(h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => { setMode(selected >= 0 ? 'clip' : 'clips'); } }, 'Cancel'),
      h('button', { type: 'submit', class: 'btn primary' }, go)));
    body.append(form);
  }

  function applyTitle() {
    const f = titleForm;
    if (!f) return;
    const items = project.items;
    if (f.where !== 'end' && !f.text.trim() && !f.sub.trim()) {
      say('Type some words first.');
      const t = $('pane').querySelector('textarea');
      if (t) t.focus();
      return;
    }
    let focusIndex = -1;
    if (f.editing) {
      const i = items.findIndex((x) => x.id === f.editing.id);
      if (i < 0) return setMode('clips');
      change((p) => {
        const it = p.items[i];
        if (f.editing.kind === 'caption') {
          it.caption = core.makeCaption({ text: f.text, sub: f.sub, style: f.style, anim: f.anim, place: f.place });
        } else if (it.kind === 'credits') {
          Object.assign(it, { text: f.credits, style: f.style, bg: f.bg, duration: core.creditsDuration(f.credits) });
        } else {
          Object.assign(it, { text: f.text, sub: f.sub, style: f.style, anim: f.anim, bg: f.bg });
        }
      }, 'Saved your changes.');
      focusIndex = i;
    } else if (f.where === 'on') {
      const i = selected;
      change((p) => { p.items[i].caption = core.makeCaption({ text: f.text, sub: f.sub, style: f.style, anim: f.anim, place: f.place }); }, 'Added words to ' + core.label(project, items[i]) + '.');
      focusIndex = i;
    } else {
      const it = f.where === 'end'
        ? core.makeCredits({ text: f.credits, style: f.style, bg: f.bg })
        : core.makeTitle({ text: f.text, sub: f.sub, style: f.style, anim: f.anim, bg: f.bg });
      const at = f.where === 'start' ? 0 : f.where === 'before' ? selected : f.where === 'after' ? selected + 1 : items.length;
      change((p) => core.insertItems(p, at, [it]), f.where === 'end' ? 'Added credits at the end.' : 'Added a title.');
      focusIndex = project.items.indexOf(project.items.find((x) => x.id === it.id));
    }
    titleForm = null;
    player.showDraft(null);
    selectItem(focusIndex);
    const lay = core.layout(project);
    player.seek(lay.starts[focusIndex] || 0);
    player.play();
  }

  // ---------- one clip's settings ----------

  function stepper(value, label, onStep, min, max, stepBy, fmt) {
    return h('span', { class: 'stepper' },
      h('button', { type: 'button', 'aria-label': 'Less ' + label, disabled: value <= min, onclick: () => onStep(Math.max(min, Math.round((value - stepBy) * 100) / 100)), text: '−' }),
      h('output', { 'aria-label': label, text: (fmt || secs)(value) }),
      h('button', { type: 'button', 'aria-label': 'More ' + label, disabled: value >= max, onclick: () => onStep(Math.min(max, Math.round((value + stepBy) * 100) / 100)), text: '+' }));
  }

  function renderClip(body) {
    const i = selected;
    const it = project.items[i];
    if (!it) return renderClips(body);
    const lay = core.layout(project);
    const m = it.mediaId ? project.media[it.mediaId] : null;
    const kindName = { video: 'Video', photo: 'Photo', title: 'Title', credits: 'Credits' }[it.kind];
    let pic;
    if (it.kind === 'title' || it.kind === 'credits') {
      pic = h('span', { class: 'clip-thumb frame-pic card f-' + it.style, text: it.kind === 'credits' ? 'Credits' : it.text });
      pic.style.background = it.bg;
      pic.style.color = draw.isLight(it.bg) ? '#13233a' : '#fff';
    } else {
      pic = thumbFor(it.mediaId, 'clip-thumb');
    }
    body.append(h('div', { class: 'inspect-head' }, pic, h('div', {},
      h('h3', { text: core.label(project, it) }),
      h('p', { text: kindName + ', ' + core.friendlyLength(lay.durs[i]) + ' on screen. Clip ' + (i + 1) + ' of ' + project.items.length + '.' }))));

    // How long, and which part.
    const g1 = h('div', { class: 'group' });
    if (it.kind === 'photo' || it.kind === 'title' || it.kind === 'credits') {
      g1.append(h('div', { class: 'row' }, h('span', { class: 'check', text: 'Show for' }),
        stepper(it.duration, 'time on screen', (v) => change((p) => { p.items[i].duration = v; }), core.MIN, it.kind === 'credits' ? 120 : 60, 0.5)));
      if (it.kind === 'photo') {
        g1.append(h('div', { class: 'row' }, h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: it.panzoom, onchange: (e) => change((p) => { p.items[i].panzoom = e.target.checked; }) }),
          'Slowly pan and zoom')));
      }
      if (it.kind === 'title' || it.kind === 'credits') {
        g1.append(h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn small', onclick: () => openTitles({ kind: 'item', index: i }) }, icon('title'), it.kind === 'credits' ? 'Change the credits' : 'Change the words and look')));
      }
    } else if (it.kind === 'video') {
      const here = () => {
        const local = player.time - lay.starts[i];
        if (local < 0 || local > lay.durs[i]) {
          say('Move the slider under the preview into this clip first.');
          return null;
        }
        return local;
      };
      g1.append(h('h4', { text: 'Which part to use' }));
      g1.append(h('div', { class: 'trim' },
        h('span', { text: 'Starts at' }), h('output', { text: core.timecode(it.in, true) }),
        h('button', { type: 'button', class: 'btn small', onclick: () => {
          const local = here();
          if (local == null) return;
          change((p) => core.setTrim(p.items[i], it.in + local, it.out, m && m.duration), 'The clip now starts here.');
          player.seek(core.layout(project).starts[i]);
        } }, 'Start here'),
        h('span', { text: 'Ends at' }), h('output', { text: core.timecode(it.out, true) }),
        h('button', { type: 'button', class: 'btn small', onclick: () => {
          const local = here();
          if (local == null) return;
          change((p) => core.setTrim(p.items[i], it.in, it.in + local, m && m.duration), 'The clip now ends here.');
        } }, 'End here'),
      ));
      g1.append(h('p', { class: 'hint', text: 'Play, or drag the slider under the preview, to the right spot. Then choose Start here or End here.' }));
      g1.append(h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn small', onclick: () => {
          const local = here();
          if (local == null) return;
          if (!change((p) => core.splitItem(p, i, local), 'Split into two clips.')) say('Too close to the start or end to split.');
        } }, icon('split'), 'Split here'),
        it.in > 0 || (m && it.out < m.duration - 0.05) ? h('button', { type: 'button', class: 'btn small', onclick: () => change((p) => core.setTrim(p.items[i], 0, m ? m.duration : it.out, m && m.duration), 'Using the whole clip again.') }, 'Use the whole clip') : null,
      ));
      if (m && m.hasAudio) {
        const vol = h('input', { type: 'range', min: '0', max: '100', value: String(Math.round(Math.min(1, it.volume) * 100)), 'aria-label': 'Sound volume for this clip' });
        fill(vol);
        let before = null;
        vol.addEventListener('input', () => {
          fill(vol);
          if (before == null) before = JSON.stringify(project);
          project.items[i].volume = Number(vol.value) / 100;
          player.setProject(project);
        });
        vol.addEventListener('change', () => {
          if (before != null) { undos.push(before); redos.length = 0; before = null; }
          refresh();
        });
        g1.append(h('div', { class: 'row' }, h('span', { class: 'check' }, icon('sound'), 'Sound'), vol));
      }
    }
    body.append(g1);

    // The transition into this clip.
    if (i > 0) {
      const tr = it.transition;
      body.append(h('div', { class: 'group' }, h('h4', { text: 'Transition before this clip' }), h('div', { class: 'row' },
        h('span', { text: tr ? core.transition(tr.type).name + ', ' + secs(tr.duration) : 'None: it cuts straight in.' }),
        h('button', { type: 'button', class: 'btn small', onclick: () => { gap = i; selected = -1; setMode('transitions'); renderBoard(); } }, icon('transition'), tr ? 'Change' : 'Add a transition'),
        tr ? h('button', { type: 'button', class: 'btn small', onclick: () => change((p) => core.setTransition(p, i, null), 'Took the transition away.') }, 'Remove') : null)));
    }

    // Effects.
    const g3 = h('div', { class: 'group' }, h('h4', { text: 'Effects' }));
    if (it.effects.length) {
      g3.append(h('div', { class: 'fx-chips' }, it.effects.map((id) => h('span', { class: 'fx-chip' }, core.effect(id).name,
        h('button', { type: 'button', 'aria-label': 'Take off ' + core.effect(id).name, onclick: () => change((p) => core.toggleEffect(p.items[i], id), core.effect(id).name + ' off.') }, icon('close'))))));
    }
    g3.append(h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn small', onclick: () => setMode('effects') }, icon('effect'), it.effects.length ? 'More effects' : 'Add an effect')));
    body.append(g3);

    // Words over a photo or video.
    if (it.kind === 'photo' || it.kind === 'video') {
      const g4 = h('div', { class: 'group' }, h('h4', { text: 'Words on this clip' }));
      if (it.caption) {
        g4.append(h('p', { text: '“' + it.caption.text + (it.caption.sub ? ' / ' + it.caption.sub : '') + '”' }));
        g4.append(h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn small', onclick: () => openTitles({ kind: 'caption', index: i }) }, 'Change'),
          h('button', { type: 'button', class: 'btn small', onclick: () => change((p) => { p.items[i].caption = null; }, 'Took the words off.') }, 'Remove')));
      } else {
        g4.append(h('button', { type: 'button', class: 'btn small', onclick: () => { titleForm = null; openTitles(); titleForm.where = 'on'; renderPane(); previewTitle(); } }, icon('title'), 'Add words'));
      }
      body.append(g4);
    }

    body.append(h('div', { class: 'group' }, h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn small', disabled: i === 0, onclick: () => moveSelected(-1) }, icon('left'), 'Move earlier'),
      h('button', { type: 'button', class: 'btn small', disabled: i === project.items.length - 1, onclick: () => moveSelected(1) }, 'Move later', icon('right')),
      h('button', { type: 'button', class: 'btn small', onclick: () => { const at = change((p) => core.duplicateItem(p, i), 'Made a copy.'); if (at !== false) selectItem(at); } }, icon('copy'), 'Copy'),
      h('button', { type: 'button', class: 'btn small', onclick: () => removeSelected() }, icon('trash'), 'Take off the storyboard'))));
  }

  function moveSelected(by) {
    const i = selected;
    const to = i + by;
    if (i < 0 || to < 0 || to >= project.items.length) return;
    let at = i;
    change((p) => { at = core.moveItem(p, i, by > 0 ? to + 1 : to); });
    selectItem(at, { keepMode: true, focus: true });
  }

  function removeSelected() {
    const i = selected;
    if (i < 0) return;
    const name = core.label(project, project.items[i]);
    change((p) => core.removeItem(p, i), 'Took ' + name + ' off the storyboard.');
    selected = Math.min(i, project.items.length - 1);
    if (selected < 0) setMode('clips');
    else selectItem(selected, { keepMode: true, focus: true });
  }

  // ---------- the storyboard ----------

  function selectItem(i, opts = {}) {
    selected = i;
    gap = -1;
    // Effects and titles stay open, so you can pick clip after clip; anything else shows the clip's settings.
    if (i >= 0 && !opts.keepMode && mode !== 'effects' && mode !== 'titles') mode = 'clip';
    renderBoard();
    renderPane();
    if (mode === 'titles') previewTitle();
    if (i >= 0) {
      player.seek(core.showTime(core.layout(project), i));
      if (opts.focus) {
        const f = $('strip').querySelector('[data-index="' + i + '"]');
        if (f) f.focus();
      }
    }
  }

  function frameFor(it, i, lay) {
    let pic;
    if (it.kind === 'title' || it.kind === 'credits') {
      pic = h('span', { class: 'frame-pic card f-' + it.style, text: it.kind === 'credits' ? 'Credits' : it.text.split('\n')[0] });
      pic.style.background = it.bg;
      pic.style.color = draw.isLight(it.bg) ? '#13233a' : '#fff';
    } else {
      const url = lib.has(it.mediaId) ? lib.thumbUrl(it.mediaId) : null;
      pic = h('span', { class: 'frame-pic' }, url ? h('img', { src: url, alt: '', draggable: 'false' }) : h('span', { class: 'frame-pic card', text: 'File missing' }));
    }
    pic.append(h('span', { class: 'len', text: core.timecode(lay.durs[i]) }));
    const marks = [];
    if (it.effects.length) marks.push(h('i', { title: it.effects.map((x) => core.effect(x).name).join(', '), text: 'fx' }));
    if (it.caption) marks.push(h('i', { title: 'Words on this clip', text: 'T' }));
    if (marks.length) pic.append(h('span', { class: 'marks' }, marks));
    const name = core.label(project, it);
    const kind = { video: 'video', photo: 'photo', title: 'title', credits: 'credits' }[it.kind];
    return h('button', {
      type: 'button', class: 'frame', draggable: 'true', 'data-index': String(i),
      'aria-pressed': selected === i ? 'true' : 'false',
      'aria-label': name + ', ' + kind + ', ' + core.friendlyLength(lay.durs[i]) + ', ' + (i + 1) + ' of ' + project.items.length,
      onclick: () => selectItem(i),
      ondblclick: () => { player.seek(lay.starts[i]); player.play(); },
      ondragstart: (e) => {
        e.dataTransfer.setData('text/x-lbm-item', String(i));
        e.dataTransfer.effectAllowed = 'move';
        e.currentTarget.classList.add('dragging');
      },
      ondragend: (e) => e.currentTarget.classList.remove('dragging'),
    }, pic, h('span', { class: 'frame-label', text: name }));
  }

  let seen = null; // ids already on the storyboard, so new ones can slide in
  function renderBoard() {
    const strip = $('strip');
    const lay = core.layout(project);
    const before = seen;
    seen = new Set(project.items.map((x) => x.id));
    let arriving = 0;
    strip.replaceChildren();
    strip.classList.toggle('empty-strip', !project.items.length);
    project.items.forEach((it, i) => {
      if (i > 0) {
        const tr = it.transition;
        const name = tr ? core.transition(tr.type).name : '';
        const short = { 'Fade through black': 'Black', 'Fade through white': 'White', Checkerboard: 'Checker' }[name] || name;
        strip.append(h('li', {}, h('button', {
          type: 'button', class: 'gap-btn' + (tr ? '' : ' none'), 'data-gap': String(i),
          'aria-pressed': gap === i ? 'true' : 'false',
          'aria-label': (tr ? name + ' transition' : 'No transition') + ' between ' + core.label(project, project.items[i - 1]) + ' and ' + core.label(project, it),
          title: tr ? name : 'Add a transition',
          onclick: () => {
            gap = i;
            selected = -1;
            setMode('transitions');
            renderBoard();
            player.seek(Math.max(0, lay.starts[i] - 0.6));
          },
        }, tr ? short : '+')));
      }
      const f = frameFor(it, i, lay);
      if (before && !before.has(it.id) && !reduceMotion) {
        f.classList.add('is-new');
        f.querySelector('.frame-pic').style.animationDelay = Math.min(arriving++, 12) * 45 + 'ms';
      }
      strip.append(h('li', {}, f));
    });
    strip.append(h('li', { class: 'end-slot' }, h('div', { class: 'end-drop', text: project.items.length ? 'Drag more clips here' : 'Drag photos and videos here to start your movie, or try AutoMovie.' })));
    $('board-hint').textContent = project.items.length
      ? 'Click a clip to change it, or a circle between two clips for a transition. Drag clips to change the order.'
      : 'This is where your movie comes together.';
  }

  // Where in the storyboard a drop at clientX lands.
  function dropIndex(clientX) {
    const frames = [...$('strip').querySelectorAll('.frame')];
    for (let i = 0; i < frames.length; i++) {
      const r = frames[i].getBoundingClientRect();
      if (clientX < r.left + r.width / 2) return i;
    }
    return frames.length;
  }

  let mark = null;
  function showMark(index) {
    const wrap = $('strip-wrap');
    if (!mark) {
      mark = h('div', { class: 'drop-mark' });
      wrap.append(mark);
    }
    const frames = [...$('strip').querySelectorAll('.frame')];
    const wr = wrap.getBoundingClientRect();
    let x;
    if (!frames.length) x = 12;
    else if (index < frames.length) x = frames[index].getBoundingClientRect().left - wr.left - 8;
    else x = frames[frames.length - 1].getBoundingClientRect().right - wr.left + 6;
    mark.style.left = (x + wrap.scrollLeft) + 'px';
  }
  function hideMark() {
    if (mark) mark.remove();
    mark = null;
  }

  const wrap = $('strip-wrap');
  wrap.addEventListener('dragover', (e) => {
    const types = [...e.dataTransfer.types];
    if (!types.includes('text/x-lbm-media') && !types.includes('text/x-lbm-item') && !types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = types.includes('text/x-lbm-item') ? 'move' : 'copy';
    $('dropping').hidden = true;
    showMark(dropIndex(e.clientX));
  });
  wrap.addEventListener('dragleave', (e) => {
    if (!wrap.contains(e.relatedTarget)) hideMark();
  });
  wrap.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    hideMark();
    $('dropping').hidden = true;
    const at = dropIndex(e.clientX);
    const mediaId = e.dataTransfer.getData('text/x-lbm-media');
    const from = e.dataTransfer.getData('text/x-lbm-item');
    // Our own clips first: a dragged picture can also look like a file to the browser.
    if (!mediaId && from === '' && e.dataTransfer.files && e.dataTransfer.files.length) {
      addFiles(e.dataTransfer.files, at);
    } else if (mediaId && project.media[mediaId]) {
      const m = project.media[mediaId];
      if (m.kind === 'audio') return useClip(mediaId);
      change((p) => { core.insertItems(p, at, [core.makeItem(p, mediaId)]); }, 'Added ' + core.baseName(m.name) + ' to the storyboard.');
      selectItem(at, { keepMode: mode !== 'clip' });
    } else if (from !== '') {
      const i = Number(from);
      if (!Number.isInteger(i) || i < 0) return;
      let landed = i;
      change((p) => { landed = core.moveItem(p, i, at); });
      selectItem(landed, { keepMode: true });
    }
  });

  $('strip').addEventListener('keydown', (e) => {
    const f = e.target.closest('.frame');
    if (!f) return;
    const i = Number(f.dataset.index);
    const n = project.items.length;
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const by = e.key === 'ArrowRight' ? 1 : -1;
      if (mod) {
        selected = i;
        moveSelected(by);
      } else {
        selectItem(Math.min(n - 1, Math.max(0, i + by)), { focus: true, keepMode: mode !== 'clips' && mode !== 'clip' });
      }
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      selectItem(e.key === 'Home' ? 0 : n - 1, { focus: true });
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      selected = i;
      removeSelected();
    }
  });

  // ---------- music ----------

  function renderSongs() {
    const ul = $('songs');
    ul.replaceChildren();
    const total = core.layout(project).total;
    if (!project.music.length) ul.append(h('li', { class: 'none', text: 'No music yet.' }));
    project.music.forEach((mu, i) => {
      const m = project.media[mu.mediaId];
      const len = mu.out - mu.in;
      ul.append(h('li', { class: 'song', title: m.name },
        h('span', { class: 'wave', 'aria-hidden': 'true' }),
        h('span', { text: core.baseName(m.name) }),
        h('small', { text: core.timecode(len) }),
        h('button', { type: 'button', 'aria-label': 'Take ' + m.name + ' out of the music', onclick: () => change((p) => { p.music.splice(i, 1); }, 'Took ' + core.baseName(m.name) + ' out of the music.') }, icon('close'))));
    });
    ul.append(h('li', {}, h('button', { type: 'button', class: 'add-song', onclick: () => $('pick-music').click() }, '+ Add music')));
    const songs = project.music.reduce((s, mu) => s + (mu.out - mu.in), 0);
    if (project.music.length && total > 0 && songs > total + 1) {
      ul.append(h('li', { class: 'none', text: 'The music fades out when the movie ends.' }));
    }
  }

  let balanceBefore = null;
  $('balance').addEventListener('input', (e) => {
    fill(e.target);
    if (balanceBefore == null) balanceBefore = JSON.stringify(project);
    project.balance = Number(e.target.value) / 100;
    player.setProject(project);
  });
  $('balance').addEventListener('change', () => {
    if (balanceBefore != null) {
      undos.push(balanceBefore);
      redos.length = 0;
      balanceBefore = null;
    }
    refresh();
  });

  // ---------- the monitor ----------

  // Shape and Edges: a row of buttons where one is chosen (arrow keys move between them).
  function segmented(box, options, onPick) {
    for (const o of options) {
      box.append(h('button', { type: 'button', role: 'radio', 'aria-checked': 'false', 'data-value': o.value, title: o.title || null, onclick: () => onPick(o.value) },
        o.shape ? h('span', { class: 'shape shape-' + o.shape, 'aria-hidden': 'true' }) : null, o.label));
    }
    box.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const buttons = [...box.children];
      const i = buttons.indexOf(document.activeElement);
      const next = buttons[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length];
      next.focus();
      next.click();
    });
  }
  const SHAPES = { '16:9': 'wide', '9:16': 'tall', '1:1': 'square', '4:3': 'tv' };
  segmented($('aspect'), Object.entries(core.ASPECTS).map(([value, a]) => ({ value, label: a.name, shape: SHAPES[value], title: a.name + ' (' + value + ')' })),
    (v) => { if (v !== project.aspect) change((p) => { p.aspect = v; }, 'Shape: ' + core.ASPECTS[v].name.toLowerCase() + '.'); });
  const FIT_LABELS = { blur: 'Blurred', bars: 'Black bars', fill: 'Fill' };
  segmented($('fit'), Object.entries(core.FITS).map(([value, title]) => ({ value, label: FIT_LABELS[value], title: title + ': for photos and videos that aren\'t the same shape as the movie' })),
    (v) => { if (v !== project.fit) change((p) => { p.fit = v; }); });

  function renderLook() {
    for (const [id, value] of [['aspect', project.aspect], ['fit', project.fit]]) {
      for (const b of $(id).children) {
        const on = b.dataset.value === value;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
      }
    }
  }

  // Sliders fill in up to the handle.
  function fill(input) {
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    input.style.setProperty('--fill', (((Number(input.value) - min) / (max - min || 1)) * 100).toFixed(2) + '%');
  }

  $('play').addEventListener('click', () => {
    if (!project.items.length) return say('Add some photos or videos first.');
    if (mode === 'titles') setMode(selected >= 0 ? 'clip' : 'clips');
    player.toggle();
  });
  $('tostart').addEventListener('click', () => player.seek(0));
  $('seek').addEventListener('input', (e) => {
    if (player.draft) player.showDraft(null);
    player.seek((Number(e.target.value) / 1000) * player.duration);
  });
  $('fullscreen').addEventListener('click', () => {
    const s = $('screen');
    if (document.fullscreenElement) document.exitFullscreen();
    else if (s.requestFullscreen) s.requestFullscreen().catch(() => {});
  });

  function showTime(t) {
    const total = player.duration;
    $('time').textContent = core.timecode(t) + ' / ' + core.timecode(total);
    const s = $('seek');
    if (document.activeElement !== s) s.value = total > 0 ? Math.round((t / total) * 1000) : 0;
    fill(s);
  }

  function sizeCanvas() {
    const screen = $('screen');
    const a = core.ASPECTS[project.aspect];
    const ratio = a.w / a.h;
    if (window.matchMedia('(max-width: 920px)').matches) {
      screen.style.aspectRatio = a.w + ' / ' + a.h;
      screen.style.maxHeight = ratio < 1 ? '70vh' : '';
    } else {
      screen.style.aspectRatio = '';
      screen.style.maxHeight = '';
    }
    const r = screen.getBoundingClientRect();
    let w = Math.max(32, r.width);
    let hh = Math.max(18, r.height);
    if (w / hh > ratio) w = hh * ratio; else hh = w / ratio;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const s = Math.min(dpr, 1280 / Math.max(w, hh));
    player.setSize(w * s, hh * s);
  }
  new ResizeObserver(() => sizeCanvas()).observe($('screen'));

  // ---------- AutoMovie ----------

  function openAuto() {
    const visuals = project.order.map((id) => project.media[id]).filter((m) => m && m.kind !== 'audio');
    const songs = project.order.map((id) => project.media[id]).filter((m) => m && m.kind === 'audio');
    if (!visuals.length) {
      say('Add some photos or videos first, then AutoMovie can make a movie from them.');
      $('pick-any').click();
      return;
    }
    const box = $('auto-styles');
    box.querySelectorAll('.choice').forEach((x) => x.remove());
    autoPreviews = [];
    core.AUTO_STYLES.forEach((s, i) => {
      const c = h('canvas', { width: '320', height: '180', 'aria-hidden': 'true' });
      autoPreviews.push([s.id, c]);
      box.append(h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'auto-style', value: s.id, checked: i === 0 }),
        c, h('span', {}, h('b', { text: s.name }), h('small', { text: s.note }))));
    });
    $('auto-title-text').value = core.suggestTitle(visuals.map((m) => m.lastModified));
    drawAutoPreviews();
    const photos = visuals.filter((m) => m.kind === 'photo').length;
    const parts = [];
    if (photos) parts.push(plural(photos, 'photo'));
    if (visuals.length - photos) parts.push(plural(visuals.length - photos, 'video'));
    if (songs.length) parts.push(plural(songs.length, 'song'));
    $('auto-note').textContent = 'Uses ' + parts.join(', ') + '.' + (songs.length ? ' Photos are timed to fit the music.' : ' Tip: add a song first and AutoMovie fits the photos to it.') + (project.items.length ? ' This replaces what\'s on the storyboard now (you can undo it).' : '');
    $('auto-dialog').showModal();
  }

  // Each AutoMovie style, drawn with the real compositor from your own clips' thumbnails.
  let autoPreviews = [];
  let autoTimer = 0;
  function drawAutoPreviews() {
    clearTimeout(autoTimer);
    let waiting = false;
    const src = {
      frame: (item) => {
        const img = lib.thumbImage(item.mediaId);
        if (!img) waiting = true;
        return img ? { img, w: img.naturalWidth, h: img.naturalHeight, rot: 0 } : null;
      },
    };
    for (const [style, canvas] of autoPreviews) {
      const copy = JSON.parse(JSON.stringify(project));
      copy.aspect = '16:9';
      if (!core.autoMovie(copy, { style, title: $('auto-title-text').value.trim() || undefined })) continue;
      const lay = core.layout(copy);
      let t = 2;
      if (style === 'oldmovie') t = lay.starts[1] + lay.durs[1] * 0.5;
      if (style === 'party' && copy.items.length > 2) t = lay.starts[2] + lay.overlaps[2] * 0.32;
      if (style === 'music') t = 1.4;
      const comp = new draw.Compositor(canvas.width, canvas.height);
      comp.render(canvas.getContext('2d'), copy, lay, t, src);
    }
    if (waiting) autoTimer = setTimeout(drawAutoPreviews, 250);
  }
  $('auto-title-text').addEventListener('input', () => {
    clearTimeout(autoTimer);
    autoTimer = setTimeout(drawAutoPreviews, 150);
  });

  $('auto-form').addEventListener('submit', (e) => {
    const style = (document.querySelector('input[name="auto-style"]:checked') || {}).value || 'classic';
    if (e.submitter && e.submitter.value !== 'make') return;
    const title = $('auto-title-text').value.trim();
    change((p) => {
      if (title && p.name === 'My movie') p.name = title.slice(0, 80);
      return core.autoMovie(p, { style, title: title || undefined });
    }, 'AutoMovie made your movie. Change anything you like.');
    selected = -1;
    gap = -1;
    setMode('clips');
    renderBoard();
    player.seek(0);
    player.play();
  });

  // ---------- saving the movie ----------

  let lastUrl = null;
  let stopper = null;

  function openSave() {
    if (!project.items.length) return say('Put some clips on the storyboard first.');
    player.pause();
    const lay = core.layout(project);
    const tallest = Math.max(0, ...project.items.filter((x) => x.mediaId).map((x) => {
      const m = project.media[x.mediaId];
      return m ? Math.min(m.width || 0, m.height || 0) : 0;
    }));
    const pick = tallest >= 1000 || !tallest ? '1080' : '720';
    const box = $('save-sizes');
    box.querySelectorAll('.choice').forEach((x) => x.remove());
    const pictures = { 1080: 'tv', 720: 'laptop', 480: 'mail' };
    for (const q of ['1080', '720', '480']) {
      const Q = core.QUALITIES[q];
      const size = core.outputSize(project.aspect, q);
      box.append(h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'save-size', value: q, checked: q === pick }),
        icon(pictures[q]),
        h('b', { text: Q.name }),
        h('small', { text: size.width + ' × ' + size.height }),
        h('small', { text: Q.note + '. Up to about ' + core.friendlySize(core.estimateSize(lay.total, q)) + '.' })));
    }
    $('save-name').value = project.name;
    $('save-note').textContent = core.friendlyLength(lay.total) + ' long, ' + core.ASPECTS[project.aspect].name.toLowerCase() + ' shape. It\'s saved as an MP4, which plays on phones, TVs and computers and can go on YouTube, WhatsApp and Facebook.';
    showSaveStep('choose');
    $('save-dialog').showModal();
  }

  function showSaveStep(step) {
    $('save-choose').hidden = step !== 'choose';
    $('save-working').hidden = step !== 'working';
    $('save-done').hidden = step !== 'done';
  }

  $('save-go').addEventListener('click', async () => {
    const quality = (document.querySelector('input[name="save-size"]:checked') || {}).value || '720';
    const name = $('save-name').value.trim() || project.name;
    if (name !== project.name) change((p) => { p.name = name.slice(0, 80); });
    showSaveStep('working');
    $('save-stop').textContent = 'Stop';
    $('save-bar').style.width = '0%';
    $('save-progress').textContent = 'Getting ready…';
    const preview = $('save-preview');
    const out = core.outputSize(project.aspect, quality);
    preview.width = 320;
    preview.height = Math.round((320 * out.height) / out.width);
    const pctx = preview.getContext('2d');
    stopper = new AbortController();
    busy = true;
    const started = Date.now();
    let lastShown = 0;
    try {
      const result = await save.movie(core.cleanProject(JSON.parse(JSON.stringify(project))), lib, {
        quality, signal: stopper.signal,
        onProgress: (f, canvas) => {
          $('save-bar').style.width = Math.round(f * 100) + '%';
          const now = Date.now();
          if (now - lastShown > 250) {
            lastShown = now;
            const elapsed = (now - started) / 1000;
            let text = Math.round(f * 100) + '% done';
            if (f > 0.15 && elapsed > 4) {
              const left = Math.max(1, Math.round(elapsed / f - elapsed));
              text += ', about ' + (left < 60 ? left + ' seconds' : Math.round(left / 60) + ' minutes') + ' to go';
            }
            $('save-progress').textContent = text + '.';
            if (canvas) pctx.drawImage(canvas, 0, 0, preview.width, preview.height);
          }
        },
      });
      if (lastUrl) URL.revokeObjectURL(lastUrl);
      lastUrl = URL.createObjectURL(result.blob);
      const file = core.fileName(project.name, 'mp4');
      const link = $('save-download');
      link.href = lastUrl;
      link.download = file;
      link.replaceChildren(icon('save'), 'Download movie (' + core.friendlySize(result.blob.size) + ')');
      const video = $('save-video');
      video.src = lastUrl;
      // Show a frame from a little way in, rather than the first (often a blank fade).
      video.addEventListener('loadedmetadata', () => { video.currentTime = Math.min(2.5, video.duration / 3); }, { once: true });
      let note = file + ', ' + core.friendlyLength(result.duration) + ', ' + result.width + ' × ' + result.height + '. Made in ' + core.friendlyLength(result.seconds) + ' on this computer.';
      if (result.audioCodec === 'opus') note += ' This browser saves sound as Opus, which plays in browsers, VLC, YouTube and most phones. If a TV or Windows Media Player plays it silently, save the movie again in Chrome or Edge.';
      if (result.videoCodec && result.videoCodec.startsWith('vp09')) note += ' This browser couldn\'t make H.264 video, so it\'s VP9: it plays in browsers, VLC and on YouTube.';
      $('save-done-note').textContent = note;
      showSaveStep('done');
      link.focus();
      document.body.dataset.saved = JSON.stringify({ size: result.blob.size, video: result.videoCodec, audio: result.audioCodec, width: result.width, height: result.height, duration: result.duration });
      // Start the download straight away too; the button is there if the browser blocks it.
      link.click();
    } catch (e) {
      if (e && e.name === 'AbortError') {
        $('save-dialog').close();
        say('Stopped saving.');
      } else {
        console.error(e);
        $('save-progress').textContent = e && e.friendly ? e.message : 'Something went wrong while saving (' + (e && e.message ? e.message : e) + '). Please try again, or try a smaller size.';
        $('save-bar').style.width = '0%';
        $('save-stop').textContent = 'Close';
      }
    } finally {
      busy = false;
      stopper = null;
    }
  });

  $('save-stop').addEventListener('click', () => {
    if (stopper) stopper.abort();
    else $('save-dialog').close();
  });
  $('save-dialog').addEventListener('cancel', (e) => {
    if (busy) {
      e.preventDefault();
      if (stopper) stopper.abort();
    }
  });
  $('save-dialog').addEventListener('close', () => {
    const v = $('save-video');
    v.pause();
  });
  $('save').addEventListener('click', openSave);

  window.addEventListener('beforeunload', (e) => {
    if (busy) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ---------- other dialogs ----------

  for (const b of document.querySelectorAll('[data-close]')) {
    b.addEventListener('click', () => b.closest('dialog').close());
  }

  $('about').addEventListener('click', () => $('about-dialog').showModal());
  $('new').addEventListener('click', () => $('new-dialog').showModal());
  $('new-dialog').addEventListener('close', async () => {
    if ($('new-dialog').returnValue !== 'new') return;
    player.pause();
    player.showDraft(null);
    await store.clear().catch(() => {});
    lib.clear();
    project = core.newProject();
    undos.length = 0;
    redos.length = 0;
    selected = -1;
    gap = -1;
    titleForm = null;
    mode = 'clips';
    refresh();
    player.seek(0);
    say('Started a new movie.');
  });

  $('rename').addEventListener('click', () => {
    $('rename-input').value = project.name;
    $('rename-dialog').showModal();
    $('rename-input').select();
  });
  $('rename-dialog').addEventListener('close', () => {
    if ($('rename-dialog').returnValue !== 'ok') return;
    const v = $('rename-input').value.trim();
    if (v && v !== project.name) change((p) => { p.name = v.slice(0, 80); });
  });

  // ---------- dropping files anywhere ----------

  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const fromOutside = (e) => hasFiles(e) && ![...e.dataTransfer.types].some((t) => t.startsWith('text/x-lbm'));
  window.addEventListener('dragenter', (e) => {
    if (!fromOutside(e)) return;
    dragDepth++;
    $('dropping').hidden = false;
  });
  window.addEventListener('dragleave', (e) => {
    if (!fromOutside(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('dropping').hidden = true;
  });
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    dragDepth = 0;
    $('dropping').hidden = true;
    const types = e.dataTransfer ? [...e.dataTransfer.types] : [];
    if (!hasFiles(e) || types.includes('text/x-lbm-item') || types.includes('text/x-lbm-media')) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    addFiles(e.dataTransfer.files, insertPoint());
  });

  // ---------- keys ----------

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t.closest && t.closest('input, textarea, select, [contenteditable]');
    if (document.querySelector('dialog[open]')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !typing && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if (mod && !typing && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
      return;
    }
    if (e.key === ' ' && !typing && !(t.closest && t.closest('button:not(.frame), a, [role="slider"]'))) {
      e.preventDefault();
      if (project.items.length) player.toggle();
    }
  });

  $('undo').addEventListener('click', undo);
  $('redo').addEventListener('click', redo);

  function renderSummary() {
    const lay = core.layout(project);
    const n = project.items.length;
    $('summary').textContent = n ? plural(n, 'clip') + ', ' + core.friendlyLength(lay.total) : project.order.length ? 'Nothing on the storyboard yet' : 'No clips yet';
    $('save').disabled = !n;
  }

  // ---------- starting up ----------

  async function start() {
    document.fonts && draw.loadFonts(document.fonts).then(() => player.requestRender());
    try {
      const saved = await store.load();
      if (saved && saved.project) {
        project = core.cleanProject(typeof saved.project === 'string' ? JSON.parse(saved.project) : saved.project);
        for (const f of saved.files) {
          if (project.media[f.id] && f.blob) lib.attach(f.id, f.blob, f.thumb);
          else store.deleteFile(f.id).catch(() => {});
        }
        if (project.order.length) {
          const missing = project.order.filter((id) => !lib.has(id)).length;
          say(missing ? 'Welcome back. ' + plural(missing, 'file') + ' need adding again.' : 'Welcome back. Your movie is as you left it.');
        }
      } else if (saved === null) {
        storageWorks = false;
      }
    } catch (e) {
      console.warn('Couldn\'t load the saved movie', e);
    }
    refresh();
    setSaved(storageWorks ? 'Saved in this browser' : 'Not kept: this browser won\'t let pages keep files');
    store.persist();
    if (!project.items.length && !reduceMotion) player.intro();
    document.body.classList.add('ready');
  }

  // For tests and the curious: the state of the page.
  window.LM.app = { get project() { return project; }, player, lib, change, refresh, selectItem, setMode };

  start();
})();
