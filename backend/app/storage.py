"""사진 저장소.

- 개발·단일 서버: 디스크 (STORAGE_DIR, 기본 backend/data/uploads). 저장소에 올라가지 않음.
- 운영(AWS): 같은 인터페이스로 S3 저장소를 붙일 예정 (STORAGE=s3).
- 사진 주소는 공개하지 않는다. 목록 API가 권한을 확인한 뒤 1시간짜리 서명 링크를 준다
  (<img>는 로그인 헤더를 못 보내므로 링크 자체에 서명을 담는다).
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import io
import os
import secrets
import time
from pathlib import Path

from PIL import ExifTags, Image, ImageOps

from .crypto import _keys

_DIR = Path(os.environ.get("STORAGE_DIR", Path(__file__).resolve().parent.parent / "data" / "uploads"))
MAX_SIDE = 2560  # 원본도 이 크기로 줄여 둔다 (휴대폰 사진 1장 약 1MB)
THUMB_SIDE = 480
LINK_SECONDS = 3600
MAX_UPLOAD_BYTES = 25 * 1024 * 1024


class LocalStorage:
    def __init__(self, root: Path):
        self._root = root

    @property
    def root(self) -> Path:
        from .demo_mode import is_demo

        if is_demo():  # 데모는 따로 된 파일 폴더 (app.demo_mode)
            return Path(os.environ.get("DEMO_STORAGE_DIR") or self._root.parent / "demo-uploads")
        return self._root

    def put(self, key: str, data: bytes) -> None:
        p = self.root / key
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)

    def get(self, key: str) -> bytes:
        return (self.root / key).read_bytes()

    def delete(self, key: str) -> None:
        (self.root / key).unlink(missing_ok=True)

    def purge(self, prefix: str, older_than: float | None = None) -> None:
        """prefix 폴더를 지운다. older_than(초)를 주면 그 아래 폴더 중 오래된 것만."""
        import shutil

        base = self.root / prefix
        if not base.exists():
            return
        if older_than is None:
            shutil.rmtree(base, ignore_errors=True)
            return
        cut = time.time() - older_than
        for d in base.iterdir():
            if d.is_dir() and d.stat().st_mtime < cut:
                shutil.rmtree(d, ignore_errors=True)


storage = LocalStorage(_DIR)


def _taken_at(img: Image.Image) -> dt.datetime | None:
    try:
        exif = img.getexif()
        sub = exif.get_ifd(ExifTags.IFD.Exif)
        raw = sub.get(ExifTags.Base.DateTimeOriginal) or exif.get(ExifTags.Base.DateTime)
        return dt.datetime.strptime(str(raw), "%Y:%m:%d %H:%M:%S") if raw else None
    except Exception:  # noqa: BLE001 — 촬영 정보가 없거나 깨진 사진도 받는다
        return None


def save_photo(case_id: int | str, data: bytes, folder: str = "cases") -> dict:
    """사진을 JPEG로 정리해 원본(최대 2560px)과 썸네일을 저장한다. 위치 정보 등 EXIF는 지운다."""
    if len(data) > MAX_UPLOAD_BYTES:
        raise ValueError("사진 한 장이 너무 큽니다 (25MB 이하)")
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except Exception as e:  # noqa: BLE001
        raise ValueError("사진 파일을 읽을 수 없습니다") from e
    taken = _taken_at(img)
    img = ImageOps.exif_transpose(img).convert("RGB")
    img.thumbnail((MAX_SIDE, MAX_SIDE))
    w, h = img.size
    stem = f"{folder}/{case_id}/{dt.date.today():%Y%m}/{secrets.token_hex(8)}"
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=88, optimize=True)
    storage.put(f"{stem}.jpg", buf.getvalue())
    th = img.copy()
    th.thumbnail((THUMB_SIDE, THUMB_SIDE))
    buf = io.BytesIO()
    th.save(buf, "JPEG", quality=80, optimize=True)
    storage.put(f"{stem}_t.jpg", buf.getvalue())
    return {"key": f"{stem}.jpg", "thumb_key": f"{stem}_t.jpg", "width": w, "height": h, "taken_at": taken,
            "sha256": hashlib.sha256(data).hexdigest()}


def _sig(photo_id: int | str, size: str, exp: int) -> str:
    from .demo_mode import sig_tag

    msg = f"{sig_tag()}{photo_id}:{size}:{exp}".encode()
    return hmac.new(_keys()[1], msg, hashlib.sha256).hexdigest()[:32]


def signed_visit_url(photo_id: int, size: str = "full") -> str:
    """방문 기록 사진 주소 (부검 사진과 번호가 겹치지 않게 서명에 'v' 를 붙인다)"""
    exp = int(time.time()) + LINK_SECONDS
    from .demo_mode import url_suffix

    return f"/api/consultations/visit-photos/{photo_id}/{size}?exp={exp}&sig={_sig(f'v{photo_id}', size, exp)}{url_suffix()}"


def check_visit_sig(photo_id: int, size: str, exp: int, sig: str) -> bool:
    return exp >= time.time() and hmac.compare_digest(_sig(f"v{photo_id}", size, exp), sig)


def signed_url(photo_id: int, size: str = "full") -> str:
    exp = int(time.time()) + LINK_SECONDS
    from .demo_mode import url_suffix

    return f"/api/photos/{photo_id}/{size}?exp={exp}&sig={_sig(photo_id, size, exp)}{url_suffix()}"


def check_sig(photo_id: int, size: str, exp: int, sig: str) -> bool:
    return exp >= time.time() and hmac.compare_digest(_sig(photo_id, size, exp), sig)


# ---------- 검사 성적서 이미지 (겔 사진·증폭 곡선) ----------

LAB_MAX_SIDE = 3000


def save_lab_image(submission_id: int | str, data: bytes) -> dict:
    """성적서 이미지를 저장한다. 겔·그래프는 글자와 선이 뭉개지지 않게 PNG로 두고(사진은 JPEG), 썸네일을 만든다."""
    if len(data) > MAX_UPLOAD_BYTES:
        raise ValueError("이미지 한 장이 너무 큽니다 (25MB 이하)")
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except Exception as e:  # noqa: BLE001 — EMF·WMF 등 읽을 수 없는 그림
        raise ValueError("이미지 파일을 읽을 수 없습니다 (PNG·JPEG·GIF·BMP)") from e
    photo = (img.format or "").upper() in ("JPEG", "MPO", "HEIF", "WEBP") and img.width * img.height > 1_500_000
    img = ImageOps.exif_transpose(img)
    img = img.convert("RGB") if photo or img.mode not in ("RGB", "RGBA", "L", "P") else img
    img.thumbnail((LAB_MAX_SIDE, LAB_MAX_SIDE))
    w, h = img.size
    stem = f"lab/{submission_id}/{secrets.token_hex(8)}"
    buf = io.BytesIO()
    if photo:
        img.save(buf, "JPEG", quality=90, optimize=True)
        key, mt = f"{stem}.jpg", "image/jpeg"
    else:
        img.save(buf, "PNG", optimize=True)
        key, mt = f"{stem}.png", "image/png"
    storage.put(key, buf.getvalue())
    th = img.convert("RGB")
    th.thumbnail((THUMB_SIDE, THUMB_SIDE))
    buf = io.BytesIO()
    th.save(buf, "JPEG", quality=82, optimize=True)
    storage.put(f"{stem}_t.jpg", buf.getvalue())
    return {"key": key, "thumb_key": f"{stem}_t.jpg", "width": w, "height": h, "media_type": mt}


def save_lab_file(name: str, data: bytes) -> str:
    """올린 성적서 원본 파일(엑셀)을 그대로 보관한다."""
    ext = os.path.splitext(name or "")[1].lower()[:8] or ".bin"
    key = f"lab/files/{dt.date.today():%Y%m}/{secrets.token_hex(10)}{ext}"
    storage.put(key, data)
    return key


def _lab_sig(img_id: int, size: str, exp: int) -> str:
    from .demo_mode import sig_tag

    return hmac.new(_keys()[1], f"{sig_tag()}lab:{img_id}:{size}:{exp}".encode(), hashlib.sha256).hexdigest()[:32]


def signed_lab_url(img_id: int, size: str = "full") -> str:
    exp = int(time.time()) + LINK_SECONDS
    from .demo_mode import url_suffix

    return f"/api/lab/images/{img_id}/{size}?exp={exp}&sig={_lab_sig(img_id, size, exp)}{url_suffix()}"


def check_lab_sig(img_id: int, size: str, exp: int, sig: str) -> bool:
    return exp >= time.time() and hmac.compare_digest(_lab_sig(img_id, size, exp), sig)
