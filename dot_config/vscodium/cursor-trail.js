// Cursor trail in the style of Ghostty's cursor_warp shader.
// Injected app-wide (all profiles) by Custom CSS and JS Loader (vscode_custom_css.imports).
// Draws on a canvas above everything, without capturing the mouse:
// - when the focused editor's cursor jumps, a solid smear goes from the old position
//   to the new one and shrinks into the cursor (like Ghostty, no fade);
// - when the editor has been unfocused for BLUR_DELAY (another window, terminal, sidebar...),
//   a solid one-cell block appears where the cursor was, without animation;
// - when focus returns, the block shrinks into the underline with the same trail;
// - on tab switch, the trail goes from the old tab's cursor to the new one's.
// Only paints where the editor text is visible (no palettes, menus or widgets on top).
(function () {
  const COLOR = '238, 104, 87'; // #ee6857, the cursor red
  const DURATION = 200; // ms, same as the shader's DURATION
  const ALPHA = 1; // Ghostty paints it opaque
  const BLUR_DELAY = 200; // ms unfocused before showing the block (a click on a tab takes less)

  function start() {
    const canvas = document.createElement('canvas');
    canvas.id = 'cursor-trail-overlay';
    canvas.style.cssText =
      'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2000;'; // below the command palette and menus (2550+)
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');

    function resize() {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(window.innerWidth * dpr);
      canvas.height = Math.round(window.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    window.addEventListener('resize', resize);
    resize();

    // An editor's primary cursor, even when hidden for lack of focus (as long as it is laid out).
    function rectOf(ed) {
      const el = ed.querySelector('.cursors-layer .cursor');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      return { x: r.left, y: r.top, w: Math.max(r.width, 2), h: Math.max(r.height, 2) };
    }

    // Which document the editor shows: Monaco reuses the same widget when switching tabs
    // within a group, so comparing the element is not enough. Don't use the tab title:
    // for an unsaved file it is its first line and changes while typing.
    function keyOf(ed) {
      return ed.getAttribute('data-uri') || '';
    }

    // Is this editor's text visible at that point? Avoids painting over palettes, menus,
    // autocomplete or other panels covering the editor.
    const COVERS = '.contentWidgets, .overflowingContentWidgets, .overlayWidgets, .monaco-hover, .suggest-widget, .find-widget';
    function visibleAt(rect, ed) {
      if (!ed || !ed.isConnected) return false;
      const hit = document.elementFromPoint(rect.x + rect.w / 2, rect.y + rect.h / 2);
      return !!hit && ed.contains(hit) && !hit.closest(COVERS);
    }

    function focusedCursor() {
      if (!document.hasFocus()) return null;
      const ed = document.querySelector('.monaco-editor.focused');
      if (!ed) return null;
      const rect = rectOf(ed);
      return rect ? { el: ed, key: keyOf(ed), rect } : null;
    }

    // One-cell block: same x and width as the cursor, line height of that editor.
    function blockOf(r, ed) {
      const line = ed && ed.querySelector('.view-line');
      const lh = line ? line.getBoundingClientRect().height : r.h;
      const w = Math.max(r.w, lh * 0.5);
      return { x: r.x, y: r.y + r.h - lh, w, h: lh };
    }

    function corners(r) {
      return [
        [r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h],
      ];
    }

    // Convex hull (monotone chain) of the corners of both rectangles.
    function hull(points) {
      const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const lower = [];
      for (const q of p) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
        lower.push(q);
      }
      const upper = [];
      for (let i = p.length - 1; i >= 0; i--) {
        const q = p[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
        upper.push(q);
      }
      upper.pop();
      lower.pop();
      return lower.concat(upper);
    }

    function fillPoly(poly) {
      ctx.beginPath();
      poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
    }

    let last = null; // { el, key, rect }: last focused editor and where its cursor was
    let blurAt = null; // when the editor lost focus (null while focused)
    let blocked = false; // unfocused past BLUR_DELAY: paint the block
    let anim = null; // { from, to, ed, t0, tail }
    let drawn = false;

    // Where the last editor's cursor is now (follows scrolling while still laid out).
    function lastRect() {
      return (last.el.isConnected && rectOf(last.el)) || last.rect;
    }

    function startTrail(from, to, ed, now) {
      anim = { from, to, ed, t0: now, tail: from };
    }

    function moved(a, b) {
      return Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5;
    }

    function frame(now) {
      const cur = focusedCursor();

      if (cur) {
        const r = cur.rect;
        const sameDoc = last && last.el === cur.el && last.key === cur.key;
        if (blocked) {
          // Focus returns: from the block (same spot, or where the old tab was) to the underline.
          const from = sameDoc ? blockOf(lastRect(), last.el) : blockOf(last.rect, last.el);
          startTrail(from, r, cur.el, now);
        } else if (last && (!sameDoc || moved(r, last.rect))) {
          // Jump within the document, or tab switch: trail from the old cursor to the new one.
          // If a trail was already running, the new one starts where its tail was.
          startTrail(anim ? anim.tail : last.rect, r, cur.el, now);
        }
        blocked = false;
        blurAt = null;
        last = { el: cur.el, key: cur.key, rect: r };
      } else if (last && !blocked) {
        if (blurAt === null) blurAt = now;
        else if (now - blurAt >= BLUR_DELAY) blocked = true;
      }

      if (anim || drawn) {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        drawn = false;
      }
      ctx.fillStyle = `rgba(${COLOR}, ${ALPHA})`;
      if (anim) {
        const t = (now - anim.t0) / DURATION;
        if (t >= 1) {
          anim = null;
        } else {
          const e = 1 - Math.pow(1 - t, 3);
          const f = anim.from;
          const to = anim.to;
          const tail = {
            x: f.x + (to.x - f.x) * e,
            y: f.y + (to.y - f.y) * e,
            w: f.w + (to.w - f.w) * e,
            h: f.h + (to.h - f.h) * e,
          };
          anim.tail = tail;
          if (visibleAt(to, anim.ed)) {
            fillPoly(hull(corners(tail).concat(corners(to))));
            drawn = true;
          }
        }
      }
      if (blocked && !anim) {
        const b = blockOf(lastRect(), last.el);
        if (visibleAt(b, last.el)) {
          fillPoly(corners(b));
          drawn = true;
        }
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  if (document.body) start();
  else window.addEventListener('DOMContentLoaded', start);
})();
