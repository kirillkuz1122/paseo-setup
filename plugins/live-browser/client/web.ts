import { Platform } from "react-native";

interface WebRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface WebTargetLike {
  getBoundingClientRect?: () => WebRect;
  tagName?: string;
  isContentEditable?: boolean;
}

interface WebKeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target?: WebTargetLike | null;
  preventDefault(): void;
}

interface WebWheelEventLike {
  deltaX: number;
  deltaY: number;
  target?: WebTargetLike | null;
  preventDefault(): void;
}

interface WebWindowLike {
  addEventListener(type: string, listener: (event: never) => void, options?: { passive?: boolean }): void;
  removeEventListener(type: string, listener: (event: never) => void): void;
}

interface WebDocumentLike {
  activeElement?: WebTargetLike | null;
}

declare const window: WebWindowLike;
declare const document: WebDocumentLike;

export function extractPressPoint(
  nativeEvent: unknown,
): { x: number; y: number } | null {
  if (!nativeEvent || typeof nativeEvent !== "object") return null;
  const ev = nativeEvent as Record<string, unknown>;

  if (typeof ev.locationX === "number" && typeof ev.locationY === "number") {
    return { x: ev.locationX, y: ev.locationY };
  }

  if (Platform.OS === "web") {
    if (typeof ev.offsetX === "number" && typeof ev.offsetY === "number") {
      return { x: ev.offsetX, y: ev.offsetY };
    }
    const target = (ev.currentTarget ?? ev.target) as WebTargetLike | undefined;
    if (
      target &&
      typeof target.getBoundingClientRect === "function" &&
      typeof ev.clientX === "number" &&
      typeof ev.clientY === "number"
    ) {
      const rect = target.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    }
  }
  return null;
}

function isEditableFocused(): boolean {
  if (Platform.OS !== "web") return false;
  const active = document.activeElement;
  if (!active) return false;
  const tag = (active.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(active.isContentEditable);
}

const KEY_MAP: Record<string, string> = {
  Enter: "Enter",
  Backspace: "Backspace",
  Tab: "Tab",
  Escape: "Escape",
  Delete: "Delete",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  " ": "Space",
};

export function attachWebKeyboardCapture(options: {
  enabled: boolean;
  onText: (text: string) => void;
  onKey: (key: string) => void;
}): () => void {
  if (Platform.OS !== "web" || !options.enabled) {
    return () => {};
  }

  const handler = (rawEvent: unknown) => {
    const ev = rawEvent as WebKeyEventLike;
    if (isEditableFocused()) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "a") {
        ev.preventDefault();
        options.onKey("Control+a");
      }
      return;
    }

    const mapped = KEY_MAP[ev.key];
    if (mapped) {
      ev.preventDefault();
      options.onKey(mapped);
      return;
    }

    if (ev.key.length === 1) {
      ev.preventDefault();
      options.onText(ev.key);
    }
  };

  window.addEventListener("keydown", handler as (event: never) => void);
  return () => {
    window.removeEventListener("keydown", handler as (event: never) => void);
  };
}

export function attachWebWheelCapture(options: {
  enabled: boolean;
  onWheel: (deltaX: number, deltaY: number) => void;
}): () => void {
  if (Platform.OS !== "web" || !options.enabled) {
    return () => {};
  }

  const handler = (rawEvent: unknown) => {
    const ev = rawEvent as WebWheelEventLike;
    if (isEditableFocused()) return;
    options.onWheel(ev.deltaX, ev.deltaY);
  };

  window.addEventListener("wheel", handler as (event: never) => void, { passive: true });
  return () => {
    window.removeEventListener("wheel", handler as (event: never) => void);
  };
}
