# Lifeboat Movies: notes for Claude

A free movie maker in the browser, in the spirit of Windows Movie Maker: photos, videos and music on a storyboard,
titles, transitions, effects, AutoMovie, saved as an MP4. Live at https://lifeboatlabs.github.io/lifeboat-movies/
(GitHub Pages, `main` branch). Part of Lifeboat Labs (https://lifeboatlabs.github.io).

## Files
- `index.html`: the page. Its CSP has `connect-src 'none'`: the page never talks to anything. Keep it that way (both tests check).
- `src/core.js`: the movie model (project, items, music), the timeline (`layout`, `at`: a transition overlaps the end of one
  clip with the start of the next, never more than half of either, so at most two clips show at once), AutoMovie,
  `cleanProject` (every save is loaded through it). No browser APIs, so `tests/unit.test.js` runs it in Node.
- `src/mp4.js`: MP4/QuickTime reader (`parse`, `syncBefore`) and fast-start writer (`Muxer`). No browser APIs.
- `src/draw.js`: the compositor. Preview and export draw with the same code; transitions, effects, titles, credits.
  Effects use canvas blend modes so they look the same everywhere; `ctx.filter` only for blur, with a fallback.
- `src/media.js`: the library of files, thumbnails, photo cache, `openVideo` (WebCodecs `VideoDecoder` from our MP4
  reader, or seeking a hidden `<video>`), `decodeSound` (`AudioDecoder`, or `decodeAudioData` for the whole file).
- `src/player.js`: the preview. Hidden `<video>`/`<audio>` elements kept in step with a clock.
- `src/export.js`: saving. Sound mixed with `OfflineAudioContext` the same way the preview plays it; H.264 + AAC, or
  Opus where the browser has no AAC encoder (Firefox, Linux); VP9 if there's no H.264.
- `src/store.js`: IndexedDB (the project JSON and the files). `src/app.js`: the screen.
- `fonts/`: interface font (Atkinson Hyperlegible Next) and the title fonts, all OFL, converted with `tools/make-fonts.py`.
- `examples/launch-day.js`: the "Try an example" movie (CC0 and public domain photos from scikit-image, two clips made
  from them, an original tune) as base64 in a script, because the CSP lets the page load its own scripts but not fetch.
  Made by `tools/make-example.py`.
- `images/`: `sprocket.svg` (the film strip's holes), `wave.svg` (music pills), `welcome.svg` (the first screen).
- `tools/record-demo.py`: records `images/demo.gif`, `images/screenshot.jpg` and `og-image.png` (from `tools/og-image.html`).

## Look
A movie maker window, remastered: glossy blue title bar, white panels floating on a cool grey desk, the storyboard as a
real strip of film (sprocket holes, gold for what's chosen). One typeface (Atkinson Hyperlegible Next), orange only for
saving and focus. The one moment of motion nobody asked for: the film leader counting down 3, 2, 1 on an empty
monitor when the page opens (not with reduced motion). Clips slide onto the strip when added; AutoMovie's cascade in.

## Rules
- No build step, no dependencies, plain browser JavaScript. No inline scripts or styles (the CSP blocks them).
- When JS or CSS changes, bump `?v=N` in `index.html` and `core.VERSION` together (a unit test checks).
- Never use Microsoft's names for our app, or its logos, icons or sounds. Say "inspired by Windows Movie Maker".
- Write for non-technical people: plain words, say what to do next.
- Never send anything to a server of ours; there isn't one.

## Facts that will change (re-check these)
- Browser support for WebCodecs and AAC encoding (MDN "Codec selection"): AAC isn't encoded by Firefox or on Linux.
- Tested only in Chrome so far (Chrome for Testing 153 on Linux). Firefox and Safari 26 are untested: say so if asked.

## Ideas
- Open old Windows Live Movie Maker projects (.wlmp is XML: clip order, titles, transitions), then ask for the files.
- A timeline view with the music lined up; recording a voice-over; speed up and slow down.
- Offline use (a service worker), installable as an app.

## Tests
`node tests/unit.test.js` (ffmpeg makes MP4/MOV files for the reader and writer tests) and `python3 tests/e2e.py`
(Playwright, Chrome at `/usr/bin/google-chrome` or `CHROME`; `SHOTS=folder` saves screenshots). Run both before pushing.

## Commits
Author commits as `LifeboatLabs <361480394+LifeboatLabs@users.noreply.github.com>`.
