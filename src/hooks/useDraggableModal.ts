import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from "react";

const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, [role='button']";

function clamp(value: number, min: number, max: number): number {
  if (min > max) return 0;
  return Math.min(Math.max(value, min), max);
}

export function useDraggableModal() {
  const modalRef = useRef<HTMLElement | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const offsetRef = useRef(offset);
  offsetRef.current = offset;

  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    minDx: number;
    maxDx: number;
    minDy: number;
    maxDy: number;
  } | null>(null);

  const stopDragging = useCallback(() => {
    dragStateRef.current = null;
    setIsDragging(false);
  }, []);

  useEffect(() => {
    if (!isDragging) return;

    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const dx = clamp(event.clientX - drag.startX, drag.minDx, drag.maxDx);
      const dy = clamp(event.clientY - drag.startY, drag.minDy, drag.maxDy);
      setOffset({
        x: Math.round(drag.originX + dx),
        y: Math.round(drag.originY + dy),
      });
    };

    const handlePointerUp = (event: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      stopDragging();
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [isDragging, stopDragging]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if ((event.target as Element | null)?.closest(INTERACTIVE_SELECTOR)) return;

    const modal = modalRef.current;
    const rect = modal?.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const margin = 12;
    const minVisibleWidth = 80;
    const headerGuard = 48;

    let minDx = -viewportWidth;
    let maxDx = viewportWidth;
    let minDy = -viewportHeight;
    let maxDy = viewportHeight;

    if (rect && rect.width > 0 && rect.height > 0) {
      if (rect.width <= viewportWidth - margin * 2) {
        minDx = margin - rect.left;
        maxDx = viewportWidth - margin - rect.right;
      } else {
        minDx = minVisibleWidth - rect.right;
        maxDx = viewportWidth - minVisibleWidth - rect.left;
      }
      minDy = 8 - rect.top;
      maxDy = Math.max(minDy, viewportHeight - headerGuard - rect.top);
    }

    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offsetRef.current.x,
      originY: offsetRef.current.y,
      minDx,
      maxDx,
      minDy,
      maxDy,
    };
    setIsDragging(true);
    event.preventDefault();
  }, []);

  const onDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if ((event.target as Element | null)?.closest(INTERACTIVE_SELECTOR)) return;
    setOffset({ x: 0, y: 0 });
  }, []);

  const modalStyle: CSSProperties | undefined =
    offset.x !== 0 || offset.y !== 0
      ? { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }
      : undefined;

  return {
    modalRef,
    modalStyle,
    isDragging,
    dragHandleProps: {
      onPointerDown,
      onDoubleClick,
    },
  };
}

