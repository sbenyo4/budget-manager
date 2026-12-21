import { useEffect } from "react";

interface ScrollLockState {
  count: number;
  htmlOverflow: string;
  bodyOverflow: string;
  bodyPaddingRight: string;
  bodyPaddingLeft: string;
}

const lockStates = new WeakMap<Document, ScrollLockState>();

export function useBodyScrollLock(active = true): void {
  useEffect(() => {
    if (!active || typeof document === "undefined") return;

    const doc = document;
    const html = doc.documentElement;
    const body = doc.body;
    if (!html || !body) return;

    const existing = lockStates.get(doc);
    if (existing) {
      existing.count += 1;
    } else {
      const state: ScrollLockState = {
        count: 1,
        htmlOverflow: html.style.overflow,
        bodyOverflow: body.style.overflow,
        bodyPaddingRight: body.style.paddingRight,
        bodyPaddingLeft: body.style.paddingLeft,
      };
      lockStates.set(doc, state);

      const view = doc.defaultView;
      const scrollbarWidth = view ? Math.max(0, view.innerWidth - html.clientWidth) : 0;

      html.classList.add("modal-open");
      body.classList.add("modal-open");
      html.style.overflow = "hidden";
      body.style.overflow = "hidden";

      if (scrollbarWidth > 0 && view) {
        const htmlDirection = view.getComputedStyle(html).direction;
        const bodyStyle = view.getComputedStyle(body);
        if (htmlDirection === "rtl") {
          const currentPadding = Number.parseFloat(bodyStyle.paddingLeft) || 0;
          body.style.paddingLeft = `${currentPadding + scrollbarWidth}px`;
        } else {
          const currentPadding = Number.parseFloat(bodyStyle.paddingRight) || 0;
          body.style.paddingRight = `${currentPadding + scrollbarWidth}px`;
        }
      }
    }

    return () => {
      const state = lockStates.get(doc);
      if (!state) return;

      state.count -= 1;
      if (state.count <= 0) {
        html.classList.remove("modal-open");
        body.classList.remove("modal-open");
        html.style.overflow = state.htmlOverflow;
        body.style.overflow = state.bodyOverflow;
        body.style.paddingRight = state.bodyPaddingRight;
        body.style.paddingLeft = state.bodyPaddingLeft;
        lockStates.delete(doc);
      }
    };
  }, [active]);
}
