/* 화면 조작: 마우스/터치 입력, HUD, 툴팁, 선택 팝업, 저장. */
(function () {
  'use strict';

  const { TreeModel, Renderer, plainText, ATTR_KEYS, i18n } = window.PoE2;
  const SPRITES = window.POE2_SPRITES;
  const $ = (id) => document.getElementById(id);

  const STORAGE_KEY = 'poe2-skilltree-build';
  const PANEL_KEY = 'poe2-skilltree-panel';
  const ASC_POINT_CAP = 8;      // 시련 4단계 × 2점
  // 트리에서 시작 위치가 가까운 순서(힘 → 민첩 → 지능 → 힘/지능)
  const CLASS_ORDER = ['Warrior', 'Mercenary', 'Duelist', 'Ranger', 'Huntress', 'Monk', 'Shadow', 'Sorceress', 'Witch', 'Druid'];
  const ATTR_LABEL = { str: '힘', dex: '민첩', int: '지능' };
  const ATTR_ICON = {
    str: 'Art/2DArt/SkillIcons/passives/plusstrength.png',
    dex: 'Art/2DArt/SkillIcons/passives/plusdexterity.png',
    int: 'Art/2DArt/SkillIcons/passives/plusintelligence.png',
  };

  const model = new TreeModel(window.POE2_TREE);
  const canvas = $('tree');
  const renderer = new Renderer(canvas, model);
  const tooltip = $('tooltip');
  const choice = $('choice');

  let hoverNode = null;
  let hoverPos = { x: 0, y: 0 };
  let pinned = null;            // 터치로 골라 둔 노드. 설명 카드가 화면 아래에 고정된다.
  let summaryOpen = false;
  let searchCursor = -1;

  // ───────────────────────── 문자열 ─────────────────────────

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /** 게임 마크업을 HTML로: [Tag|표시] → 강조, <underline>{이름} → 밑줄 */
  function markup(s) {
    return esc(s)
      .replace(/&lt;[a-z]+&gt;\{([^}]*)\}/g, '<u>$1</u>')
      .replace(/\[(?:[^\]|]*\|)?([^\]]*)\]/g, '<span class="kw">$1</span>')
      .replace(/\n/g, '<br>');
  }

  /** 직업·전직·노드 이름을 현재 언어로 */
  function label(name) {
    return plainText(i18n.name(name || '').text);
  }

  function displayName(node) {
    return label(node.eff.name);
  }

  // ───────────────────────── 저장 ─────────────────────────

  function persist() {
    const code = model.serialize();
    try { history.replaceState(null, '', '#' + code); } catch (err) { /* file:// 등에서 막힐 수 있다 */ }
    try { localStorage.setItem(STORAGE_KEY, code); } catch (err) { /* 저장소를 못 쓰면 주소만 갱신 */ }
  }

  function restore() {
    const fromHash = location.hash.length > 1 && model.load(location.hash.slice(1));
    if (fromHash) return;
    let saved = null;
    try { saved = localStorage.getItem(STORAGE_KEY); } catch (err) { saved = null; }
    if (saved && model.load(saved)) return;
    model.selectClass(model.classes.find((c) => c.name === 'Warrior') || model.classes[0]);
  }

  // ───────────────────────── HUD ─────────────────────────

  function orderedClasses() {
    return [...model.classes].sort((a, b) => CLASS_ORDER.indexOf(a.name) - CLASS_ORDER.indexOf(b.name));
  }

  function renderClassMenu() {
    $('class-menu').innerHTML = orderedClasses().map((c) => `
      <button type="button" data-class="${esc(c.name)}">
        <span class="m-ko">${esc(label(c.name))}</span>
        <span class="m-en">${label(c.name) === c.name ? '' : esc(c.name)}</span>
        <span class="m-attr"><i class="s">힘 ${c.str}</i><i class="d">민첩 ${c.dex}</i><i class="i">지능 ${c.int}</i></span>
      </button>`).join('');
  }

  function buildClassMenu() {
    const menu = $('class-menu');
    renderClassMenu();
    menu.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-class]');
      if (!btn) return;
      const cls = model.classes.find((c) => c.name === btn.dataset.class);
      toggleClassMenu(false);
      requestClass(cls);
    });
  }

  function toggleClassMenu(open) {
    const menu = $('class-menu'), btn = $('class-btn');
    const show = open === undefined ? menu.hidden : open;
    menu.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
  }

  /** 직업 패널을 한 줄로 접거나 편다. 좁은 화면에서 트리를 가리지 않게 하려는 것. */
  function setPanelCollapsed(collapsed, save) {
    const btn = $('panel-toggle');
    toggleClassMenu(false);
    $('class-panel').classList.toggle('collapsed', collapsed);
    btn.textContent = collapsed ? '펼치기' : '접기';
    btn.setAttribute('aria-expanded', String(!collapsed));
    if (!save) return;
    try { localStorage.setItem(PANEL_KEY, collapsed ? '1' : '0'); } catch (err) { /* 저장 못 해도 이번 화면에는 적용된다 */ }
  }

  function requestClass(cls) {
    if (!cls || cls === model.cls) return;
    const apply = () => {
      model.selectClass(cls);
      // 새 직업의 시작 지점이 보이도록 이동
      renderer.flyTo(cls.start.x * 1.9, cls.start.y * 1.9, Math.max(renderer.minZoom, 0.11));
    };
    if (!model.alloc.size) { apply(); return; }
    openModal(`
      <h2>직업 변경</h2>
      <p>직업을 <b>${esc(label(cls.name))}</b>(으)로 바꾸면 지금 찍어 둔 노드 ${model.alloc.size}개가 모두 초기화됩니다.</p>
      <div class="modal-actions">
        <button type="button" data-act="cancel">취소</button>
        <button type="button" class="primary" data-act="ok">바꾸기</button>
      </div>`, { ok: apply });
  }

  function requestAsc(asc) {
    if (asc === model.asc) return;
    model.selectAsc(asc);
    if (asc) renderer.flyTo(0, 0, Math.min(renderer.maxZoom, Math.max(renderer.minZoom, renderer.cssH * 0.86 / 3300)));
  }

  function updateHud() {
    const cls = model.cls;
    $('class-ko').textContent = label(cls.name);
    $('class-en').textContent = label(cls.name) === cls.name ? '' : cls.name;
    for (const btn of $('class-menu').querySelectorAll('button')) {
      btn.setAttribute('aria-current', String(btn.dataset.class === cls.name));
    }

    const row = $('asc-row');
    row.innerHTML = [`<button type="button" data-asc="" aria-pressed="${!model.asc}">기본</button>`]
      .concat(cls.ascs.map((a) =>
        `<button type="button" data-asc="${esc(a.id)}" aria-pressed="${model.asc === a}" title="${esc(a.name)}">${esc(label(a.name))}</button>`))
      .join('');

    const pts = model.getPoints();
    $('pt-main').innerHTML = pts.main + (pts.bonus ? `<small>전직 효과 +${pts.bonus}</small>` : '');
    const ascEl = $('pt-asc');
    ascEl.textContent = pts.asc + ' / ' + ASC_POINT_CAP;
    ascEl.classList.toggle('over', pts.asc > ASC_POINT_CAP);
    $('mini-points').innerHTML = `패시브 <b>${pts.main}</b> · 전직 <b${pts.asc > ASC_POINT_CAP ? ' class="over"' : ''}>${pts.asc}/${ASC_POINT_CAP}</b>`;

    const attrs = model.getAttributes();
    for (const key of ATTR_KEYS) $('at-' + key).textContent = attrs[key];

    const count = $('search-count');
    count.textContent = model.query.length >= 2 ? model.matches.size + '개' : '';

    if (summaryOpen) renderSummary();
  }

  function renderSummary() {
    const body = $('summary-body');
    if (!model.alloc.size) {
      body.innerHTML = '<p class="summary-empty">아직 찍은 노드가 없습니다.<br>트리에서 노드를 클릭해 보세요.</p>';
      return;
    }
    const sum = model.getSummary();
    const nodeButtons = (nodes) => nodes
      .slice().sort((a, b) => displayName(a).localeCompare(displayName(b)))
      .map((n) => `<li><button type="button" data-node="${n.id}">${esc(displayName(n))}</button></li>`).join('');
    let html = '';
    if (sum.keystones.length) html += `<h3>키스톤<b>${sum.keystones.length}</b></h3><ul class="node-list keystones">${nodeButtons(sum.keystones)}</ul>`;
    if (sum.notables.length) html += `<h3>주요 노드<b>${sum.notables.length}</b></h3><ul class="node-list">${nodeButtons(sum.notables)}</ul>`;
    if (sum.jewels.length) html += `<h3>주얼 슬롯<b>${sum.jewels.length}</b></h3>`;
    if (sum.lines.length) {
      const items = sum.lines.map((entry) => {
        // 합산한 줄을 번역할 수 없으면(수치가 달라지면 문장을 확신할 수 없는 경우) 원래 줄 × 횟수로 보여 준다.
        const useSum = !entry.summed || !i18n.korean || i18n.lookupLine(entry.line);
        const text = i18n.stat(useSum ? entry.line : entry.sample).text;
        const times = (useSum && entry.summed) || entry.count < 2 ? '' : `<span class="times">×${entry.count}</span>`;
        return `<li>${markup(text)}${times}</li>`;
      });
      html += `<h3>효과 합계</h3><ul class="stat-list">${items.join('')}</ul>`;
    }
    body.innerHTML = html;
  }

  function toggleSummary(open) {
    summaryOpen = open === undefined ? !summaryOpen : open;
    $('summary').hidden = !summaryOpen;
    $('btn-summary').setAttribute('aria-pressed', String(summaryOpen));
    if (summaryOpen) renderSummary();
  }

  // ───────────────────────── 툴팁 ─────────────────────────

  /** 스탯 목록을 현재 언어로 옮겨 HTML로. flags.unofficial 에 비공식 번역 사용 여부를 남긴다. */
  function statsHtml(stats, flags) {
    return (stats || []).map((s) => {
      const t = i18n.stat(s);
      if (t.unofficial && flags) flags.unofficial = true;
      return `<div class="tt-stat">${markup(t.text)}</div>`;
    }).join('');
  }

  function tooltipHtml(n, add, remove, touch) {
    const e = n.eff;
    const kindClass = n.ascId ? 'tt-asc' : 'tt-' + n.kind;
    const flags = { unofficial: false };
    const name = i18n.name(e.name || '');
    if (name.unofficial) flags.unofficial = true;
    let body = statsHtml(e.stats, flags);

    const variantName = (v) => {
      const t = i18n.name(v.name);
      if (t.unofficial) flags.unofficial = true;
      return esc(plainText(t.text));
    };
    if (e.variants) {
      if (e.chosen) {
        body += `<div class="tt-chosen"><div class="tt-sub">${variantName(e.chosen)}</div>${statsHtml(e.chosen.stats, flags)}</div>`;
      } else {
        body += e.variants.map((v) => `<div class="tt-option"><div class="tt-sub">${variantName(v)}</div>${statsHtml(v.stats, flags)}</div>`).join('');
      }
    }

    const rawSkill = (e.chosen && e.chosen.skill) || e.skill;
    if (rawSkill && rawSkill.desc) {
      const skill = i18n.skill(rawSkill);
      if (skill.unofficial) flags.unofficial = true;
      body += `<div class="tt-skill"><b>${esc(skill.name)}</b>${markup(skill.desc)}</div>`;
    }

    const rawFlavour = (e.chosen && e.chosen.flavour) || e.flavour;
    if (rawFlavour && rawFlavour.length) {
      const flavour = i18n.flavour(rawFlavour);
      if (flavour.unofficial) flags.unofficial = true;
      body += `<div class="tt-flavour">${flavour.lines.map(esc).join('<br>')}</div>`;
    }

    if (e.recipe && e.recipe.length) {
      body += `<div class="tt-recipe">액체 감정 조합 · ${e.recipe.map((r) => esc(i18n.emotion(r))).join(' + ')}</div>`;
    }

    if (flags.unofficial) body += '<div class="tt-note">※ 비공식 번역 포함 (공식 한글 표기와 다를 수 있음)</div>';

    let actions = '';
    if (n.kind !== 'ascStart') {
      const how = touch ? '한 번 더 누르면' : '클릭:';
      if (model.alloc.has(n.id)) {
        const extra = remove && remove.length > 1 ? ` · 이어진 노드 ${remove.length - 1}개도 함께 해제` : '';
        const canChange = e.isAttr || e.variants;
        const change = canChange && !touch ? '<br>우클릭: 선택 변경' : '';
        body += `<div class="tt-hint remove">${how} 해제${extra}${change}</div>`;
        if (canChange) actions += '<button type="button" data-act="choice">선택 변경</button>';
        actions += '<button type="button" class="danger" data-act="toggle">해제</button>';
      } else if (add) {
        const cost = add.reduce((sum, m) => sum + model.cost(m), 0);
        const via = add.length > 1 ? ` · 경로 ${add.length}개 노드` : '';
        body += `<div class="tt-hint add">${how} 할당${via} (${cost ? cost + '포인트' : '무료'})</div>`;
        actions += '<button type="button" class="primary" data-act="toggle">할당</button>';
      }
    }
    // 터치에는 마우스 올리기·우클릭이 없으므로 카드에 버튼을 둔다.
    const footer = touch ? `<div class="tt-actions"><button type="button" data-act="close">닫기</button>${actions}</div>` : '';

    // 한국어로 볼 때는 영문 원래 이름도 작게 함께 보여 준다(공략·검색에서 찾기 쉽도록).
    const original = name.original ? `<span class="tt-orig">${esc(plainText(name.original))}</span>` : '';
    return `<div class="${kindClass}"><div class="tt-head"><span class="tt-name">${esc(plainText(name.text))}</span>${original}</div>` +
      `<div class="tt-body">${body}</div>${footer}</div>`;
  }

  function placeTooltip() {
    if (tooltip.hidden || pinned) return;
    const pad = 12, gap = 20;
    const w = tooltip.offsetWidth, h = tooltip.offsetHeight;
    let x = hoverPos.x + gap, y = hoverPos.y + gap;
    if (x + w + pad > window.innerWidth) x = hoverPos.x - gap - w;
    if (y + h + pad > window.innerHeight) y = window.innerHeight - h - pad;
    tooltip.style.transform = `translate(${Math.max(pad, x)}px, ${Math.max(pad, y)}px)`;
  }

  /** 노드 n의 설명과 할당/해제 미리보기를 띄운다. n이 없으면 숨긴다. */
  function showNode(n, touch) {
    hoverNode = n;
    let add = null, remove = null;
    if (n) {
      if (model.alloc.has(n.id)) remove = model.removalSet(n);
      else add = model.pathTo(n);
    }
    renderer.setHover(n, add, remove);
    if (n) { tooltip.innerHTML = tooltipHtml(n, add, remove, touch); tooltip.hidden = false; }
    else tooltip.hidden = true;
  }

  function refreshHover(force) {
    if (pinned) {
      // 터치로 고정해 둔 카드가 있는데 마우스를 쓰기 시작한 경우: 마우스 방식으로 되돌린다.
      pinned = null;
      tooltip.classList.remove('pinned');
      force = true;
    }
    const n = renderer.nodeAt(hoverPos.x, hoverPos.y);
    if (n !== hoverNode || force) {
      showNode(n, false);
      canvas.classList.toggle('pointing', !!n && n.kind !== 'ascStart');
    }
    placeTooltip();
  }

  function clearHover() {
    pinned = null;
    hoverNode = null;
    tooltip.hidden = true;
    tooltip.classList.remove('pinned');
    canvas.classList.remove('pointing');
    renderer.setHover(null);
  }

  /** 터치: 노드를 골라 설명 카드를 화면 아래에 고정한다. */
  function pin(n) {
    pinned = n;
    tooltip.classList.add('pinned');
    tooltip.style.transform = '';
    showNode(n, true);
    // 고른 노드가 카드에 가려지면 카드 위로 보이도록 화면을 올린다.
    const p = renderer.worldToScreen(n.x, n.y);
    const limit = tooltip.getBoundingClientRect().top - canvas.getBoundingClientRect().top - 56;
    if (p.y > limit) {
      const v = renderer.view;
      renderer.flyTo(v.x, v.y + (p.y - limit) / v.zoom, v.zoom);
    }
  }

  tooltip.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    const n = pinned;
    if (!btn || !n) return;
    if (btn.dataset.act === 'toggle') activate(n);
    else if (btn.dataset.act === 'choice') openChoice(n);
    clearHover();
  });

  // ───────────────────────── 선택 팝업 (능력치 / 선택형 노드) ─────────────────────────

  function iconStyle(icon, kinds) {
    const frames = SPRITES.skills.frames;
    let f = null;
    for (const k of kinds) { f = frames[k + 'Active:' + icon]; if (f) break; }
    if (!f) return '';
    return `width:${f[2]}px;height:${f[3]}px;background-image:url(assets/${SPRITES.skills.image});background-position:-${f[0]}px -${f[1]}px`;
  }

  function openChoice(n) {
    const e = n.eff;
    let html = '';
    if (e.isAttr) {
      html = '<p class="choice-title">올릴 능력치를 고르세요</p><div class="choice-list attrs3">' +
        ATTR_KEYS.map((k) => `
          <button type="button" data-attr="${k}" aria-pressed="${e.attrChoice === k}">
            <span class="choice-icon" style="${iconStyle(ATTR_ICON[k], ['normal'])}"></span>
            <span class="choice-name ${k}">${ATTR_LABEL[k]} +5</span>
          </button>`).join('') + '</div>';
    } else if (e.variants) {
      html = '<p class="choice-title">효과를 하나 고르세요</p><div class="choice-list">' +
        e.variants.map((v) => `
          <button type="button" data-variant="${v.id}" aria-pressed="${!!(e.chosen && e.chosen.id === v.id)}">
            <span class="choice-icon" style="${iconStyle(v.icon || e.icon, ['notable', 'normal'])}"></span>
            <span class="choice-name">${esc(label(v.name))}</span>
            <span class="choice-stats">${v.stats.map((st) => markup(i18n.stat(st).text)).join('<br>')}</span>
          </button>`).join('') + '</div>';
    } else {
      return;
    }
    choice.innerHTML = html;
    choice.hidden = false;
    choice.onclick = (ev) => {
      const btn = ev.target.closest('button');
      if (!btn) return;
      if (btn.dataset.attr) model.setAttr(n, btn.dataset.attr);
      else if (btn.dataset.variant) model.setVariant(n, Number(btn.dataset.variant));
      closeChoice();
    };
    const p = renderer.worldToScreen(n.x, n.y);
    const w = choice.offsetWidth, h = choice.offsetHeight, pad = 12;
    let x = p.x + 34, y = p.y - h / 2;
    if (x + w + pad > window.innerWidth) x = p.x - 34 - w;
    y = Math.max(pad, Math.min(window.innerHeight - h - pad, y));
    choice.style.transform = `translate(${Math.max(pad, x)}px, ${y}px)`;
    clearHover();
  }

  function closeChoice() {
    choice.hidden = true;
    choice.onclick = null;
  }

  // ───────────────────────── 모달 ─────────────────────────

  let modalHandlers = null;
  let modalReturnFocus = null;

  function openModal(html, handlers) {
    modalHandlers = handlers || {};
    modalReturnFocus = document.activeElement;
    $('modal').innerHTML = html;
    $('modal-backdrop').hidden = false;
    clearHover();
    const first = $('modal').querySelector('textarea, input, button.primary, button');
    if (first) first.focus();
  }

  function closeModal() {
    $('modal-backdrop').hidden = true;
    $('modal').innerHTML = '';
    modalHandlers = null;
    if (modalReturnFocus && modalReturnFocus.focus) modalReturnFocus.focus();
  }

  $('modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('modal-backdrop')) { closeModal(); return; }
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const handler = modalHandlers && modalHandlers[act];
    if (act === 'cancel' || act === 'ok') {
      closeModal();
      if (handler) handler();
    } else if (handler) {
      handler(btn);
    }
  });

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise((resolve, reject) => {
      const area = $('share-code');
      if (!area) { reject(new Error('no source')); return; }
      area.focus(); area.select();
      if (document.execCommand('copy')) resolve(); else reject(new Error('copy failed'));
    });
  }

  function openShare() {
    const code = model.serialize();
    openModal(`
      <h2>빌드 코드</h2>
      <label for="share-code">현재 빌드</label>
      <textarea id="share-code" rows="4" readonly>${esc(code)}</textarea>
      <label for="share-input">다른 빌드 코드 불러오기</label>
      <div class="modal-row">
        <input id="share-input" type="text" placeholder="코드를 붙여 넣으세요" autocomplete="off" spellcheck="false">
        <button type="button" class="inline-btn" data-act="load">불러오기</button>
      </div>
      <div id="share-note" class="modal-note"></div>
      <div class="modal-actions">
        <button type="button" data-act="cancel">닫기</button>
        <button type="button" class="primary" data-act="copy">코드 복사</button>
      </div>`, {
      copy: () => {
        const note = $('share-note');
        copyText(code).then(() => { note.className = 'modal-note'; note.textContent = '복사했습니다.'; })
          .catch(() => { note.className = 'modal-note error'; note.textContent = '복사하지 못했습니다. 위 코드를 직접 선택해 복사해 주세요.'; });
      },
      load: () => {
        const text = $('share-input').value.trim().replace(/^.*#/, '');
        const note = $('share-note');
        if (!text) { note.className = 'modal-note error'; note.textContent = '불러올 코드를 입력해 주세요.'; return; }
        const backup = model.serialize();
        if (model.load(text)) { closeModal(); renderer.fit(true); }
        else {
          model.load(backup);
          note.className = 'modal-note error';
          note.textContent = '코드를 읽지 못했습니다. 이 뷰어에서 복사한 코드인지 확인해 주세요.';
        }
      },
    });
    $('share-code').select();
  }

  function requestReset() {
    if (!model.alloc.size) return;
    openModal(`
      <h2>초기화</h2>
      <p>찍어 둔 노드 ${model.alloc.size}개를 모두 해제합니다. 직업과 전직 선택은 그대로 둡니다.</p>
      <div class="modal-actions">
        <button type="button" data-act="cancel">취소</button>
        <button type="button" class="primary" data-act="ok">모두 해제</button>
      </div>`, { ok: () => model.reset() });
  }

  // ───────────────────────── 캔버스 입력 ─────────────────────────

  const pointers = new Map();
  let drag = null;
  let pinchDist = 0;

  function localPos(e) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  // 터치에서는 손을 뗀 자리에 브라우저가 click을 한 번 더 보낸다. 탭으로 방금 띄운 선택 팝업이나
  // 설명 카드의 버튼이 그 click에 눌려 버리지 않도록 막는다. (입력은 모두 pointer 이벤트로 처리한다.)
  canvas.addEventListener('touchend', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });

  canvas.addEventListener('pointerdown', (e) => {
    // 위에서 click을 막으면 포커스도 옮겨지지 않으므로, 검색창의 키보드가 내려가도록 직접 옮긴다.
    if (e.pointerType !== 'mouse') canvas.focus({ preventScroll: true });
    closeChoice();
    toggleClassMenu(false);
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 이미 끝난 포인터면 캡처 없이 진행 */ }
    const p = localPos(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) drag = { moved: 0, button: e.button, id: e.pointerId };
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      drag = null;
      if (!pinned) clearHover();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = localPos(e);
    const prev = pointers.get(e.pointerId);
    if (!prev) {
      if (e.pointerType === 'mouse') { hoverPos = p; refreshHover(false); }
      return;
    }
    pointers.set(e.pointerId, p);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0) renderer.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dist / pinchDist, false);
      pinchDist = dist;
      return;
    }
    if (!drag) return;
    const dx = p.x - prev.x, dy = p.y - prev.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.moved > 5) {
      if (!canvas.classList.contains('dragging')) { canvas.classList.add('dragging'); if (!pinned) clearHover(); }
      renderer.panBy(dx, dy);
    }
  });

  function endPointer(e) {
    const p = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    const wasClick = drag && drag.id === e.pointerId && drag.moved <= 5 && drag.button === 0 && e.type === 'pointerup';
    if (drag && drag.id === e.pointerId) drag = null;
    canvas.classList.remove('dragging');
    if (!p) return;
    const mouse = e.pointerType === 'mouse';
    if (mouse) hoverPos = p;
    if (wasClick) { if (mouse) clickAt(p); else tapAt(p); }
    else if (mouse) refreshHover(true);
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  // 터치는 손을 떼는 순간에도 pointerleave가 오므로, 마우스가 캔버스를 벗어날 때만 지운다.
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !pointers.size) clearHover(); });

  /** 노드를 찍거나(이미 찍었으면) 해제한다. 선택 팝업을 열었으면 true. */
  function activate(n) {
    if (model.alloc.has(n.id)) { model.deallocate(n); return false; }
    const path = model.pathTo(n);
    if (!path) return false;
    model.allocatePath(path);
    // 게임처럼, 능력치 노드와 선택형 노드는 찍자마자 무엇을 고를지 묻는다.
    if (n.eff.isAttr || n.eff.variants) { openChoice(n); return true; }
    return false;
  }

  function clickAt(p) {
    const n = renderer.nodeAt(p.x, p.y);
    if (!n || n.kind === 'ascStart') { refreshHover(true); return; }
    if (activate(n)) return;
    refreshHover(true);
  }

  /** 터치에는 마우스 올리기가 없으므로, 첫 탭은 설명을 보여 주고 같은 노드를 한 번 더 누르면 찍는다. */
  function tapAt(p) {
    const n = renderer.nodeAt(p.x, p.y);
    if (n && n !== pinned) { pin(n); return; }
    if (n && n.kind !== 'ascStart') activate(n);
    clearHover();
  }

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const p = localPos(e);
    const n = renderer.nodeAt(p.x, p.y);
    if (n && model.alloc.has(n.id) && (n.eff.isAttr || n.eff.variants)) openChoice(n);
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    closeChoice();
    const p = localPos(e);
    const delta = Math.max(-240, Math.min(240, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY));
    renderer.zoomAt(p.x, p.y, Math.exp(-delta * 0.0022), true);
    hoverPos = p;
  }, { passive: false });

  renderer.onViewChange = () => {
    if (!tooltip.hidden && !pinned && !drag) refreshHover(false);
  };

  // ───────────────────────── 기타 입력 ─────────────────────────

  $('class-btn').addEventListener('click', () => toggleClassMenu());
  $('panel-toggle').addEventListener('click', () => setPanelCollapsed(!$('class-panel').classList.contains('collapsed'), true));
  $('asc-row').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-asc]');
    if (!btn) return;
    requestAsc(model.cls.ascs.find((a) => a.id === btn.dataset.asc) || null);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!$('class-panel').contains(e.target)) toggleClassMenu(false);
    if (!choice.hidden && !choice.contains(e.target) && e.target !== canvas) closeChoice();
  });

  const searchInput = $('search');
  searchInput.addEventListener('input', () => { searchCursor = -1; model.search(searchInput.value); });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && model.matches.size) {
      // Enter를 누를 때마다 다음 검색 결과로 이동
      const list = [...model.matches];
      searchCursor = (searchCursor + (e.shiftKey ? -1 : 1) + list.length) % list.length;
      const n = list[searchCursor];
      renderer.flyTo(n.x, n.y, Math.max(renderer.view.zoom, 0.3));
    } else if (e.key === 'Escape') {
      searchInput.value = '';
      model.search('');
      searchInput.blur();
    }
  });

  $('btn-summary').addEventListener('click', () => toggleSummary());
  $('summary-close').addEventListener('click', () => toggleSummary(false));
  $('summary-body').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-node]');
    if (!btn) return;
    const n = model.nodes.get(btn.dataset.node);
    if (n) renderer.flyTo(n.x, n.y, Math.max(renderer.view.zoom, 0.35));
  });
  function applyLanguage() {
    const btn = $('btn-lang');
    btn.hidden = !i18n.available;
    btn.textContent = i18n.korean ? 'English' : '한국어';
    btn.title = i18n.korean ? '노드 문구를 영문 원문으로 보기' : '노드 문구를 한국어로 보기';
    searchInput.placeholder = i18n.available ? '노드 이름·효과 검색 (한글/영문)' : '노드 이름·효과 검색 (영문)';
    renderClassMenu();
    updateHud();
    clearHover();
    renderer.requestDraw();
  }
  $('btn-lang').addEventListener('click', () => { i18n.setLang(i18n.korean ? 'en' : 'ko'); applyLanguage(); });
  $('btn-share').addEventListener('click', openShare);
  $('btn-reset').addEventListener('click', requestReset);

  const centre = () => ({ x: renderer.cssW / 2, y: renderer.cssH / 2 });
  $('zoom-in').addEventListener('click', () => { const c = centre(); renderer.zoomAt(c.x, c.y, 1.6, true); });
  $('zoom-out').addEventListener('click', () => { const c = centre(); renderer.zoomAt(c.x, c.y, 1 / 1.6, true); });
  $('zoom-fit').addEventListener('click', () => renderer.fit(true));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('modal-backdrop').hidden) closeModal();
      else if (!choice.hidden) closeChoice();
      else toggleClassMenu(false);
      return;
    }
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName);
    if ((e.key === '/' && !typing) || (e.key.toLowerCase() === 'f' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  });

  window.addEventListener('resize', () => { closeChoice(); renderer.resize(); });

  // ───────────────────────── 시작 ─────────────────────────

  async function init() {
    buildClassMenu();
    let panelSaved = null;
    try { panelSaved = localStorage.getItem(PANEL_KEY); } catch (err) { panelSaved = null; }
    setPanelCollapsed(panelSaved === '1', false);
    // 트리가 바뀌면(직업 변경·초기화·불러오기 등) 고정해 둔 카드 내용이 낡으므로 닫는다.
    model.onChange(() => { if (pinned) clearHover(); updateHud(); persist(); });
    restore();
    applyLanguage();
    renderer.resize();
    renderer.fit(false);
    try {
      await renderer.loadBase();
    } catch (err) {
      $('loading').textContent = '이미지를 불러오지 못했습니다. assets 폴더가 index.html 옆에 있는지 확인해 주세요.';
      return;
    }
    $('loading').hidden = true;
    renderer.requestDraw();
  }

  window.PoE2.app = { model, renderer };
  init();
})();
