# -*- coding: utf-8 -*-
"""从 IELTS Vocabulary 7298.epub 抽取词条，生成词卡应用数据。

输入: EPUB 解压目录 (OEBPS) + word-atlas.json
输出: <app>/data/*.json
"""
import json
import os
import re
import sys
import zipfile
import tempfile
import shutil
import html
import glob

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EPUB = os.path.join(APP, "source", "IELTS Vocabulary 7298.epub")
ATLAS = os.path.join(APP, "source", "word-atlas.json")
DATA = os.path.join(APP, "data")


def clean(s):
    if s is None:
        return ""
    s = re.sub(r"<br\s*/?>", " ", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    s = s.replace("\u00a0", " ")
    return re.sub(r"\s+", " ", s).strip()


def extract_to_tmp():
    tmp = os.path.join(tempfile.gettempdir(), "ielts_epub_build")
    if os.path.isdir(tmp):
        shutil.rmtree(tmp)
    os.makedirs(tmp)
    with zipfile.ZipFile(EPUB) as z:
        z.extractall(tmp)
    return tmp


def parse_entries(xhtml_path):
    s = open(xhtml_path, encoding="utf-8").read()
    out = []
    for m in re.finditer(r'<div class="entry" id="(e\d+)">(.*?)\n</div>', s, re.S):
        eid, body = m.group(1), m.group(2)
        hw = re.search(r'<h3 class="hw"><span class="idx">(\d+)</span>(.*?)(?:<span class="hw-pos">(.*?)</span>)?</h3>', body, re.S)
        if not hw:
            continue
        idx = hw.group(1)
        word = clean(hw.group(2))
        pos = clean(hw.group(3) or "")
        uk = re.search(r'<span class="uk"><span class="tag">UK</span>(.*?)</span>', body, re.S)
        us = re.search(r'<span class="us"><span class="tag">US</span>(.*?)</span>', body, re.S)
        badge = re.search(r'<span class="badge">(.*?)<span class="sep">\|</span>(.*?)</span>', body, re.S)
        cefr = clean(badge.group(1)) if badge else ""
        topic_zh = clean(badge.group(2)) if badge else ""

        senses = [(clean(p), clean(z)) for p, z in re.findall(
            r'<p class="sense"><span class="pos">(.*?)</span><span class="zh">(.*?)</span></p>', body, re.S)]
        defs = [clean(d) for d in re.findall(r'<p class="def">(.*?)</p>', body, re.S)]
        meaning = []
        for i, (p, z) in enumerate(senses):
            meaning.append({"pos": p, "zh": z, "en": defs[i] if i < len(defs) else ""})

        ex = [{"en": clean(a), "zh": clean(b)} for a, b in re.findall(
            r'<li><span class="ex-en">(.*?)</span><br\s*/?><span class="ex-zh">(.*?)</span></li>', body, re.S)]
        col = [{"en": clean(a), "zh": clean(b)} for a, b in re.findall(
            r'<li><b>(.*?)</b>\s*[\u3000\s]+(.*?)</li>', body, re.S)]
        fam = re.search(r'<p class="fam">(.*?)</p>', body, re.S)
        extra = re.search(r'<p class="extra">(.*?)</p>', body, re.S)
        tip = re.search(r'<p class="tip">(.*?)</p>', body, re.S)
        note = re.search(r'<p class="note">(.*?)</p>', body, re.S)

        syn, ant = [], []
        if extra:
            t = clean(extra.group(1))
            ms = re.search(r"近义：(.*?)(?:[\u3000\s]*反义：(.*))?$", t)
            if ms:
                syn = [x.strip() for x in re.split(r"[、,，;；]", ms.group(1) or "") if x.strip()]
                ant = [x.strip() for x in re.split(r"[、,，;；]", ms.group(2) or "") if x.strip()]
            else:
                syn = [x.strip() for x in re.split(r"[、,，;；]", t) if x.strip()]

        out.append({
            "eid": eid,
            "n": int(idx),
            "w": word,
            "pos": pos,
            "uk": clean(uk.group(1)) if uk else "",
            "us": clean(us.group(1)) if us else "",
            "cefr": cefr,
            "topic": topic_zh,
            "senses": meaning,
            "ex": ex,
            "col": col,
            "fam": clean(fam.group(1)) if fam else "",
            "tip": clean(tip.group(1)) if tip else "",
            "note": clean(note.group(1)) if note else "",
            "syn": syn,
            "ant": ant,
        })
    return out


def main():
    root = extract_to_tmp()
    oebps = os.path.join(root, "OEBPS")

    # ---- 主题中文名 -> slug（取自主题索引页）----
    slug_by_topic = {}
    topic_meta = {}
    for p in sorted(glob.glob(os.path.join(oebps, "t*.xhtml"))):
        s = open(p, encoding="utf-8").read()
        h1 = re.search(r'<h1 class="chapter">主题索引 · (.*?)</h1>', s)
        cnt = re.search(r'<p class="topic-count">(.*?)[（(](.*?)[）)]\s*·\s*共\s*(\d+)\s*词', s)
        if h1 and cnt:
            zh = clean(h1.group(1))
            slug = clean(cnt.group(1))
            total = int(cnt.group(3))
            slug_by_topic[zh] = slug
            topic_meta[zh] = {"zh": zh, "slug": slug, "file": os.path.basename(p), "count": total}

    # ---- 章节 ----
    chapters = []
    all_entries = []
    chap_files = sorted(
        [p for p in glob.glob(os.path.join(oebps, "c*.xhtml"))
         if re.match(r"c\d+-\d+\.xhtml$", os.path.basename(p))],
        key=lambda p: (int(re.search(r"c(\d+)-", os.path.basename(p)).group(1)),
                       int(re.search(r"-(\d+)\.xhtml", os.path.basename(p)).group(1)))
    )
    for p in chap_files:
        m = re.search(r"c(\d+)-(\d+)\.xhtml", os.path.basename(p))
        cnum = int(m.group(1))
        if not chapters or chapters[-1]["num"] != cnum:
            s = open(p, encoding="utf-8").read()
            h1 = re.search(r'<h1 class="chapter">(.*?)</h1>', s)
            lead = re.search(r'<p class="chap-lead">(.*?)</p>', s, re.S)
            title = clean(h1.group(1)) if h1 else ""
            level = re.search(r"([ABC][12])\s*$", title)
            chapters.append({
                "num": cnum,
                "id": "c%d" % cnum,
                "title": title,
                "level": level.group(1) if level else "",
                "lead": clean(lead.group(1)) if lead else "",
                "pages": [],
                "count": 0,
            })
        chapters[-1]["pages"].append(os.path.basename(p))
        entries = parse_entries(p)
        for e in entries:
            e["ch"] = cnum
            e["topicSlug"] = slug_by_topic.get(e["topic"], "")
        chapters[-1]["count"] += len(entries)
        all_entries.extend(entries)

    # ---- 用 word-atlas.json 补齐 JSON 侧字段 ----
    atlas = json.load(open(ATLAS, encoding="utf-8"))
    by_word = {}
    for a in atlas:
        by_word.setdefault(a["w"].strip().lower(), a)

    miss = 0
    for e in all_entries:
        a = by_word.get(e["w"].strip().lower())
        if a:
            if not e["syn"] and a.get("syn"):
                e["syn"] = a["syn"]
            if not e["ant"] and a.get("ant"):
                e["ant"] = a["ant"]
            if not e["note"] and a.get("note"):
                e["note"] = a["note"]
        else:
            miss += 1

    # ---- 写入 cards ----
    os.makedirs(os.path.join(DATA, "cards"), exist_ok=True)
    pos_in_ch = {}
    for e in all_entries:
        c = e["ch"]
        e["i"] = pos_in_ch.get(c, 0)
        pos_in_ch[c] = e["i"] + 1
        e["key"] = ("c%d:%d" % (c, e["i"]))

    for ch in chapters:
        items = [e for e in all_entries if e["ch"] == ch["num"]]
        with open(os.path.join(DATA, "cards", ch["id"] + ".json"), "w", encoding="utf-8") as f:
            json.dump(items, f, ensure_ascii=False, separators=(",", ":"))

    # ---- 轻量索引（用于查词 / 主题索引 / 搜索）----
    index = {}
    dup = 0
    for e in all_entries:
        k = e["w"].strip().lower()
        if k in index:
            dup += 1
            continue
        index[k] = {
            "c": e["ch"],
            "i": e["i"],
            "w": e["w"],
            "p": e["pos"],
            "z": e["senses"][0]["zh"] if e["senses"] else "",
            "l": e["cefr"],
            "u": e["uk"],
            "t": e["topicSlug"],
        }
    with open(os.path.join(DATA, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, separators=(",", ":"))

    # ---- 主题词表（按字母序）----
    topics = []
    for zh, meta in sorted(topic_meta.items(), key=lambda kv: -kv[1]["count"]):
        words = [e["w"] for e in all_entries if e["topic"] == zh]
        words.sort(key=lambda w: (w.lower(), w))
        topics.append({"slug": meta["slug"], "zh": zh, "count": meta["count"], "words": words})

    meta = {
        "book": "IELTS Vocabulary 7298",
        "chapters": [{"num": c["num"], "id": c["id"], "title": c["title"], "level": c["level"],
                      "lead": c["lead"], "count": c["count"]} for c in chapters],
        "topics": topics,
        "total": len(all_entries),
    }
    with open(os.path.join(DATA, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"))

    print("entries:", len(all_entries), "chapters:", [(c["id"], c["count"]) for c in chapters])
    print("index:", len(index), "dup:", dup, "atlas-miss:", miss, "topics:", len(topics))
    for f in ["meta.json", "index.json"] + ["cards/c%d.json" % c["num"] for c in chapters]:
        print(" ", f, os.path.getsize(os.path.join(DATA, f)) // 1024, "KB")


if __name__ == "__main__":
    main()
