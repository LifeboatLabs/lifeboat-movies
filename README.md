<p align="center"><img src="favicon.svg" width="76" height="76" alt=""></p>
<h1 align="center">Lifeboat Movies</h1>
<p align="center"><b>A free movie maker in your browser, in the spirit of Windows Movie Maker.</b><br>
Add photos, videos and music, then titles, transitions and effects, and save an MP4 you can share.<br>
Nothing is uploaded: your files stay on your computer.</p>
<p align="center"><a href="https://lifeboatlabs.github.io/lifeboat-movies/"><b>Open Lifeboat Movies</b></a><br>
Nothing to install, no account. No photos to hand? Press <b>Try an example</b>.</p>

![Lifeboat Movies: photos and videos go on the storyboard, AutoMovie makes a movie with a title, transitions and music, and Save movie makes an MP4](images/demo.gif)

## How to make a movie

1. Drop your photos, videos and music onto the page, or choose **Add videos**, **Add photos** or **Add music**.
2. They go on the **storyboard** along the bottom. Drag them into the order you want.
3. Add **titles**, **transitions** and **effects**, or press **AutoMovie** and let it make a movie for you.
4. Press **Save movie**. You get an MP4 that plays on phones, TVs and computers, and can go on YouTube, WhatsApp or Facebook.

Your work is kept in your browser, so you can close the page and carry on later. Everything can be undone.

## What's in it

- **Storyboard**: drag to change the order, split a video in two, choose which part of a video to use, set how long each photo shows.
- **23 transitions**: fade, fade through black or white, wipe, slide, push, split, circle, star, heart, keyhole, diamond, eye, checkerboard, bars, zig zag, clock, spin, shrink, zoom, flip, pixelate and dissolve. Hover over one to see it move with your own clips.
- **19 effects**: black and white, sepia, old film, warm, cool, rainbow, brighter, darker, dreamy glow, blur, pixelate, mirror, upside down, slow zoom in or out, and fades in and out from black or white.
- **Titles and credits**: a title before or after any clip, words on top of a clip, and rolling credits at the end. Seven looks (classic, bold, clean, fun, typewriter, fancy and retro game) and seven ways to appear (fade, typewriter, fly in, zoom, spin, drop in, or still).
- **Photos come alive**: each photo slowly pans and zooms, and photos that don't fill the screen get soft blurred edges instead of black bars.
- **Music**: songs play one after another and fade out when the movie ends. One slider balances your videos' own sound against the music.
- **AutoMovie**: one click puts everything on the storyboard, oldest first, with a title, transitions, credits and your music, and times the photos to fit the song. Four styles: simple fades, old movie, party and music video.
- **Four shapes**: wide (16:9), tall (9:16, for phones and Stories), square, and old TV (4:3).
- **Three sizes**: Full HD (1080p), HD (720p), or small for email.
- **Phone videos the right way up**, including ones filmed with the phone held upright.

## Your files stay with you

Lifeboat Movies reads your photos, videos and music inside your browser and makes the movie there too. The page isn't allowed to connect to anything on the internet (its security policy says `connect-src 'none'`, and the tests check it), so nothing can be sent anywhere. Your movie is kept in your browser's own storage on your computer until you press **New movie**.

## What you need

A computer with a recent **Chrome** or **Edge**. It's tested in Chrome, and Edge is built on the same engine. **Firefox** (version 130 or newer) and **Safari 26** or newer (Mac, iPhone, iPad) have what it needs, but haven't been tested much yet: if something doesn't work, please [tell us](https://github.com/LifeboatLabs/lifeboat-movies/issues).

- In Chrome and Edge on Windows or Mac, and in Safari, the sound is saved as AAC, which plays everywhere.
- Firefox, and any browser on Linux, can't make AAC, so the sound is saved as Opus. It plays in browsers, VLC, YouTube and most phones; some TVs and Windows Media Player play it silently. The page tells you when this happens.
- iPhones often film in HEVC and take photos as HEIC. Chrome and Edge can open HEVC videos on computers that support it; for HEIC photos, the page explains how to get JPEGs instead.

## Not made by Microsoft

Lifeboat Movies is an independent project, inspired by Windows Movie Maker, which Microsoft stopped offering in 2017. It isn't made by or connected to Microsoft, and it doesn't use any of Microsoft's code, pictures or sounds.

## For developers

Plain JavaScript in the browser: no dependencies, no build step, no server. Open `index.html` through any local web server (WebCodecs needs `localhost` or `https`).

| File | What it does |
| --- | --- |
| `src/core.js` | The movie: storyboard edits, the timeline (transitions overlap clips), music, AutoMovie, loading saves safely. No browser APIs. |
| `src/mp4.js` | Reads MP4 and QuickTime files (H.264, HEVC, VP9, AV1, AAC, Opus; rotation; edit lists) and writes fast-start MP4s. No browser APIs. |
| `src/draw.js` | Draws a frame on a canvas: photos and videos, pan and zoom, blurred edges, transitions, effects, titles and credits. The preview and the saved movie use the same code. |
| `src/media.js` | Reads your files, makes thumbnails, and decodes frames (WebCodecs `VideoDecoder`, or seeking a hidden `<video>` when it can't) and sound for saving. |
| `src/player.js` | Plays the preview, keeping hidden `<video>` and `<audio>` elements in step with the clock. |
| `src/export.js` | Saves the movie: mixes the sound with an `OfflineAudioContext`, encodes with `VideoEncoder` (H.264) and `AudioEncoder` (AAC or Opus), and writes the MP4. |
| `src/store.js` | Keeps the movie and its files in IndexedDB. |
| `src/app.js` | The screen. |

Tests: `node tests/unit.test.js` (the movie model, and the MP4 reader and writer checked frame for frame against ffmpeg) and `python3 tests/e2e.py` (Playwright and Chrome make a movie through the screen, save it, and ffmpeg checks the file: size, length, sound, sepia really is sepia, the phone video is upright).

Ideas and bug reports are welcome in [Issues](https://github.com/LifeboatLabs/lifeboat-movies/issues).

## Credits

- Fonts, all under the SIL Open Font License (in `fonts/`): Atkinson Hyperlegible Next, Gelasio, Anton, Montserrat, Comic Relief, Courier Prime, Dancing Script and Departure Mono.
- Demo photos from [scikit-image](https://scikit-image.org)'s sample data: Chelsea the cat by Stefan van der Walt (CC0), the coffee by Rachel Michetti (CC0), the launch pad by SpaceX (public domain) and the Hubble Ultra Deep Field by NASA (public domain).

Made by [Lifeboat Labs](https://lifeboatlabs.github.io). MIT licence.
