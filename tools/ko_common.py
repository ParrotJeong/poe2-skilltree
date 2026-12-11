"""한글화 도구들이 함께 쓰는 문자열 처리: 스탯 줄을 '숫자를 뺀 틀(템플릿)'로 바꾸고 되돌린다.

스탯 줄은 "10% increased [Stun|Stun Buildup]"처럼 숫자와 [태그ID|표시] 마크업으로 되어 있다.
같은 문장이 수치만 다르게 수백 번 나오므로, 숫자를 {0}, {1}… 자리표시자로 바꾼 틀 단위로 번역을 붙인다.
js/i18n.js 에 같은 규칙의 구현이 있으니 한쪽을 고치면 다른 쪽도 맞춰야 한다.
"""
import re

NUM = re.compile(r"\d+(?:\.\d+)?")
TAG_ID = re.compile(r"\[([^\]|]+)\|")
PLACEHOLDER = re.compile(r"\{(\d+)\}")
_MASK_BASE = 0xE000   # 사설 영역 문자: 태그 ID를 잠시 가려 둘 때 쓴다(숫자가 섞이지 않도록)


def _mask_tag_ids(text):
    """[TagId|표시]에서 TagId 부분은 화면에 안 나오는 식별자라, 그 안의 숫자는 건드리지 않는다."""
    ids = []

    def repl(match):
        ids.append(match.group(1))
        return "[" + chr(_MASK_BASE + len(ids) - 1) + "|"

    return TAG_ID.sub(repl, text), ids


def _unmask(text, ids):
    for index, tag_id in enumerate(ids):
        text = text.replace(chr(_MASK_BASE + index), tag_id)
    return text


def segment_ranges(stat):
    """여러 줄짜리 스탯을 '문장' 단위의 줄 번호 묶음으로 나눈다.

    영문 데이터는 긴 문장을 화면 폭에 맞춰 줄바꿈해 두기도 한다("…you instead gain up to\nyour maximum…").
    소문자로 시작하는 줄은 앞 줄에서 이어지는 문장으로 보고 한 덩어리로 묶는다. 이런 문장을 줄 단위로
    따로 번역하면 어순이 다른 한국어에서는 문장이 어긋난다.
    """
    ranges = []
    for index, line in enumerate(stat.split("\n")):
        if ranges and line.lstrip()[:1].islower():
            ranges[-1].append(index)
        else:
            ranges.append([index])
    return ranges


def segments(stat):
    lines = stat.split("\n")
    return ["\n".join(lines[i] for i in group) for group in segment_ranges(stat)]


def to_template(line):
    """영문 줄 → (틀, 숫자 목록). 예: "+10 to [Strength]" → ("+{0} to [Strength]", ["10"])"""
    masked, ids = _mask_tag_ids(line)
    numbers = []

    def repl(match):
        numbers.append(match.group(0))
        return "{%d}" % (len(numbers) - 1)

    return _unmask(NUM.sub(repl, masked), ids), numbers


def fill_template(template, numbers):
    """틀의 자리표시자에 숫자를 다시 채운다. 숫자가 모자라면 None."""
    try:
        return PLACEHOLDER.sub(lambda m: numbers[int(m.group(1))], template)
    except IndexError:
        return None


def align_translation(translated_line, numbers):
    """번역된 줄의 숫자를 원문 숫자의 자리표시자로 바꾼다.

    돌려주는 값: (틀, safe)
    safe 는 이 틀을 다른 수치에도 그대로 써도 되는지를 뜻한다. 다음 경우엔 False:
      - 원문 숫자 중 번역문에 안 나오는 것이 있다 (예: "Double" ↔ "2배")
      - 원문에 같은 값이 두 번 나와 어느 자리인지 가릴 수 없다
      - 번역문에만 있는 숫자(예: "1초마다")가 원문 값과 우연히 같아 헷갈릴 수 있다
    """
    masked, ids = _mask_tag_ids(translated_line)
    used = [False] * len(numbers)
    literals = []

    def repl(match):
        value = match.group(0)
        for index, number in enumerate(numbers):
            if not used[index] and number == value:
                used[index] = True
                return "{%d}" % index
        literals.append(value)
        return value

    template = _unmask(NUM.sub(repl, masked), ids)
    safe = all(used) and len(set(numbers)) == len(numbers) and not (set(literals) & set(numbers))
    return template, safe
