import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

/**
 * The horizontal row of participant thumbnails beside the main stage
 * (2026-12-04). It used to be a bare `overflow-x-auto` div with the scrollbar
 * hidden, so on a computer there was no way to reach the tiles past the right
 * edge (a mouse wheel scrolls vertically, and there was no scrollbar to drag).
 * Now it:
 *  - scrolls sideways with a normal touch swipe (pan-x, momentum, snap),
 *  - turns a vertical mouse-wheel / trackpad scroll into a sideways scroll,
 *  - can be dragged with the mouse,
 *  - shows left / right arrow buttons whenever there's more to see.
 * Tiles are centred when they all fit (auto margins, which, unlike
 * justify-center, don't cut off the first tile when they overflow).
 * `contain: inline-size` stops the row's full tile width leaking up as an
 * intrinsic width: an ancestor flex item without min-w-0 used to widen to fit
 * every tile, pushing the spotlit tile and control bar off-centre.
 */
export function ParticipantStrip({
  className = '',
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 2);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    // Tiles joining/leaving change scrollWidth without resizing the strip.
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(update) : null;
    mo?.observe(el, { childList: true });
    window.addEventListener('resize', update);

    // Vertical wheel -> sideways scroll. Needs a non-passive listener so the
    // page/stage doesn't also scroll. Only when the strip actually overflows
    // and the gesture is mostly vertical (trackpads already send deltaX).
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const max = el.scrollWidth - el.clientWidth;
      if ((e.deltaY < 0 && el.scrollLeft <= 0) || (e.deltaY > 0 && el.scrollLeft >= max)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      el.removeEventListener('scroll', update);
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', update);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [update]);

  // Mouse drag-to-scroll. Touch and pen use the browser's own native swipe.
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !ref.current) return;
    drag.current = { x: e.clientX, left: ref.current.scrollLeft, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 6) return;
    d.moved = true;
    el.scrollLeft = d.left - dx;
  };
  const endDrag = () => {
    // Leave `moved` set until the click that follows the drag is swallowed.
    setTimeout(() => { drag.current = null; }, 0);
  };
  const onClickCapture = (e: React.MouseEvent) => {
    if (drag.current?.moved) { e.preventDefault(); e.stopPropagation(); }
  };

  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(120, el.clientWidth * 0.8), behavior: 'smooth' });
  };

  const arrow = 'absolute top-1/2 z-20 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-full bg-black/70 text-white shadow-lg ring-1 ring-white/20 hover:bg-black/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-white';

  return (
    <div className={`relative w-full min-w-0 max-w-full shrink-0 ${className}`}>
      <div
        ref={ref}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => { if (drag.current) endDrag(); }}
        onClickCapture={onClickCapture}
        className="flex h-full w-full gap-2 [contain:inline-size] overflow-x-auto overflow-y-hidden overscroll-x-contain snap-x snap-proximity [touch-action:pan-x] [-webkit-overflow-scrolling:touch] [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none] [&>*]:snap-start [&>*:first-child]:ml-auto [&>*:last-child]:mr-auto"
      >
        {children}
      </div>
      {canLeft && (
        <button type="button" aria-label="Scroll participants left" onClick={() => page(-1)} className={`${arrow} left-1`}>
          <ChevronLeft className="h-5 w-5" />
        </button>
      )}
      {canRight && (
        <button type="button" aria-label="Scroll participants right" onClick={() => page(1)} className={`${arrow} right-1`}>
          <ChevronRight className="h-5 w-5" />
        </button>
      )}
    </div>
  );
}
