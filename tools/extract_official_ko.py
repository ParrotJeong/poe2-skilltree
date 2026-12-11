#!/usr/bin/env python3
"""같은 버전의 영문/한국어 트리 데이터 한 쌍에서 '공식 영→한 사전'을 뽑아낸다.

사용법:
    python tools/extract_official_ko.py <영문 data.json> <한국어 data.json> <출력 json>

입력은 GGG export와 같은 형식(nodes, skillOverrides, classes)이면 된다.
예: poe2db.tw 가 제공하는 https://poe2db.tw/data/passive-skill-tree/0.5/data_us.json 과 data_kr.json
    (게임 클라이언트의 공식 한국어 문구가 들어 있다)

두 파일은 노드 id가 같으므로 id끼리 짝지어 이름·효과·배경 문구를 대응시킨다.
1.0 한국어 데이터가 공개되면 그 쌍으로 다시 돌려 tools/i18n/official-1.0.json 을 만들면 된다.
"""
import collections
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ko_common import align_translation, segment_ranges, to_template  # noqa: E402

TAG = re.compile(r"\[([^\]|]+)(?:\|([^\]]*))?\]")


def best(counter):
    return counter.most_common(1)[0][0]


def main():
    if len(sys.argv) != 4:
        print(__doc__)
        return 2
    with open(sys.argv[1], encoding="utf-8") as f:
        en = json.load(f)
    with open(sys.argv[2], encoding="utf-8") as f:
        ko = json.load(f)

    names = collections.defaultdict(collections.Counter)
    lines = collections.defaultdict(collections.Counter)       # 줄 전체가 같은 경우의 대응
    safe = collections.defaultdict(collections.Counter)        # 다른 수치에도 쓸 수 있는 틀
    unsure = collections.defaultdict(lambda: collections.defaultdict(set))  # 틀 후보 → 근거가 된 수치 조합
    flavour = collections.defaultdict(collections.Counter)
    skills = {}
    tags = collections.defaultdict(collections.Counter)        # "TagId|영문 표시" → 한국어 표시
    skipped = 0

    def add_tags(en_line, ko_line):
        ko_by_id = collections.defaultdict(list)
        for m in TAG.finditer(ko_line):
            ko_by_id[m.group(1)].append(m.group(2) or m.group(1))
        en_by_id = collections.defaultdict(list)
        for m in TAG.finditer(en_line):
            en_by_id[m.group(1)].append(m.group(2) or m.group(1))
        for tag_id, displays in en_by_id.items():
            # 한 줄에 같은 태그가 한 번씩만 나올 때만 확실한 대응으로 본다.
            if len(displays) == 1 and len(ko_by_id.get(tag_id, [])) == 1:
                tags[tag_id + "|" + displays[0]][ko_by_id[tag_id][0]] += 1

    def add_pair(en_text, ko_text):
        lines[en_text][ko_text] += 1
        add_tags(en_text, ko_text)
        template, numbers = to_template(en_text)
        ko_template, is_safe = align_translation(ko_text, numbers)
        if is_safe:
            safe[template][ko_template] += 1
        else:
            unsure[template][ko_template].add(tuple(numbers))

    def add_stats(en_stats, ko_stats):
        nonlocal skipped
        if len(en_stats) != len(ko_stats):
            skipped += 1
            return
        for en_stat, ko_stat in zip(en_stats, ko_stats):
            add_pair(en_stat, ko_stat)      # 스탯 전체
            en_lines, ko_lines = en_stat.split("\n"), ko_stat.split("\n")
            if len(en_lines) == 1 or len(en_lines) != len(ko_lines):
                continue
            # 여러 줄이면 문장 단위로도 짝짓는다(줄바꿈된 한 문장은 묶어서).
            for group in segment_ranges(en_stat):
                add_pair("\n".join(en_lines[i] for i in group), "\n".join(ko_lines[i] for i in group))

    def add_node(en_node, ko_node):
        en_name, ko_name = en_node.get("name"), ko_node.get("name")
        if en_name and ko_name and en_name != ko_name:
            names[en_name][ko_name] += 1
        add_stats(en_node.get("stats") or [], ko_node.get("stats") or [])
        en_flavour, ko_flavour = en_node.get("flavourText"), ko_node.get("flavourText")
        if en_flavour and ko_flavour:
            flavour["\n".join(en_flavour)]["\n".join(ko_flavour)] += 1
        en_skill, ko_skill = en_node.get("grantedSkill"), ko_node.get("grantedSkill")
        if isinstance(en_skill, dict) and isinstance(ko_skill, dict):
            key = en_skill.get("typeLine") or en_skill.get("baseType")
            if key:
                skills[key] = {
                    "name": ko_skill.get("typeLine") or ko_skill.get("baseType") or "",
                    "desc": ko_skill.get("secDescrText") or ko_skill.get("descrText") or "",
                }
        elif isinstance(en_skill, str) and isinstance(ko_skill, str) and en_skill != ko_skill:
            skills[en_skill] = {"name": ko_skill, "desc": ""}
        for en_variant, ko_variant in zip(en_node.get("variantEffects") or [], ko_node.get("variantEffects") or []):
            add_stats(en_variant.get("stats") or [], ko_variant.get("stats") or [])

    for section in ("nodes", "skillOverrides"):
        for node_id, en_node in (en.get(section) or {}).items():
            ko_node = (ko.get(section) or {}).get(node_id)
            if ko_node:
                add_node(en_node, ko_node)

    for en_class, ko_class in zip(en.get("classes") or [], ko.get("classes") or []):
        if en_class.get("name") and ko_class.get("name"):
            names[en_class["name"]][ko_class["name"]] += 1
        for en_asc, ko_asc in zip(en_class.get("ascendancies") or [], ko_class.get("ascendancies") or []):
            if en_asc.get("name") and ko_asc.get("name") and en_asc["name"] != ko_asc["name"]:
                names[en_asc["name"]][ko_asc["name"]] += 1
            if en_asc.get("flavourText") and ko_asc.get("flavourText"):
                flavour[en_asc["flavourText"]][ko_asc["flavourText"]] += 1

    templates = {key: best(counter) for key, counter in safe.items()}
    # 한 번만 봐서는 확신할 수 없던 틀도, 서로 다른 수치 조합 둘 이상이 같은 틀을 가리키면 믿는다.
    for template, candidates in unsure.items():
        if template in templates:
            continue
        ko_template, evidence = max(candidates.items(), key=lambda item: len(item[1]))
        if len(evidence) >= 2:
            templates[template] = ko_template

    result = {
        "names": {key: best(counter) for key, counter in names.items()},
        "lines": {key: best(counter) for key, counter in lines.items()},    # 키는 문장 단위(여러 줄일 수 있음)
        "templates": templates,
        "flavour": {key: best(counter) for key, counter in flavour.items()},
        "skills": skills,
        "tags": {key: best(counter) for key, counter in tags.items()},
    }
    with open(sys.argv[3], "w", encoding="utf-8", newline="\n") as f:
        json.dump(result, f, ensure_ascii=False, indent=0, sort_keys=True)
    print("names %d, lines %d, templates %d, flavour %d, skills %d, tags %d (구조가 달라 건너뛴 항목 %d)" % (
        len(result["names"]), len(result["lines"]), len(result["templates"]),
        len(result["flavour"]), len(result["skills"]), len(result["tags"]), skipped))
    return 0


if __name__ == "__main__":
    sys.exit(main())
