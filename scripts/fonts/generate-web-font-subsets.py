#!/usr/bin/env python3
"""生成浏览器用的 Web 字体分片（woff2 + unicode-range）。

口径（issue #148，唯一口径）：
- 产物是「全 cmap 覆盖的分片」，不是「按页面语料裁剪的子集」；字频只决定分桶顺序，
  不排除任何字形，所有分片 unicode-range 的并集等于源字体 cmap；
- 只处理 HarmonyOS Sans SC 三个字重与 Telegraph 两个字体；
- `chill-jinshu-song-wide-bold` 在 #127 因 format 14 cmap 不合法已删除对应 woff2，
  本脚本收到该字体作为输入时直接报错退出，不生成任何产物；
- 原始 TTF/OTF 保持原位供服务端 resvg / opentype.js 使用，本脚本只读不写源字体。

生成物：
- apps/web/app/fonts/generated/<family>/<weight>/<chunk>.woff2
- apps/web/app/fonts/generated/manifest.json
- apps/web/app/styles/05-fonts.generated.css
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import shutil
import sys
import tempfile
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

REPO_ROOT = Path(__file__).resolve().parents[2]
FONT_OUT_DIR = Path("apps/web/app/fonts/generated")
CSS_OUT_PATH = Path("apps/web/app/styles/05-fonts.generated.css")

BUCKET_SIZE = 300
# 对外口径是「单分片 ≤120KB」，内控再压一档留安全余量（≈8%），避免压线分片。
MAX_CHUNK_BYTES = 110 * 1024
MAX_TOTAL_RATIO = 0.6

# #127 的缺陷来源：Chill 的 woff2 的 format 14 cmap 不合法，禁止重新进入本管线。
FORBIDDEN_FONT_MARKERS = ("chill-jinshu-song",)

FAMILIES = [
    {
        "slug": "harmony-sans-sc",
        "family": "HarmonyOS Sans SC",
        "weights": [
            {
                "weight": "400",
                "slug": "400",
                "source": "apps/web/app/fonts/harmonyos-sans/HarmonyOS_Sans_SC_Regular.ttf",
            },
            {
                "weight": "500 600",
                "slug": "500-600",
                "source": "apps/web/app/fonts/harmonyos-sans/HarmonyOS_Sans_SC_Medium.ttf",
            },
            {
                "weight": "700 900",
                "slug": "700-900",
                "source": "apps/web/app/fonts/harmonyos-sans/HarmonyOS_Sans_SC_Bold.ttf",
            },
        ],
    },
    {
        "slug": "telegraph-handwriting",
        "family": "Telegraph Handwriting",
        "weights": [
            {
                "weight": "400",
                "slug": "400",
                "source": "apps/web/public/fonts/telegraph/telegraph-handwriting.ttf",
            },
        ],
    },
    {
        "slug": "telegraph-dot-matrix",
        "family": "Telegraph Dot Matrix",
        "weights": [
            {
                "weight": "400",
                "slug": "400",
                "source": "apps/web/public/fonts/telegraph/telegraph-dot-matrix.otf",
            },
        ],
    },
]

# core 分片：ASCII、拉丁扩展、数字、中英文标点、货币符号与全角形式。
CORE_RANGES = (
    (0x0020, 0x007E),
    (0x00A0, 0x017F),
    (0x2000, 0x206F),
    (0x20A0, 0x20CF),
    (0x3000, 0x303F),
    (0xFF00, 0xFFEF),
)

CJK_RANGES = (
    (0x3400, 0x4DBF),
    (0x4E00, 0x9FFF),
    (0xF900, 0xFAFF),
    (0x20000, 0x3FFFF),
)

CORPUS_GLOBS = (
    ("apps/web", ("**/*.ts", "**/*.tsx", "**/*.css")),
    ("packages", ("**/*.ts",)),
    ("docs", ("**/*.md",)),
    ("", ("README.md", "DESIGN.md", "CHANGELOG.md")),
)
CORPUS_SKIP_DIRS = {"node_modules", ".next", ".next-dev-logs", ".git", ".yct-data", "dist"}


def in_ranges(code_point: int, ranges) -> bool:
    return any(start <= code_point <= end for start, end in ranges)


def is_generated_output(path: Path) -> bool:
    try:
        relative = path.relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return False
    return relative == CSS_OUT_PATH.as_posix() or relative.startswith(f"{FONT_OUT_DIR.as_posix()}/")


def is_cjk(code_point: int) -> bool:
    return in_ranges(code_point, CJK_RANGES)


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def assert_whitelisted(source_path: str) -> Path:
    lowered = source_path.lower()
    for marker in FORBIDDEN_FONT_MARKERS:
        if marker in lowered:
            raise SystemExit(
                f"拒绝生成 {source_path}：{marker} 的 woff2 在 #127 因 format 14 cmap 不合法已删除，"
                "本管线不允许再产出或引用它。Chill 继续由 10-base.css 加载原始 OTF。"
            )
    whitelist = {
        weight["source"] for family in FAMILIES for weight in family["weights"]
    }
    if source_path not in whitelist:
        raise SystemExit(f"拒绝生成 {source_path}：不在 HarmonyOS / Telegraph 白名单内。")
    path = REPO_ROOT / source_path
    if not path.exists():
        raise SystemExit(f"源字体不存在：{source_path}")
    return path


def build_corpus_frequency() -> dict[int, int]:
    frequency: dict[int, int] = {}
    files = 0
    characters = 0
    for base, patterns in CORPUS_GLOBS:
        root = REPO_ROOT / base if base else REPO_ROOT
        for pattern in patterns:
            for path in root.glob(pattern):
                if not path.is_file():
                    continue
                if CORPUS_SKIP_DIRS & set(path.parts):
                    continue
                # 生成物自己不能进语料：否则每次重跑都会把上一版 CSS 注释/清单里的字算进来，
                # 造成 --check 永远报漂移（生成物 → 语料 → 生成物的自引用）。
                if is_generated_output(path):
                    continue
                try:
                    text = path.read_text(encoding="utf-8")
                except (UnicodeDecodeError, OSError):
                    continue
                files += 1
                for character in text:
                    code_point = ord(character)
                    if not is_cjk(code_point):
                        continue
                    characters += 1
                    frequency[code_point] = frequency.get(code_point, 0) + 1
    return frequency, files, characters


def read_cmap_codepoints(font_path: Path) -> list[int]:
    font = TTFont(str(font_path), lazy=True)
    try:
        cmap = font.getBestCmap() or {}
    finally:
        font.close()
    return sorted(code_point for code_point in cmap if code_point > 0)


def format_unicode_range(code_points: list[int]) -> str:
    ranges: list[str] = []
    start = previous = code_points[0]
    for code_point in code_points[1:]:
        if code_point == previous + 1:
            previous = code_point
            continue
        ranges.append(f"U+{start:X}" if start == previous else f"U+{start:X}-{previous:X}")
        start = previous = code_point
    ranges.append(f"U+{start:X}" if start == previous else f"U+{start:X}-{previous:X}")
    return ", ".join(ranges)


def partition_codepoints(code_points: list[int], frequency: dict[int, int]):
    core = [code_point for code_point in code_points if in_ranges(code_point, CORE_RANGES)]
    cjk = [code_point for code_point in code_points if is_cjk(code_point)]
    assigned = set(core) | set(cjk)
    extra = [code_point for code_point in code_points if code_point not in assigned]
    # 字频只决定分桶顺序与边界：高频字进前面的桶，桶内再按码点升序压缩 unicode-range。
    cjk.sort(key=lambda code_point: (-frequency.get(code_point, 0), code_point))
    groups: list[tuple[str, list[int]]] = []
    if core:
        groups.append(("core", sorted(core)))
    for index in range(0, len(cjk), BUCKET_SIZE):
        groups.append((f"cjk-{index // BUCKET_SIZE + 1:03d}", sorted(cjk[index : index + BUCKET_SIZE])))
    for index in range(0, len(extra), BUCKET_SIZE):
        groups.append((f"extra-{index // BUCKET_SIZE + 1:03d}", sorted(extra[index : index + BUCKET_SIZE])))
    return groups


def subset_to_woff2(font_path: Path, code_points: list[int]) -> bytes:
    options = subset.Options()
    options.flavor = "woff2"
    options.name_IDs = ["*"]
    options.name_legacy = True
    options.name_languages = ["*"]
    # 不刷新 head.modified：否则每次生成的分片字节都不同，--check 永远报漂移。
    options.recalc_timestamp = False
    font = subset.load_font(str(font_path), options)
    try:
        subsetter = subset.Subsetter(options=options)
        subsetter.populate(unicodes=code_points)
        subsetter.subset(font)
        buffer = io.BytesIO()
        subset.save_font(font, buffer, options)
        return buffer.getvalue()
    finally:
        font.close()


def pack_chunks(font_path: Path, groups, warnings: list[str]):
    """按 nominal 桶生成 woff2；超 120KB 的桶对半拆开，保证单分片体积上限。"""
    packed: list[tuple[str, list[int], bytes]] = []
    queue = list(groups)
    while queue:
        name, code_points = queue.pop(0)
        data = subset_to_woff2(font_path, code_points)
        if len(data) > MAX_CHUNK_BYTES and len(code_points) > 1:
            middle = len(code_points) // 2
            queue.insert(0, (f"{name}b", code_points[middle:]))
            queue.insert(0, (f"{name}a", code_points[:middle]))
            continue
        if len(data) > MAX_CHUNK_BYTES:
            raise SystemExit(
                f"{font_path.name} 的单字分片仍为 {len(data)} 字节，超过 {MAX_CHUNK_BYTES} 字节上限。"
            )
        if len(data) > MAX_CHUNK_BYTES * 0.9:
            warnings.append(f"{name} 体积 {len(data)} 字节，接近 {MAX_CHUNK_BYTES} 字节上限。")
        packed.append((name, code_points, data))
    return packed


def build_css(manifest: dict) -> str:
    lines = [
        "/* 由 scripts/fonts/generate-web-font-subsets.py 生成，请勿手改。 */",
        "/* HarmonyOS / Telegraph 全 cmap 分片：每条 @font-face 只声明一个 woff2 与一个 unicode-range。 */",
        "/* Chill 不进入本文件，继续由 10-base.css 加载原始 OTF（#127 的 woff2 已删除）。 */",
        "/* 预算口径：本文件只负责 HarmonyOS / Telegraph 生成分片；Material Symbols（312,308B）与 Chill 原 OTF 另计，不进 850KB 单项指标。 */",
        "",
    ]
    for family in manifest["families"]:
        for weight in family["weights"]:
            for chunk in weight["chunks"]:
                lines.extend(
                    [
                        "@font-face {",
                        f"  font-family: '{family['family']}';",
                        f"  src: url('../fonts/generated/{chunk['file']}') format('woff2');",
                        "  font-display: swap;",
                        "  font-style: normal;",
                        f"  font-weight: {weight['weight']};",
                        f"  unicode-range: {chunk['unicodeRange']};",
                        "}",
                        "",
                    ]
                )
    return "\n".join(lines)


def generate(output_root: Path) -> dict:
    frequency, corpus_files, corpus_characters = build_corpus_frequency()
    warnings: list[str] = []
    if corpus_files == 0:
        raise SystemExit("没有扫描到语料文件，无法按字频分桶。")

    generated_root = output_root / FONT_OUT_DIR
    if generated_root.exists():
        shutil.rmtree(generated_root)

    manifest = {
        "version": 1,
        "generator": "scripts/fonts/generate-web-font-subsets.py",
        "coverage": "full-cmap",
        "bucketSize": BUCKET_SIZE,
        "maxChunkBytes": MAX_CHUNK_BYTES,
        "corpus": {
            "files": corpus_files,
            "characters": corpus_characters,
            "uniqueCjk": len(frequency),
        },
        "families": [],
        "totals": {},
    }
    source_total = 0
    chunk_total = 0
    chunk_count = 0

    for family in FAMILIES:
        family_entry = {"slug": family["slug"], "family": family["family"], "weights": []}
        for weight in family["weights"]:
            font_path = assert_whitelisted(weight["source"])
            code_points = read_cmap_codepoints(font_path)
            if not code_points:
                raise SystemExit(f"{weight['source']} 没有可用 cmap，无法分片。")
            groups = partition_codepoints(code_points, frequency)
            packed = pack_chunks(font_path, groups, warnings)
            chunk_entries = []
            weight_bytes = 0
            for index, (chunk_name, chunk_code_points, data) in enumerate(packed, start=1):
                file_name = f"{family['slug']}/{weight['slug']}/{chunk_name}.woff2"
                target = generated_root / file_name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                weight_bytes += len(data)
                chunk_count += 1
                chunk_entries.append(
                    {
                        "file": file_name,
                        "name": f"{chunk_name}-{index}",
                        "unicodeRange": format_unicode_range(chunk_code_points),
                        "codepoints": len(chunk_code_points),
                        "bytes": len(data),
                        "sha256": hashlib.sha256(data).hexdigest(),
                    }
                )
            source_bytes = font_path.stat().st_size
            source_total += source_bytes
            chunk_total += weight_bytes
            family_entry["weights"].append(
                {
                    "weight": weight["weight"],
                    "slug": weight["slug"],
                    "source": {
                        "path": weight["source"],
                        "bytes": source_bytes,
                        "sha256": sha256_of(font_path),
                        "cmapCodepoints": len(code_points),
                    },
                    "bytes": weight_bytes,
                    "chunks": chunk_entries,
                }
            )
        manifest["families"].append(family_entry)

    manifest["totals"] = {
        "chunks": chunk_count,
        "bytes": chunk_total,
        "sourceBytes": source_total,
        "ratio": round(chunk_total / source_total, 4),
        "warnings": warnings,
    }

    (output_root / FONT_OUT_DIR).mkdir(parents=True, exist_ok=True)
    (output_root / FONT_OUT_DIR / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    css_path = output_root / CSS_OUT_PATH
    css_path.parent.mkdir(parents=True, exist_ok=True)
    css_path.write_text(build_css(manifest), encoding="utf-8")

    if manifest["totals"]["ratio"] > MAX_TOTAL_RATIO:
        raise SystemExit(
            f"分片总体积占源字体 {manifest['totals']['ratio']:.1%}，超过 {MAX_TOTAL_RATIO:.0%} 上限。"
        )
    return manifest


def collect_tree(root: Path) -> dict[str, bytes]:
    tree: dict[str, bytes] = {}
    for path in sorted(root.rglob("*")):
        if path.is_file():
            tree[str(path.relative_to(root)).replace("\\", "/")] = path.read_bytes()
    return tree


def run_check() -> int:
    committed_fonts = REPO_ROOT / FONT_OUT_DIR
    committed_css = REPO_ROOT / CSS_OUT_PATH
    if not committed_fonts.exists() or not committed_css.exists():
        print("缺少生成物，请先运行 pnpm fonts:web:sync。", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory(prefix="yct-font-check-") as temp_dir:
        temp_root = Path(temp_dir)
        generate(temp_root)
        expected = collect_tree(temp_root / FONT_OUT_DIR)
        expected[str(CSS_OUT_PATH)] = (temp_root / CSS_OUT_PATH).read_bytes()
    actual = collect_tree(committed_fonts)
    if committed_css.exists():
        actual[str(CSS_OUT_PATH)] = committed_css.read_bytes()
    missing = sorted(set(expected) - set(actual))
    extra = sorted(set(actual) - set(expected))
    changed = sorted(path for path in set(expected) & set(actual) if expected[path] != actual[path])
    if missing or extra or changed:
        print("字体分片生成物与源字体/语料不一致：", file=sys.stderr)
        for path in missing[:10]:
            print(f"  缺少 {path}", file=sys.stderr)
        for path in extra[:10]:
            print(f"  多余 {path}", file=sys.stderr)
        for path in changed[:10]:
            print(f"  变更 {path}", file=sys.stderr)
        print("请运行 pnpm fonts:web:sync 后重新提交生成物。", file=sys.stderr)
        return 1
    print(f"字体分片生成物与源字体一致，共 {len(expected)} 个文件。")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="生成 HarmonyOS / Telegraph 的 woff2 全 cmap 分片")
    parser.add_argument("--check", action="store_true", help="只校验生成物是否与源字体一致，不写文件")
    args = parser.parse_args()
    if args.check:
        return run_check()
    manifest = generate(REPO_ROOT)
    totals = manifest["totals"]
    print(
        f"已生成 {totals['chunks']} 个 woff2 分片，共 {totals['bytes']} 字节，"
        f"占源字体 {totals['ratio']:.1%}。"
    )
    for warning in totals["warnings"]:
        print(f"警告：{warning}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
