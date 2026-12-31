"""把組織者手冊 PDF 轉成文字手冊加附圖。上架前在管理者的電腦執行，帶場時不需要。

文字型頁面直接取出文字；掃描頁才使用 OCR，並產生校對清單。
"""
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

DPI = 200
RADICALS = dict(zip('⻆⻓⻛⻔⻅⻢⻋⻚⻝⻩⻘⻜⻥⻦⻬⻰⻄⺠⻙⻉⻤⻣', '角长风门见马车页食黄青飞鱼鸟齐龙西民韦贝鬼骨'))
NUMBERED = re.compile(r'^[1-9]\d?(\.\d{1,2}){1,2}\s+[^\d\s.,，、]')
CHAPTER = re.compile(r'^(第\s*[0-9一二三四五六七八九十百]+\s*[章幕回案輪轮節节部]|序章|序幕|尾聲|尾声|終章|终章)')
SECTION = re.compile(r'^[一二三四五六七八九十]+、')
SENTENCE_END = re.compile(r'[，。；、？！…,;?!]$')
CONTENTS = re.compile(r'[.…·•]{4,}\s*\d*$')
DOUBTFUL = 0.85  # OCR 信心低於此值就列入校對清單


def clean(text):
    """部分 PDF 會把常用字存成外觀相同的部首字元，換回一般文字。"""
    return ''.join(unicodedata.normalize('NFKC', c) if '\u2f00' <= c <= '\u2fdf' else RADICALS.get(c, c) for c in text)


class Line:
    def __init__(self, page, x0, x1, top, bottom, size, parts, ocr=False):
        self.page, self.x0, self.x1, self.top, self.bottom = page, x0, x1, top, bottom
        self.size, self.parts, self.ocr = size, parts, ocr  # parts: [(文字, 是否粗體)]

    @property
    def text(self):
        return re.sub(r'\s+', ' ', ''.join(t for t, _ in self.parts)).strip()


# ---------- 版面 ----------
def merge_boxes(boxes, gap=3):
    """合併重疊或相鄰的圖片；有些 PDF 會把一張圖切成數百條。"""
    boxes = [list(b) for b in boxes]
    merged = True
    while merged:
        merged = False
        result = []
        for box in boxes:
            for other in result:
                if box[0] <= other[2] + gap and other[0] <= box[2] + gap and box[1] <= other[3] + gap and other[1] <= box[3] + gap:
                    other[:] = [min(box[0], other[0]), min(box[1], other[1]), max(box[2], other[2]), max(box[3], other[3])]
                    merged = True
                    break
            else:
                result.append(box)
        boxes = result
    return [tuple(b) for b in boxes]


def inside(line, box):
    x, y = (line.x0 + line.x1) / 2, (line.top + line.bottom) / 2
    return box[0] <= x <= box[2] and box[1] <= y <= box[3]


def drop_margins(lines, heights):
    """移除頁碼，以及在多頁重複出現的頁首、頁尾。"""
    pages = defaultdict(set)
    for line in lines:
        pages[line.text].add(line.page)
    repeated = max(3, len(heights) * 0.1)

    def keep(line):
        height = heights[line.page]
        margin = line.top < height * 0.08 or line.bottom > height * 0.92
        return not (margin and (re.fullmatch(r'[-—\s\d/]+', line.text) or len(pages[line.text]) > repeated))
    return [line for line in lines if line.text and keep(line)]


def heading_level(line, body, right):
    text = line.text
    if not 2 <= len(text) <= 48 or not re.search(r'[^\W\d_]', text):
        return 0
    ratio = line.size / body
    # OCR 量到的字級不精準，改用「沒有寫滿整行」來排除內文
    short = line.x1 < right - 3 * body
    if NUMBERED.match(text) and not re.search(r'[，。；、,;]$', text) and (ratio > 0.95 or line.ocr) and (short or not line.ocr):
        return text.split()[0].count('.') + 1
    if SENTENCE_END.search(text):
        return 0
    larger = short and len(text) <= 30 if line.ocr else ratio > 1.08
    if CHAPTER.match(text) and larger:
        return 1
    if SECTION.match(text) and larger:
        return 2
    if (1.6 if line.ocr else 1.3) <= ratio < 4 and len(text) <= 30:
        return 1
    return 0


def styled(parts):
    merged = []
    for text, bold in parts:
        bold = bold and bool(text.strip())
        if merged and (merged[-1][1] == bold or not text.strip()):
            merged[-1][0] += text
        else:
            merged.append([text, bold])
    out = ''
    for text, bold in merged:
        text = re.sub(r'\s+', ' ', text)
        if bold and '*' not in text:
            out += re.sub(r'^(\s*)(.*?)(\s*)$', r'\1**\2**\3', text)
        else:
            out += text
    return out.strip()


def compose(items, body):
    """items 依閱讀順序排列，內容為 Line 或圖片檔名，回傳文字手冊內容。"""
    lines = [i for i in items if isinstance(i, Line)]
    normal = [l for l in lines if abs(l.size - body) < body * 0.25]
    left = Counter(round(l.x0 / 4) * 4 for l in normal).most_common(1)[0][0] if normal else 0
    ends = sorted(l.x1 for l in normal)
    right = ends[int(len(ends) * 0.9)] if ends else 0
    blocks, paragraph, previous = [], [], None

    def flush():
        nonlocal paragraph
        if paragraph:
            plain = ''.join(t for t, _ in paragraph).strip()
            # 主持人要念的台詞常整段粗體，改用引言標示比較好讀
            spoken = re.match(r'DM\s*[：:]', plain)
            blocks.append('> ' + styled([(t, False) for t, _ in paragraph]) if spoken else styled(paragraph))
            paragraph = []

    for item in items:
        if not isinstance(item, Line):
            flush()
            blocks.append(f'[圖：{item}]')
            previous = None
            continue
        if CONTENTS.search(item.text) or re.fullmatch(r'目\s*[录錄次]', item.text):
            continue
        level = heading_level(item, body, right)
        if level:
            flush()
            blocks.append('#' * level + ' ' + item.text)
            previous = None
            continue
        if previous:
            unit = body
            ended = previous.x1 < right - 2 * unit
            hanging = previous.x0 > left + 0.8 * unit  # 「第一、」這類凸排，後面幾行縮得更多
            indented = item.x0 > previous.x0 + 0.8 * unit and not hanging
            spaced = item.page == previous.page and item.top - previous.bottom > 1.6 * unit
            if ended or indented or spaced or abs(item.size - previous.size) > body * 0.3:
                flush()
        # 換行處若是兩個英文單字就補空格，中文直接相連
        if paragraph and re.search(r'[A-Za-z0-9,.]$', paragraph[-1][0]) and re.match(r'[A-Za-z]', item.text):
            paragraph.append((' ', False))
        paragraph.extend(item.parts)
        previous = item
    flush()
    return '\n\n'.join(b for b in blocks if b) + '\n'


# ---------- 文字頁 ----------
def text_lines(page, number):
    chars = sorted((c for c in page.chars if c['upright'] and c['matrix'][1] == 0), key=lambda c: (c['bottom'], c['x0']))
    rows = []
    for char in chars:
        row = rows[-1] if rows else None
        if row and abs(row[-1]['bottom'] - char['bottom']) < char['size'] * 0.35:
            row.append(char)
        else:
            rows.append([char])
    lines = []
    for row in rows:
        row.sort(key=lambda c: c['x0'])
        parts, last = [], None
        for char in row:
            text = clean(char['text'])
            if last and char['x0'] - last['x1'] > char['size'] * 0.8 and text.strip():
                parts.append((' ', False))
            parts.append((text, bool(re.search('bold|black|heavy', char['fontname'], re.I))))
            last = char
        seen = [c for c in row if c['text'].strip()]
        if seen:
            size = Counter(round(c['size'], 1) for c in seen).most_common(1)[0][0]
            lines.append(Line(number, seen[0]['x0'], seen[-1]['x1'], min(c['top'] for c in seen), max(c['bottom'] for c in seen), size, parts))
    return lines


def text_figures(page):
    area = page.width * page.height
    images = [(max(0, i['x0']), max(0, i['top']), min(page.width, i['x1']), min(page.height, i['bottom'])) for i in page.images]
    tables = [t.bbox for t in page.find_tables() if len(t.rows) >= 2 and max(len(r.cells) for r in t.rows) >= 2]
    boxes = merge_boxes([b for b in images + tables if b[2] > b[0] and b[3] > b[1]])
    return [b for b in boxes if b[2] - b[0] > 40 and b[3] - b[1] > 40 and (b[2] - b[0]) * (b[3] - b[1]) < area * 0.9]


# ---------- 掃描頁 ----------
class Scanner:
    engine = None

    def read(self, image, number, scale):
        import numpy as np
        if self.engine is None:
            import logging
            from rapidocr import RapidOCR
            print('  載入文字辨識…')
            self.engine = RapidOCR()
            logging.getLogger('RapidOCR').setLevel(logging.ERROR)
        pixels = np.asarray(image.convert('RGB'))[:, :, ::-1]
        result = self.engine(pixels)
        lines = []
        for box, text, score in zip(result.boxes if result.boxes is not None else [], result.txts or [], result.scores or []):
            xs, ys = [p[0] / scale for p in box], [p[1] / scale for p in box]
            if (max(ys) - min(ys)) > 3 * (max(xs) - min(xs)) and len(text) > 1:
                continue
            text = re.sub(r'^([1-9]\d?(?:\.\d{1,2}){1,2})(?=[A-Za-z\u4e00-\u9fff])', r'\1 ', text)  # 編號後的空格常被漏掉
            line = Line(number, min(xs), max(xs), min(ys), max(ys), (max(ys) - min(ys)) * 0.8, [(text, False)], ocr=True)
            line.score = score
            lines.append(line)
        lines.sort(key=lambda l: (l.top + l.bottom) / 2)
        rows = []
        for line in lines:  # 同一行被切成幾段時，依左右順序接回
            if rows and abs((rows[-1].top + rows[-1].bottom) - (line.top + line.bottom)) < line.size * 0.8:
                first, second = sorted((rows[-1], line), key=lambda l: l.x0)
                row = Line(number, first.x0, second.x1, min(first.top, second.top), max(first.bottom, second.bottom), max(first.size, second.size), first.parts + [(' ', False)] + second.parts, ocr=True)
                row.score = min(first.score, second.score)
                rows[-1] = row
            else:
                rows.append(line)
        figures = self.figures(pixels, rows, scale)
        rows = [r for r in rows if not any(inside(r, f) for f in figures)]
        doubts = [(number, r.text) for r in rows if r.score < DOUBTFUL]
        return rows, figures, doubts

    @staticmethod
    def figures(pixels, lines, scale):
        """文字以外還有大片墨色的區域就是附圖。"""
        import cv2
        gray = cv2.cvtColor(pixels, cv2.COLOR_BGR2GRAY)
        ink = (gray < 200).astype('uint8')
        for l in lines:
            ink[int(max(0, l.top - 2) * scale):int((l.bottom + 2) * scale), int(max(0, l.x0 - 2) * scale):int((l.x1 + 2) * scale)] = 0
        ink = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2)))
        marks = ink
        size = int(12 * scale)
        ink = cv2.dilate(ink, cv2.getStructuringElement(cv2.MORPH_RECT, (size, size)))
        height, width = gray.shape
        contours, _ = cv2.findContours(ink, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes = [cv2.boundingRect(c) for c in contours]
        boxes = [(x, y, x + w, y + h) for x, y, w, h in boxes if w > width * 0.12 and h > height * 0.06]
        found = []
        for x0, y0, x1, y1 in merge_boxes(boxes, 0):
            # 只有外框的文字方塊仍當成文字：框線以內除了文字幾乎沒有墨色
            edge = size * 2
            inner = marks[y0 + edge:y1 - edge, x0 + edge:x1 - edge]
            box = (x0 / scale, y0 / scale, x1 / scale, y1 / scale)
            words = sum(len(l.text) for l in lines if inside(l, box))
            if not (words >= 40 and inner.size and inner.mean() < 0.003):
                found.append(box)
        return found


# ---------- 主流程 ----------
def output_dir(pdf):
    base = pdf.with_suffix('')
    target, n = base, 2
    while target.exists():  # 不覆蓋已經校對過的內容
        target = base.with_name(f'{base.name} ({n})')
        n += 1
    return target


def convert(pdf, target=None):
    import pdfplumber
    pdf = Path(pdf)
    target = Path(target) if target else output_dir(pdf)
    images = target / 'images'
    name = pdf.stem.strip()
    scale = DPI / 72
    pages, heights, doubts, scanned = {}, {}, [], []
    scanner = Scanner()
    with pdfplumber.open(pdf) as document:
        total = len(document.pages)
        for folder in ('manual', 'images', 'bgm', 'sfx'):
            (target / folder).mkdir(parents=True, exist_ok=True)
        for number, page in enumerate(document.pages, 1):
            print(f'\r  第 {number} / {total} 頁', end='', flush=True)
            heights[number] = page.height
            lines = text_lines(page, number)
            picture = None
            covered = sum((i['x1'] - i['x0']) * (i['bottom'] - i['top']) for i in page.images) > page.width * page.height * 0.5
            if sum(len(l.text) for l in lines) < 20 and (covered or not lines and (page.images or page.curves)):
                picture = page.to_image(resolution=DPI).original
                lines, figures, uncertain = scanner.read(picture, number, scale)
                if sum(len(l.text) for l in lines) < 40:  # 封面或整頁圖片
                    lines, figures = [], [(0, 0, page.width, page.height)]
                else:
                    scanned.append(number)
                    doubts += uncertain
            else:
                figures = text_figures(page)
                lines = [l for l in lines if not any(inside(l, f) for f in figures)]
            entries = [(l.top, l) for l in lines]
            for index, box in enumerate(sorted(figures, key=lambda b: (round(b[1] / 20), b[0])), 1):
                picture = picture or page.to_image(resolution=DPI).original
                file = f'{name}-p{number:03d}-{index}.jpg'
                crop = picture.crop(tuple(int(v * scale) for v in box)).convert('RGB')
                crop.thumbnail((1600, 1600))
                crop.save(images / file, quality=82)
                entries.append((box[1], file))
            pages[number] = [e for _, e in sorted(entries, key=lambda e: e[0])]
            page.close()
    print()
    kept = set(map(id, drop_margins([e for p in pages.values() for e in p if isinstance(e, Line)], heights)))
    items = [e for n in sorted(pages) for e in pages[n] if not isinstance(e, Line) or id(e) in kept]
    sizes = Counter()
    for line in items:
        if isinstance(line, Line):
            sizes[round(line.size, 0 if line.ocr else 1)] += len(line.text)
    text = compose(items, sizes.most_common(1)[0][0] if sizes else 10)
    (target / 'manual' / f'{name}.txt').write_text(text, encoding='utf-8')
    report = [f'{pdf.name} 轉檔結果', f'共 {len(pages)} 頁，附圖 {sum(1 for i in items if isinstance(i, str))} 張', '']
    if scanned:
        report += ['以下頁面使用文字辨識（OCR），請對照原稿校對，特別是人名、時間和數字：', '、'.join(map(str, scanned)), '',
                   '注意：罕見字（例如人名「瑠美」的「瑠」）可能整個漏掉，而且不會列在下面。請先搜尋每個角色的名字確認。', '']
        report += ['辨識較沒把握的文字：', *(f'第 {n} 頁：{t}' for n, t in doubts)] if doubts else ['沒有信心特別低的文字，但仍建議抽查。']
    else:
        report += ['文字直接取自 PDF，沒有使用文字辨識。請大致檢查分段、表格與附圖位置。']
    (target / '校對清單.txt').write_text('\n'.join(report) + '\n', encoding='utf-8')
    return target, scanned, doubts


def main(paths):
    if not paths:
        paths = [input('請把 PDF 拖到這個視窗，再按 Enter：').strip().strip('"')]
    failed = False
    for value in paths:
        pdf = Path(value)
        print(f'\n轉換：{pdf.name}')
        try:
            if pdf.suffix.lower() != '.pdf' or not pdf.is_file():
                raise ValueError('請選擇 PDF 檔案')
            target, scanned, doubts = convert(pdf)
            print(f'  完成：{target}')
            print(f'  {len(scanned)} 頁使用文字辨識，{len(doubts)} 處需要優先校對。詳見「校對清單.txt」。' if scanned else '  文字直接取自 PDF，不需要文字辨識。')
        except Exception as error:  # 一份失敗時繼續處理下一份
            failed = True
            print(f'\n  轉換失敗：{error}')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
