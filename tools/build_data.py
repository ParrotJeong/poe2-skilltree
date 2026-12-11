#!/usr/bin/env python3
"""GGG의 poe2-skilltree-export 폴더를 뷰어용 데이터로 변환한다.

사용법:
    python tools/build_data.py <export 폴더 경로>

결과물 (뷰어 폴더 기준):
    data/tree-data.js   window.POE2_TREE   (data.json을 가볍게 다듬은 것)
    data/sprites.js     window.POE2_SPRITES (스프라이트 시트 좌표 모음)
    assets/*.webp       스프라이트 이미지 복사본

index.html을 더블클릭(file://)으로 열어도 동작하도록 JSON을 fetch하지 않고
전역 변수에 대입하는 .js 파일로 내보낸다.
"""
import json
import os
import shutil
import sys

# 뷰어에서 쓰지 않는 노드 필드
DROP_NODE_KEYS = {"in", "skill", "keystonesInRadius"}


def slim_skill(gs):
    """grantedSkill은 아이템 툴팁 전체가 들어 있어 무겁다. 이름과 설명만 남긴다."""
    if not gs:
        return None
    return {
        "name": gs.get("typeLine") or gs.get("baseType") or gs.get("name") or "",
        "desc": gs.get("secDescrText") or gs.get("descrText") or "",
    }


def slim_node(node):
    out = {}
    for key, value in node.items():
        if key in DROP_NODE_KEYS:
            continue
        if key == "grantedSkill":
            out[key] = slim_skill(value)
        elif key == "variantEffects":
            effects = []
            for effect in value:
                e = {"effect": effect["effect"], "stats": effect.get("stats", [])}
                if effect.get("grantedSkill"):
                    e["grantedSkill"] = slim_skill(effect["grantedSkill"])
                effects.append(e)
            out[key] = effects
        else:
            out[key] = value
    return out


def build_tree(export_dir):
    with open(os.path.join(export_dir, "data.json"), encoding="utf-8") as f:
        data = json.load(f)
    nodes = {nid: slim_node(n) for nid, n in data["nodes"].items() if nid != "root"}
    overrides = {oid: slim_node(o) for oid, o in data["skillOverrides"].items()}
    groups = {gid: [g["x"], g["y"]] for gid, g in data["groups"].items()}
    return {
        "tree": data.get("tree"),
        "classes": data["classes"],
        "groups": groups,
        "nodes": nodes,
        "overrides": overrides,
        "jewelSlots": data.get("jewelSlots", []),
        "bounds": [data["min_x"], data["min_y"], data["max_x"], data["max_y"]],
    }


def build_sprites(assets_dir):
    sheets = {}
    for name in sorted(os.listdir(assets_dir)):
        if not name.endswith(".json"):
            continue
        with open(os.path.join(assets_dir, name), encoding="utf-8") as f:
            sheet = json.load(f)
        meta = sheet["meta"]
        frames = {}
        for key, value in sheet["frames"].items():
            fr = value["frame"]
            frames[key] = [fr["x"], fr["y"], fr["w"], fr["h"]]
        sheets[name[:-5]] = {
            "image": meta["image"],
            "scale": float(meta["scale"]),
            "frames": frames,
        }
    return sheets


def write_js(path, var_name, value):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("// 자동 생성 파일 — tools/build_data.py 로 다시 만들 수 있다.\n")
        f.write("window.%s = " % var_name)
        json.dump(value, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    export_dir = os.path.abspath(sys.argv[1])
    viewer_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    assets_src = os.path.join(export_dir, "assets")
    data_out = os.path.join(viewer_dir, "data")
    assets_out = os.path.join(viewer_dir, "assets")
    os.makedirs(data_out, exist_ok=True)
    os.makedirs(assets_out, exist_ok=True)

    tree = build_tree(export_dir)
    tree["source"] = os.path.basename(export_dir)
    write_js(os.path.join(data_out, "tree-data.js"), "POE2_TREE", tree)

    sprites = build_sprites(assets_src)
    write_js(os.path.join(data_out, "sprites.js"), "POE2_SPRITES", sprites)

    copied = 0
    for name in sorted(os.listdir(assets_src)):
        if name.endswith(".webp"):
            shutil.copyfile(os.path.join(assets_src, name), os.path.join(assets_out, name))
            copied += 1

    size_kb = os.path.getsize(os.path.join(data_out, "tree-data.js")) / 1024
    print("nodes: %d, overrides: %d, groups: %d" % (len(tree["nodes"]), len(tree["overrides"]), len(tree["groups"])))
    print("tree-data.js: %.0f KB, sprite sheets: %d, images copied: %d" % (size_kb, len(sprites), copied))
    return 0


if __name__ == "__main__":
    sys.exit(main())
