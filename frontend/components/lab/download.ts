/* 성적서를 그대로 그림으로 떠서 PDF(A4)·JPG 파일로 내려받는다.
   기관 의뢰처처럼 계정이 없는 곳에 메일로 보낼 때 쓴다. 라이브러리는 누를 때만 불러온다. */

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const SVG_PROPS = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "font-size", "font-weight", "opacity", "paint-order"];

const BLOCKS = ".lr-result, .fh-rhead, .fh-card, .lr-fb, .lr-opinion, .lr-foot, .pt-table tr, .cl-sec, .cl-table tr, .cl-head";

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 보이지 않는 틀(iframe)에 밝은 테마로 복사본을 만든다. 지금 화면의 테마·모양은 건드리지 않는다. */
async function stage(el: HTMLElement): Promise<{ copy: HTMLElement; close: () => void }> {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;left:-20000px;top:0;width:1500px;height:1200px;border:0;opacity:0;pointer-events:none;";
  document.body.appendChild(frame);
  const close = () => frame.remove();
  try {
    const doc = frame.contentDocument;
    if (!doc) throw new Error("frame");
    // 문서 형식을 적지 않으면 옛 방식(quirks)으로 그려 줄 높이가 달라진다
    doc.open();
    doc.write("<!DOCTYPE html><html><head></head><body></body></html>");
    doc.close();
    doc.documentElement.lang = document.documentElement.lang; // data-theme·data-palette는 옮기지 않는다 = 밝은 기본 테마
    doc.body.className = document.body.className;
    const loads: Promise<void>[] = [];
    document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>('link[rel="stylesheet"], style').forEach((n) => {
      const c = doc.importNode(n, true);
      if (c.nodeName === "LINK") {
        (c as HTMLLinkElement).href = (n as HTMLLinkElement).href;
        loads.push(new Promise((r) => { c.addEventListener("load", () => r()); c.addEventListener("error", () => r()); }));
      }
      doc.head.appendChild(c);
    });
    const still = doc.createElement("style");
    still.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
    doc.head.appendChild(still);
    // 바깥 요소의 class에 기대는 모양이 있어 껍데기만 같은 순서로 감싼다
    const copy = doc.importNode(el, true);
    copy.classList.add("lr-capturing");
    let top: HTMLElement = copy;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const shell = doc.importNode(a, false);
      shell.style.cssText = "display:block;position:static;width:auto;max-width:none;height:auto;max-height:none;overflow:visible;transform:none;";
      shell.appendChild(top);
      top = shell;
    }
    const imgs = [...copy.querySelectorAll("img")];
    imgs.forEach((m) => { m.loading = "eager"; });
    doc.body.appendChild(top);
    await Promise.race([Promise.all(loads), wait(8000)]);
    await Promise.race([Promise.all(imgs.map((m) => m.decode().catch(() => undefined))), wait(15000)]);
    await Promise.race([doc.fonts.ready, wait(4000)]);
    return { copy, close };
  } catch (e) {
    close();
    throw e;
  }
}

export async function downloadReport(src: HTMLElement, base: string, fmt: "pdf" | "jpg", onStep?: (done: number, all: number) => void): Promise<void> {
  const { toCanvas, getFontEmbedCSS } = await import("html-to-image");
  // 누적 검사를 아직 불러오는 중이면 기다린다 (빠진 채로 나가지 않게)
  for (let i = 0; i < 100 && src.querySelector("[data-loading]"); i++) await wait(150);
  if (src.querySelector("[data-loading]")) throw new Error("loading");
  const { copy: el, close } = await stage(src);
  const shots: { canvas: HTMLCanvasElement; starts: number[] }[] = [];
  const many = !!el.querySelector("[data-sheet]");
  try {
    const win = el.ownerDocument.defaultView ?? window;
    // 그림(svg) 안쪽 색은 CSS로 칠해서 그대로 뜨면 검게 나온다: 계산된 색을 직접 적어 둔다
    el.querySelectorAll<SVGElement>("svg *").forEach((n) => {
      const cs = win.getComputedStyle(n);
      const vals = SVG_PROPS.map((p) => [p, cs.getPropertyValue(p)] as const);
      vals.forEach(([p, v]) => n.style.setProperty(p, v));
    });
    // A4로 나눌 때 표·그림 가운데를 자르지 않게, 덩어리가 시작하는 높이를 적어 둔다
    // 긴 자료는 장(data-sheet)마다 따로 뜬다: 한 장으로 뜨면 그림이 너무 길어 브라우저 한도를 넘는다
    const sheets = many ? [...el.querySelectorAll<HTMLElement>("[data-sheet]")] : [el];
    const fontEmbedCSS = many ? await getFontEmbedCSS(el) : undefined;
    for (const s of sheets) {
      const top0 = s.getBoundingClientRect().top;
      const starts = [...s.querySelectorAll<HTMLElement>(BLOCKS)].filter((n) => !n.closest(".lr-noprint") && !n.previousElementSibling?.matches(".fh-key, .fh-rhead")).map((n) => (n.getBoundingClientRect().top - top0) * 2 - 8);
      const canvas = await toCanvas(s, {
        pixelRatio: 2,
        backgroundColor: "#ffffff",
        cacheBust: true,
        fontEmbedCSS,
        style: many ? { margin: "0" } : undefined,
        filter: (n) => !n.classList?.contains("lr-noprint"),
      });
      shots.push({ canvas, starts });
      onStep?.(shots.length, sheets.length);
    }
  } finally {
    close();
  }
  if (fmt === "jpg") {
    for (const [i, { canvas }] of shots.entries()) {
      const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.92));
      if (!blob) throw new Error("jpg");
      save(blob, shots.length > 1 ? `${base}_${i + 1}.jpg` : `${base}.jpg`);
      if (shots.length > 1) await wait(300);
    }
    return;
  }
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 10;
  const w = pageW - margin * 2;
  let page = 0;
  for (const { canvas, starts } of shots) {
    const pxPerMm = canvas.width / w;
    const sliceH = Math.floor((pageH - margin * 2) * pxPerMm);
    // 길면 A4 여러 장으로 자른다
    for (let y = 0; y < canvas.height; page++) {
      let h = Math.min(sliceH, canvas.height - y);
      if (y + h < canvas.height) {
        const cut = Math.max(0, ...starts.filter((s) => s > y + sliceH * 0.35 && s <= y + sliceH));
        if (cut) h = Math.floor(cut - y);
      }
      const part = document.createElement("canvas");
      part.width = canvas.width;
      part.height = h;
      const ctx = part.getContext("2d");
      if (!ctx) throw new Error("canvas");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, part.width, part.height);
      ctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
      if (page > 0) pdf.addPage();
      pdf.addImage(part.toDataURL("image/jpeg", 0.92), "JPEG", margin, margin, w, h / pxPerMm);
      y += h;
    }
  }
  if (many) {
    pdf.setFontSize(8);
    pdf.setTextColor(120);
    for (let i = 1; i <= page; i++) {
      pdf.setPage(i);
      pdf.text(`${i} / ${page}`, pageW / 2, pageH - 4.5, { align: "center" });
    }
  }
  save(pdf.output("blob"), `${base}.pdf`);
}
