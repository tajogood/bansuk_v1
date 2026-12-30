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

const BLOCKS = ".lr-result, .fh-rhead, .fh-card, .lr-fb, .lr-opinion, .lr-foot, .pt-table tr";

export async function downloadReport(el: HTMLElement, base: string, fmt: "pdf" | "jpg"): Promise<void> {
  const { toCanvas } = await import("html-to-image");
  // 누적 검사를 아직 불러오는 중이면 기다린다 (빠진 채로 나가지 않게)
  for (let i = 0; i < 100 && el.querySelector("[data-loading]"); i++) await new Promise((r) => setTimeout(r, 150));
  if (el.querySelector("[data-loading]")) throw new Error("loading");
  // 화면 테마와 상관없이 흰 바탕 인쇄용 모양으로 (어두운 테마면 잠깐 밝게 바꿔 뜬다)
  const html = document.documentElement;
  const theme = html.dataset.theme;
  const palette = html.dataset.palette;
  delete html.dataset.theme;
  delete html.dataset.palette;
  el.classList.add("lr-capturing");
  // 그림(svg) 안쪽 색은 CSS로 칠해서 그대로 뜨면 검게 나온다: 계산된 색을 잠깐 직접 적어 둔다
  const svgKeep: [SVGElement, string | null][] = [];
  el.querySelectorAll<SVGElement>("svg *").forEach((n) => {
    const cs = getComputedStyle(n);
    svgKeep.push([n, n.getAttribute("style")]);
    for (const p of SVG_PROPS) n.style.setProperty(p, cs.getPropertyValue(p));
  });
  // A4로 나눌 때 표·그림 가운데를 자르지 않게, 덩어리가 시작하는 높이를 적어 둔다
  const top0 = el.getBoundingClientRect().top;
  const starts = [...el.querySelectorAll<HTMLElement>(BLOCKS)].filter((n) => !n.closest(".lr-noprint") && !n.previousElementSibling?.matches(".fh-key, .fh-rhead")).map((n) => (n.getBoundingClientRect().top - top0) * 2 - 8);
  let canvas: HTMLCanvasElement;
  try {
    canvas = await toCanvas(el, {
      pixelRatio: 2,
      backgroundColor: "#ffffff",
      cacheBust: true,
      filter: (n) => !(n instanceof HTMLElement && n.classList.contains("lr-noprint")),
    });
  } finally {
    svgKeep.forEach(([n, v]) => (v === null ? n.removeAttribute("style") : n.setAttribute("style", v)));
    el.classList.remove("lr-capturing");
    if (theme) html.dataset.theme = theme;
    if (palette) html.dataset.palette = palette;
  }
  if (fmt === "jpg") {
    const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.92));
    if (!blob) throw new Error("jpg");
    save(blob, `${base}.jpg`);
    return;
  }
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 10;
  const w = pageW - margin * 2;
  const pxPerMm = canvas.width / w;
  const sliceH = Math.floor((pageH - margin * 2) * pxPerMm);
  // 길면 A4 여러 장으로 자른다
  for (let y = 0, page = 0; y < canvas.height; page++) {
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
  save(pdf.output("blob"), `${base}.pdf`);
}
