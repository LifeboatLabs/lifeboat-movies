"""Makes examples/launch-day.js: the example movie behind "Try an example".

Two photos and two short clips made from scikit-image's sample photos (CC0 and public domain), and an original
tune written here with numpy, all packed as base64 into one script. A script, because the page's security
policy lets it load its own scripts but not fetch files (connect-src 'none').

Run: python3 tools/make-example.py   (needs scikit-image, Pillow, numpy and ffmpeg)
"""
import base64, json, subprocess, tempfile, wave
from pathlib import Path
import numpy as np
from PIL import Image
import skimage.data

ROOT = Path(__file__).resolve().parent.parent
TMP = Path(tempfile.mkdtemp(prefix='lbm-example-'))
SRC = Path(skimage.data.__file__).parent
RATE = 44100


def ff(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True)


def pictures():
    Image.open(SRC / 'coffee.png').convert('RGB').save(TMP / 'Coffee.jpg', quality=88, optimize=True)
    Image.open(SRC / 'chelsea.png').convert('RGB').save(TMP / 'Chelsea.jpg', quality=88, optimize=True)
    Image.open(SRC / 'rocket.jpg').convert('RGB').save(TMP / 'rocket.jpg', quality=92)
    Image.open(SRC / 'hubble_deep_field.jpg').convert('RGB').save(TMP / 'hubble.jpg', quality=92)
    # The launch pad, slowly pushing in; then a slow zoom into the Hubble Ultra Deep Field.
    ff('-loop', '1', '-i', str(TMP / 'rocket.jpg'), '-vf',
       "scale=1440:961,zoompan=z='1+on*0.002':x='iw/2-(iw/zoom/2)':y='ih*0.42-(ih/zoom*0.42)':d=150:s=960x540:fps=30,format=yuv420p",
       '-frames:v', '150', '-c:v', 'libx264', '-crf', '26', '-preset', 'slow', '-movflags', '+faststart', str(TMP / 'Launch.mp4'))
    ff('-loop', '1', '-i', str(TMP / 'hubble.jpg'), '-vf',
       "scale=1308:1500,zoompan=z='min(1+on*0.0035,1.6)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=180:s=960x540:fps=30,format=yuv420p",
       '-frames:v', '180', '-c:v', 'libx264', '-crf', '27', '-preset', 'slow', '-movflags', '+faststart', str(TMP / 'Into space.mp4'))


# ---------- the tune ----------

def hz(midi):
    return 440.0 * 2 ** ((midi - 69) / 12)


def tune(seconds=32.0):
    n = int(seconds * RATE)
    left = np.zeros(n)
    right = np.zeros(n)
    beat = 0.6  # 100 beats a minute
    bar = beat * 4
    # Bass note and chord for each bar: C, G/B, Am, F twice, then Dm7, G, C, C.
    bars = [
        (48, [60, 64, 67]), (47, [59, 62, 67]), (45, [60, 64, 69]), (41, [60, 65, 69]),
        (48, [60, 64, 67, 72]), (47, [59, 62, 67, 71]), (45, [60, 64, 69, 72]), (41, [60, 65, 69, 72]),
        (50, [62, 65, 69, 72]), (43, [59, 62, 67, 71]), (48, [60, 64, 67, 72]), (48, [60, 64, 67, 72]),
    ]

    def add(sig, start, gain_l, gain_r):
        a = int(start * RATE)
        b = min(n, a + len(sig))
        if b > a:
            left[a:b] += sig[: b - a] * gain_l
            right[a:b] += sig[: b - a] * gain_r

    rng = np.random.default_rng(7)
    for i, (bass, chord) in enumerate(bars):
        t0 = i * bar
        last = i == len(bars) - 1
        # A soft pad: each note as two slightly detuned sines, swelling in and out.
        length = bar * (2.2 if last else 1.08)
        t = np.arange(int(length * RATE)) / RATE
        env = np.minimum(1, t / 0.35) * np.minimum(1, (length - t) / 0.5)
        for m in chord:
            f = hz(m)
            voice = np.sin(2 * np.pi * f * 1.0015 * t) + np.sin(2 * np.pi * f * 0.9985 * t) + 0.25 * np.sin(2 * np.pi * 2 * f * t)
            add(voice * env * 0.022, t0, 0.9, 1.0)
        # Bass on beats one and three.
        for k in (0, 2):
            tb = np.arange(int(beat * 1.9 * RATE)) / RATE
            f = hz(bass)
            sig = (np.sin(2 * np.pi * f * tb) + 0.35 * np.sin(4 * np.pi * f * tb)) * np.exp(-tb / 0.55) * np.minimum(1, tb / 0.01)
            add(sig * 0.2, t0 + k * beat, 1, 1)
        # A plucked arpeggio in eighth notes, from the second bar.
        if i >= 1 and not last:
            tones = sorted(chord) + [chord[0] + 12]
            pattern = [0, 1, 2, 3, 2, 1, 2, 3]
            for k, idx in enumerate(pattern):
                tp = np.arange(int(0.9 * RATE)) / RATE
                f = hz(tones[idx % len(tones)] + 12)
                sig = (np.sin(2 * np.pi * f * tp) + 0.4 * np.sin(4 * np.pi * f * tp) + 0.1 * np.sin(6 * np.pi * f * tp))
                sig *= np.exp(-tp / 0.22) * np.minimum(1, tp / 0.004)
                pan = 0.35 if k % 2 else -0.35
                add(sig * 0.075, t0 + k * beat / 2, 1 - pan * 0.6, 1 + pan * 0.6)
        # A soft kick and a light hi-hat once it gets going.
        if 2 <= i < len(bars) - 1:
            for k in range(4):
                tk = np.arange(int(0.25 * RATE)) / RATE
                f = 45 + 75 * np.exp(-tk / 0.03)
                kick = np.sin(2 * np.pi * np.cumsum(f) / RATE) * np.exp(-tk / 0.12)
                add(kick * (0.32 if k % 2 == 0 else 0.18), t0 + k * beat, 1, 1)
        if 4 <= i < len(bars) - 1:
            for k in range(8):
                th = np.arange(int(0.06 * RATE)) / RATE
                noise = np.diff(rng.standard_normal(len(th) + 1)) * np.exp(-th / 0.012)
                add(noise * (0.03 if k % 2 else 0.015), t0 + k * beat / 2, 0.8, 1.0)

    # A little echo for space: the right side a touch later than the left.
    for sig, delay in ((left, 0.45), (right, 0.6)):
        d = int(delay * RATE)
        echo = np.zeros(n)
        echo[d:] = sig[:-d] * 0.28
        echo[2 * d:] += sig[:-2 * d] * 0.12
        sig += echo
    mix = np.stack([left, right], axis=1)
    mix = np.tanh(mix * 1.4) / 1.4
    t = np.arange(n) / RATE
    fade = np.minimum(1, t / 0.4) * np.minimum(1, (seconds - t) / 3.0)
    mix *= fade[:, None]
    mix *= 0.88 / np.max(np.abs(mix))
    pcm = (mix * 32767).astype('<i2')
    with wave.open(str(TMP / 'tune.wav'), 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm.tobytes())
    ff('-i', str(TMP / 'tune.wav'), '-c:a', 'libmp3lame', '-b:a', '112k', str(TMP / 'Launch day theme.mp3'))


def bundle():
    files = [
        ('Coffee.jpg', 'image/jpeg', 'Coffee first'),
        ('Chelsea.jpg', 'image/jpeg', 'Chelsea is not impressed'),
        ('Launch.mp4', 'video/mp4', '3, 2, 1…'),
        ('Into space.mp4', 'video/mp4', 'Hello, universe'),
        ('Launch day theme.mp3', 'audio/mpeg', None),
    ]
    out = []
    for i, (name, kind, words) in enumerate(files):
        data = (TMP / name).read_bytes()
        out.append({'name': name, 'type': kind, 'words': words, 'minutes': i * 10, 'data': base64.b64encode(data).decode('ascii')})
        print(f'{name}: {len(data) // 1024} KB')
    example = {
        'title': 'Launch day',
        'credits': 'Starring\nChelsea the cat\n\nPhotos\nStefan van der Walt, Rachel Michetti,\nSpaceX and NASA\n\nMusic\nmade for this example\n\nMade with\nLifeboat Movies',
        'files': out,
    }
    (ROOT / 'examples').mkdir(exist_ok=True)
    js = ('/* The example movie behind "Try an example": free sample photos (CC0 and public domain, from scikit-image),\n'
          '   two clips made from them, and an original tune. Made by tools/make-example.py. */\n'
          'window.LM_EXAMPLE = ' + json.dumps(example) + ';\n')
    (ROOT / 'examples' / 'launch-day.js').write_text(js)
    print('examples/launch-day.js:', len(js) // 1024, 'KB')


pictures()
tune()
bundle()
print('files in', TMP)
