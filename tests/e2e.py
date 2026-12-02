"""Browser test: makes a movie through the screen like a person would, saves it, and checks the MP4.

Run: python3 tests/e2e.py   (needs Playwright for Python, Chrome, ffmpeg and Pillow)
Chrome is /usr/bin/google-chrome or the CHROME environment variable. SHOTS=folder saves screenshots.
"""
import asyncio, functools, http.server, json, os, socketserver, subprocess, sys, tempfile, threading
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageStat
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
SHOTS = os.environ.get('SHOTS')
TMP = Path(tempfile.mkdtemp(prefix='lbm-e2e-'))
failures = []


def check(ok, what):
    print(('ok   ' if ok else 'FAIL ') + what)
    if not ok:
        failures.append(what)


def ff(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def make_fixtures():
    # Two photos: a red one (landscape) and a blue one (portrait), with shapes so they're not flat.
    red = Image.new('RGB', (1200, 900), (215, 45, 45))
    d = ImageDraw.Draw(red)
    d.rectangle([450, 300, 750, 600], fill=(250, 250, 250))
    red.save(TMP / 'red.jpg', quality=92)
    blue = Image.new('RGB', (900, 1200), (40, 90, 210))
    d = ImageDraw.Draw(blue)
    d.ellipse([300, 450, 600, 750], fill=(255, 220, 60))
    blue.save(TMP / 'blue.jpg', quality=92)
    ff('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4:sample_rate=48000',
       '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', str(TMP / 'clip.mp4'))
    # A phone held upright: the picture is stored sideways with a note to turn it.
    ff('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=3',
       '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', str(TMP / 'plain.mp4'))
    ff('-display_rotation', '-90', '-i', str(TMP / 'plain.mp4'), '-c', 'copy', '-f', 'mov', str(TMP / 'phone.mov'))
    ff('-f', 'lavfi', '-i', 'testsrc2=size=480x360:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2',
       '-c:v', 'libvpx-vp9', '-b:v', '200k', '-c:a', 'libopus', str(TMP / 'screen.webm'))
    ff('-f', 'lavfi', '-i', 'sine=frequency=523:duration=40:sample_rate=44100', '-c:a', 'libmp3lame', '-q:a', '5', str(TMP / 'song.mp3'))
    (TMP / 'notes.txt').write_text('not a movie')


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv.server_address[1]


async def shot(pg, name):
    if SHOTS:
        Path(SHOTS).mkdir(parents=True, exist_ok=True)
        await pg.screenshot(path=str(Path(SHOTS) / (name + '.png')))


async def wait_for(pg, expr, timeout=30):
    for _ in range(int(timeout * 10)):
        if await pg.evaluate(expr):
            return True
        await asyncio.sleep(0.1)
    return False


def pixels(img):
    b = img.convert('RGB').tobytes()
    return [tuple(b[i:i + 3]) for i in range(0, len(b), 3)]


def frame_at(movie, t, out):
    ff('-ss', f'{t:.3f}', '-i', str(movie), '-frames:v', '1', str(out))
    return Image.open(out).convert('RGB')


async def main():
    make_fixtures()
    port = serve()
    base = f'http://127.0.0.1:{port}/'
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=CHROME, args=['--autoplay-policy=no-user-gesture-required'])
        ctx = await browser.new_context(viewport={'width': 1440, 'height': 900}, accept_downloads=True)
        await ctx.add_init_script("window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));")
        pg = await ctx.new_page()
        errors, outside = [], []
        pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('request', lambda r: outside.append(r.url) if not r.url.startswith((base, 'blob:', 'data:')) else None)

        await pg.goto(base)
        await pg.wait_for_selector('body.ready')
        check(await pg.locator('.empty').count() == 1, 'a new movie starts with an invitation to add files')
        await shot(pg, 'empty')

        # Add everything at once, plus a file that isn't a picture or song.
        files = ['red.jpg', 'blue.jpg', 'clip.mp4', 'phone.mov', 'screen.webm', 'song.mp3', 'notes.txt']
        await pg.set_input_files('#pick-any', [str(TMP / f) for f in files])
        check(await wait_for(pg, 'LM.app.project.items.length === 5 && LM.app.project.music.length === 1', 60), 'photos and videos go on the storyboard, the song into the music')
        msg = await pg.inner_text('#message')
        check('notes.txt' in msg, 'the text file is turned away with a reason: ' + msg)
        info = await pg.evaluate("Object.values(LM.app.project.media).map(m => [m.name, m.kind, m.width, m.height, Math.round(m.duration * 10) / 10, m.hasAudio])")
        by = {x[0]: x for x in info}
        check(by['phone.mov'][2:4] == [360, 640], 'the phone video is understood as upright: %s' % by['phone.mov'])
        check(by['clip.mp4'][4] == 4 and by['clip.mp4'][5] is True, 'video length and sound are found')
        check(by['red.jpg'][1] == 'photo' and by['song.mp3'][1] == 'audio', 'photos and songs are told apart')
        check(await pg.locator('#strip .frame').count() == 5, 'the storyboard shows five frames')

        # AutoMovie.
        await pg.click('[data-task="auto"]')
        await pg.click('#auto-styles .choice:has(input[value="classic"])')
        check(await pg.evaluate("[...document.querySelectorAll('#auto-styles canvas')].every(c => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lit = 0; for (let i = 0; i < d.length; i += 400) lit += d[i] + d[i + 1] + d[i + 2] > 60; return lit > 20; })"), 'each AutoMovie style shows a preview made from your clips')
        await pg.fill('#auto-title-text', 'Test movie')
        await shot(pg, 'automovie')
        await pg.click('#auto-form button[value="make"]')
        kinds = await pg.evaluate("LM.app.project.items.map(x => x.kind)")
        check(kinds[0] == 'title' and kinds[-1] == 'credits' and len(kinds) == 7, 'AutoMovie adds a title and credits: %s' % kinds)
        check(await pg.evaluate("LM.app.project.items.slice(1).every(x => x.transition && x.transition.type === 'fade')"), 'AutoMovie puts fades between the clips')
        check(await pg.evaluate("LM.app.project.name") == 'Test movie', 'the movie takes the title as its name')
        await asyncio.sleep(1.2)
        check(await pg.evaluate('LM.app.player.playing && LM.app.player.time > 0.3'), 'the preview plays straight away')
        await pg.click('#play')
        await shot(pg, 'playing')

        # A star between the first two photos.
        red_index = await pg.evaluate("LM.app.project.items.findIndex(x => x.mediaId && LM.app.project.media[x.mediaId].name === 'red.jpg')")
        await pg.click(f'#strip .gap-btn[data-gap="{red_index}"]')
        check(await pg.inner_text('#pane-title') == 'Transitions', 'clicking a gap opens the transitions')
        await pg.locator('.gallery .tile', has_text='Star').click()
        check(await pg.evaluate(f"LM.app.project.items[{red_index}].transition.type") == 'star', 'the star goes in that gap')
        await asyncio.sleep(0.6)
        await shot(pg, 'transitions')
        await pg.click('#play')

        # Sepia on the red photo.
        await pg.click(f'#strip .frame[data-index="{red_index}"]')
        check(await pg.inner_text('#pane-title') == 'Clip settings', 'clicking a clip shows its settings')
        await shot(pg, 'clip')
        await pg.click('[data-task="effects"]')
        await pg.locator('.gallery .tile', has_text='Sepia').click()
        check(await pg.evaluate(f"LM.app.project.items[{red_index}].effects.includes('sepia')"), 'sepia goes on that photo only')
        check(await pg.evaluate(f"LM.app.project.items.filter(x => x.effects.includes('sepia')).length") == 1, 'and on no other clip')
        await shot(pg, 'effects')
        blue_index = await pg.evaluate("LM.app.project.items.findIndex(x => x.mediaId && LM.app.project.media[x.mediaId].name === 'blue.jpg')")
        await pg.click(f'#strip .frame[data-index="{blue_index}"]')
        check(await pg.inner_text('#pane-title') == 'Effects' and 'blue' in await pg.inner_text('#pane .hint'), 'choosing another clip keeps the effects open, now for that clip')

        # Words on the test pattern video.
        clip_index = await pg.evaluate("LM.app.project.items.findIndex(x => x.mediaId && LM.app.project.media[x.mediaId].name === 'clip.mp4')")
        await pg.click(f'#strip .frame[data-index="{clip_index}"]')
        await pg.click('[data-task="titles"]')
        await pg.check('input[name="where"][value="on"]')
        await pg.fill('.titles-form textarea', 'Mia is 7')
        await pg.locator('.style', has_text='Fun').click()
        await asyncio.sleep(0.5)
        await shot(pg, 'titles')
        await pg.locator('.titles-form button[type="submit"]').click()
        check(await pg.evaluate(f"LM.app.project.items[{clip_index}].caption.text") == 'Mia is 7', 'the words go on the video')

        # Undo and redo.
        await pg.click('#play')
        await pg.click('#undo')
        check(await pg.evaluate(f"LM.app.project.items[{clip_index}].caption") is None, 'undo takes the words off')
        await pg.keyboard.press('Control+y')
        check(await pg.evaluate(f"LM.app.project.items[{clip_index}].caption.text") == 'Mia is 7', 'redo puts them back')

        # Split the test pattern video in the middle, then undo.
        await pg.click(f'#strip .frame[data-index="{clip_index}"]')
        mid = lay_mid = await pg.evaluate(f"(() => {{ const L = LM.core.layout(LM.app.project); return L.starts[{clip_index}] + L.durs[{clip_index}] / 2; }})()")
        await pg.evaluate(f'LM.app.player.pause(); LM.app.player.seek({mid})')
        n = await pg.evaluate('LM.app.project.items.length')
        await pg.locator('#pane button', has_text='Split here').click()
        halves = await pg.evaluate(f"[LM.app.project.items[{clip_index}], LM.app.project.items[{clip_index} + 1]].map(x => [x.in, x.out])")
        check(await pg.evaluate('LM.app.project.items.length') == n + 1 and abs(halves[0][1] - 2) < 0.05 and abs(halves[1][0] - 2) < 0.05, 'Split here makes two clips at the right moment: %s' % halves)
        await pg.click('#undo')
        # Start here: use the clip from one second in.
        await pg.click(f'#strip .frame[data-index="{clip_index}"]')
        start = await pg.evaluate(f"LM.core.layout(LM.app.project).starts[{clip_index}]")
        await pg.evaluate(f'LM.app.player.pause(); LM.app.player.seek({start} + 1)')
        await pg.locator('#pane button', has_text='Start here').click()
        check(abs(await pg.evaluate(f"LM.app.project.items[{clip_index}].in") - 1) < 0.05, 'Start here trims the start of the video')
        await pg.click('#undo')
        check(await pg.evaluate('LM.app.project.items.length') == n and await pg.evaluate(f"LM.app.project.items[{clip_index}].in") == 0, 'undo puts the whole clip back')

        # Drag a clip from Your clips onto the storyboard, then drag a frame to the end.
        await pg.click('#back')
        n = await pg.evaluate('LM.app.project.items.length')
        await pg.drag_and_drop('.clip:has-text("blue") .clip-main', '#strip .frame[data-index="1"]', target_position={'x': 10, 'y': 30})
        check(await pg.evaluate('LM.app.project.items.length') == n + 1 and await pg.evaluate("LM.app.project.media[LM.app.project.items[1].mediaId].name") == 'blue.jpg', 'dragging a clip onto the storyboard puts it where it lands')
        # (Both ends stay on screen: Playwright scrolls between pressing and moving, which no person does.)
        first = await pg.evaluate('LM.app.project.items[1].id')
        await pg.drag_and_drop('#strip .frame[data-index="1"]', '#strip .frame[data-index="4"]', target_position={'x': 10, 'y': 30})
        check(await pg.evaluate('LM.app.project.items[3].id') == first, 'dragging a frame along the storyboard moves it there')
        await pg.click('#undo')
        await pg.click('#undo')
        check(await pg.evaluate('LM.app.project.items.length') == n, 'and both can be undone')

        # Keyboard: move a clip with Ctrl+arrow, then put it back.
        order = await pg.evaluate("LM.app.project.items.map(x => x.id).join()")
        await pg.focus('#strip .frame[data-index="2"]')
        await pg.keyboard.press('Control+ArrowRight')
        moved = await pg.evaluate("LM.app.project.items.map(x => x.id).join()")
        await pg.keyboard.press('Control+ArrowLeft')
        check(moved != order and await pg.evaluate("LM.app.project.items.map(x => x.id).join()") == order, 'Ctrl+arrows move a clip and move it back')

        # Save the movie, small, and check the file.
        lay = await pg.evaluate("(() => { const L = LM.core.layout(LM.app.project); return {total: L.total, starts: L.starts, durs: L.durs}; })()")
        await pg.click('#save')
        await pg.check('input[name="save-size"][value="480"]')
        await shot(pg, 'save')
        async with pg.expect_download(timeout=300000) as dl:
            await pg.click('#save-go')
        download = await dl.value
        movie = TMP / 'movie.mp4'
        await download.save_as(str(movie))
        check(download.suggested_filename == 'Test movie.mp4', 'the file is named after the movie: ' + download.suggested_filename)
        await pg.wait_for_selector('#save-done:not([hidden])')
        await shot(pg, 'saved')
        saved = json.loads(await pg.evaluate('document.body.dataset.saved'))
        print('     saved', saved)

        probe = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-print_format', 'json', str(movie)], capture_output=True, check=True).stdout)
        v = next(s for s in probe['streams'] if s['codec_type'] == 'video')
        a = [s for s in probe['streams'] if s['codec_type'] == 'audio']
        check(v['codec_name'] == 'h264' and (v['width'], v['height']) == (854, 480), 'H.264 video, 854 x 480')
        check(len(a) == 1 and a[0]['codec_name'] in ('aac', 'opus') and int(a[0]['channels']) == 2, 'stereo sound (%s)' % (a[0]['codec_name'] if a else 'none'))
        duration = float(probe['format']['duration'])
        check(abs(duration - lay['total']) < 0.15, 'the movie is %.2f s, the storyboard %.2f s' % (duration, lay['total']))
        with open(movie, 'rb') as f:
            head = f.read(64)
        first = int.from_bytes(head[0:4], 'big')
        check(head[4:8] == b'ftyp' and head[first + 4:first + 8] == b'moov', 'the index comes first, so it streams')
        dec = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(movie), '-f', 'null', '-'], capture_output=True, text=True)
        check(dec.returncode == 0 and not dec.stderr.strip(), 'every frame and sound packet decodes cleanly ' + dec.stderr[:200])
        frames = int(subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', str(movie)], capture_output=True, text=True).stdout.strip())
        check(abs(frames - round(lay['total'] * 30)) <= 1, '%d frames at 30 a second' % frames)

        # Look at frames.
        title = frame_at(movie, 2.0, TMP / 'f-title.png')
        st = ImageStat.Stat(title)
        check(st.mean[2] > st.mean[0] and max(pixels(title), key=sum)[0] > 200, 'the title card is navy with light words')
        t_red = lay['starts'][red_index] + lay['durs'][red_index] / 2
        red = frame_at(movie, t_red, TMP / 'f-red.png').crop((250, 120, 350, 200))
        r, g, b = ImageStat.Stat(red).mean
        check(r > g > b and g / r > 0.45, 'the red photo turned sepia (%.0f, %.0f, %.0f)' % (r, g, b))
        # The phone video should be upright, like ffmpeg shows it.
        phone_index = await pg.evaluate("LM.app.project.items.findIndex(x => x.mediaId && LM.app.project.media[x.mediaId].name === 'phone.mov')")
        local = lay['durs'][phone_index] / 2
        ours = frame_at(movie, lay['starts'][phone_index] + local, TMP / 'f-phone.png').crop((292, 0, 562, 480))
        ref = frame_at(TMP / 'phone.mov', local, TMP / 'f-ref.png').resize((270, 480))
        sideways = ref.rotate(90, expand=True).resize((270, 480))
        d_ok = ImageStat.Stat(ImageChops.difference(ours, ref)).mean
        d_bad = ImageStat.Stat(ImageChops.difference(ours, sideways)).mean
        check(sum(d_ok) < sum(d_bad) * 0.6, 'the phone video is the right way up (difference %.0f vs %.0f sideways)' % (sum(d_ok), sum(d_bad)))
        # The words on the clip.
        t_clip = lay['starts'][clip_index] + 1.5
        cap = frame_at(movie, t_clip, TMP / 'f-caption.png').crop((100, 330, 754, 470))
        yellow = sum(1 for px in pixels(cap) if px[0] > 200 and px[1] > 180 and px[2] < 140)
        check(yellow > 300, 'the yellow Fun words show on the video (%d pixels)' % yellow)
        # Sound: the song and the clips' own sound are there.
        stats = subprocess.run(['ffmpeg', '-v', 'info', '-i', str(movie), '-af', 'astats=metadata=0', '-vn', '-f', 'null', '-'], capture_output=True, text=True).stderr
        rms = [float(l.split(':')[-1]) for l in stats.splitlines() if 'RMS level dB' in l and 'inf' not in l]
        check(rms and max(rms) > -30, 'the sound is loud enough to hear (%s dB)' % (rms[-1] if rms else 'silent'))
        await pg.click('#save-done [data-close]')

        # Reload: the movie and its files come back.
        items_before = await pg.evaluate("LM.app.project.items.length")
        await asyncio.sleep(1)
        await pg.reload()
        await pg.wait_for_selector('body.ready')
        check(await pg.evaluate("LM.app.project.items.length") == items_before, 'after reloading, the storyboard is the same')
        check(await pg.evaluate("LM.app.project.order.every(id => LM.app.lib.has(id))"), 'and every file is still there')
        check(await pg.evaluate("LM.app.project.name") == 'Test movie', 'and so is the name')
        await shot(pg, 'reloaded')

        # Shape: tall for phones, then back to wide.
        await pg.click('#aspect button[data-value="9:16"]')
        dims = await pg.evaluate("[LM.app.project.aspect, document.getElementById('canvas').width < document.getElementById('canvas').height]")
        check(dims == ['9:16', True], 'choosing Tall makes the movie tall')
        await pg.keyboard.press('ArrowLeft')
        check(await pg.evaluate('LM.app.project.aspect') == '16:9', 'arrow keys move between the shapes')

        # Phone-sized screen.
        await pg.set_viewport_size({'width': 390, 'height': 844})
        await asyncio.sleep(0.5)
        wide = await pg.evaluate('document.documentElement.scrollWidth')
        check(wide <= 391, 'nothing sticks out sideways on a phone (%d px)' % wide)
        await shot(pg, 'phone')

        # New movie clears everything.
        await pg.set_viewport_size({'width': 1440, 'height': 900})
        await pg.click('#new')
        await pg.click('#new-dialog button[value="new"]')
        check(await wait_for(pg, 'LM.app.project.items.length === 0 && LM.app.project.order.length === 0', 5), 'New movie clears the storyboard and the clips')

        # The example movie, for people without files to hand.
        await pg.click('#try-example')
        check(await wait_for(pg, "LM.app.project.items.length === 6 && LM.app.project.music.length === 1", 30), 'Try an example makes a whole movie')
        check(await pg.evaluate("LM.app.project.items.filter(x => x.caption).length") == 4 and await pg.evaluate("LM.app.project.name") == 'Launch day', 'with words on every clip and its own name')
        await asyncio.sleep(1.5)
        check(await pg.evaluate('LM.app.player.playing'), 'and it starts playing')
        await shot(pg, 'example')

        check(not errors, 'no errors in the console: %s' % errors[:3])
        check(not await pg.evaluate('window.__csp'), 'nothing broke the content security policy')
        check(not outside, 'the page asked for nothing outside itself: %s' % outside[:3])
        await browser.close()

    print('\n' + (f'{len(failures)} failed' if failures else 'all passed'))
    sys.exit(1 if failures else 0)


asyncio.run(main())
