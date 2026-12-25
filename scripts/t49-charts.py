#!/usr/bin/env python3
"""Charts for the t49 benchmark report — latency comparison v1 vs v2."""
import json
import matplotlib.font_manager as fm
fm.fontManager.addfont('/usr/share/fonts/truetype/chinese/NotoSansSC-Regular.ttf')
fm.fontManager.addfont('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')
import matplotlib.pyplot as plt
plt.rcParams['font.sans-serif'] = ['Noto Sans SC', 'DejaVu Sans']
plt.rcParams['axes.unicode_minus'] = False

cloud = json.load(open('/home/z/my-project/download/t49-cloud-v1.json'))
local = json.load(open('/home/z/my-project/download/t49-local-v2.json'))

# Chart 1: per-test latency horizontal grouped bars
names = [r['test'] for r in cloud['results']]
c_s = [r['s'] for r in cloud['results']]
l_s = [r['s'] for r in local['results']]

import numpy as np
y = np.arange(len(names))
fig, ax = plt.subplots(figsize=(9, 7.5), constrained_layout=True)
ax.barh(y - 0.4, c_s, height=0.38, color='#9AA6B2', label='Cloud v1 (name-heuristic routing)')
ax.barh(y + 0.0, l_s, height=0.38, color='#5B8DB8', label='Local v2 (measured capability routing)')
ax.set_yticks(y)
ax.set_yticklabels(names, fontsize=9)
ax.invert_yaxis()
ax.set_xlabel('Latency (seconds, log scale)')
ax.set_xscale('log')
ax.set_title('T49 Pay-Grade Suite: Per-Test Latency (19 tests, both 19/19 PASS)', fontsize=12, fontweight='bold')
ax.legend(loc='lower right', fontsize=9)
ax.spines['top'].set_visible(False)
ax.spines['right'].set_visible(False)
fig.savefig('/home/z/my-project/scripts/chart-latency.png', dpi=140)
print('chart-latency.png saved')

# Chart 2: category avg speedup
cats = {}
for c, l in zip(cloud['results'], local['results']):
    cat = c.get('category') or c['test']
    cats.setdefault(cat, []).append((c['s'], l['s']))
catnames = list(cats.keys())
speedups = [sum(x[0] for x in v)/max(sum(x[1] for x in v), 0.01) for v in cats.values()]
fig2, ax2 = plt.subplots(figsize=(8, 4.5), constrained_layout=True)
bars = ax2.bar(catnames, speedups, color=['#5B8DB8' if s >= 1 else '#C9A86A' for s in speedups])
ax2.axhline(1.0, color='#666', linewidth=1, linestyle='--')
ax2.set_ylabel('Speedup (v1 time / v2 time)')
ax2.set_title('v2 Speedup by Capability Category', fontsize=12, fontweight='bold')
for b, s in zip(bars, speedups):
    ax2.text(b.get_x() + b.get_width()/2, b.get_height() + 0.3, f'{s:.1f}x', ha='center', fontsize=9)
ax2.spines['top'].set_visible(False)
ax2.spines['right'].set_visible(False)
fig2.savefig('/home/z/my-project/scripts/chart-speedup.png', dpi=140)
print('chart-speedup.png saved')

# verify non-blank
from PIL import Image
for f in ['chart-latency.png', 'chart-speedup.png']:
    im = Image.open(f'/home/z/my-project/scripts/{f}').convert('L')
    h = im.histogram()
    print(f, im.size, 'non-white ratio', round(1 - h[255]/sum(h), 3))
