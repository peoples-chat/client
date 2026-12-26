# SPDX-License-Identifier: AGPL-3.0-only
"""python title-font.py: carves the icons' rough edge into Peoples Cut -> src/styles/fonts/peoples-cut.woff2 (needs fonttools, brotli, numpy).
The wobble must be the same in screen pixels at every text size, so the font has an optical size axis: browsers set it to the text
size by themselves (font-optical-sizing). LOW/HIGH = the px sizes the two ends are cut for, PX = how far an edge strays in px."""
import os, zlib, numpy as np
from fontTools.ttLib import TTFont, newTable
from fontTools.ttLib.tables._g_l_y_f import GlyphCoordinates, Glyph
from fontTools.ttLib.tables._f_v_a_r import Axis
from fontTools.ttLib.tables.TupleVariation import TupleVariation
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.basePen import decomposeQuadraticSegment
H = os.path.dirname(os.path.abspath(__file__)); import sys
LOW, HIGH, PX, WAVE, STEP = 22, 54, {22: .095, 54: .14}, {22: 2.1, 54: 2.1}, 9
OUT = '/../../src/styles/fonts/peoples-cut.woff2'

def noise(p, seed):
    r = np.random.default_rng(seed).normal(size=(64, 64)); i = np.floor(p).astype(int); f = p - i; f = f * f * (3 - 2 * f)
    g = lambda a, b: r[(i[:, 0] + a) % 64, (i[:, 1] + b) % 64]
    return (g(0, 0) * (1 - f[:, 0]) + g(1, 0) * f[:, 0]) * (1 - f[:, 1]) + (g(0, 1) * (1 - f[:, 0]) + g(1, 1) * f[:, 0]) * f[:, 1]
def rough(p, size, seed):
    u = 1000 / size; out = p.astype(float).copy()          # u = font units in one screen pixel
    for k in (0, 1):
        n = noise(p / (WAVE[size] * u) + 20, seed + k) + .5 * noise(p / (WAVE[size] * u / 2) + 20, seed + k + 2); out[:, k] += n / .75 * PX[size] * u
    return np.round(out).astype(int)
def contours(gs, name):
    pen = DecomposingRecordingPen(gs); gs[name].draw(pen); res = []; cur = None
    def line(a, b):
        n = max(1, int(np.hypot(b[0] - a[0], b[1] - a[1]) / STEP))
        for t in range(1, n + 1): cur.append((a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n))
    for op, a in pen.value:
        if op == 'moveTo': cur = [a[0]]
        elif op == 'lineTo': line(cur[-1], a[0])
        elif op == 'qCurveTo':
            assert a[-1] is not None
            for c, e in decomposeQuadraticSegment(a):
                s = cur[-1]; n = max(1, int((np.hypot(c[0] - s[0], c[1] - s[1]) + np.hypot(e[0] - c[0], e[1] - c[1])) / STEP))
                for t in np.arange(1, n + 1) / n: cur.append(tuple((1 - t) ** 2 * s[k] + 2 * t * (1 - t) * c[k] + t * t * e[k] for k in (0, 1)))
        else:
            line(cur[-1], cur[0])
            if len(cur) > 1: cur.pop()
            if len(cur) > 2: res.append(cur)
    return res

def turkish(f):
    "The six letters Turkish needs, from the parts of the others."
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    from fontTools.pens.transformPen import TransformPen
    gs = f.getGlyphSet(); order = f.getGlyphOrder(); new = {}
    def make(name, code, width, *parts):
        pen = TTGlyphPen(None)
        for glyph, keep, dx, dy in parts:
            rec = DecomposingRecordingPen(gs); gs[glyph].draw(rec) if isinstance(glyph, str) else None; k = -1; to = TransformPen(pen, (1, 0, 0, 1, dx, dy))
            if not isinstance(glyph, str): to.moveTo(glyph[0]); [to.lineTo(p) for p in glyph[1:]]; to.closePath(); continue
            for op, a in rec.value:
                k += op == 'moveTo'
                if keep is None or k in keep: getattr(to, op)(*a)
        new[name] = (code, width, pen.glyph())
    w = lambda n: f['hmtx'][n][0]; mid = lambda n: (f['glyf'][n].xMin + f['glyf'][n].xMax) / 2; dots = [i for i, c in enumerate(contours(gs, 'i')) if min(p[1] for p in c) > 500]
    stem = [i for i in range(len(contours(gs, 'i'))) if i not in dots]
    t = np.linspace(0, 1, 9); breve = [(-104 + 208 * x, 74 - 74 * np.sin(np.pi * x) + 6 * x) for x in t] + [(62 - 124 * x, 84 - 40 * np.sin(np.pi * x)) for x in t]
    breve = [(round(x), round(y)) for x, y in breve][::-1]
    make('dotlessi', 0x131, w('i'), ('i', stem, 0, 0)); make('Idotaccent', 0x130, w('I'), ('I', None, 0, 0), ('i', dots, mid('I') - 112, 206))
    for base, ced, br in (('s', 'scedilla', None), ('S', 'Scedilla', None), ('g', None, 'gbreve'), ('G', None, 'Gbreve')):
        if ced: make(ced, {'s': 0x15f, 'S': 0x15e}[base], w(base), (base, None, 0, 0), ('cedilla', None, round(mid(base) - 110), 4))
        else: make(br, {'g': 0x11f, 'G': 0x11e}[base], w(base), (base, None, 0, 0), (breve, None, round(mid(base)), f['glyf'][base].yMax + 62))
    f.setGlyphOrder(order + list(new))
    for n, (code, width, g) in new.items():
        f['glyf'].glyphs[n] = g; g.recalcBounds(f['glyf']); f['hmtx'].metrics[n] = (width, g.xMin)
        for t in f['cmap'].tables:
            if t.isUnicode(): t.cmap[code] = n
f = TTFont(H + '/fonts/peoples-cut.woff2'); turkish(f); gs = f.getGlyphSet(); shapes = {n: contours(gs, n) for n in f.getGlyphOrder()}
var = {}; glyf = f['glyf']
for n, cs in shapes.items():
    if not cs: continue
    p = np.array([q for c in cs for q in c]); seed = zlib.crc32(n.encode()) % 100000; a, b = rough(p, LOW, seed), rough(p, HIGH, seed + 9)
    g = Glyph(); g.numberOfContours = len(cs); g.endPtsOfContours = list(np.cumsum([len(c) for c in cs]) - 1); g.coordinates = GlyphCoordinates([tuple(map(int, q)) for q in a])
    g.flags = bytearray([1] * len(p)); from fontTools.ttLib.tables.ttProgram import Program; g.program = Program(); g.program.fromBytecode(b''); g.recalcBounds(glyf)
    glyf[n] = g; f['hmtx'][n] = (f['hmtx'][n][0], g.xMin); var[n] = [TupleVariation({'opsz': (0, 1, 1)}, [tuple(map(int, d)) for d in b - a] + [(0, 0)] * 4)]
ax = Axis(); ax.axisTag, ax.minValue, ax.defaultValue, ax.maxValue = 'opsz', LOW, LOW, HIGH; ax.axisNameID = f['name'].addName('Optical size')
f['fvar'] = newTable('fvar'); f['fvar'].axes, f['fvar'].instances = [ax], []; gv = f['gvar'] = newTable('gvar'); gv.version, gv.reserved = 1, 0; gv.variations = var
# the edge change follows 1/size, not a straight line between the two ends
av = f['avar'] = newTable('avar'); av.segments = {'opsz': {-1: -1, 0: 0, **{round((s - LOW) / (HIGH - LOW), 3): round((1 / LOW - 1 / s) / (1 / LOW - 1 / HIGH), 3) for s in (28, 34, 42)}, 1: 1}}
f.flavor = 'woff2'; f.save(H + OUT); print(os.path.getsize(H + OUT), 'bytes', sum(len(c) for s in shapes.values() for c in s), 'points')
