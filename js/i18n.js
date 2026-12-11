/* 한국어 표시: data/ko.js 사전으로 노드 이름·효과·배경 문구를 옮긴다. 원문(영문)은 모델에 그대로 둔다. */
(function () {
  'use strict';

  const KO = window.POE2_KO || { names: {}, lines: {}, templates: {}, flavour: {}, skills: {}, unofficial: {} };
  const LANG_KEY = 'poe2-skilltree-lang';

  const unofficial = {
    names: new Set((KO.unofficial && KO.unofficial.names) || []),
    lines: new Set((KO.unofficial && KO.unofficial.lines) || []),
    templates: new Set((KO.unofficial && KO.unofficial.templates) || []),
    flavour: new Set((KO.unofficial && KO.unofficial.flavour) || []),
    skills: new Set((KO.unofficial && KO.unofficial.skills) || []),
  };

  // ── 스탯 줄 ↔ 틀. tools/ko_common.py 와 같은 규칙이어야 한다. ──
  const NUM = /\d+(?:\.\d+)?/g;
  const TAG_ID = /\[([^\]|]+)\|/g;
  const MASK_BASE = 0xE000;

  /** "10% increased [Stun|Stun Buildup]" → { template: "{0}% increased [Stun|Stun Buildup]", numbers: ["10"] } */
  function toTemplate(line) {
    const ids = [];
    // [TagId|표시]의 TagId는 화면에 안 나오는 식별자라, 그 안의 숫자는 건드리지 않도록 잠시 가린다.
    const masked = line.replace(TAG_ID, (match, id) => { ids.push(id); return '[' + String.fromCharCode(MASK_BASE + ids.length - 1) + '|'; });
    const numbers = [];
    let template = masked.replace(NUM, (m) => { numbers.push(m); return '{' + (numbers.length - 1) + '}'; });
    ids.forEach((id, i) => { template = template.replace(String.fromCharCode(MASK_BASE + i), id); });
    return { template, numbers };
  }

  /**
   * 여러 줄짜리 스탯을 '문장' 단위로 나눈다. 영문은 긴 문장을 줄바꿈해 두기도 하는데
   * ("…you instead gain up to\nyour maximum…"), 소문자로 시작하는 줄은 앞 줄에 이어지는 문장으로 본다.
   */
  function segments(stat) {
    const out = [];
    for (const line of String(stat).split('\n')) {
      if (out.length && /^\s*[a-z]/.test(line)) out[out.length - 1] += '\n' + line;
      else out.push(line);
    }
    return out;
  }

  function fillTemplate(template, numbers) {
    let ok = true;
    const text = template.replace(/\{(\d+)\}/g, (m, i) => {
      if (numbers[i] === undefined) { ok = false; return m; }
      return numbers[i];
    });
    return ok ? text : null;
  }

  const lineCache = new Map();

  const i18n = {
    lang: 'ko',
    available: Object.keys(KO.names).length > 0,
    toTemplate,
    fillTemplate,
    segments,

    init() {
      let saved = null;
      try { saved = localStorage.getItem(LANG_KEY); } catch (err) { saved = null; }
      this.lang = saved === 'en' || !this.available ? 'en' : 'ko';
    },

    setLang(lang) {
      this.lang = lang === 'en' ? 'en' : 'ko';
      try { localStorage.setItem(LANG_KEY, this.lang); } catch (err) { /* 저장 못 해도 이번 화면에는 적용된다 */ }
    },

    get korean() { return this.lang === 'ko'; },

    /** 번역 사전에서 문장 하나(또는 스탯 전체)를 찾는다. 없으면 null. 언어 설정과 무관하게 항상 한국어를 돌려준다. */
    lookupLine(line) {
      if (lineCache.has(line)) return lineCache.get(line);
      let result = null;
      if (KO.lines[line] !== undefined) {
        result = { text: KO.lines[line], unofficial: unofficial.lines.has(line) };
      } else {
        const { template, numbers } = toTemplate(line);
        const koTemplate = KO.templates[template];
        const filled = koTemplate !== undefined ? fillTemplate(koTemplate, numbers) : null;
        if (filled !== null) result = { text: filled, unofficial: unofficial.templates.has(template) };
      }
      lineCache.set(line, result);
      return result;
    },

    /** 화면에 보여 줄 스탯 한 덩어리(여러 줄일 수 있음). { text, unofficial } */
    stat(stat) {
      if (!this.korean) return { text: stat, unofficial: false };
      // 스탯 전체가 번역돼 있으면 그대로, 아니면 문장 단위로 옮긴다. (tools/build_ko.py 와 같은 순서)
      const whole = stat.indexOf('\n') >= 0 ? this.lookupLine(stat) : null;
      if (whole) return whole;
      let flagged = false;
      const text = segments(stat).map((part) => {
        const hit = part.trim() ? this.lookupLine(part) : null;
        if (!hit) return part;
        if (hit.unofficial) flagged = true;
        return hit.text;
      }).join('\n');
      return { text, unofficial: flagged };
    },

    /** { text, unofficial, original } — original은 한국어로 바뀐 경우의 영문 이름 */
    name(name) {
      const ko = this.korean ? KO.names[name] : undefined;
      if (ko === undefined) return { text: name, unofficial: false, original: '' };
      return { text: ko, unofficial: unofficial.names.has(name), original: name };
    },

    /** 배경 문구(줄 배열) → { lines, unofficial } */
    flavour(lines) {
      const key = lines.join('\n');
      const ko = this.korean ? KO.flavour[key] : undefined;
      if (ko === undefined) return { lines, unofficial: false };
      return { lines: ko.split('\n'), unofficial: unofficial.flavour.has(key) };
    },

    /** 액체 감정 아이템의 내부 ID("DilutedLiquidIre") → 표시 이름 */
    emotion(id) {
      const ko = this.korean ? (KO.emotions || {})[id] : undefined;
      return ko || id.replace(/([a-z])([A-Z])/g, '$1 $2');
    },

    /** 부여 스킬 { name, desc } → 같은 모양 + unofficial */
    skill(skill) {
      const ko = this.korean ? KO.skills[skill.name] : undefined;
      if (!ko) return { name: skill.name, desc: skill.desc, unofficial: false };
      return { name: ko.name || skill.name, desc: ko.desc || skill.desc, unofficial: unofficial.skills.has(skill.name) };
    },

    /** 검색용: 영문 문구에 대응하는 한국어 문구(없으면 빈 문자열). 언어 설정과 무관하게 둘 다 검색되게 한다. */
    searchText(names, stats) {
      if (!this.available) return '';
      let out = '';
      for (const name of names) {
        if (KO.names[name]) out += '\n' + KO.names[name];
        if (KO.skills[name]) out += '\n' + KO.skills[name].name;
      }
      const wasKorean = this.lang;
      this.lang = 'ko';
      for (const stat of stats) out += '\n' + this.stat(String(stat)).text;
      this.lang = wasKorean;
      return out;
    },
  };

  i18n.init();
  window.PoE2 = window.PoE2 || {};
  window.PoE2.i18n = i18n;
})();
