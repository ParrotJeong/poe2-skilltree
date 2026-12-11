/* 캔버스 렌더러: 스프라이트 로딩, 카메라(이동/확대), 트리 그리기, 클릭 판정. */
(function () {
  'use strict';

  const SPRITES = window.POE2_SPRITES;
  const TAU = Math.PI * 2;

  // 스프라이트는 실제 크기의 절반(scale 0.5)으로 들어 있으므로 월드 단위 = 픽셀 × 2.
  const PX = 2;
  const ICON_SIZE = { normal: 68, notable: 98, keystone: 138 };   // 월드 단위
  const ART_SIZE = 3000;        // 중앙 직업 일러스트 지름
  const RING_SIZE = 4000;       // 중앙 원형 테두리 이미지 크기
  const BASE_SHEETS = ['skills', 'skills-disabled', 'frame', 'group-background',
    'mastery-effect-active', 'mastery-effect-disabled'];
  const SERIF = '"Fontin", "Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif';
  const SERIF_KO = '"Noto Serif KR", "Nanum Myeongjo", "Batang", "Malgun Gothic", serif';

  function frameKeyFor(n) {
    const st = n.on ? 'Allocated' : n.can ? 'CanAllocate' : 'Unallocated';
    if (n.kind === 'ascStart') return 'AscendancyStartNode';
    if (n.kind === 'jewel') return 'JewelFrame' + st;
    if (n.ascId) {
      if (n.kind === 'normal') return 'AscendancyFrameNormal' + st;
      if (n.hasVariants || n.raw.isMultipleChoice) return 'AscendancyFrameMultichoice' + st;
      return 'AscendancyFrameNotable' + st;
    }
    const oracle = !!(n.lock && n.lock.ascendancy);   // 오라클 전용 숨은 노드
    if (n.kind === 'keystone') return 'KeystoneFrame' + st;
    if (n.kind === 'notable') return (oracle ? 'OracleFrameNotable' : 'NotableFrame') + st;
    if (oracle) return 'OracleFrame' + st;
    return n.on ? 'PSSkillFrameActive' : n.can ? 'PSSkillFrameHighlighted' : 'PSSkillFrame';
  }

  class Renderer {
    constructor(canvas, model) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.model = model;
      this.images = {};
      // 시트마다 원본·1/2·1/4… 크기의 축소본을 미리 만들어 두고, 화면 배율에 맞는 것을 골라 그린다.
      // (큰 이미지를 매 프레임 고품질로 줄여 그리면 매우 느리다.)
      this.mips = {};
      // 아이콘(할당/미할당)과 프레임을 한 장으로 합친 시트에서 각 구역이 시작하는 y 좌표.
      // 노드를 전부 같은 텍스처에서 그리면 GPU가 한 번에 묶어 처리할 수 있다.
      this.atlasY = { on: 0, off: 0, frame: 0 };
      this.classSheets = new Map();               // 직업 일러스트 시트 (필요할 때 로드)
      this.view = { x: 0, y: 0, zoom: 0.05 };
      this.minZoom = 0.02;
      this.maxZoom = 0.8;
      this.dpr = 1;
      this.cssW = 0; this.cssH = 0;
      this.scale = 1;                             // 월드 단위 → 기기 픽셀 (draw에서 갱신)
      this.hover = null;
      this.previewAdd = new Set();                // 클릭하면 새로 찍힐 노드
      this.previewRemove = new Set();             // 클릭하면 해제될 노드
      this.paths = null;
      this.drawList = [];
      this.masteries = [];
      this.cacheVersion = -1;
      this.anim = null;
      this.raf = 0;
      this.onViewChange = null;
      model.onChange(() => this.requestDraw());
    }

    // ───────────────────────── 이미지 ─────────────────────────

    _loadImage(file) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('이미지를 불러오지 못했습니다: ' + file));
        img.src = 'assets/' + file;
      });
    }

    async loadBase() {
      const imgs = await Promise.all(BASE_SHEETS.map((name) => this._loadImage(SPRITES[name].image)));
      BASE_SHEETS.forEach((name, i) => { this.images[name] = imgs[i]; });
      const [atlas, ring, masteryOn, masteryOff] = await Promise.all([
        this._mipChain(this._buildAtlas(), 3),
        this._mipChain(this.images['group-background'], 5),
        this._mipChain(this.images['mastery-effect-active'], 4),
        this._mipChain(this.images['mastery-effect-disabled'], 4),
      ]);
      Object.assign(this.mips, { atlas, ring, masteryOn, masteryOff });
    }

    /** 원형으로 자른 아이콘 시트 두 장과 프레임 시트를 세로로 이어 붙인다. */
    _buildAtlas() {
      const on = this._maskCircles(this.images['skills'], SPRITES['skills'].frames);
      const off = this._maskCircles(this.images['skills-disabled'], SPRITES['skills-disabled'].frames);
      const frame = this.images['frame'];
      const pad = (v) => Math.ceil(v / 8) * 8;     // 1/8 축소본에서도 좌표가 정수로 떨어지게
      this.atlasY = { on: 0, off: pad(on.height), frame: pad(on.height) + pad(off.height) };
      const c = document.createElement('canvas');
      c.width = pad(Math.max(on.width, off.width, frame.naturalWidth));
      c.height = this.atlasY.frame + pad(frame.naturalHeight);
      const g = c.getContext('2d');
      g.drawImage(on, 0, this.atlasY.on);
      g.drawImage(off, 0, this.atlasY.off);
      g.drawImage(frame, 0, this.atlasY.frame);
      return c;
    }

    /**
     * source와, 그것을 절반씩 줄인 사본 `extra`장을 배열로 돌려준다.
     * 가능하면 ImageBitmap으로 바꿔 둔다(반복해서 그릴 때 가장 빠르다).
     */
    async _mipChain(source, extra) {
      const chain = [source];
      let prev = source;
      let w = source.naturalWidth || source.width, h = source.naturalHeight || source.height;
      for (let i = 0; i < extra; i++) {
        w = Math.ceil(w / 2); h = Math.ceil(h / 2);
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.scale(0.5, 0.5);
        g.drawImage(prev, 0, 0);
        chain.push(c);
        prev = c;
      }
      if (typeof createImageBitmap === 'function') {
        try {
          return await Promise.all(chain.map((item) => createImageBitmap(item)));
        } catch (err) {
          // 지원하지 않거나 막힌 환경에서는 원본/캔버스를 그대로 쓴다.
        }
      }
      return chain;
    }

    /**
     * 시트의 프레임 f([x, y, w, h], 원본 픽셀)를 월드 좌표 사각형에 그린다.
     * 화면에 찍히는 크기에 가장 가까운 축소본을 골라 쓴다.
     */
    _blit(ctx, chain, f, dx, dy, dw, dh) {
      const ratio = dw * this.scale / f[2];        // 원본 1px이 화면에서 차지하는 기기 픽셀 수
      let level = 0;
      while (level < chain.length - 1 && ratio * (2 << level) <= 1.15) level++;
      const k = 1 / (1 << level);
      ctx.drawImage(chain[level], f[0] * k, f[1] * k, f[2] * k, f[3] * k, dx, dy, dw, dh);
    }

    /** 아이콘 시트의 네모난 아이콘들을 원형으로 잘라 둔다(프레임 밖으로 모서리가 비치지 않게). */
    _maskCircles(img, frames) {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.beginPath();
      for (const key in frames) {
        const f = frames[key];
        const cx = f[0] + f[2] / 2, cy = f[1] + f[3] / 2;
        g.moveTo(cx + f[2] / 2 - 0.5, cy);
        g.ellipse(cx, cy, f[2] / 2 - 0.5, f[3] / 2 - 0.5, 0, 0, TAU);
      }
      g.fill();
      g.globalCompositeOperation = 'source-in';
      g.drawImage(img, 0, 0);
      return c;
    }

    _ensureClassSheet(cls) {
      let entry = this.classSheets.get(cls.sheet);
      if (!entry) {
        entry = { chain: null };
        this.classSheets.set(cls.sheet, entry);
        this._loadImage(SPRITES[cls.sheet].image).then((img) => this._mipChain(img, 4)).then((chain) => {
          entry.chain = chain;
          // 일러스트 한 장이 디코딩되면 수십 MB라, 지금 직업 것만 남긴다.
          for (const key of [...this.classSheets.keys()]) {
            if (key !== this.model.cls.sheet) this.classSheets.delete(key);
          }
          this.requestDraw();
        }).catch(() => {});
      }
      return entry.chain;
    }

    // ───────────────────────── 카메라 ─────────────────────────

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.cssW = rect.width; this.cssH = rect.height;
      this.canvas.width = Math.round(rect.width * this.dpr);
      this.canvas.height = Math.round(rect.height * this.dpr);
      const fit = this._fitZoom();
      this.minZoom = fit * 0.85;
      if (this.view.zoom < this.minZoom) this.view.zoom = this.minZoom;
      this.requestDraw();
    }

    _fitZoom() {
      const extent = 13500 * 2;   // 메인 트리의 대략적인 지름
      return Math.min(this.cssW, this.cssH) / extent;
    }

    fit(animate) {
      const target = { x: 0, y: 0, zoom: this._fitZoom() };
      if (animate) this.flyTo(target.x, target.y, target.zoom);
      else { Object.assign(this.view, target); this._viewChanged(); }
    }

    screenToWorld(sx, sy) {
      const v = this.view;
      return { x: v.x + (sx - this.cssW / 2) / v.zoom, y: v.y + (sy - this.cssH / 2) / v.zoom };
    }

    worldToScreen(wx, wy) {
      const v = this.view;
      return { x: (wx - v.x) * v.zoom + this.cssW / 2, y: (wy - v.y) * v.zoom + this.cssH / 2 };
    }

    panBy(dxPx, dyPx) {
      this.anim = null;
      this.view.x -= dxPx / this.view.zoom;
      this.view.y -= dyPx / this.view.zoom;
      this._clampView();
      this._viewChanged();
    }

    /** 화면 좌표 (sx, sy) 아래의 지점을 고정한 채 확대/축소한다. */
    zoomAt(sx, sy, factor, smooth) {
      const current = this.anim && this.anim.kind === 'zoom' ? this.anim.zoom : this.view.zoom;
      const target = Math.max(this.minZoom, Math.min(this.maxZoom, current * factor));
      if (!smooth) {
        this.anim = null;
        this._applyZoom(sx, sy, target);
        return;
      }
      this.anim = { kind: 'zoom', zoom: target, sx, sy };
      this.requestDraw();
    }

    _applyZoom(sx, sy, zoom) {
      const before = this.screenToWorld(sx, sy);
      this.view.zoom = zoom;
      const after = this.screenToWorld(sx, sy);
      this.view.x += before.x - after.x;
      this.view.y += before.y - after.y;
      this._clampView();
      this._viewChanged();
    }

    flyTo(x, y, zoom) {
      this.anim = { kind: 'fly', x, y, zoom: Math.max(this.minZoom, Math.min(this.maxZoom, zoom)) };
      this.requestDraw();
    }

    _clampView() {
      const lim = 15500;
      this.view.x = Math.max(-lim, Math.min(lim, this.view.x));
      this.view.y = Math.max(-lim, Math.min(lim, this.view.y));
    }

    _viewChanged() {
      if (this.onViewChange) this.onViewChange(this.view);
      this.requestDraw();
    }

    _stepAnimation() {
      const a = this.anim;
      if (!a) return;
      const v = this.view;
      if (a.kind === 'zoom') {
        const next = v.zoom + (a.zoom - v.zoom) * 0.28;
        const done = Math.abs(a.zoom - next) < a.zoom * 0.002;
        this._applyZoomQuiet(a.sx, a.sy, done ? a.zoom : next);
        if (done) this.anim = null;
      } else {
        const k = 0.2;
        v.x += (a.x - v.x) * k; v.y += (a.y - v.y) * k;
        v.zoom *= Math.pow(a.zoom / v.zoom, k);
        const done = Math.hypot(a.x - v.x, a.y - v.y) * v.zoom < 0.5 && Math.abs(a.zoom / v.zoom - 1) < 0.003;
        if (done) { v.x = a.x; v.y = a.y; v.zoom = a.zoom; this.anim = null; }
      }
      if (this.onViewChange) this.onViewChange(v);
    }

    _applyZoomQuiet(sx, sy, zoom) {
      const before = this.screenToWorld(sx, sy);
      this.view.zoom = zoom;
      const after = this.screenToWorld(sx, sy);
      this.view.x += before.x - after.x;
      this.view.y += before.y - after.y;
      this._clampView();
    }

    // ───────────────────────── 클릭 판정 ─────────────────────────

    nodeAt(sx, sy) {
      if (this.cacheVersion !== this.model.version) this._rebuildCache();
      const w = this.screenToWorld(sx, sy);
      const minR = 7 / this.view.zoom;     // 멀리서 볼 때도 최소 7px은 잡히게
      let best = null, bestD = Infinity;
      for (const n of this.drawList) {
        if (!n.radius) continue;
        const r = Math.max(n.radius, minR);
        const d = Math.hypot(n.x - w.x, n.y - w.y);
        if (d <= r && d / r < bestD) { best = n; bestD = d / r; }
      }
      return best;
    }

    setHover(node, addNodes, removeNodes) {
      this.hover = node || null;
      this.previewAdd = new Set(addNodes || []);
      this.previewRemove = new Set(removeNodes || []);
      this.requestDraw();
    }

    // ───────────────────────── 그리기 준비 ─────────────────────────

    _rebuildCache() {
      const model = this.model;
      const frames = SPRITES.frame.frames;
      const onFrames = SPRITES['skills'].frames, offFrames = SPRITES['skills-disabled'].frames;
      const layer = { normal: 0, jewel: 1, notable: 2, keystone: 3, ascStart: 4 };

      this.drawList = [];
      this.masteries = [];
      for (const n of model.list) {
        if (!n.vis) continue;
        if (n.kind === 'mastery') { this.masteries.push(n); continue; }
        this.drawList.push(n);
        const kind = n.kind === 'keystone' ? 'keystone' : n.kind === 'notable' ? 'notable' : 'normal';
        n.iconSize = n.kind === 'jewel' || n.kind === 'ascStart' ? 0 : ICON_SIZE[kind];
        n.iconRect = null;
        if (n.iconSize && n.eff.icon) {
          const table = n.on ? onFrames : offFrames;
          const suffix = (n.on ? 'Active:' : 'Inactive:') + n.eff.icon;
          const f = table[kind + suffix] || table['notable' + suffix] || table['normal' + suffix] ||
            table['keystone' + suffix];
          if (f) n.iconRect = [f[0], f[1] + (n.on ? this.atlasY.on : this.atlasY.off), f[2], f[3]];
        }
        const fr = frames['frame:' + frameKeyFor(n)];
        n.frameRect = fr ? [fr[0], fr[1] + this.atlasY.frame, fr[2], fr[3]] : null;
        n.frameSize = fr ? Math.max(fr[2], fr[3]) * PX : 100;
      }
      this.drawList.sort((a, b) => (layer[a.kind] - layer[b.kind]) || ((a.ascId ? 1 : 0) - (b.ascId ? 1 : 0)));

      const paths = [new Path2D(), new Path2D(), new Path2D()];
      for (const e of model.edges) {
        if (!e.vis) continue;
        this._addEdge(paths[e.state], e);
      }
      this.paths = paths;
      this.cacheVersion = model.version;
    }

    _addEdge(path, e) {
      path.moveTo(e.a.x, e.a.y);
      if (e.arc) path.arc(e.arc.cx, e.arc.cy, e.arc.r, e.arc.a0, e.arc.a1, e.arc.ccw);
      else path.lineTo(e.b.x, e.b.y);
    }

    requestDraw() {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this._stepAnimation();
        this.draw();
        if (this.anim) this.requestDraw();
      });
    }

    // ───────────────────────── 그리기 ─────────────────────────

    draw() {
      const model = this.model;
      if (!model.cls || !this.mips.masteryOff) return;
      if (this.cacheVersion !== model.version) this._rebuildCache();

      const ctx = this.ctx, dpr = this.dpr, v = this.view;
      const W = this.canvas.width, H = this.canvas.height;
      const s = v.zoom * dpr;                       // 월드 단위 → 기기 픽셀
      this.scale = s;
      const px = 1 / v.zoom;                        // CSS 1px에 해당하는 월드 길이

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#08070d';
      ctx.fillRect(0, 0, W, H);
      ctx.setTransform(s, 0, 0, s, W / 2 - v.x * s, H / 2 - v.y * s);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'low';             // 축소본을 골라 쓰므로 단순 보간이면 충분하다

      // 화면에 보이는 월드 영역
      const hw = W / 2 / s, hh = H / 2 / s;
      const x0 = v.x - hw, x1 = v.x + hw, y0 = v.y - hh, y1 = v.y + hh;
      const inView = (x, y, m) => x > x0 - m && x < x1 + m && y > y0 - m && y < y1 + m;

      this._drawBackdrop(ctx);
      this._drawCentreArt(ctx);
      this._drawMasteries(ctx, inView, v.zoom);
      this._drawEdges(ctx, px);
      this._drawRing(ctx);
      this._drawFlavour(ctx);
      this._drawNodes(ctx, inView, v.zoom, px);
      this._drawHighlights(ctx, inView, px);

      // 화면 가장자리를 살짝 어둡게
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.6);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, 'rgba(0,0,0,0.55)');
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, W, H);
    }

    _drawBackdrop(ctx) {
      const g = ctx.createRadialGradient(0, 0, 1200, 0, 0, 16000);
      g.addColorStop(0, '#1b1a2a');
      g.addColorStop(0.35, '#121120');
      g.addColorStop(1, '#08070d');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, 16000, 0, TAU);
      ctx.fill();
    }

    _drawCentreArt(ctx) {
      const model = this.model;
      const chain = this._ensureClassSheet(model.cls);
      if (!chain) return;
      const key = model.cls.framePrefix + (model.asc ? model.asc.frame : 0);
      const f = SPRITES[model.cls.sheet].frames[key] || SPRITES[model.cls.sheet].frames[model.cls.framePrefix + '0'];
      if (!f) return;
      this._blit(ctx, chain, f, -ART_SIZE / 2, -ART_SIZE / 2, ART_SIZE, ART_SIZE);
      if (model.asc) {
        // 전직 노드가 일러스트 위에서 잘 보이도록 살짝 눌러 준다.
        ctx.fillStyle = 'rgba(6,5,10,0.28)';
        ctx.beginPath(); ctx.arc(0, 0, ART_SIZE / 2 - 4, 0, TAU); ctx.fill();
      }
    }

    _drawRing(ctx) {
      const chain = this.mips.ring;
      const frames = SPRITES['group-background'].frames;
      const ring = frames['startNode:MainCircle'], active = frames['startNode:MainCircleActive'];
      const half = RING_SIZE / 2;
      if (ring) this._blit(ctx, chain, ring, -half, -half, RING_SIZE, RING_SIZE);
      if (active) {
        // 금색 장식이 12시 방향에 그려져 있어, 선택한 직업의 시작 방향으로 돌려 그린다.
        ctx.save();
        ctx.rotate(this.model.cls.angle);
        this._blit(ctx, chain, active, -half, -half, RING_SIZE, RING_SIZE);
        ctx.restore();
      }
    }

    _drawMasteries(ctx, inView, zoom) {
      const onChain = this.mips.masteryOn, offChain = this.mips.masteryOff;
      const onFrames = SPRITES['mastery-effect-active'].frames, offFrames = SPRITES['mastery-effect-disabled'].frames;
      for (const n of this.masteries) {
        if (!inView(n.x, n.y, 300)) continue;
        const lit = n.nbrs.some((m) => m.on && !m.isClassStart);
        const f = lit ? onFrames['masteryEffectActive:' + n.raw.activeEffectImage]
          : offFrames['masteryEffectInactive:' + n.raw.activeEffectImage];
        if (!f) continue;
        const w = f[2] * PX, h = f[3] * PX;
        if (!lit && w * zoom < 7) continue;
        ctx.globalAlpha = lit ? 1 : 0.85;
        this._blit(ctx, lit ? onChain : offChain, f, n.x - w / 2, n.y - h / 2, w, h);
      }
      ctx.globalAlpha = 1;
    }

    _drawEdges(ctx, px) {
      const [normal, inter, active] = this.paths;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      const lw = (world, minPx) => Math.max(world, minPx * px);

      // 미할당: 어두운 선에 옅은 테두리
      ctx.strokeStyle = 'rgba(92,86,74,0.95)'; ctx.lineWidth = lw(13, 1.3); ctx.stroke(normal);
      ctx.strokeStyle = '#1b160c'; ctx.lineWidth = lw(8, 0.6); ctx.stroke(normal);

      // 할당 가능(한쪽만 할당): 갈색 톤
      ctx.strokeStyle = 'rgba(138,112,62,0.95)'; ctx.lineWidth = lw(13, 1.4); ctx.stroke(inter);
      ctx.strokeStyle = '#2c1d06'; ctx.lineWidth = lw(8, 0.6); ctx.stroke(inter);

      // 할당됨: 금색 발광선
      ctx.strokeStyle = 'rgba(255,190,96,0.16)'; ctx.lineWidth = lw(40, 5); ctx.stroke(active);
      ctx.strokeStyle = 'rgba(150,112,52,0.9)'; ctx.lineWidth = lw(20, 2.6); ctx.stroke(active);
      ctx.strokeStyle = '#d2aa66'; ctx.lineWidth = lw(13, 1.7); ctx.stroke(active);
      ctx.strokeStyle = '#fff6d6'; ctx.lineWidth = lw(5, 0.7); ctx.stroke(active);

      // 마우스를 올린 노드까지의 경로 / 함께 해제될 구간 미리보기
      if (this.previewAdd.size || this.previewRemove.size) {
        const add = new Path2D(), remove = new Path2D();
        for (const e of this.model.edges) {
          if (!e.vis) continue;
          const aAdd = this.previewAdd.has(e.a), bAdd = this.previewAdd.has(e.b);
          if ((aAdd && (bAdd || e.b.on)) || (bAdd && e.a.on)) this._addEdge(add, e);
          else if (e.state === 2 && (this.previewRemove.has(e.a) || this.previewRemove.has(e.b))) this._addEdge(remove, e);
        }
        ctx.strokeStyle = 'rgba(190,225,255,0.22)'; ctx.lineWidth = lw(34, 5); ctx.stroke(add);
        ctx.strokeStyle = '#cfe6ff'; ctx.lineWidth = lw(9, 1.6); ctx.stroke(add);
        ctx.strokeStyle = 'rgba(255,70,50,0.28)'; ctx.lineWidth = lw(34, 5); ctx.stroke(remove);
        ctx.strokeStyle = '#ff6a4d'; ctx.lineWidth = lw(9, 1.6); ctx.stroke(remove);
      }
    }

    _drawFlavour(ctx) {
      const asc = this.model.asc;
      if (!asc || !asc.flavour || !asc.flavourRect) return;
      const rect = asc.flavourRect;
      const i18n = window.PoE2.i18n;
      const text = i18n.flavour([asc.flavour]).lines.join(' ');
      const korean = /[가-힣]/.test(text);
      const size = korean ? 52 : 58;
      ctx.save();
      // 한글은 기울임꼴이 어색하므로 바로 세운 명조 계열로 쓴다.
      ctx.font = korean ? size + 'px ' + SERIF_KO : 'italic ' + size + 'px ' + SERIF;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const words = text.split(/\s+/);
      const lines = [];
      let line = '';
      for (const word of words) {
        const test = line ? line + ' ' + word : word;
        if (line && ctx.measureText(test).width > rect.width) { lines.push(line); line = word; }
        else line = test;
      }
      if (line) lines.push(line);
      const lh = size * 1.25;
      const top = rect.y - (lines.length - 1) * lh / 2;
      ctx.shadowColor = 'rgba(0,0,0,0.95)';
      ctx.shadowBlur = 14 * this.view.zoom * this.dpr;
      ctx.fillStyle = '#' + asc.flavourColour;
      ctx.globalAlpha = 0.9;
      // 일러스트 위에서도 읽히도록 어두운 외곽선을 먼저 두른다.
      ctx.lineJoin = 'round';
      ctx.lineWidth = size * 0.14;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      lines.forEach((row, i) => {
        ctx.strokeText(row, rect.x, top + i * lh);
        ctx.fillText(row, rect.x, top + i * lh);
      });
      ctx.restore();
    }

    _drawNodes(ctx, inView, zoom, px) {
      const atlas = this.mips.atlas;
      const dots = { off: [], can: [], on: [] };

      for (const n of this.drawList) {
        if (!inView(n.x, n.y, 130)) continue;
        // 너무 작게 보이는 노드는 점으로 대신한다.
        if (n.frameSize * zoom < (n.kind === 'normal' ? 6 : 4.5)) {
          (n.on ? dots.on : n.can ? dots.can : dots.off).push(n);
          continue;
        }
        if (n.iconRect) {
          const f = n.iconRect, size = n.iconSize;
          this._blit(ctx, atlas, f, n.x - size / 2, n.y - size / 2, size, size);
        }
        if (n.frameRect) {
          const f = n.frameRect;
          this._blit(ctx, atlas, f, n.x - f[2], n.y - f[3], f[2] * PX, f[3] * PX);
        }
      }

      const drawDots = (list, colour, minPx) => {
        if (!list.length) return;
        ctx.fillStyle = colour;
        ctx.beginPath();
        for (const n of list) {
          const r = Math.max(n.frameSize * 0.36, minPx * px);
          ctx.moveTo(n.x + r, n.y);
          ctx.arc(n.x, n.y, r, 0, TAU);
        }
        ctx.fill();
      };
      drawDots(dots.off, '#57503f', 1.1);
      drawDots(dots.can, '#a08652', 1.3);
      drawDots(dots.on, '#f2d596', 1.7);
    }

    _drawHighlights(ctx, inView, px) {
      const ringRadius = (n) => Math.max(n.frameSize * 0.56, 7 * px);

      // 검색 결과
      const matches = this.model.matches;
      if (matches.size) {
        const path = new Path2D();
        for (const n of matches) {
          if (!inView(n.x, n.y, 200)) continue;
          const r = ringRadius(n);
          path.moveTo(n.x + r, n.y);
          path.arc(n.x, n.y, r, 0, TAU);
        }
        ctx.strokeStyle = 'rgba(255,90,60,0.30)'; ctx.lineWidth = Math.max(30, 7 * px); ctx.stroke(path);
        ctx.strokeStyle = '#ff8a5c'; ctx.lineWidth = Math.max(9, 2 * px); ctx.stroke(path);
      }

      const ring = (nodes, glow, core) => {
        if (!nodes.size) return;
        const path = new Path2D();
        for (const n of nodes) {
          if (!n.vis) continue;
          const r = ringRadius(n);
          path.moveTo(n.x + r, n.y);
          path.arc(n.x, n.y, r, 0, TAU);
        }
        ctx.strokeStyle = glow; ctx.lineWidth = Math.max(22, 5 * px); ctx.stroke(path);
        ctx.strokeStyle = core; ctx.lineWidth = Math.max(6, 1.4 * px); ctx.stroke(path);
      };
      ring(this.previewAdd, 'rgba(190,225,255,0.22)', '#cfe6ff');
      ring(this.previewRemove, 'rgba(255,70,50,0.28)', '#ff6a4d');

      const h = this.hover;
      if (h && h.vis && !this.previewAdd.has(h) && !this.previewRemove.has(h)) {
        const r = ringRadius(h);
        ctx.beginPath(); ctx.arc(h.x, h.y, r, 0, TAU);
        ctx.strokeStyle = 'rgba(255,236,190,0.25)'; ctx.lineWidth = Math.max(22, 5 * px); ctx.stroke();
        ctx.strokeStyle = '#ffeec4'; ctx.lineWidth = Math.max(6, 1.4 * px); ctx.stroke();
      }
    }
  }

  window.PoE2 = window.PoE2 || {};
  window.PoE2.Renderer = Renderer;
})();
