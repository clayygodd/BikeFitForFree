export class AngleChart {
  constructor(canvas, onSelectFrame) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onSelectFrame = onSelectFrame;
    this.analytics = null;
    this.currentFrame = 0;
    this.trimStart = 0;
    this.trimEnd = 0;
    this.pad = { left: 38, right: 14, top: 14, bottom: 22 };
    this._dragging = false;

    this._bindEvents();
  }

  _bindEvents() {
    const pick = (ev) => {
      if (!this.analytics || !this.analytics.frames?.length) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const plotW = Math.max(1, rect.width - this.pad.left - this.pad.right);
      const frac = Math.max(0, Math.min(1, (x - this.pad.left) / plotW));
      const frame = Math.round(frac * (this.analytics.frames.length - 1));
      this.onSelectFrame(frame);
    };

    this.canvas.addEventListener("pointerdown", (ev) => {
      this._dragging = true;
      this.canvas.setPointerCapture(ev.pointerId);
      pick(ev);
    });
    this.canvas.addEventListener("pointermove", (ev) => {
      if (this._dragging) pick(ev);
    });
    this.canvas.addEventListener("pointerup", () => {
      this._dragging = false;
    });
  }

  setData({ analytics, currentFrame, trimStart, trimEnd }) {
    this.analytics = analytics;
    this.currentFrame = currentFrame;
    this.trimStart = trimStart;
    this.trimEnd = trimEnd;
    this.render();
  }

  setCurrentFrame(frame) {
    this.currentFrame = frame;
    this.render();
  }

  render() {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(200, Math.round(rect.width));
    const h = Math.max(120, Math.round(rect.height || 150));
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const { left, right, top, bottom } = this.pad;
    const plotW = w - left - right;
    const plotH = h - top - bottom;

    const minY = 20;
    const maxY = 170;
    const yToPx = (deg) => top + plotH - ((deg - minY) / (maxY - minY)) * plotH;

    const isLight = typeof document !== "undefined" && document.documentElement.dataset.theme === "light";
    const gridCol = isLight ? "rgba(71, 85, 105, 0.16)" : "rgba(139, 155, 180, 0.14)";
    const axisCol = isLight ? "#475569" : "#8b9bb4";
    const bandCol = isLight ? "rgba(22, 163, 74, 0.10)" : "rgba(74, 238, 74, 0.08)";
    const dimCol = isLight ? "rgba(15, 23, 42, 0.10)" : "rgba(0, 0, 0, 0.38)";
    const kneeCol = isLight ? "#16a34a" : "#4aee4a";
    const hipCol = isLight ? "#0284c7" : "#38bdf8";
    const torsoCol = isLight ? "rgba(217, 119, 6, 0.85)" : "rgba(251, 191, 36, 0.72)";
    const tdcCol = isLight ? "#d97706" : "#fbbf24";
    const playheadCol = isLight ? "rgba(15, 23, 42, 0.85)" : "rgba(255, 255, 255, 0.85)";

    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    ctx.font = '11px "Segoe UI", sans-serif';
    ctx.fillStyle = axisCol;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";

    for (const tick of [40, 80, 120, 150]) {
      const y = yToPx(tick);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + plotW, y);
      ctx.stroke();
      ctx.fillText(`${tick}°`, left - 6, y);
    }

    const frames = this.analytics?.frames || [];
    if (frames.length < 2) {
      ctx.restore();
      return;
    }

    const n = frames.length;
    const xToPx = (f) => left + (f / Math.max(1, n - 1)) * plotW;

    const bdcRange = this.analytics?.preset_ranges?.bdc_knee;
    if (bdcRange) {
      const yTop = yToPx(bdcRange[2]);
      const yBot = yToPx(bdcRange[1]);
      ctx.fillStyle = bandCol;
      ctx.fillRect(left, yTop, plotW, Math.max(1, yBot - yTop));
    }

    ctx.fillStyle = dimCol;
    if (this.trimStart > 0) {
      ctx.fillRect(left, top, xToPx(this.trimStart) - left, plotH);
    }
    if (this.trimEnd < n - 1) {
      const tx = xToPx(this.trimEnd);
      ctx.fillRect(tx, top, left + plotW - tx, plotH);
    }

    const drawSeries = (key, color, lineW = 1.8) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineW;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        const val = frames[i][key];
        if (val === null || val === undefined) {
          started = false;
          continue;
        }
        const x = xToPx(i);
        const y = Math.max(top, Math.min(top + plotH, yToPx(val)));
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    drawSeries("torso", torsoCol, 1.4);
    drawSeries("hip", hipCol, 1.7);
    drawSeries("knee", kneeCol, 2.1);

    for (const bf of this.analytics.bdc_frames || []) {
      const val = frames[bf]?.knee;
      if (val == null) continue;
      const x = xToPx(bf);
      const y = yToPx(val);
      ctx.save();
      ctx.fillStyle = kneeCol;
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillRect(-3.8, -3.8, 7.6, 7.6);
      ctx.restore();
    }

    for (const tf of this.analytics.tdc_frames || []) {
      const val = frames[tf]?.knee;
      if (val == null) continue;
      const x = xToPx(tf);
      const y = yToPx(val);
      ctx.save();
      ctx.fillStyle = tdcCol;
      ctx.beginPath();
      ctx.moveTo(x, y - 5);
      ctx.lineTo(x - 4.5, y + 4);
      ctx.lineTo(x + 4.5, y + 4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    const pxCur = xToPx(this.currentFrame);
    ctx.save();
    ctx.strokeStyle = playheadCol;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pxCur, top);
    ctx.lineTo(pxCur, top + plotH);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = axisCol;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const steps = 5;
    for (let s = 0; s <= steps; s++) {
      const f = Math.round((s / steps) * (n - 1));
      const ts = frames[f]?.timestamp ?? 0;
      ctx.fillText(`${ts.toFixed(1)}s`, xToPx(f), top + plotH + 5);
    }

    ctx.restore();
  }
}
