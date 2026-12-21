import { useEffect, useRef } from "react";

const MINUTE_MS = 60_000;
const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;

export interface AutoLogoutOptions {
  enabled: boolean;
  pinLockEnabled: boolean;
  pinLockMinutes: number;
  logoutMinutes: number;
  onPinLock: () => void;
  onLogout: () => void;
}

function clampMinutes(minutes: number, fallback: number): number {
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1_440 ? minutes : fallback;
}

export function useAutoLogout({
  enabled,
  pinLockEnabled,
  pinLockMinutes,
  logoutMinutes,
  onPinLock,
  onLogout,
}: AutoLogoutOptions): void {
  const pinLockEnabledRef = useRef(pinLockEnabled);
  const onPinLockRef = useRef(onPinLock);
  const onLogoutRef = useRef(onLogout);
  const rescheduleRef = useRef<(() => void) | null>(null);

  pinLockEnabledRef.current = pinLockEnabled;
  onPinLockRef.current = onPinLock;
  onLogoutRef.current = onLogout;

  useEffect(() => {
    if (pinLockEnabled) rescheduleRef.current?.();
  }, [pinLockEnabled]);

  useEffect(() => {
    if (!enabled) return;

    const pinLockMs = clampMinutes(pinLockMinutes, 5) * MINUTE_MS;
    const logoutMs = clampMinutes(logoutMinutes, 10) * MINUTE_MS;
    let lastActivityAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pinLockedForIdle = false;
    let loggingOut = false;

    const checkInactivity = () => {
      if (timer) clearTimeout(timer);
      const elapsed = Date.now() - lastActivityAt;

      const remainingToLogout = logoutMs - elapsed;
      if (remainingToLogout <= 0) {
        if (!loggingOut) {
          loggingOut = true;
          onLogoutRef.current();
        }
        return;
      }

      if (pinLockEnabledRef.current && !pinLockedForIdle && pinLockMs < logoutMs) {
        const remainingToPinLock = pinLockMs - elapsed;
        if (remainingToPinLock <= 0) {
          pinLockedForIdle = true;
          onPinLockRef.current();
          timer = setTimeout(checkInactivity, remainingToLogout);
          return;
        }
        timer = setTimeout(checkInactivity, remainingToPinLock);
        return;
      }

      timer = setTimeout(checkInactivity, remainingToLogout);
    };

    rescheduleRef.current = () => {
      pinLockedForIdle = false;
      lastActivityAt = Date.now();
      checkInactivity();
    };

    const recordActivity = () => {
      lastActivityAt = Date.now();
      pinLockedForIdle = false;
    };

    const checkWhenVisible = () => {
      if (document.visibilityState === "visible") checkInactivity();
    };

    for (const eventName of ACTIVITY_EVENTS) {
      window.addEventListener(eventName, recordActivity, { passive: true });
    }
    document.addEventListener("visibilitychange", checkWhenVisible);
    checkInactivity();

    return () => {
      rescheduleRef.current = null;
      if (timer) clearTimeout(timer);
      for (const eventName of ACTIVITY_EVENTS) {
        window.removeEventListener(eventName, recordActivity);
      }
      document.removeEventListener("visibilitychange", checkWhenVisible);
    };
  }, [enabled, pinLockMinutes, logoutMinutes]);
}
