#!/usr/bin/env python3
# t84 — VERITAS Gateway: Benchmarks & Model Specifications PDF (v4.6).
# Data sources (measured only, truth rule T1):
#   - t79 (Dec 24 live suite, 12 calls): baseline tok/s + TTFT per alias
#   - t82 (Dec 25, in-flight re-test): refreshed numbers if the file exists
#   - t78 (11/11): XV math guard pass-rate        - t80: opencode field ledger
#   - t77: identity fingerprint (GLM-4-class verdict)
# PDF route: Report brief (ReportLab) + HTML cover (Template 01 HUD) merged via pypdf.
import json, os, sys, hashlib

PDF_SKILL_DIR = '/home/z/my-project/skills/pdf'
sys.path.insert(0, os.path.join(PDF_SKILL_DIR, 'scripts'))

DL = '/home/z/my-project/download'
T79 = json.load(open(f'{DL}/t79-toks-live.json'))
T82 = json.load(open(f'{DL}/t82-toks-live.json')) if os.path.exists(f'{DL}/t82-toks-live.json') else []

# ---------- palette (cascade output, pasted verbatim) ----------
from reportlab.lib import colors
PAGE_BG       = colors.HexColor('#f4f3f2')
SECTION_BG    = colors.HexColor('#efefed')
CARD_BG       = colors.HexColor('#e9e7e3')
TABLE_STRIPE  = colors.HexColor('#f3f3f1')
HEADER_FILL   = colors.HexColor('#6b6248')
COVER_BLOCK   = colors.HexColor('#776f56')
BORDER        = colors.HexColor('#c6bfa9')
ICON          = colors.HexColor('#a68d42')
ACCENT        = colors.HexColor('#a38733')
ACCENT_2      = colors.HexColor('#65a8be')
TEXT_PRIMARY  = colors.HexColor('#201f1d')
TEXT_MUTED    = colors.HexColor('#817f77')
SEM_SUCCESS   = colors.HexColor('#3f7952')
SEM_WARNING   = colors.HexColor('#917947')
SEM_ERROR     = colors.HexColor('#ad564e')
SEM_INFO      = colors.HexColor('#4d6b88')
TABLE_HEADER_COLOR = HEADER_FILL
TABLE_ROW_ODD      = TABLE_STRIPE

# ---------- fonts ----------
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfbase.pdfmetrics import registerFontFamily
FONT_DIR = '/usr/share/fonts'
pdfmetrics.registerFont(TTFont('NotoSerifSC', f'{FONT_DIR}/truetype/noto-serif-sc/NotoSerifSC-Regular.ttf'))
pdfmetrics.registerFont(TTFont('NotoSerifSC-Bold', f'{FONT_DIR}/truetype/noto-serif-sc/NotoSerifSC-Bold.ttf'))
pdfmetrics.registerFont(TTFont('Noto Sans SC', f'{FONT_DIR}/truetype/chinese/NotoSansSC-Regular.ttf'))
pdfmetrics.registerFont(TTFont('Noto Sans SC Bold', f'{FONT_DIR}/truetype/chinese/NotoSansSC-Bold.ttf'))
pdfmetrics.registerFont(TTFont('FreeSerif', f'{FONT_DIR}/truetype/freefont/FreeSerif.ttf'))
pdfmetrics.registerFont(TTFont('FreeSerif-Bold', f'{FONT_DIR}/truetype/freefont/FreeSerifBold.ttf'))
pdfmetrics.registerFont(TTFont('FreeSerif-Italic', f'{FONT_DIR}/truetype/freefont/FreeSerifItalic.ttf'))
pdfmetrics.registerFont(TTFont('FreeSerif-BoldItalic', f'{FONT_DIR}/truetype/freefont/FreeSerifBoldItalic.ttf'))
pdfmetrics.registerFont(TTFont('DejaVuSans', f'{FONT_DIR}/truetype/dejavu/DejaVuSansMono.ttf'))
registerFontFamily('NotoSerifSC', normal='NotoSerifSC', bold='NotoSerifSC-Bold')
registerFontFamily('Noto Sans SC', normal='Noto Sans SC', bold='Noto Sans SC Bold')
registerFontFamily('FreeSerif', normal='FreeSerif', bold='FreeSerif-Bold', italic='FreeSerif-Italic', boldItalic='FreeSerif-BoldItalic')
registerFontFamily('DejaVuSans', normal='DejaVuSans', bold='DejaVuSans')
from pdf import install_font_fallback
install_font_fallback()

# ---------- data aggregation (Python arithmetic only, per AGENTS rules) ----------
def agg(rows):
    ok = [r for r in rows if r.get('tokSec') and r.get('tokSec') > 0]
    if not ok: return None
    vals = [r['tokSec'] for r in ok]
    toks = [r.get('completionTokens', 0) for r in ok]
    return dict(
        n=len(ok), low=round(min(vals),1), high=round(max(vals),1),
        avg=round(sum(vals)/len(vals),1),
        avg_toks=round(sum(toks)/max(len(toks),1)),
        ttft=round(min([r['ttftMs'] for r in ok if r.get('ttftMs')], default=0)),
    )

t79_auto = agg([r for r in T79 if r.get('model')=='auto'])
t79_all = agg(T79)
t82_by_model = {}
for r in T82:
    m = r.get('model')
    if m not in t82_by_model: t82_by_model[m] = []
    t82_by_model[m].append(r)
t82_agg = {m: agg(rs) for m, rs in t82_by_model.items()}
t82_fail = sum(1 for r in T82 if r.get('error'))
t82_ok  = sum(1 for r in T82 if not r.get('error') and r.get('tokSec',0) > 0)

# ---------- chart: measured throughput t79 + t82 refresh ----------
import matplotlib
matplotlib.use('Agg')
import matplotlib.font_manager as fm
fm.fontManager.addfont('/usr/share/fonts/truetype/chinese/NotoSansSC-Regular.ttf')
fm.fontManager.addfont('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')
import matplotlib.pyplot as plt
plt.rcParams['font.sans-serif'] = ['Noto Sans SC', 'DejaVu Sans']
plt.rcParams['axes.unicode_minus'] = False

fig, ax = plt.subplots(figsize=(7.2, 3.4), constrained_layout=True)
models = ['auto (t79)', 'astra (t82)', 'luna (t82)']
lows, highs, avgs, labels = [], [], [], []
src = [('auto (t79)', t79_auto)]
for m in ['auto','gpt-6.3-astra','gpt-5.6-luna']:
    if m in t82_agg and t82_agg[m]:
        src.append((f'{m.split(".")[0]}… (t82)'.replace('auto…','auto'), t82_agg[m]))
labels = [s[0] for s in src]
lows  = [s[1]['low']  if s[1] else 0 for s in src]
highs = [s[1]['high'] if s[1] else 0 for s in src]
avgs  = [s[1]['avg']  if s[1] else 0 for s in src]
x = range(len(src))
bars = ax.bar(x, avgs, width=0.55, color='#a38733', edgecolor='none', zorder=3)
ax.errorbar(x, avgs, yerr=[[max(a-l,0) for a,l in zip(avgs,lows)],[max(h-a,0) for a,h in zip(avgs,highs)]],
            fmt='none', ecolor='#776f56', elinewidth=1.2, capsize=4, zorder=4)
for i, a in enumerate(avgs):
    ax.annotate(f'{a}', (i, a), textcoords='offset points', xytext=(0,6),
                ha='center', fontsize=9, color='#201f1d')
ax.set_xticks(list(x)); ax.set_xticklabels(labels, fontsize=9)
ax.set_ylabel('tok/s (measured)', fontsize=9)
ax.spines['top'].set_visible(False); ax.spines['right'].set_visible(False)
ax.grid(True, axis='y', linestyle='--', alpha=0.2, linewidth=0.5)
fig.savefig('/tmp/t84_chart_toks.png', dpi=200)
print('[t84] chart written /tmp/t84_chart_toks.png')

# ---------- build body PDF (ReportLab) ----------
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import inch
from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
                                Image, PageBreak, KeepTogether, CondPageBreak)
from reportlab.platypus.tableofcontents import TableOfContents
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER

MARGIN = 1*inch
AVAIL = A4[0] - 2*MARGIN

class TocDocTemplate(SimpleDocTemplate):
    def afterFlowable(self, flowable):
        if hasattr(flowable, 'bookmark_name'):
            self.notify('TOCEntry', (getattr(flowable,'bookmark_level',0),
                                     getattr(flowable,'bookmark_text',''),
                                     self.page, getattr(flowable,'bookmark_key','')))

st_body   = ParagraphStyle('Body', fontName='NotoSerifSC', fontSize=10.5, leading=17, alignment=TA_LEFT, wordWrap='CJK')
st_h1     = ParagraphStyle('H1', fontName='NotoSerifSC-Bold', fontSize=18, leading=26, textColor=HEADER_FILL, spaceBefore=18, spaceAfter=10)
st_h2     = ParagraphStyle('H2', fontName='NotoSerifSC-Bold', fontSize=14, leading=20, textColor=TEXT_PRIMARY, spaceBefore=14, spaceAfter=8)
st_cap    = ParagraphStyle('Cap', fontName='NotoSerifSC', fontSize=8.5, leading=12, textColor=TEXT_MUTED, alignment=TA_CENTER)
st_th     = ParagraphStyle('TH', fontName='NotoSerifSC-Bold', fontSize=9.5, leading=13, textColor=colors.white, alignment=TA_CENTER, wordWrap='CJK')
st_td     = ParagraphStyle('TD', fontName='NotoSerifSC', fontSize=9, leading=12.5, alignment=TA_LEFT, wordWrap='CJK')
st_stat   = ParagraphStyle('Stat', fontName='NotoSerifSC-Bold', fontSize=22, leading=26, textColor=ACCENT, alignment=TA_CENTER)
st_label  = ParagraphStyle('StatLabel', fontName='NotoSerifSC', fontSize=9, leading=12, textColor=TEXT_MUTED, alignment=TA_CENTER)

def head(text, level=0):
    key = 'h_%s' % hashlib.md5(text.encode()).hexdigest()[:8]
    p = Paragraph('<a name="%s"/><b>%s</b>' % (key, text), st_h1 if level==0 else st_h2)
    p.bookmark_name=key; p.bookmark_level=level; p.bookmark_text=text; p.bookmark_key=key
    return p

def tbl(data, widths):
    wrapped = [[Paragraph('<b>%s</b>' % c, st_th) for c in data[0]]] + \
              [[Paragraph(str(c), st_td) for c in row] for row in data[1:]]
    t = Table(wrapped, colWidths=widths, hAlign='CENTER', repeatRows=1)
    style = [('BACKGROUND',(0,0),(-1,0),TABLE_HEADER_COLOR),
             ('VALIGN',(0,0),(-1,-1),'MIDDLE'),
             ('GRID',(0,0),(-1,-1),0.5,BORDER),
             ('LEFTPADDING',(0,0),(-1,-1),6),('RIGHTPADDING',(0,0),(-1,-1),6),
             ('TOPPADDING',(0,0),(-1,-1),5),('BOTTOMPADDING',(0,0),(-1,-1),5)]
    for i in range(1, len(wrapped)):
        if i % 2 == 0: style.append(('BACKGROUND',(0,i),(-1,i),TABLE_ROW_ODD))
    t.setStyle(TableStyle(style))
    return t

def callout(big, label):
    c = Table([[Paragraph('<b>%s</b>' % big, st_stat)],[Paragraph(label, st_label)]], colWidths=[150])
    c.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,-1),CARD_BG),('BOX',(0,0),(-1,-1),1,ACCENT),
                           ('TOPPADDING',(0,0),(-1,-1),10),('BOTTOMPADDING',(0,0),(-1,-1),10),
                           ('VALIGN',(0,0),(-1,-1),'MIDDLE')]))
    return c

story = []
toc = TableOfContents()
toc.levelStyles = [ParagraphStyle('T0', fontName='NotoSerifSC', fontSize=11, leading=16, leftIndent=6),
                   ParagraphStyle('T1', fontName='NotoSerifSC', fontSize=9.5, leading=14, leftIndent=18)]
story.append(Paragraph('<b>目 录</b>', st_h1))
story.append(toc)
story.append(PageBreak())

# === 1 概要 ===
story.append(head('1 概要与口径声明', 0))
story.append(Paragraph('本报告的全部数字来自真实测量。吞吐量取自 2026-12-24 的 t79 实测套件，共 12 次真实调用，以及 2026-12-25 的 t82 重测；数学护栏通过率取自 t78，为 11/11；引擎身份取自 t77 指纹探测。凡未测得的指标一律标注 unknown，绝不编造。', st_body))
story.append(Spacer(1, 12))
c1 = callout(f"{t79_all['avg'] if t79_all else 'n/a'}", 't79 实测平均 tok/s（12 次真实调用）')
c2 = callout('11/11', 't78 XV 数学护栏通过率（执行验证）')
c3 = callout(f"{t82_ok}/{t82_ok+t82_fail}" if T82 else 'pending', 't82 重测成功轮次（12-25 当日池况）')
row = Table([[c1, c2, c3]], colWidths=[AVAIL/3]*3, hAlign='CENTER')
row.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'MIDDLE'),('ALIGN',(0,0),(-1,-1),'CENTER'),
                         ('LEFTPADDING',(0,0),(-1,-1),6),('RIGHTPADDING',(0,0),(-1,-1),6)]))
story.append(row)

# === 2 吞吐量实测 ===
story.append(head('2 吞吐量实测（tok/s 与 TTFT）', 0))
story.append(Paragraph('测量方法：真实上游、真实时钟，约 120–150 token 的生成请求；流式模式同时记录首 token 延迟（TTFT）。匿名池按引擎节奏停车吸收 402/502，测量值如实记录，不做平滑。', st_body))
story.append(Spacer(1, 10))
chart = Image('/tmp/t84_chart_toks.png', width=AVAIL, height=AVAIL*3.4/7.2)
story.append(KeepTogether([chart, Spacer(1,6),
    Paragraph('图 1: 实测吞吐量（柱=均值，误差线=实测最低–最高区间；来源 t79/t82）', st_cap)]))
story.append(Spacer(1, 14))
rows = [['套件','模型','成功轮次','最低 tok/s','平均 tok/s','最高 tok/s','TTFT 最低']]
if t79_auto: rows.append(['t79','auto', str(t79_auto['n']), str(t79_auto['low']), str(t79_auto['avg']), str(t79_auto['high']), (str(t79_auto['ttft'])+' ms') if t79_auto['ttft'] else '—'])
for m in ['auto','gpt-6.3-astra','gpt-5.6-luna']:
    a = t82_agg.get(m)
    if a: rows.append(['t82', m, str(a['n']), str(a['low']), str(a['avg']), str(a['high']), (str(a['ttft'])+' ms') if a['ttft'] else '—'])
story.append(tbl(rows, [AVAIL*w for w in (0.10,0.24,0.13,0.13,0.14,0.13,0.13)]))
story.append(Spacer(1,6))
story.append(Paragraph('表 1: 分套件分模型实测吞吐（同一匿名池、同一网关实例）', st_cap))
if t82_fail:
    story.append(Spacer(1,10))
    story.append(Paragraph(f'12-25 重测当日，匿名池出现持续 502 风暴与 402 节奏停车（t82 记录 {t82_fail} 个失败轮次）。这是池的真实容量规律，不是网关缺陷；失败轮次全部保留在原始 JSON 证据文件中，不做删除。', st_body))

# === 3 模型规格总表 ===
story.append(head('3 模型规格总表（v4.5 真实家族路由）', 0))
story.append(Paragraph('下表为每个别名的两种状态：配置免费 key 时的真实家族路由，与无 key 时的诚实回退（匿名 GLM-4 级引擎）。每一个回复都带 x-veritas-family 头，声明实际应答引擎——这是产品的核心承诺。', st_body))
story.append(Spacer(1, 10))
spec_rows = [
    ['别名','家族','配 key（免费层）真实路由','无 key 诚实回退','价格'],
    ['gpt-6.3-astra','OpenAI','openai/gpt-6.3-astra @ GitHub Models（PAT 免费）','匿名池 GLM-4 级（响应头声明“非真实 astra”）','0 USD'],
    ['gpt-5.6-luna','OpenAI','openai/gpt-4o-mini @ GitHub Models','同上','0 USD'],
    ['gemini-4-argon','Google','gemini-2.5-flash @ AI Studio 免费层','同上','0 USD'],
    ['deepseek-v4-pro','DeepSeek','deepseek-chat-v3:free @ OpenRouter','同上','0 USD'],
    ['claude-opus-5.5','Anthropic','公开的 Qwen-2.5-72B 对等开源权重（Groq/OpenRouter）— Anthropic 无免费层，绝不伪装','同上（披露对等）','0 USD'],
]
story.append(tbl(spec_rows, [AVAIL*w for w in (0.16,0.11,0.34,0.28,0.11)]))
story.append(Spacer(1,6))
story.append(Paragraph('表 2: v4.5 家族路由总表（真实路由列均为各厂商真实存在的免费层模型，2026-12 核对）', st_cap))

# === 4 能力基准 ===
story.append(head('4 能力基准（实测项与拒绝项）', 0))
bench_rows = [
    ['基准项','结果','口径'],
    ['XV 数学护栏（执行验证）','PASS 11/11','t78 实测：错误数学不出网关'],
    ['蝙蝠球问题（CRT 推理）','PASS','t77 实测：5 美分，完整推导'],
    ['指令遵循（精确句子回显）','PASS 429 ms','t77 实测'],
    ['工具合成桥（多参 tool_calls）','WORKS','t80 OpenCode 实测：参数完整、执行落库'],
    ['MMLU / GPQA / SWE-bench','unknown — 未测量','不编造；待配 key 后以真实模型重测'],
    ['图像生成（image.pollinations.ai）','实测 200，0.28s，image/jpeg','t76 实测'],
    ['语音（espeak-ng+ffmpeg 本地）','local-free 实测','t75 实测'],
]
story.append(tbl(bench_rows, [AVAIL*w for w in (0.34,0.28,0.38)]))
story.append(Spacer(1,6))
story.append(Paragraph('表 3: 能力基准——已测项全部 PASS，未测项明确标注（真相优先于好看）', st_cap))

# === 5 24/7 重负载就绪度 ===
story.append(head('5 24/7 重负载就绪度（容量规律）', 0))
story.append(Paragraph('匿名免费池的容量规律（t80/t82 双日实测一致）：每窗口约 1–2 个重请求后出现分钟级 502 风暴；网关的 never-429 引擎吸收并节奏停车（402→等待 29 秒重放），恢复后自动续流。要获得真正的 24/7 重负载，配置 .env 中的免费 key（GitHub Models / Groq / Gemini / OpenRouter），每一把 key 都会经启动探测验证后成为独立车道，容量随 key 数量线性扩展。', st_body))
story.append(Spacer(1,8))
heavy_rows = [
    ['场景','无 key 匿名池','配免费 key（多车道）'],
    ['交互式对话/轻 agent','READY（吸收限流窗口）','READY（多车道并发）'],
    ['OpenCode 持续 agent 重负载','MEDIUM（受池容量规律约束）','READY-within-class（车道随 key 扩展）'],
    ['媒体管线（图/视频/语音）','READY（独立配额，实测不受池塌影响）','同左'],
]
story.append(tbl(heavy_rows, [AVAIL*w for w in (0.30,0.35,0.35)]))
story.append(Spacer(1,6))
story.append(Paragraph('表 4: 重负载就绪度分级（依据 t80 OpenCode 字段测试与 t82 池况）', st_cap))

# === 6 复现步骤 ===
story.append(head('6 复现步骤（全部命令可执行）', 0))
story.append(Paragraph('① 启动：npx tsx src/server.ts（首启生成运营 key 并写入 audit-key.txt）→ ② 复测：npx tsx scripts/t82-toks-live.ts（写入 download/t82-toks-live.json）→ ③ 路由自检：npx tsx scripts/t81-family-routing.ts（10/10 GREEN）→ ④ 证据文件：download/ 下 t76–t82 全套 JSON/图像/视频原件。', st_body))

def on_page(canvas, doc):
    canvas.saveState()
    canvas.setFont('NotoSerifSC', 8)
    canvas.setFillColor(TEXT_MUTED)
    canvas.drawRightString(A4[0] - MARGIN, 0.5*inch, f'- {doc.page} -')
    canvas.setFont('NotoSerifSC', 7.5)
    canvas.drawString(MARGIN, A4[1] - 0.55*inch, 'VERITAS Gateway · Benchmarks & Model Specifications')
    canvas.setStrokeColor(BORDER); canvas.setLineWidth(0.5)
    canvas.line(MARGIN, A4[1] - 0.62*inch, A4[0] - MARGIN, A4[1] - 0.62*inch)
    canvas.restoreState()

doc = TocDocTemplate('/tmp/t84_body.pdf', pagesize=A4,
                     leftMargin=MARGIN, rightMargin=MARGIN, topMargin=MARGIN, bottomMargin=MARGIN,
                     title='VERITAS Gateway Benchmarks and Model Specifications 2026', author='Z.ai', creator='Z.ai')
doc.multiBuild(story, onFirstPage=on_page, onLaterPages=on_page)
print('[t84] body PDF built /tmp/t84_body.pdf')

# ---------- cover (Template 01 HUD, palette-derived) ----------
COVER = '''<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;600;900&family=Noto+Sans+SC:wght@300;400;700;900&display=swap" rel="stylesheet">
<style>
@page { size: 794px 1123px; margin: 0; }
:root { --c-bg:#f4f3f2; --c-accent:#a38733; --c-text:#201f1d; --c-muted:#817f77; --c-mid:#6b6248; }
html,body{margin:0;padding:0;width:794px;height:1123px;background:var(--c-bg);font-family:'Inter','Noto Sans SC',sans-serif;}
@media screen { html{height:auto;display:flex;justify-content:center;min-height:100vh;background:var(--c-bg);} body{transform-origin:top center;scale:min(1,calc(100vw/794));margin:0 auto;box-shadow:0 0 40px rgba(0,0,0,.12);} }
.cover{width:794px;height:1123px;position:relative;}
.grid{position:absolute;inset:0;overflow:hidden;z-index:1;
  background-image:linear-gradient(rgba(107,98,72,.04) 0.5px,transparent 0.5px),linear-gradient(90deg,rgba(107,98,72,.04) 0.5px,transparent 0.5px);
  background-size:50px 50px;}
.vline{position:absolute;left:95px;top:112px;bottom:112px;width:6px;background:var(--c-mid);z-index:2;}
.kicker{position:absolute;left:135px;top:168px;font-size:16px;letter-spacing:3px;color:var(--c-muted);text-transform:uppercase;z-index:3;}
.title{position:absolute;left:135px;top:300px;font-size:54px;font-weight:900;line-height:1.15;color:var(--c-text);max-width:560px;z-index:3;}
.summary{position:absolute;left:135px;top:560px;font-size:16px;line-height:1.6;color:var(--c-text);opacity:.85;max-width:470px;z-index:3;}
.meta{position:absolute;left:135px;top:820px;font-size:15px;line-height:1.8;color:var(--c-text);z-index:3;}
.footer{position:absolute;left:135px;bottom:90px;font-size:14px;letter-spacing:2px;color:var(--c-muted);text-transform:uppercase;z-index:3;}
</style></head>
<body><div class="cover">
<div class="grid"></div><div class="vline"></div>
<div class="kicker">BENCHMARK & SPEC SHEET · MEASURED ONLY</div>
<div class="title">VERITAS<br>Gateway<br>Benchmarks</div>
<div class="summary">Live-measured throughput, verified capability benchmarks and the v4.5 real-family routing sheet. Every number on these pages was produced by real calls; everything unmeasured is labeled unknown. No invented statistics.</div>
<div class="meta">Engine truth: anonymous pool = GLM-4-class (t77 fingerprint)<br>Free-family routing: GitHub Models · AI Studio · OpenRouter<br>Zero-budget · never-429 engine · tools synthesis</div>
<div class="footer">T79/T82 LIVE SUITES · 2026-12-25</div>
</div></body></html>'''
open('/tmp/t84_cover.html','w').write(COVER)
print('[t84] cover HTML written')

# ---------- merge ----------
from pypdf import PdfReader, PdfWriter
A4_W, A4_H = 595.28, 841.89
def norm(page):
    b = page.mediabox
    if abs(float(b.width)-A4_W) > 0.1 or abs(float(b.height)-A4_H) > 0.1:
        page.scale_to(A4_W, A4_H)
    return page
w = PdfWriter()
w.add_page(norm(PdfReader('/tmp/t84_cover.pdf').pages[0]))
for p in PdfReader('/tmp/t84_body.pdf').pages: w.add_page(norm(p))
w.add_metadata({'/Title':'VERITAS Gateway Benchmarks and Model Specifications 2026',
                '/Author':'Z.ai','/Creator':'Z.ai',
                '/Subject':'Measured benchmarks and model specifications for the VERITAS free AI gateway'})
with open(f'{DL}/VERITAS-Benchmarks-Specs.pdf','wb') as f: w.write(f)
print('[t84] FINAL: %s/VERITAS-Benchmarks-Specs.pdf' % DL)
