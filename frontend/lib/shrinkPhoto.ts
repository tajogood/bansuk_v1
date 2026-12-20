const MAX_SIDE = 2560;

/** 휴대폰 사진을 보내기 전에 줄인다 (보통 5~10MB → 1MB 안팎). 아이폰 HEIC도 JPEG로 바뀐다. */
export async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.type === "image/jpeg" && file.size < 2_500_000) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return await new Promise((res) => canvas.toBlob((b) => res(b ?? file), "image/jpeg", 0.88));
  } catch {
    return file; // 브라우저가 못 읽는 형식이면 원본 그대로 보내고 서버가 판단
  }
}
