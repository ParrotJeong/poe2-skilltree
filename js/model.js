/* 트리 데이터 모델: 노드/연결선 구성, 직업·전직 선택, 할당 규칙. 화면 그리기와는 무관하다. */
(function () {
  'use strict';

  // "+5 to any Attribute" 노드에서 고른 능력치에 해당하는 override 항목의 id
  const ATTR_OVERRIDE = {
    str: 'generic_attribute_strength',
    dex: 'generic_attribute_dexterity',
    int: 'generic_attribute_intelligence_',
  };
  const ATTR_KEYS = ['str', 'dex', 'int'];

  // 클릭 판정 반지름(월드 단위). 프레임 크기보다 조금 작게 잡는다.
  const HIT_RADIUS = {
    normal: 46, notable: 66, keystone: 100, jewel: 62,
    ascNormal: 56, ascNotable: 90, ascStart: 44,
  };

  /** 스탯 문자열의 게임 마크업([Tag|표시], <underline>{이름})을 걷어낸 순수 텍스트 */
  function plainText(s) {
    return String(s)
      .replace(/\[(?:[^\]|]*\|)?([^\]]*)\]/g, '$1')
      .replace(/<[^>]+>\{([^}]*)\}/g, '$1');
  }

  function toPairMap(pairs) {
    const map = new Map();
    if (pairs && !Array.isArray(pairs)) {
      for (const key of Object.keys(pairs)) map.set(key, String(pairs[key]));
    }
    return map;
  }

  /** a→b를 잇는, 중심이 (cx, cy)인 원호. 항상 짧은 쪽으로 돈다. */
  function arcBetween(ax, ay, bx, by, cx, cy) {
    const a0 = Math.atan2(ay - cy, ax - cx);
    let sweep = Math.atan2(by - cy, bx - cx) - a0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    return { cx, cy, r: Math.hypot(ax - cx, ay - cy), a0, a1: a0 + sweep, ccw: sweep < 0 };
  }

  class TreeModel {
    constructor(raw) {
      this.raw = raw;
      this.nodes = new Map();
      this.list = [];
      this.edges = [];
      this.classes = [];
      this.cls = null;
      this.asc = null;
      this.alloc = new Set();     // 할당한 노드 id (시작 노드는 포함하지 않는다)
      this.attr = new Map();      // 능력치 노드 id → 'str' | 'dex' | 'int'
      this.variant = new Map();   // 선택형 노드 id → 고른 효과 id
      this.lastAttr = 'str';
      this.matches = new Set();   // 검색에 걸린 노드
      this.query = '';
      this.listeners = [];
      this.version = 0;           // 상태가 바뀔 때마다 증가 (그리기 캐시 무효화용)
      this._build();
    }

    onChange(fn) { this.listeners.push(fn); }
    _emit() { this.version++; for (const fn of this.listeners) fn(this); }

    // ───────────────────────── 구성 ─────────────────────────

    _build() {
      const raw = this.raw;

      this.attrOverride = {};
      for (const o of Object.values(raw.overrides)) {
        for (const key of ATTR_KEYS) if (o.id === ATTR_OVERRIDE[key]) this.attrOverride[key] = o;
      }

      const ascIdsInNodes = new Set();
      for (const [id, r] of Object.entries(raw.nodes)) {
        if (r.ascendancyId) ascIdsInNodes.add(r.ascendancyId);
        const node = {
          id, raw: r,
          x: r.x, y: r.y,           // 화면에 그릴 좌표 (전직 노드는 아래에서 중앙으로 옮긴다)
          shiftX: 0, shiftY: 0,
          ascId: r.ascendancyId || null,
          isMastery: !!r.isMastery,
          isClassStart: Array.isArray(r.classStartIndex),
          isAscStart: !!r.isAscendancyStart,
          isJewel: !!r.isJewelSocket,
          isBlighted: !!r.isBlighted,
          isFree: !!r.isFree,
          isOption: !!r.isMultipleChoiceOption,
          hasVariants: Array.isArray(r.variantEffects) && r.variantEffects.length > 0,
          lock: r.unlockConstraint || null,
          dead: false,              // 미출시 전직 등, 어떤 경우에도 쓰이지 않는 노드
          vis: false, on: false, can: false,
          adj: [],                  // 경로 탐색에 쓰는 이웃
          nbrs: [],                 // 데이터상 이웃 전부 (숙련 문양 점등용)
          eff: null, kind: 'normal', radius: HIT_RADIUS.normal,
        };
        this.nodes.set(id, node);
        this.list.push(node);
      }

      // 직업과 전직. 전직이 하나도 공개되지 않은 직업(머라우더, 템플러)은 제외한다.
      raw.classes.forEach((c, idx) => {
        const start = this.list.find((n) => n.isClassStart && n.raw.classStartIndex.includes(idx));
        if (!start) return;
        const ascs = [];
        (c.ascendancies || []).forEach((a, i) => {
          if (!a.name) return;
          // Abyssal Lich(Witch3b)처럼 다른 전직의 노드를 빌려 쓰는 대체 전직이 있다.
          const nodeAscId = ascIdsInNodes.has(a.id) ? a.id : a.id.replace(/[a-z]+$/, '');
          const ascStart = this.list.find((n) => n.isAscStart && n.ascId === nodeAscId);
          if (!ascStart) return;
          ascs.push({
            id: a.id, name: a.name,
            frame: i + 1,           // 배경 시트의 Class{n} 프레임 번호 (0은 기본 직업)
            nodeAscId, start: ascStart,
            // 전직 트리의 중심 = 시작 노드 + offset. 이 점이 트리 원점에 오도록 옮겨 그린다.
            cx: ascStart.raw.x + a.offsetX, cy: ascStart.raw.y + a.offsetY,
            flavour: a.flavourText || '', flavourColour: a.flavourTextColour || 'c8b79b',
            flavourRect: a.flavourTextRect || null,
            overrides: toPairMap(a.overridePairs),
          });
        });
        if (!ascs.length) return;
        const angle = Math.atan2(start.raw.x, -start.raw.y);   // 12시 방향이 0, 시계 방향
        this.classes.push({
          idx, name: c.name,
          str: c.base_str, dex: c.base_dex, int: c.base_int,
          start, ascs, overrides: toPairMap(c.overridePairs),
          sheet: 'background-' + c.name.toLowerCase(),
          framePrefix: 'class' + c.name + ':Class',
          angle: Math.round(angle / (Math.PI / 3)) * (Math.PI / 3),
        });
      });

      // 전직 노드를 중앙 원 안으로 옮긴다.
      const centers = new Map();
      for (const c of this.classes) for (const a of c.ascs) {
        if (!centers.has(a.nodeAscId)) centers.set(a.nodeAscId, a);
      }
      for (const n of this.list) {
        if (!n.ascId) continue;
        const a = centers.get(n.ascId);
        if (!a) { n.dead = true; continue; }
        n.shiftX = a.cx; n.shiftY = a.cy;
        n.x = n.raw.x - a.cx; n.y = n.raw.y - a.cy;
      }

      // 연결선
      for (const n of this.list) {
        if (n.dead || n.isBlighted) continue;
        const r = n.raw;
        const conns = new Map((r.connections || []).map((c) => [c.to, c]));
        for (const tid of r.out || []) {
          const t = this.nodes.get(tid);
          if (!t || t.dead || t.isBlighted) continue;
          n.nbrs.push(t); t.nbrs.push(n);
          if (n.isMastery || t.isMastery) continue;                       // 숙련 문양은 장식
          if ((n.isClassStart && t.isAscStart) || (t.isClassStart && n.isAscStart)) continue;
          if (n.ascId !== t.ascId) continue;
          n.adj.push(t); t.adj.push(n);
          if (r.hideConnection || t.raw.hideConnection) continue;         // 이웃이지만 선은 없음
          let arc = null;
          const c = conns.get(tid);
          if (c && c.orbitX !== undefined) {
            arc = arcBetween(n.x, n.y, t.x, t.y, c.orbitX - n.shiftX, c.orbitY - n.shiftY);
          } else if (!c && r.group === t.raw.group && r.orbit === t.raw.orbit && r.orbit !== 0) {
            const g = raw.groups[r.group];
            arc = arcBetween(n.x, n.y, t.x, t.y, g[0] - n.shiftX, g[1] - n.shiftY);
          }
          this.edges.push({ a: n, b: t, arc, state: 0, vis: false });
        }
      }
    }

    // ───────────────────────── 노드의 현재 내용 ─────────────────────────

    /** 직업/전직 override, 능력치 선택, 선택형 효과를 반영한 노드의 실제 내용 */
    _computeEff(n) {
      const r = n.raw;
      const overrides = this.raw.overrides;
      const eff = {
        name: r.name || '', icon: r.icon || '', stats: r.stats || [],
        flavour: r.flavourText || null, skill: r.grantedSkill || null,
        str: r.grantedStrength || 0, dex: r.grantedDexterity || 0, int: r.grantedIntelligence || 0,
        notable: !!r.isNotable, keystone: !!r.isKeystone,
        recipe: r.recipe || null, points: r.grantedPassivePoints || 0,
        isAttr: !!r.isGenericAttribute, attrChoice: null,
        variants: null, chosen: null,
      };

      const oid = (this.asc && this.asc.overrides.get(n.id)) || (this.cls && this.cls.overrides.get(n.id));
      const ov = oid ? overrides[oid] : null;
      if (ov) {
        eff.name = ov.name || eff.name; eff.icon = ov.icon || eff.icon; eff.stats = ov.stats || [];
        eff.flavour = ov.flavourText || null; eff.skill = ov.grantedSkill || null;
        eff.str = ov.grantedStrength || 0; eff.dex = ov.grantedDexterity || 0; eff.int = ov.grantedIntelligence || 0;
        // override 항목에는 isNotable이 빠진 경우가 있어(예: Raw Power → Raw Destruction) 원래 등급을 유지한다.
        eff.notable = eff.notable || !!ov.isNotable; eff.keystone = eff.keystone || !!ov.isKeystone;
        eff.recipe = null; eff.points = ov.grantedPassivePoints || 0; eff.isAttr = false;
      }

      if (eff.isAttr && this.alloc.has(n.id)) {
        const choice = this.attr.get(n.id);
        const ao = choice && this.attrOverride[choice];
        if (ao) {
          eff.name = ao.name; eff.icon = ao.icon; eff.stats = ao.stats || [];
          eff.str = ao.grantedStrength || 0; eff.dex = ao.grantedDexterity || 0; eff.int = ao.grantedIntelligence || 0;
          eff.attrChoice = choice;
        }
      }

      if (n.hasVariants) {
        eff.variants = r.variantEffects.map((v) => {
          const o = overrides[v.effect] || {};
          return {
            id: v.effect, name: o.name || '', icon: o.icon || '', stats: v.stats || [],
            skill: v.grantedSkill || null, flavour: o.flavourText || null,
          };
        });
        if (this.alloc.has(n.id)) {
          const chosenId = this.variant.get(n.id);
          eff.chosen = eff.variants.find((v) => v.id === chosenId) || null;
          if (eff.chosen && eff.chosen.icon) eff.icon = eff.chosen.icon;
        }
      }

      if (n.isAscStart && this.asc) eff.name = this.asc.name;

      n.eff = eff;
      if (n.isClassStart) n.kind = 'classStart';
      else if (n.isAscStart) n.kind = 'ascStart';
      else if (n.isMastery) n.kind = 'mastery';
      else if (n.isJewel) n.kind = 'jewel';
      else if (eff.keystone) n.kind = 'keystone';
      else if (eff.notable) n.kind = 'notable';
      else n.kind = 'normal';

      if (n.kind === 'ascStart') n.radius = HIT_RADIUS.ascStart;
      else if (n.kind === 'mastery' || n.kind === 'classStart') n.radius = 0;
      else if (n.ascId) n.radius = n.kind === 'normal' ? HIT_RADIUS.ascNormal : HIT_RADIUS.ascNotable;
      else n.radius = HIT_RADIUS[n.kind];
    }

    // ───────────────────────── 상태 계산 ─────────────────────────

    _allocatable(n) {
      return !n.isMastery && !n.isClassStart && !n.isAscStart && !n.dead && !n.isBlighted;
    }

    _isRoot(n) {
      return (this.cls && n === this.cls.start) || (this.asc && n === this.asc.start);
    }

    _computeVisibility() {
      // 잠금 해제 조건은 "할당한 노드" 또는 "선택형 노드에서 고른 효과"의 id로 주어진다.
      const active = new Set(this.alloc);
      for (const [id, effectId] of this.variant) if (this.alloc.has(id)) active.add(String(effectId));

      const unlockedAsc = [];
      for (const n of this.list) {
        let v = !n.dead && !n.isBlighted && !n.isClassStart;
        if (v && n.ascId) v = !!this.asc && this.asc.nodeAscId === n.ascId;
        if (v && n.lock) {
          const lock = n.lock;
          if (lock.ascendancy && (!this.asc || this.asc.id !== lock.ascendancy)) v = false;
          else v = (lock.nodes || []).every((id) => active.has(String(id)));
          if (v && n.ascId) unlockedAsc.push(n);
        }
        n.vis = v;
      }
      // 잠금이 풀린 전직 노드는 같은 자리의 자리표시 노드(예: "Warband: Training")를 대신한다.
      for (const u of unlockedAsc) {
        for (const n of this.list) {
          if (n.vis && n.ascId === u.ascId && !n.lock && Math.hypot(n.x - u.x, n.y - u.y) < 12) n.vis = false;
        }
      }
    }

    _reachable(excludeId) {
      const seen = new Set();
      const stack = [];
      if (this.cls) stack.push(this.cls.start);
      if (this.asc) stack.push(this.asc.start);
      while (stack.length) {
        const n = stack.pop();
        for (const m of n.adj) {
          if (m.id === excludeId || seen.has(m.id) || !this.alloc.has(m.id)) continue;
          seen.add(m.id);
          stack.push(m);
        }
      }
      return seen;
    }

    _refresh() {
      // 보이지 않게 된 노드와 시작점에서 끊긴 노드를 더 이상 변화가 없을 때까지 걷어낸다.
      for (let i = 0; i < 32; i++) {
        this._computeVisibility();
        let changed = false;
        for (const id of [...this.alloc]) {
          const n = this.nodes.get(id);
          if (!n || !n.vis || !this._allocatable(n)) { this.alloc.delete(id); changed = true; }
        }
        const reach = this._reachable(null);
        for (const id of [...this.alloc]) {
          if (!reach.has(id)) { this.alloc.delete(id); changed = true; }
        }
        if (!changed) break;
      }
      for (const id of [...this.attr.keys()]) if (!this.alloc.has(id)) this.attr.delete(id);
      for (const id of [...this.variant.keys()]) if (!this.alloc.has(id)) this.variant.delete(id);

      for (const n of this.list) {
        n.on = this.alloc.has(n.id) || this._isRoot(n);
        this._computeEff(n);
      }
      for (const n of this.list) {
        n.can = n.vis && !n.on && this._allocatable(n) && n.adj.some((m) => m.on);
      }
      for (const e of this.edges) {
        const av = e.a.vis || e.a.isClassStart, bv = e.b.vis || e.b.isClassStart;
        e.vis = av && bv;
        e.state = e.a.on && e.b.on ? 2 : (e.a.on || e.b.on ? 1 : 0);
      }
      this._runSearch();
      this._emit();
    }

    // ───────────────────────── 조작 ─────────────────────────

    selectClass(cls) {
      if (!cls || cls === this.cls) return;
      this.cls = cls;
      this.asc = null;
      this.alloc.clear(); this.attr.clear(); this.variant.clear();
      // 능력치 노드의 기본 선택은 직업의 주 능력치로 둔다.
      this.lastAttr = cls.dex > cls.str && cls.dex >= cls.int ? 'dex' : (cls.int > cls.str ? 'int' : 'str');
      this._refresh();
    }

    selectAsc(asc) {
      if (asc === this.asc) return;
      this.asc = asc || null;
      for (const id of [...this.alloc]) {
        const n = this.nodes.get(id);
        if (n && n.ascId) this.alloc.delete(id);
      }
      this._refresh();
    }

    reset() {
      this.alloc.clear(); this.attr.clear(); this.variant.clear();
      this._refresh();
    }

    /** 이미 할당된 노드(또는 시작점)에서 target까지의 최단 경로. 가까운 쪽부터 target 순서. */
    pathTo(target) {
      if (!target || !target.vis || target.on || !this._allocatable(target)) return null;
      const prev = new Map([[target, null]]);
      const queue = [target];
      for (let head = 0; head < queue.length; head++) {
        const n = queue[head];
        for (const m of n.adj) {
          if (prev.has(m)) continue;
          if (m.on) {
            const path = [];
            for (let c = n; c; c = prev.get(c)) path.push(c);
            return path;
          }
          // 선택지 노드(isOption)는 막다른 길이므로 경유하지 않는다.
          if (!m.vis || !this._allocatable(m) || m.isOption) continue;
          prev.set(m, n);
          queue.push(m);
        }
      }
      return null;
    }

    /** node를 해제하면 함께 떨어져 나가는 노드들 (node 자신 포함) */
    removalSet(node) {
      if (!node || !this.alloc.has(node.id)) return [];
      const reach = this._reachable(node.id);
      const out = [];
      for (const id of this.alloc) if (!reach.has(id)) out.push(this.nodes.get(id));
      return out;
    }

    allocatePath(path) {
      if (!path || !path.length) return;
      for (const n of path) {
        this.alloc.add(n.id);
        if (n.raw.isGenericAttribute && !this.attr.has(n.id)) this.attr.set(n.id, this.lastAttr);
        if (n.hasVariants && !this.variant.has(n.id)) this.variant.set(n.id, n.raw.variantEffects[0].effect);
        if (n.isOption) {
          // 같은 부모 아래의 선택지는 하나만 고를 수 있다.
          const parent = n.raw.multipleChoiceParent;
          for (const m of this.list) {
            if (m !== n && m.isOption && m.ascId === n.ascId &&
                (parent === undefined || m.raw.multipleChoiceParent === parent)) this.alloc.delete(m.id);
          }
        }
      }
      this._refresh();
    }

    deallocate(node) {
      if (!node || !this.alloc.has(node.id)) return;
      this.alloc.delete(node.id);
      this._refresh();
    }

    setAttr(node, choice) {
      if (!ATTR_KEYS.includes(choice)) return;
      this.lastAttr = choice;
      if (this.alloc.has(node.id)) { this.attr.set(node.id, choice); this._refresh(); }
    }

    setVariant(node, effectId) {
      if (!this.alloc.has(node.id)) return;
      this.variant.set(node.id, effectId);
      this._refresh();
    }

    // ───────────────────────── 집계 ─────────────────────────

    cost(n) { return n.isFree || n.isOption ? 0 : 1; }

    getPoints() {
      let main = 0, asc = 0, bonus = 0;
      for (const id of this.alloc) {
        const n = this.nodes.get(id);
        if (n.ascId) asc += this.cost(n); else main += this.cost(n);
        bonus += n.eff.points;
      }
      return { main, asc, bonus };
    }

    getAttributes() {
      const total = { str: this.cls.str, dex: this.cls.dex, int: this.cls.int };
      for (const id of this.alloc) {
        const e = this.nodes.get(id).eff;
        total.str += e.str; total.dex += e.dex; total.int += e.int;
      }
      return total;
    }

    /**
     * 할당한 노드를 종류별로 묶고, 수치가 하나뿐인 같은 문장의 효과는 합산한다.
     * lines 의 각 항목: { line: 표시할 영문 줄, sample: 합산 전 원래 줄, count: 겹친 횟수, summed: 합산 여부 }
     * (번역은 화면 쪽에서 한다. 합산한 줄을 번역하지 못하면 sample × count 로 보여 줄 수 있도록 둘 다 준다.)
     */
    getSummary() {
      const { toTemplate, fillTemplate, segments } = window.PoE2.i18n;
      const keystones = [], notables = [], jewels = [];
      const order = [];
      const groups = new Map();
      const addStat = (stat) => {
        for (const line of segments(stat)) {
          if (!line.trim()) continue;
          const { template, numbers } = toTemplate(line);
          const summable = numbers.length === 1;
          const key = summable ? template : line;
          let group = groups.get(key);
          if (!group) {
            group = { line, template, summable, sum: 0, count: 0 };
            groups.set(key, group);
            order.push(group);
          }
          group.count++;
          if (summable) group.sum += parseFloat(numbers[0]);
        }
      };
      for (const id of this.alloc) {
        const n = this.nodes.get(id);
        const e = n.eff;
        if (n.kind === 'keystone') keystones.push(n);
        else if (n.kind === 'notable') notables.push(n);
        else if (n.kind === 'jewel') jewels.push(n);
        for (const s of e.stats) addStat(s);
        if (e.chosen) for (const s of e.chosen.stats) addStat(s);
      }
      const lines = order.map((group) => {
        if (!group.summable || group.count === 1) return { line: group.line, sample: group.line, count: group.count, summed: false };
        const value = String(Math.round(group.sum * 100) / 100);
        return { line: fillTemplate(group.template, [value]), sample: group.line, count: group.count, summed: true };
      });
      return { keystones, notables, jewels, lines };
    }

    // ───────────────────────── 검색 ─────────────────────────

    search(query) {
      this.query = (query || '').trim().toLowerCase();
      this._runSearch();
      this._emit();
    }

    _runSearch() {
      this.matches.clear();
      const q = this.query;
      if (q.length < 2) return;
      const i18n = window.PoE2.i18n;
      for (const n of this.list) {
        if (!n.vis || !this._allocatable(n) || !n.eff) continue;
        const e = n.eff;
        const names = [e.name], stats = [...e.stats];
        if (e.variants) for (const v of e.variants) { names.push(v.name); stats.push(...v.stats); }
        if (e.skill) names.push(e.skill.name);
        // 영문과 한국어 번역 양쪽에서 찾는다.
        const hay = names.join('\n') + '\n' + stats.join('\n') + '\n' + i18n.searchText(names, stats);
        if (plainText(hay).toLowerCase().includes(q)) this.matches.add(n);
      }
    }

    // ───────────────────────── 저장/불러오기 ─────────────────────────

    serialize() {
      const p = new URLSearchParams();
      p.set('c', this.cls.name);
      if (this.asc) p.set('a', this.asc.id);
      const enc = (id) => Number(id).toString(36);
      if (this.alloc.size) p.set('n', [...this.alloc].map(enc).join('.'));
      if (this.attr.size) p.set('t', [...this.attr].map(([id, a]) => enc(id) + '-' + a[0]).join('.'));
      if (this.variant.size) p.set('x', [...this.variant].map(([id, v]) => enc(id) + '-' + Number(v).toString(36)).join('.'));
      return p.toString();
    }

    /** serialize()가 만든 문자열을 읽어 상태를 복원한다. 실패하면 false. */
    load(text) {
      try {
        const p = new URLSearchParams(text);
        const cls = this.classes.find((c) => c.name === p.get('c'));
        if (!cls) return false;
        const dec = (s) => String(parseInt(s, 36));
        this.cls = cls;
        this.asc = cls.ascs.find((a) => a.id === p.get('a')) || null;
        this.alloc = new Set((p.get('n') || '').split('.').filter(Boolean).map(dec).filter((id) => this.nodes.has(id)));
        this.attr = new Map();
        for (const item of (p.get('t') || '').split('.').filter(Boolean)) {
          const [id, a] = item.split('-');
          const key = ATTR_KEYS.find((k) => k[0] === a);
          if (key) this.attr.set(dec(id), key);
        }
        this.variant = new Map();
        for (const item of (p.get('x') || '').split('.').filter(Boolean)) {
          const [id, v] = item.split('-');
          this.variant.set(dec(id), parseInt(v, 36));
        }
        this._refresh();
        return true;
      } catch (err) {
        return false;
      }
    }
  }

  window.PoE2 = window.PoE2 || {};
  window.PoE2.TreeModel = TreeModel;
  window.PoE2.plainText = plainText;
  window.PoE2.ATTR_KEYS = ATTR_KEYS;
})();
