// 手冊閱讀器：連續捲動，只繪製附近的頁面，離開後釋放記憶體（iPad 必要）。
import { el } from './connection.js';
import { findChapters } from './pdf-chapters.js';
import { decodeText, renderText } from './text.js';

const MAX_PIXELS = 5_000_000;
const PRELOAD_LIMIT = 150 * 1024 * 1024; // 更大的檔案只讀附近頁面，避免 iPad 記憶體不足
let pdfjs;
async function loadPdfjs() {
  pdfjs ??= await import('/pdfjs/legacy/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/legacy/build/pdf.worker.min.mjs';
  return pdfjs;
}

export class Viewer {
  constructor(root, onPage, onChapters) {
    this.onChapters = onChapters; // (章節清單, 目前章節的位置)
    this.root = root;
    this.onPage = onPage;
    this.zoom = 1;
    this.pages = [];
    this.current = null;
    root.addEventListener('scroll', () => this.track(), { passive: true });
    let timer;
    new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => this.layout(), 150); }).observe(root);
  }

  /** key 用來記錄閱讀位置，不同劇本的同名手冊要分開記。 */
  async open(file, { key, revision, force, library = {}, run } = {}) {
    if (file === this.file && !force) return;
    this.observer?.disconnect();
    for (const page of this.pages) this.release(page);
    this.task?.destroy();
    this.task = null;
    this.file = file;
    this.key = `pos:${key}`;
    const opening = this.opening = {};
    this.pages = [];
    this.current = null;
    this.text = null;
    this.chapters = [];
    this.onPage('');
    this.onChapters([], -1);
    if (!file) return this.message('請把手冊（PDF 或 TXT）放進劇本資料夾的 manual');
    this.message('載入中…');
    const url = `/media/manual/${encodeURIComponent(file)}?r=${revision}`;
    try {
      if (!/\.pdf$/i.test(file)) {
        const response = await fetch(url);
        if (!response.ok) throw new Error(response.statusText);
        const { root, headings } = renderText(decodeText(await response.arrayBuffer()), {
          tracks: library,
          run,
          imageUrl: (name) => {
            const match = library.images.find((i) => i.normalize().toLowerCase() === name.normalize().toLowerCase());
            return match && `/media/images/${encodeURIComponent(match)}?r=${revision}`;
          },
        });
        if (this.opening !== opening) return;
        this.root.replaceChildren(root);
        this.watchImages(root);
        this.text = { root };
        this.chapters = headings;
        this.current = Number(localStorage.getItem(this.key)) || 0; // 最上方的段落，縮放後位置仍正確
        this.layout();
        return;
      }
      const { getDocument } = await loadPdfjs();
      if (this.opening !== opening) return;
      const size = Number((await fetch(url, { method: 'HEAD' })).headers.get('Content-Length'));
      if (this.opening !== opening) return;
      // 目前的頁面優先，其餘在背景陸續載入，之後翻頁就不必等網路
      const task = getDocument({
        url, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/',
        isEvalSupported: false, disableStream: true, disableAutoFetch: !(size <= PRELOAD_LIMIT), rangeChunkSize: 262144,
      });
      this.task = task;
      const pdf = await task.promise;
      const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (this.opening !== opening) return;
      this.pdf = pdf;
      this.pages = Array.from({ length: pdf.numPages }, (_, i) => ({
        number: i + 1, width: first.width, height: first.height, box: el('div', { className: 'page' }),
      }));
      this.root.replaceChildren(...this.pages.map((p) => p.box));
      this.current = Math.min(pdf.numPages, Number(localStorage.getItem(this.key)) || 1);
      this.layout();
      await new Promise((resolve) => { setTimeout(resolve, 800); }); // 先讓目前頁面顯示出來
      const chapters = await findChapters(pdf, () => this.opening === opening).catch((error) => { console.error(error); return []; });
      if (this.opening !== opening) return;
      this.chapters = chapters;
      this.track();
    } catch (error) {
      if (this.opening !== opening) return;
      console.error(error);
      this.file = null; // 允許重新選擇同一份再試
      this.message(`無法開啟手冊：${error.message}`);
    }
  }

  /** 附圖捲到附近才載入；上方的圖載入後高度改變時，維持目前閱讀的位置。 */
  watchImages(root) {
    for (const image of root.querySelectorAll('img')) {
      const box = image.parentElement;
      box.style.minHeight = '12em';
      const before = () => box.offsetTop + box.offsetHeight <= this.root.scrollTop + this.root.offsetTop + 1;
      const resize = (change) => {
        const height = box.offsetHeight;
        const above = before();
        change();
        if (above) this.root.scrollTop += box.offsetHeight - height;
      };
      image.style.display = 'none';
      const url = image.src;
      image.removeAttribute('src');
      const observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        image.src = url;
      }, { root: this.root, rootMargin: '200% 0px' });
      observer.observe(box);
      image.onload = () => resize(() => { image.style.display = ''; box.style.minHeight = ''; });
      image.onerror = () => resize(() => { box.style.minHeight = ''; box.textContent = `（附圖無法顯示：${image.alt}）`; });
      image.onclick = () => {
        const dialog = el('dialog', { className: 'zoom' });
        dialog.append(el('img', { src: url, alt: image.alt }));
        dialog.onclick = () => dialog.close();
        dialog.onclose = () => dialog.remove();
        document.body.append(dialog);
        dialog.showModal();
      };
    }
  }

  message(text) {
    this.root.replaceChildren(el('p', { className: 'hint', textContent: text }));
  }

  zoomBy(factor) {
    this.zoom = Math.min(4, Math.max(0.5, this.zoom * factor));
    this.layout();
  }

  goToChapter({ page, top, index }) {
    if (this.text) return this.goTo(index);
    const { box } = this.pages[page - 1];
    this.root.scrollTop = box.offsetTop - this.root.offsetTop + top * box.offsetHeight;
    this.track();
  }

  goTo(index) {
    const blocks = this.text.root.children;
    const block = blocks[Math.min(index, blocks.length - 1)];
    if (block) this.root.scrollTop = block.offsetTop - this.root.offsetTop;
    this.track();
  }

  size(page) {
    const width = Math.max(100, this.root.clientWidth - 16) * this.zoom;
    page.box.style.width = `${width}px`;
    page.box.style.height = `${(width * page.height) / page.width}px`;
  }

  layout() {
    if (this.text) {
      this.text.root.style.fontSize = `${18 * this.zoom}px`;
      this.goTo(this.current);
      return;
    }
    if (!this.pages.length) return;
    this.observer?.disconnect();
    for (const page of this.pages) { this.release(page); this.size(page); }
    const target = this.pages[(this.current ?? 1) - 1].box;
    this.root.scrollTop = target.offsetTop - this.root.offsetTop;
    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const page = this.pages.find((p) => p.box === entry.target);
        if (!page) continue;
        if (entry.isIntersecting) this.render(page); else this.release(page);
      }
    }, { root: this.root, rootMargin: '150% 0px' });
    for (const page of this.pages) this.observer.observe(page.box);
    this.track();
  }

  async render(page) {
    if (page.job) return;
    const job = page.job = {};
    const pdf = this.pdf;
    try {
      const source = await pdf.getPage(page.number);
      if (page.job !== job) return;
      const base = source.getViewport({ scale: 1 });
      if (base.width !== page.width || base.height !== page.height) {
        // 頁面尺寸與第一頁不同：修正高度，並維持目前閱讀的位置
        const before = page.box.offsetHeight;
        const above = page.box.offsetTop + before <= this.root.scrollTop + this.root.offsetTop;
        Object.assign(page, { width: base.width, height: base.height });
        this.size(page);
        if (above) this.root.scrollTop += page.box.offsetHeight - before;
      }
      let scale = (page.box.clientWidth / base.width) * Math.min(2, devicePixelRatio || 1);
      scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (base.width * base.height)));
      const viewport = source.getViewport({ scale });
      const canvas = job.canvas = el('canvas', { width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
      job.task = source.render({ canvasContext: canvas.getContext('2d'), viewport });
      await job.task.promise;
      if (page.job === job) page.box.replaceChildren(canvas);
      source.cleanup();
    } catch (error) {
      if (page.job !== job) return; // 捲走後取消，屬正常情況
      console.error(error);
      page.job = null;
      page.box.textContent = `第 ${page.number} 頁無法顯示`;
    }
  }

  release(page) {
    const job = page.job;
    page.job = null;
    job?.task?.cancel();
    if (job?.canvas) job.canvas.width = job.canvas.height = 0; // Safari 需要歸零才會立即釋放
    page.box.replaceChildren();
  }

  track() {
    if (!this.file) return;
    if (this.text) {
      const blocks = this.text.root.children;
      const top = this.root.scrollTop + this.root.offsetTop + 1;
      let low = 0;
      let high = blocks.length - 1;
      while (low < high) { // 找出最後一個起點在畫面頂端以上的段落
        const middle = Math.ceil((low + high) / 2);
        if (blocks[middle].offsetTop <= top) low = middle; else high = middle - 1;
      }
      this.current = low;
      localStorage.setItem(this.key, low);
      this.onChapters(this.chapters, this.chapters.findLastIndex((h) => h.index <= low));
      const range = this.root.scrollHeight - this.root.clientHeight;
      this.onPage(`${range > 0 ? Math.round((this.root.scrollTop / range) * 100) : 100}%`);
      return;
    }
    if (!this.pages.length) return;
    const middle = this.root.scrollTop + this.root.offsetTop + this.root.clientHeight / 2;
    const page = this.pages.findLast((p) => p.box.offsetTop <= middle) ?? this.pages[0];
    this.current = page.number;
    this.onPage(`${page.number} / ${this.pages.length} 頁`);
    localStorage.setItem(this.key, page.number);
    const line = this.root.scrollTop + this.root.offsetTop + 40;
    this.onChapters(this.chapters, this.chapters.findLastIndex((h) => {
      const { box } = this.pages[h.page - 1];
      return box.offsetTop + h.top * box.offsetHeight <= line;
    }));
  }
}
