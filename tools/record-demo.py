"""Records the README demo: images/demo.gif, images/screenshot.png and og-image.png.

Run: python3 tools/record-demo.py [media folder]
The media folder holds the demo files (see make_media; they're made from scikit-image's sample
photos, which are CC0 or public domain). Needs Playwright for Python, Chrome and ffmpeg.
"""
import asyncio, functools, http.server, os, shutil, socketserver, subprocess, sys, tempfile, threading, time
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
MEDIA = Path(sys.argv[1] if len(sys.argv) > 1 else '/tmp/demo')
OUT = ROOT / 'images'
FILES = ['Coffee.jpg', 'Chelsea.jpg', 'Launch.mp4', 'Into space.mp4', 'Launch theme.mp3']


def ff(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def make_media():
    from PIL import Image
    import skimage.data as d
    MEDIA.mkdir(parents=True, exist_ok=True)
    base = Path(d.__file__).parent
    Image.open(base / 'coffee.png').convert('RGB').save(MEDIA / 'Coffee.jpg', quality=92)
    Image.open(base / 'chelsea.png').convert('RGB').save(MEDIA / 'Chelsea.jpg', quality=92)
    Image.open(base / 'rocket.jpg').convert('RGB').save(MEDIA / 'rocket-still.jpg', quality=92)
    Image.open(base / 'hubble_deep_field.jpg').convert('RGB').save(MEDIA / 'hubble.jpg', quality=92)
    ff('-loop', '1', '-i', str(MEDIA / 'rocket-still.jpg'), '-vf', "scale=1920:1281,zoompan=z='1+on*0.002':x='iw/2-(iw/zoom/2)':y='ih*0.42-(ih/zoom*0.42)':d=150:s=1280x720:fps=30,format=yuv420p",
       '-frames:v', '150', '-c:v', 'libx264', '-crf', '20', str(MEDIA / 'Launch.mp4'))
    ff('-loop', '1', '-i', str(MEDIA / 'hubble.jpg'), '-vf', "scale=1744:2000,zoompan=z='min(1+on*0.0035,1.6)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=180:s=1280x720:fps=30,format=yuv420p",
       '-frames:v', '180', '-c:v', 'libx264', '-crf', '20', str(MEDIA / 'Into space.mp4'))
    ff('-f', 'lavfi', '-i', "aevalsrc='0.18*sin(2*PI*(220*pow(2,floor(mod(t*4,8))/12*(1+mod(floor(t*4),3))))*t)*exp(-3*mod(t,0.25))+0.08*sin(2*PI*110*t)':s=44100:d=30",
       '-c:a', 'libmp3lame', '-q:a', '4', str(MEDIA / 'Launch theme.mp3'))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


async def main():
    if not all((MEDIA / f).exists() for f in FILES):
        make_media()
    # Dates in July, in story order, so AutoMovie puts them in this order.
    july = time.mktime((2026, 7, 18, 9, 0, 0, 0, 0, -1))
    for i, f in enumerate(FILES):
        os.utime(MEDIA / f, (july + i * 600, july + i * 600))

    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{srv.server_address[1]}/'
    video_dir = Path(tempfile.mkdtemp(prefix='lbm-video-'))
    OUT.mkdir(exist_ok=True)
    marks = {}

    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=CHROME, args=['--autoplay-policy=no-user-gesture-required'])
        ctx = await browser.new_context(viewport={'width': 1280, 'height': 800}, record_video_dir=str(video_dir), record_video_size={'width': 1280, 'height': 800}, accept_downloads=True)
        pg = await ctx.new_page()
        t0 = time.monotonic()
        mark = lambda name: marks.__setitem__(name, time.monotonic() - t0)
        await pg.goto(base)
        await pg.wait_for_selector('body.ready')
        await pg.evaluate('document.fonts.ready')
        await asyncio.sleep(1.2)
        mark('start')
        await pg.set_input_files('#pick-any', [str(MEDIA / f) for f in FILES])
        for _ in range(100):
            if await pg.evaluate('LM.app.project.items.length === 4 && LM.app.project.music.length === 1'):
                break
            await asyncio.sleep(0.1)
        await asyncio.sleep(1.4)
        await pg.click('[data-task="auto"]')
        await asyncio.sleep(0.9)
        await pg.click('#auto-styles .choice:has(input[value="party"])')
        await asyncio.sleep(0.6)
        await pg.fill('#auto-title-text', '')
        await pg.type('#auto-title-text', 'Launch day', delay=70)
        await asyncio.sleep(0.5)
        await pg.click('#auto-form button[value="make"]')
        await pg.evaluate("""LM.app.change(p => {
            const words = {'Coffee.jpg': 'Coffee first', 'Chelsea.jpg': 'Chelsea is not impressed', 'Launch.mp4': '3, 2, 1…', 'Into space.mp4': 'Hello, universe'};
            for (const it of p.items) {
                const m = it.mediaId && p.media[it.mediaId];
                if (m && words[m.name]) it.caption = LM.core.makeCaption({ text: words[m.name], style: 'fun', anim: 'fade' });
            }
        })""")
        await pg.evaluate('LM.app.player.seek(0); LM.app.player.play()')
        mark('play')
        await asyncio.sleep(4.6)
        await pg.screenshot(path=str(OUT / 'shot-a.png'))
        await asyncio.sleep(2.2)
        await pg.screenshot(path=str(OUT / 'shot-b.png'))
        await asyncio.sleep(2.4)
        await pg.screenshot(path=str(OUT / 'shot-c.png'))
        await pg.click('[data-task="transitions"]')
        await asyncio.sleep(0.6)
        await pg.hover('.gallery .tile >> text=Heart')
        await asyncio.sleep(2.4)
        await pg.hover('.gallery .tile >> text=Star')
        await asyncio.sleep(2.0)
        await pg.click('#play')
        await pg.click('#save')
        await asyncio.sleep(1.0)
        await pg.click('#save-sizes .choice:has(input[value="720"])')
        await asyncio.sleep(0.6)
        async with pg.expect_download(timeout=600000) as dl:
            await pg.click('#save-go')
            mark('saving')
            await asyncio.sleep(3)
            mark('saving-end')
        await (await dl.value).save_as(str(video_dir / 'saved.mp4'))
        await pg.wait_for_selector('#save-done:not([hidden])')
        mark('done')
        await asyncio.sleep(3)
        mark('end')
        await ctx.close()
        await browser.close()
    srv.shutdown()

    webm = next(video_dir.glob('*.webm'))
    print('marks', {k: round(v, 2) for k, v in marks.items()})
    # Keep everything up to a few seconds into saving, then jump to "Your movie is ready".
    a0, a1 = marks['start'] - 0.2, marks['saving-end']
    b0, b1 = marks['done'] - 0.1, marks['end']
    cut = str(video_dir / 'cut.mp4')
    ff('-i', str(webm), '-filter_complex',
       f"[0:v]trim={a0}:{a1},setpts=PTS-STARTPTS[a];[0:v]trim={b0}:{b1},setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1[v]",
       '-map', '[v]', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', cut)
    palette = str(video_dir / 'palette.png')
    ff('-i', cut, '-vf', 'fps=10,scale=800:-1:flags=lanczos,palettegen=max_colors=128:stats_mode=diff', palette)
    ff('-i', cut, '-i', palette, '-lavfi', 'fps=10,scale=800:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle', str(OUT / 'demo.gif'))
    print('demo.gif', (OUT / 'demo.gif').stat().st_size // 1024, 'KB')
    shutil.copy(cut, video_dir / 'demo.mp4')
    print('full-quality video for posts:', video_dir / 'demo.mp4')

    # The screenshot for the README, and the picture shown when the link is shared.
    from PIL import Image
    Image.open(OUT / 'shot-c.png').convert('RGB').save(OUT / 'screenshot.jpg', quality=88, optimize=True)
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=CHROME)
        pg = await browser.new_page(viewport={'width': 1200, 'height': 630})
        await pg.goto((ROOT / 'tools' / 'og-image.html').as_uri())
        await pg.evaluate('document.fonts.ready')
        await pg.screenshot(path=str(ROOT / 'og-image.png'))
        await browser.close()
    for f in OUT.glob('shot-*.png'):
        f.unlink()


asyncio.run(main())
