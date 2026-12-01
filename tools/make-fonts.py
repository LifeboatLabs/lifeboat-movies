# Makes the web fonts in fonts/ from the original font files (all SIL Open Font License).
# The fonts are only converted to WOFF, never changed. Run once: python3 tools/make-fonts.py
import shutil, sys
from pathlib import Path
from fontTools.ttLib import TTFont

OUT = Path(__file__).resolve().parent.parent / 'fonts'
G = Path('/usr/share/fonts/truetype/google-fonts/ofl')
SRC = Path(sys.argv[1] if len(sys.argv) > 1 else '/tmp/fontsrc')
FONTS = [
    (G / 'gelasio/Gelasio[wght].ttf', 'gelasio.woff', G / 'gelasio/OFL.txt', 'Gelasio'),
    (G / 'anton/Anton-Regular.ttf', 'anton.woff', G / 'anton/OFL.txt', 'Anton'),
    (G / 'montserrat/Montserrat[wght].ttf', 'montserrat.woff', G / 'montserrat/OFL.txt', 'Montserrat'),
    (G / 'comicrelief/ComicRelief-Bold.ttf', 'comic-relief-bold.woff', G / 'comicrelief/OFL.txt', 'Comic Relief'),
    (SRC / 'CourierPrime/fonts/ttf/CourierPrime-Bold.ttf', 'courier-prime-bold.woff', SRC / 'CourierPrime/OFL.txt', 'Courier Prime'),
    (SRC / 'DancingScript/fonts/DancingScript-Bold.otf', 'dancing-script-bold.woff', SRC / 'DancingScript/OFL.txt', 'Dancing Script'),
]
for src, name, licence, family in FONTS:
    f = TTFont(src)
    f.flavor = 'woff'
    f.save(OUT / name)
    shutil.copy(licence, OUT / ('OFL-' + name.split('.')[0].replace('-bold', '') + '.txt'))
    print(name, (OUT / name).stat().st_size // 1024, 'KB')
