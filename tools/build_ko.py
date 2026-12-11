#!/usr/bin/env python3
"""export의 영문 문구에 한국어 번역을 붙여 data/ko.js (window.POE2_KO) 를 만든다.

사용법:
    python tools/build_ko.py <export 폴더> [--missing <출력 json>]

번역 출처 (tools/i18n/ 폴더):
    official-*.json   공식 한국어 문구에서 뽑은 사전 (extract_official_ko.py 로 생성)
    manual-*.json     공식 문구가 아직 없는 항목을 직접 번역한 것 → 화면에 "비공식 번역"으로 표시된다

같은 문구가 양쪽에 있으면 공식 사전이 이긴다. 파일이 여럿이면 이름순으로 나중 것이 앞선 것을 덮는다.
--missing 을 주면 어느 사전에도 없는 문구 목록을 json으로 내보낸다(번역 작업용).
"""
import glob
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ko_common import fill_template, segments, to_template  # noqa: E402

UNRELEASED_ASC = re.compile(r"^(Marauder|Templar)\d")


def load_dicts(pattern):
    merged = {"names": {}, "lines": {}, "templates": {}, "flavour": {}, "skills": {}, "tags": {}, "emotions": {}}
    for path in sorted(glob.glob(pattern)):
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        for key in merged:
            merged[key].update(data.get(key) or {})
    return merged


def hidden_ascendancies(export):
    """뷰어가 보여 주지 않는 전직(이름이 비어 있는 미출시 전직) id."""
    hidden = set()
    for cls in export["classes"]:
        for asc in cls.get("ascendancies") or []:
            if not asc.get("name"):
                hidden.add(asc["id"])
    return hidden


def main():
    args = sys.argv[1:]
    missing_path = None
    if "--missing" in args:
        index = args.index("--missing")
        missing_path = args[index + 1]
        del args[index:index + 2]
    if len(args) != 1:
        print(__doc__)
        return 2

    viewer_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    i18n_dir = os.path.join(viewer_dir, "tools", "i18n")
    official = load_dicts(os.path.join(i18n_dir, "official-*.json"))
    manual = load_dicts(os.path.join(i18n_dir, "manual-*.json"))

    with open(os.path.join(os.path.abspath(args[0]), "data.json"), encoding="utf-8") as f:
        export = json.load(f)
    hidden = hidden_ascendancies(export)

    def shown(node):
        asc = node.get("ascendancyId") or ""
        return not node.get("isBlighted") and not UNRELEASED_ASC.match(asc) and asc not in hidden

    out = {"names": {}, "lines": {}, "templates": {}, "flavour": {}, "skills": {}}
    unofficial = {"names": [], "lines": [], "templates": [], "flavour": [], "skills": []}
    missing = {"names": {}, "templates": {}, "flavour": [], "skills": {}}
    count = {"names": [0, 0], "lines": [0, 0]}   # [번역됨, 전체] — 등장 횟수 기준

    def translate_line(line):
        """(번역, 공식 여부) 또는 None"""
        template, numbers = to_template(line)
        for source, is_official in ((official, True), (manual, False)):
            if line in source["lines"]:
                return source["lines"][line], is_official
            if template in source["templates"]:
                filled = fill_template(source["templates"][template], numbers)
                if filled is not None:
                    return filled, is_official
        return None

    def emit(text, result):
        """번역된 문장을 결과 사전에 넣는다."""
        if text not in out["lines"]:
            out["lines"][text] = result[0]
            if not result[1]:
                unofficial["lines"].append(text)
        # 요약 패널이 수치를 합산한 뒤에도 번역할 수 있도록 틀도 함께 내보낸다.
        template = to_template(text)[0]
        for source, key in ((official, None), (manual, "templates")):
            if template in source["templates"] and template not in out["templates"]:
                out["templates"][template] = source["templates"][template]
                if key:
                    unofficial[key].append(template)
                break

    def add_stats(stats):
        for stat in stats or []:
            if not stat.strip():
                continue
            # 1) 스탯 전체가 그대로 번역돼 있으면 그것을 쓴다.
            whole = translate_line(stat) if "\n" in stat else None
            if whole is not None:
                count["lines"][0] += 1
                count["lines"][1] += 1
                emit(stat, whole)
                continue
            # 2) 아니면 문장 단위로. (js/i18n.js 의 stat() 과 같은 순서)
            for text in segments(stat):
                if not text.strip():
                    continue
                count["lines"][1] += 1
                result = translate_line(text)
                if result is None:
                    missing["templates"].setdefault(to_template(text)[0], text)
                    continue
                count["lines"][0] += 1
                emit(text, result)

    def add_name(name):
        if not name:
            return
        count["names"][1] += 1
        for source, is_official in ((official, True), (manual, False)):
            if name in source["names"]:
                count["names"][0] += 1
                if name not in out["names"]:
                    out["names"][name] = source["names"][name]
                    if not is_official:
                        unofficial["names"].append(name)
                return
        missing["names"][name] = missing["names"].get(name, 0) + 1

    def add_flavour(text):
        if not text:
            return
        for source, is_official in ((official, True), (manual, False)):
            if text in source["flavour"]:
                if text not in out["flavour"]:
                    out["flavour"][text] = source["flavour"][text]
                    if not is_official:
                        unofficial["flavour"].append(text)
                return
        if text not in missing["flavour"]:
            missing["flavour"].append(text)

    def add_skill(skill):
        if not skill:
            return
        name = skill.get("typeLine") or skill.get("baseType") or skill.get("name")
        desc = skill.get("secDescrText") or skill.get("descrText") or ""
        if not name or name in out["skills"]:
            return
        # 공식 사전에 이름만 있고 설명이 비어 있으면(구버전 데이터) 설명은 직접 번역한 것으로 채운다.
        entry = dict(official["skills"].get(name) or {})
        extra = manual["skills"].get(name) or {}
        is_official = bool(entry.get("name")) and (bool(entry.get("desc")) or not desc)
        if not entry.get("name") and extra.get("name"):
            entry["name"] = extra["name"]
        if not entry.get("desc") and extra.get("desc"):
            entry["desc"] = extra["desc"]
        if entry.get("name") and (entry.get("desc") or not desc):
            out["skills"][name] = {"name": entry["name"], "desc": entry.get("desc", "")}
            if not is_official:
                unofficial["skills"].append(name)
        else:
            missing["skills"][name] = {"desc": desc, "official_name": entry.get("name", "")}

    def add_node(node):
        add_name(node.get("name"))
        add_stats(node.get("stats"))
        if node.get("flavourText"):
            add_flavour("\n".join(node["flavourText"]))
        add_skill(node.get("grantedSkill"))
        for variant in node.get("variantEffects") or []:
            add_stats(variant.get("stats"))
            add_skill(variant.get("grantedSkill"))

    for node_id, node in export["nodes"].items():
        if node_id != "root" and shown(node):
            add_node(node)
    for node in export["skillOverrides"].values():
        if shown(node):
            add_node(node)
    for cls in export["classes"]:
        released = [asc for asc in cls.get("ascendancies") or [] if asc.get("name")]
        if not released:
            continue    # 전직이 하나도 공개되지 않은 직업은 뷰어에 나오지 않는다
        add_name(cls["name"])
        for asc in released:
            add_name(asc["name"])
            add_flavour(asc.get("flavourText"))

    # 주요 노드의 "액체 감정" 조합에 쓰이는 아이템 이름 (내부 ID → 한국어)
    used_emotions = {r for node in export["nodes"].values() for r in node.get("recipe") or []}
    out["emotions"] = {key: value for key, value in official["emotions"].items() if key in used_emotions}
    out["unofficial"] = unofficial
    data_dir = os.path.join(viewer_dir, "data")
    os.makedirs(data_dir, exist_ok=True)
    with open(os.path.join(data_dir, "ko.js"), "w", encoding="utf-8", newline="\n") as f:
        f.write("// 자동 생성 파일 — tools/build_ko.py 로 다시 만들 수 있다.\n")
        f.write("window.POE2_KO = ")
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    def pct(pair):
        return "%d/%d (%.1f%%)" % (pair[0], pair[1], 100.0 * pair[0] / max(1, pair[1]))

    print("이름 %s, 효과 문장 %s" % (pct(count["names"]), pct(count["lines"])))
    print("비공식 번역: 이름 %d, 효과 문장 %d, 배경 문구 %d, 스킬 %d" % (
        len(unofficial["names"]), len(unofficial["lines"]), len(unofficial["flavour"]), len(unofficial["skills"])))
    print("번역 없음: 이름 %d, 효과 틀 %d, 배경 문구 %d, 스킬 %d" % (
        len(missing["names"]), len(missing["templates"]), len(missing["flavour"]), len(missing["skills"])))
    if missing_path:
        with open(missing_path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(missing, f, ensure_ascii=False, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
