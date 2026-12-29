import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/** Comfortable reading pace for the lines left on screen when the scroll stops. */
const END_DWELL_WPM = 150;
const END_DWELL_MIN_S = 20;
const END_DWELL_MAX_S = 120;

/**
 * How long to stay on a slide once auto-scroll reaches the bottom. When the
 * scroll stops the reader may still be at the top of what is visible, so allow
 * time for everything on screen, not just the last line.
 */
export function endDwellSeconds(el: HTMLElement): number {
  const words = (el.textContent || '').split(/\s+/).filter(Boolean).length;
  const visibleWords = words * Math.min(1, el.clientHeight / Math.max(1, el.scrollHeight));
  const seconds = Math.ceil((visibleWords / END_DWELL_WPM) * 60);
  return Math.min(END_DWELL_MAX_S, Math.max(END_DWELL_MIN_S, seconds));
}

/**
 * Tracks when the reader has taken control of a slide:
 *  - isHolding: a finger or mouse button is down; nothing may move meanwhile.
 *  - readerScrolled: they scrolled this slide themselves, so it stays until
 *    they choose to move on. Cleared when the slide changes.
 * `autoScrolledRef` is the element the viewer scrolls by itself. Its scroll
 * events are ambiguous, so the viewer reports real ones via markReaderScrolled.
 */
export function useReaderPacing(
  currentSlide: number,
  autoScrolledRef: RefObject<HTMLElement | null>,
  enabled = true,
) {
  const [isHolding, setIsHolding] = useState(false);
  const [readerScrolled, setReaderScrolled] = useState(false);
  const isHoldingRef = useRef(false);
  const slideChangedAtRef = useRef(0);

  const markReaderScrolled = useCallback(() => setReaderScrolled(true), []);

  useEffect(() => {
    slideChangedAtRef.current = Date.now();
    setReaderScrolled(false);
  }, [currentSlide]);

  useEffect(() => {
    if (!enabled) return;
    const setHold = (held: boolean) => {
      if (isHoldingRef.current === held) return;
      isHoldingRef.current = held;
      setIsHolding(held);
    };
    // Touch uses touch events: pointercancel fires as soon as the browser starts
    // a native scroll, while the finger is still down.
    const onTouchStart = () => setHold(true);
    const onTouchEnd = (e: TouchEvent) => { if (e.touches.length === 0) setHold(false); };
    const onPointerDown = (e: PointerEvent) => { if (e.pointerType !== 'touch') setHold(true); };
    const onPointerUp = (e: PointerEvent) => { if (e.pointerType !== 'touch') setHold(false); };
    // Releasing a dragged scrollbar doesn't always send pointerup.
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && e.buttons === 0) setHold(false);
    };
    const release = () => setHold(false);
    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || el === autoScrolledRef.current) return;
      // A slide change can itself shift a scroll container; that isn't the reader.
      if (el.scrollTop <= 0 || Date.now() - slideChangedAtRef.current < 300) return;
      setReaderScrolled(true);
    };

    const opts = { capture: true, passive: true } as const;
    window.addEventListener('touchstart', onTouchStart, opts);
    window.addEventListener('touchend', onTouchEnd, opts);
    window.addEventListener('touchcancel', onTouchEnd, opts);
    window.addEventListener('pointerdown', onPointerDown, opts);
    window.addEventListener('pointerup', onPointerUp, opts);
    window.addEventListener('pointercancel', onPointerUp, opts);
    window.addEventListener('pointermove', onPointerMove, opts);
    window.addEventListener('blur', release);
    window.addEventListener('scroll', onScroll, opts);
    return () => {
      window.removeEventListener('touchstart', onTouchStart, opts);
      window.removeEventListener('touchend', onTouchEnd, opts);
      window.removeEventListener('touchcancel', onTouchEnd, opts);
      window.removeEventListener('pointerdown', onPointerDown, opts);
      window.removeEventListener('pointerup', onPointerUp, opts);
      window.removeEventListener('pointercancel', onPointerUp, opts);
      window.removeEventListener('pointermove', onPointerMove, opts);
      window.removeEventListener('blur', release);
      window.removeEventListener('scroll', onScroll, opts);
      release();
    };
  }, [enabled, autoScrolledRef]);

  return { isHolding, isHoldingRef, readerScrolled, markReaderScrolled };
}
