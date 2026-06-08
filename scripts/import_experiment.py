#!/usr/bin/env python3
import json
import random
import re
import shutil
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET

try:
    from PIL import Image
except Exception:
    Image = None

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
IMAGE_DIR = DATA_DIR / "images"
PRIVATE_PATH = DATA_DIR / "experiment.private.json"
PUBLIC_PATH = DATA_DIR / "experiment.public.json"
REVIEWS_PATH = DATA_DIR / "reviews.json"

NS = {"a": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}

SCHEME_DEFS = {
    "A": {
        "name": "方案 A",
        "title": "模板提示词",
        "scenario": "系统模板配色",
        "complexity": "低",
        "validation": "基础模板是否足够",
        "strategy": "模板配色 / 提示词引导",
    },
    "B": {
        "name": "方案 B",
        "title": "模板提示词 + 参考图",
        "scenario": "系统模板增强",
        "complexity": "高",
        "validation": "参考图是否带来显著收益",
        "strategy": "模板配色 / 提示词 / 参考图引导",
    },
    "C": {
        "name": "方案 C",
        "title": "自定义色卡 + 提示词",
        "scenario": "自定义色卡",
        "complexity": "中",
        "validation": "色卡 + 提示词是否有效",
        "strategy": "自定义色卡 / 提示词引导",
    },
    "D": {
        "name": "方案 D",
        "title": "自定义色卡 + 简化提示",
        "scenario": "自定义色卡简化版",
        "complexity": "低",
        "validation": "仅传颜色值是否够用",
        "strategy": "自定义色卡 / 简化提示词",
    },
    "E": {
        "name": "方案 E",
        "title": "自由生成",
        "scenario": "无配色约束",
        "complexity": "最低",
        "validation": "模型默认表现是否可靠",
        "strategy": "自由生成",
    },
}

CRITERIA = [
    {
        "key": "unity",
        "label": "配色统一度",
        "weight": 25,
        "description": "画面是否有明确主色、辅助色、强调色；不同区域的颜色是否属于同一套视觉语言；有没有出现随机、割裂、拼贴感很强的颜色。",
    },
    {
        "key": "hierarchy",
        "label": "配色层级感",
        "weight": 20,
        "description": "颜色是否帮助用户快速理解主体、背景、重点内容和辅助说明；颜色是否建立了清晰的信息层级和阅读路径。",
    },
    {
        "key": "semantic",
        "label": "场景语义适配度",
        "weight": 20,
        "description": "配色是否符合当前场景的语义需求；不同场景需要不同的配色逻辑，如专业场景需稳重质感、流程场景需符合分级直觉、展示场景需温和亲和。",
    },
    {
        "key": "aesthetic",
        "label": "专业审美完成度",
        "weight": 20,
        "description": "配色是否具备专业感、产品展示感；是否避免廉价感、过曝、过饱和；是否有专业插图所需的克制感。",
    },
    {
        "key": "interference",
        "label": "配色干扰控制",
        "weight": 15,
        "description": "颜色是否对画面理解造成干扰；如颜色太多导致认知负担、高饱和颜色抢走注意力、背景色压过关键内容等。",
    },
]

QUICK_TAGS = [
    "表达有风险",
    "结构疑似错误",
    "关系有误",
    "逻辑有误",
    "文字影响判断",
    "构图影响判断",
    "标注混乱",
    "图片清晰度不足",
    "色彩过度抢眼",
    "色彩过于杂乱",
    "色彩风格不统一",
    "背景压过主体",
    "重点不突出",
    "场景感不匹配",
    "配色有误导风险",
    "最推荐上线",
    "适合做案例",
    "可接受但需优化",
    "不建议上线",
    "适合作为增强模式",
    "仅适合作为实验样例",
    "需要复测",
]


def col_index(cell_ref):
    letters = "".join(ch for ch in cell_ref if ch.isalpha())
    index = 0
    for ch in letters:
        index = index * 26 + ord(ch.upper()) - 64
    return index - 1


def read_xlsx(data):
    with zipfile.ZipFile(BytesIO(data)) as book:
        shared = []
        if "xl/sharedStrings.xml" in book.namelist():
            root = ET.fromstring(book.read("xl/sharedStrings.xml"))
            for item in root.findall("a:si", NS):
                shared.append("".join(text.text or "" for text in item.findall(".//a:t", NS)))

        sheet = ET.fromstring(book.read("xl/worksheets/sheet1.xml"))
        rows = []
        for row in sheet.findall(".//a:sheetData/a:row", NS):
            values = []
            last = -1
            for cell in row.findall("a:c", NS):
                idx = col_index(cell.attrib.get("r", "A1"))
                while last + 1 < idx:
                    values.append("")
                    last += 1
                cell_type = cell.attrib.get("t")
                value_node = cell.find("a:v", NS)
                value = "" if value_node is None else value_node.text or ""
                if cell_type == "s" and value:
                    value = shared[int(value)]
                elif cell_type == "inlineStr":
                    value = "".join(text.text or "" for text in cell.findall(".//a:t", NS))
                values.append(value)
                last = idx
            rows.append(values)

        if not rows:
            return []
        headers = rows[0]
        return [dict(zip(headers, row)) for row in rows[1:] if any(row)]


def get_scheme(name):
    for scheme in "ABCDE":
        if f"方案{scheme}" in name:
            return scheme
    return ""


def get_case_no(name):
    match = re.search(r"测试(\d+)", name)
    return int(match.group(1)) if match else None


def parse_float(value):
    try:
        return round(float(value), 1)
    except Exception:
        return None


def hex_colors(value):
    return re.findall(r"#[0-9A-Fa-f]{6}", value or "")


def image_extension(name):
    suffix = Path(name).suffix.lower()
    return suffix if suffix in [".png", ".jpg", ".jpeg", ".webp"] else ".png"


def save_web_image(raw_bytes, out_path):
    if Image is None:
        out_path.write_bytes(raw_bytes)
        return

    with Image.open(BytesIO(raw_bytes)) as image:
        image = image.convert("RGB")
        image.thumbnail((1800, 1125))
        image.save(out_path, "JPEG", quality=84, optimize=True, progressive=True)


def find_image_members(zip_file):
    members = {"by_name": {}, "by_case_scheme": {}}
    for name in zip_file.namelist():
        if name.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
            basename = Path(name).name
            members["by_name"][basename] = name
            key_match = re.search(r"(\d+).*([A-E])\.(?:png|jpe?g|webp)$", basename, re.IGNORECASE)
            if key_match:
                members["by_case_scheme"][(int(key_match.group(1)), key_match.group(2).upper())] = name
    return members


def normalize_record(row, source_name):
    expected = row.get("expected_image_name", "")
    return {
        **row,
        "_source": source_name,
        "_case": get_case_no(expected),
        "_scheme": get_scheme(expected),
    }


def merge_records(records):
    merged = {}
    for record in records:
        key = (record["_case"], record["_scheme"])
        if not key[0] or not key[1]:
            continue
        old = merged.get(key)
        old_success = old and old.get("status") == "success"
        new_success = record.get("status") == "success"
        if old is None or (new_success and not old_success) or (new_success == old_success and record.get("elapsed_seconds")):
            merged[key] = record
    return merged


def public_option(option):
    return {
        "id": option["id"],
        "blindLabel": option["blindLabel"],
        "imageUrl": option["imageUrl"],
        "elapsedSeconds": option["elapsedSeconds"],
        "palette": option["palette"],
        "paletteLabel": option["paletteLabel"],
        "status": option["status"],
        "model": option["model"],
        "aspectRatio": option["aspectRatio"],
        "imageSize": option["imageSize"],
    }


def main():
    if len(sys.argv) < 2:
        print("Usage: import_experiment.py <experiment.zip>", file=sys.stderr)
        sys.exit(2)

    zip_path = Path(sys.argv[1]).expanduser().resolve()
    if not zip_path.exists():
        print(f"Missing zip file: {zip_path}", file=sys.stderr)
        sys.exit(1)

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    IMAGE_DIR.mkdir(parents=True, exist_ok=True)

    records = []
    with zipfile.ZipFile(zip_path) as archive:
        image_members = find_image_members(archive)
        for name in archive.namelist():
            if name.lower().endswith(".xlsx"):
                records.extend(normalize_record(row, Path(name).name) for row in read_xlsx(archive.read(name)))

        merged = merge_records(records)
        if len(merged) != 50:
            print(f"Expected 50 merged records, found {len(merged)}", file=sys.stderr)
            sys.exit(1)

        cases = []
        randomizer = random.Random("blind-review-v1")
        for case_no in sorted({case for case, _ in merged.keys()}):
            case_records = {scheme: merged[(case_no, scheme)] for scheme in "ABCDE"}
            schemes = list("ABCDE")
            randomizer.shuffle(schemes)

            prompt = case_records["A"].get("user_query", "")
            template = next((case_records[s].get("modal", "") for s in "ABCDE" if case_records[s].get("modal")), "")
            target_colors = next((hex_colors(case_records[s].get("color", "")) for s in ["C", "D"] if hex_colors(case_records[s].get("color", ""))), [])
            options = []

            for index, scheme in enumerate(schemes, start=1):
                record = case_records[scheme]
                expected_name = record.get("expected_image_name", "")
                member_name = image_members["by_name"].get(expected_name) or image_members["by_case_scheme"].get((case_no, scheme))
                if not member_name:
                    print(f"Missing image in zip: {expected_name}", file=sys.stderr)
                    sys.exit(1)

                image_name = f"case-{case_no:02d}-option-{index:02d}.jpg"
                image_path = IMAGE_DIR / image_name
                save_web_image(archive.read(member_name), image_path)

                colors = hex_colors(record.get("color", ""))
                palette_label = "自定义色卡" if colors else record.get("modal", "") or "默认配色"
                option = {
                    "id": f"case-{case_no:02d}-option-{index:02d}",
                    "blindLabel": f"方案 {index}",
                    "scheme": scheme,
                    "schemeName": SCHEME_DEFS[scheme]["name"],
                    "schemeTitle": SCHEME_DEFS[scheme]["title"],
                    "strategy": SCHEME_DEFS[scheme]["strategy"],
                    "imageUrl": f"/data/images/{image_name}",
                    "sourceImageName": expected_name,
                    "elapsedSeconds": parse_float(record.get("elapsed_seconds")),
                    "palette": colors,
                    "paletteLabel": palette_label,
                    "status": record.get("status", ""),
                    "model": record.get("model", ""),
                    "aspectRatio": record.get("aspect_ratio", ""),
                    "imageSize": record.get("image_size", ""),
                    "promptTokens": parse_float(record.get("prompt_token_count")),
                    "candidateTokens": parse_float(record.get("candidates_token_count")),
                }
                options.append(option)

            cases.append({
                "id": f"case-{case_no:02d}",
                "caseNo": case_no,
                "title": f"用例 {case_no}",
                "prompt": prompt,
                "template": template,
                "targetPalette": target_colors,
                "options": options,
            })

    private_payload = {
        "name": "AI图像生成盲测评审平台",
        "version": 1,
        "importedAt": datetime.now(timezone.utc).isoformat(),
        "sourceZip": zip_path.name,
        "purpose": "支持团队对五种 AI 图像生成策略进行看图、盲评、评分、留言和结论导出。",
        "schemes": SCHEME_DEFS,
        "criteria": CRITERIA,
        "quickTags": QUICK_TAGS,
        "cases": cases,
    }
    public_payload = {
        **{key: private_payload[key] for key in ["name", "version", "importedAt", "sourceZip", "purpose", "criteria", "quickTags"]},
        "schemes": SCHEME_DEFS,
        "cases": [{**case, "options": [public_option(option) for option in case["options"]]} for case in cases],
    }

    PRIVATE_PATH.write_text(json.dumps(private_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    PUBLIC_PATH.write_text(json.dumps(public_payload, ensure_ascii=False, indent=2), encoding="utf-8")
    if not REVIEWS_PATH.exists():
        REVIEWS_PATH.write_text(json.dumps({"version": 1, "reviews": []}, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps({
        "ok": True,
        "cases": len(cases),
        "options": sum(len(case["options"]) for case in cases),
        "images": len(list(IMAGE_DIR.glob("*.jpg"))),
        "dataDir": str(DATA_DIR),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
