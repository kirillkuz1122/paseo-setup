import { existsSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  VIEWPORT_HEIGHT,
  VIEWPORT_WIDTH,
  type BrowserFrame,
  type BrowserProfile,
  type BrowserState,
} from "../shared/browser";

interface CDPSession {
  on(event: string, listener: (payload: { data: string; sessionId: number; metadata?: { deviceWidth?: number; deviceHeight?: number } }) => void): void;
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  detach(): Promise<void>;
}

interface Locator {
  first(): Locator;
  click(options?: { timeout?: number }): Promise<void>;
  boundingBox(options?: { timeout?: number }): Promise<{ x: number; y: number; width: number; height: number } | null>;
}

interface Page {
  isClosed(): boolean;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  on(event: "framenavigated", listener: (frame: unknown) => void): void;
  on(event: "load", listener: () => void): void;
  on(event: "close", listener: () => void): void;
  mainFrame(): unknown;
  goto(url: string, options?: { waitUntil?: "domcontentloaded" | "load"; timeout?: number }): Promise<unknown>;
  goBack(options?: { waitUntil?: "domcontentloaded" | "load"; timeout?: number }): Promise<unknown>;
  goForward(options?: { waitUntil?: "domcontentloaded" | "load"; timeout?: number }): Promise<unknown>;
  reload(options?: { waitUntil?: "domcontentloaded" | "load"; timeout?: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(options?: { type?: "jpeg" | "png"; quality?: number }): Promise<Buffer>;
  url(): string;
  title(): Promise<string>;
  locator(selector: string): Locator;
  mouse: {
    click(x: number, y: number, options?: { button?: "left" | "right" | "middle"; clickCount?: number }): Promise<void>;
    move(x: number, y: number): Promise<void>;
    wheel(deltaX: number, deltaY: number): Promise<void>;
  };
  keyboard: {
    press(key: string): Promise<void>;
    type(text: string, options?: { delay?: number }): Promise<void>;
  };
  evaluate<T>(fn: () => T): Promise<T>;
}

interface BrowserContext {
  pages(): Page[];
  newPage(): Promise<Page>;
  newCDPSession(page: Page): Promise<CDPSession>;
  on(event: "page", listener: (page: Page) => void): void;
  on(event: "close", listener: () => void): void;
  close(): Promise<void>;
}

interface PlaywrightModule {
  chromium: {
    launchPersistentContext(
      userDataDir: string,
      options: Record<string, unknown>,
    ): Promise<BrowserContext>;
  };
}

function loadPlaywright(): PlaywrightModule {
  const candidates = [
    path.join(os.homedir(), "plugins", "live-browser", "package.json"),
    path.join(process.cwd(), "package.json"),
  ];
  for (const pkgPath of candidates) {
    if (existsSync(pkgPath)) {
      const req = createRequire(pkgPath);
      return req("playwright-core") as PlaywrightModule;
    }
  }
  throw new Error("Could not locate playwright-core package.json");
}

export interface InteractiveElementInfo {
  ref: number;
  tag: string;
  role: string;
  type: string;
  text: string;
  placeholder: string;
  ariaLabel: string;
  href: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageSnapshot {
  url: string;
  title: string;
  elements: InteractiveElementInfo[];
  textExcerpt: string;
}

export interface BrowserManagerConfig {
  executablePath: string;
  profileDir: string;
  screencastQuality: number;
}

interface TakeoverWaiter {
  resolve: (note: string | null) => void;
  reject: (err: Error) => void;
}

interface BrowserOwner {
  agentId?: string | null;
  workspaceId?: string | null;
}

function findBundledExecutable(): string | undefined {
  const systemCandidates = [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  for (const candidate of systemCandidates) {
    if (existsSync(candidate)) return candidate;
  }

  const msPlaywrightDir = path.join(os.homedir(), ".cache", "ms-playwright");
  if (!existsSync(msPlaywrightDir)) return undefined;

  try {
    const entries = readdirSync(msPlaywrightDir).sort().reverse();
    // Prefer full Chromium over headless shell if present.
    for (const dir of entries) {
      if (!dir.startsWith("chromium-")) continue;
      for (const rel of [
        path.join("chrome-linux", "chrome"),
        path.join("chrome-linux64", "chrome"),
      ]) {
        const full = path.join(msPlaywrightDir, dir, rel);
        if (existsSync(full)) return full;
      }
    }
    for (const dir of entries) {
      if (!dir.startsWith("chromium_headless_shell-")) continue;
      for (const rel of [
        path.join("chrome-headless-shell-linux64", "chrome-headless-shell"),
        path.join("chrome-linux", "headless_shell"),
      ]) {
        const full = path.join(msPlaywrightDir, dir, rel);
        if (existsSync(full)) return full;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "about:blank";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (!trimmed.includes(" ") && trimmed.includes(".")) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

export class LiveBrowserManager {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private cdp: CDPSession | null = null;
  private sessionTransition: Promise<unknown> = Promise.resolve();
  private config: BrowserManagerConfig = {
    executablePath: "",
    profileDir: "",
    screencastQuality: 72,
  };

  private state: BrowserState = {
    active: false,
    profile: "Main",
    sessionId: null,
    agentId: null,
    workspaceId: null,
    url: "",
    title: "",
    canGoBack: false,
    canGoForward: false,
    loading: false,
    viewportWidth: VIEWPORT_WIDTH,
    viewportHeight: VIEWPORT_HEIGHT,
    takeover: false,
    takeoverReason: null,
    lastAction: null,
    lastClick: null,
    updatedAt: Date.now(),
  };

  private latestFrame: BrowserFrame | null = null;
  private frameSeq = 0;
  private lastFramePushAt = 0;
  private pendingFrameTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingFrame: BrowserFrame | null = null;

  private stateListeners = new Set<(state: BrowserState) => void>();
  private frameListeners = new Set<(frame: BrowserFrame) => void>();
  private takeoverWaiters = new Set<TakeoverWaiter>();
  private lastRefs = new Map<number, { x: number; y: number }>();

  updateConfig(next: Partial<BrowserManagerConfig>): void {
    this.config = { ...this.config, ...next };
  }

  getState(): BrowserState {
    return { ...this.state };
  }

  getLatestFrame(): BrowserFrame | null {
    return this.latestFrame;
  }

  subscribeState(listener: (state: BrowserState) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribeFrames(listener: (frame: BrowserFrame) => void): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  private emitState(patch?: Partial<BrowserState>): void {
    if (patch) {
      this.state = {
        ...this.state,
        ...patch,
        updatedAt: Date.now(),
      };
    } else {
      this.state = {
        ...this.state,
        updatedAt: Date.now(),
      };
    }
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber callback errors.
      }
    }
  }

  private pushFrame(frame: BrowserFrame): void {
    this.latestFrame = frame;
    const now = Date.now();
    const minIntervalMs = 95;
    const elapsed = now - this.lastFramePushAt;

    if (elapsed >= minIntervalMs) {
      this.lastFramePushAt = now;
      if (this.pendingFrameTimer) {
        clearTimeout(this.pendingFrameTimer);
        this.pendingFrameTimer = null;
      }
      this.pendingFrame = null;
      for (const listener of this.frameListeners) {
        try {
          listener(frame);
        } catch {
          // Ignore subscriber callback errors.
        }
      }
      return;
    }

    this.pendingFrame = frame;
    if (!this.pendingFrameTimer) {
      this.pendingFrameTimer = setTimeout(() => {
        this.pendingFrameTimer = null;
        const queued = this.pendingFrame;
        this.pendingFrame = null;
        if (!queued) return;
        this.lastFramePushAt = Date.now();
        for (const listener of this.frameListeners) {
          try {
            listener(queued);
          } catch {
            // Ignore subscriber callback errors.
          }
        }
      }, Math.max(15, minIntervalMs - elapsed));
    }
  }

  private resolveProfileDir(profile: BrowserProfile): string {
    const mainDir = path.resolve(this.config.profileDir.trim() ||
      path.join(os.homedir(), ".paseo", "live-browser-profile"));
    const cloudDir = path.join(os.homedir(), ".paseo", "live-browser-profile-cloud");
    if (mainDir === cloudDir ||
        (existsSync(mainDir) && existsSync(cloudDir) && realpathSync(mainDir) === realpathSync(cloudDir))) {
      throw new Error("Для Main и Cloud нужны разные папки профилей.");
    }
    return profile === "Main" ? mainDir : cloudDir;
  }

  private resolveExecutablePath(): string | undefined {
    const configured = this.config.executablePath.trim();
    if (configured && existsSync(configured)) {
      return configured;
    }
    return findBundledExecutable();
  }

  private runSessionTransition<T>(action: () => Promise<T>): Promise<T> {
    const result = this.sessionTransition.then(action);
    this.sessionTransition = result.catch(() => {});
    return result;
  }

  async ensureSession(owner?: BrowserOwner): Promise<Page> {
    return this.runSessionTransition(async () => {
      const agentId = owner?.agentId ?? this.state.agentId;
      const workspaceId = owner?.workspaceId ?? this.state.workspaceId;
      if (agentId !== this.state.agentId || workspaceId !== this.state.workspaceId) {
        this.emitState({ agentId, workspaceId });
      }

      if (this.page && !this.page.isClosed()) {
        return this.page;
      }
      return this.launchBrowser(this.state.profile, owner);
    });
  }

  async switchProfile(profile: BrowserProfile, owner: BrowserOwner): Promise<BrowserState> {
    return this.runSessionTransition(async () => {
      if (profile === this.state.profile && this.page && !this.page.isClosed()) {
        return this.getState();
      }

      const profileDir = this.resolveProfileDir(profile);
      const nextOwner = {
        agentId: owner.agentId ?? this.state.agentId,
        workspaceId: owner.workspaceId ?? this.state.workspaceId,
      };
      await this.closeSession();
      await this.launchBrowser(profile, nextOwner, true, profileDir);
      return this.getState();
    });
  }

  private async launchBrowser(
    profile: BrowserProfile,
    owner?: BrowserOwner,
    takeover = false,
    profileDir = this.resolveProfileDir(profile),
  ): Promise<Page> {
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    const executablePath = this.resolveExecutablePath();

    const fontDir = path.join(os.homedir(), ".paseo", "live-browser-fonts");
    const fontConfigFile = path.join(fontDir, "fonts.conf");
    const libsDir = path.join(os.homedir(), ".paseo", "live-browser-libs");
    const xdgConfigDir = path.join(os.homedir(), ".paseo", "live-browser-xdg", "config");
    const xdgCacheDir = path.join(os.homedir(), ".paseo", "live-browser-xdg", "cache");
    mkdirSync(xdgConfigDir, { recursive: true });
    mkdirSync(xdgCacheDir, { recursive: true });

    const launchEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === "string") launchEnv[k] = v;
    }
    if (existsSync(fontConfigFile) && !existsSync("/etc/fonts")) {
      launchEnv.FONTCONFIG_FILE = fontConfigFile;
      launchEnv.FONTCONFIG_PATH = fontDir;
    }
    if (existsSync(libsDir)) {
      const libPaths = [
        path.join(libsDir, "usr", "lib", "x86_64-linux-gnu"),
        path.join(libsDir, "lib", "x86_64-linux-gnu"),
      ].filter((p) => existsSync(p));
      if (libPaths.length > 0) {
        launchEnv.LD_LIBRARY_PATH = launchEnv.LD_LIBRARY_PATH
          ? `${libPaths.join(":")}:${launchEnv.LD_LIBRARY_PATH}`
          : libPaths.join(":");
      }
    }
    launchEnv.XDG_CONFIG_HOME = xdgConfigDir;
    launchEnv.XDG_CACHE_HOME = xdgCacheDir;

    const { chromium } = loadPlaywright();
    const context = await chromium.launchPersistentContext(profileDir, {
      ...(executablePath ? { executablePath } : {}),
      headless: true,
      ignoreDefaultArgs: ["--enable-automation"],
      env: launchEnv,
      viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
      deviceScaleFactor: 1,
      ignoreHTTPSErrors: true,
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
      args: [
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-blink-features=AutomationControlled",
      ],
    });

    this.context = context;
    const sessionId = randomUUID();

    context.on("page", (newPage) => {
      void this.attachPage(newPage);
    });

    context.on("close", () => {
      if (this.context === context) {
        void this.handleBrowserClosed();
      }
    });

    const initialPage = context.pages()[0] ?? (await context.newPage());
    this.emitState({
      active: true,
      profile,
      sessionId,
      agentId: owner?.agentId ?? this.state.agentId,
      workspaceId: owner?.workspaceId ?? this.state.workspaceId,
      takeover,
      takeoverReason: null,
      lastAction: "Браузер запущен",
      lastClick: null,
    });

    await this.attachPage(initialPage);
    return initialPage;
  }

  private async attachPage(page: Page): Promise<void> {
    const context = this.context;
    const sessionId = this.state.sessionId;
    if (!context || !sessionId || page.isClosed()) return;

    const previousCdp = this.cdp;
    if (previousCdp) {
      this.cdp = null;
      try {
        await previousCdp.send("Page.stopScreencast");
        await previousCdp.detach();
      } catch {
        // Ignore previous CDP teardown errors.
      }
    }

    if (this.context !== context || page.isClosed()) return;
    this.page = page;
    await page.setViewportSize({ width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT }).catch(() => {});

    page.on("framenavigated", (frame) => {
      if (this.page === page && frame === page.mainFrame()) {
        void this.refreshPageMetadata();
      }
    });

    page.on("load", () => {
      if (this.page === page) {
        void this.refreshPageMetadata(false);
      }
    });

    page.on("close", () => {
      if (this.page !== page) return;
      const fallback = this.context?.pages().find((p) => !p.isClosed());
      if (fallback) {
        void this.attachPage(fallback);
      }
    });

    if (this.context === context && this.page === page) {
      try {
        const cdp = await context.newCDPSession(page);
        if (this.page !== page) {
          await cdp.detach().catch(() => {});
          return;
        }
        this.cdp = cdp;
        cdp.on("Page.screencastFrame", (event) => {
          void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => {});
          if (this.cdp !== cdp || this.page !== page) return;
          const seq = ++this.frameSeq;
          const frame: BrowserFrame = {
            seq,
            sessionId,
            dataUri: `data:image/jpeg;base64,${event.data}`,
            width: event.metadata?.deviceWidth || VIEWPORT_WIDTH,
            height: event.metadata?.deviceHeight || VIEWPORT_HEIGHT,
            timestamp: Date.now(),
          };
          this.pushFrame(frame);
        });
        await cdp.send("Page.startScreencast", {
          format: "jpeg",
          quality: this.config.screencastQuality,
          maxWidth: VIEWPORT_WIDTH,
          maxHeight: VIEWPORT_HEIGHT,
          everyNthFrame: 1,
        });
      } catch {
        // Fallback: capture a static screenshot if CDP screencast fails.
        await this.captureFallbackFrame(page);
      }
    }

    await this.refreshPageMetadata();
    await this.captureFallbackFrame(page);
  }

  private async captureFallbackFrame(page: Page): Promise<void> {
    const sessionId = this.state.sessionId;
    if (page.isClosed() || this.page !== page || !sessionId) return;
    try {
      const buf = await page.screenshot({
        type: "jpeg",
        quality: this.config.screencastQuality,
      });
      if (this.page !== page) return;
      this.pushFrame({
        seq: ++this.frameSeq,
        sessionId,
        dataUri: `data:image/jpeg;base64,${buf.toString("base64")}`,
        width: VIEWPORT_WIDTH,
        height: VIEWPORT_HEIGHT,
        timestamp: Date.now(),
      });
    } catch {
      // Ignore transient screenshot errors during navigation.
    }
  }

  private async refreshPageMetadata(loadingOverride?: boolean): Promise<void> {
    const page = this.page;
    if (!page || page.isClosed()) return;

    try {
      const url = page.url();
      const title = await page.title().catch(() => "");
      let canGoBack = false;
      let canGoForward = false;
      if (this.cdp) {
        const history = await this.cdp
          .send("Page.getNavigationHistory")
          .catch(() => null) as { currentIndex?: number; entries?: unknown[] } | null;
        if (history && typeof history.currentIndex === "number" && Array.isArray(history.entries)) {
          canGoBack = history.currentIndex > 0;
          canGoForward = history.currentIndex < history.entries.length - 1;
        }
      }
      if (this.page !== page) return;
      this.emitState({
        url,
        title,
        canGoBack,
        canGoForward,
        ...(loadingOverride !== undefined ? { loading: loadingOverride } : {}),
      });
    } catch {
      // Ignore metadata read errors during page transitions.
    }
  }

  private async handleBrowserClosed(): Promise<void> {
    if (this.pendingFrameTimer) {
      clearTimeout(this.pendingFrameTimer);
      this.pendingFrameTimer = null;
    }
    this.pendingFrame = null;
    this.cdp = null;
    this.page = null;
    this.context = null;
    this.latestFrame = null;
    this.lastRefs.clear();

    for (const waiter of this.takeoverWaiters) {
      waiter.reject(new Error("Браузер закрыт пользователем"));
    }
    this.takeoverWaiters.clear();

    this.emitState({
      active: false,
      sessionId: null,
      agentId: null,
      workspaceId: null,
      url: "",
      title: "",
      canGoBack: false,
      canGoForward: false,
      loading: false,
      takeover: false,
      takeoverReason: null,
      lastAction: "Браузер закрыт",
      lastClick: null,
    });
  }

  async waitIfTakeoverActive(signal?: AbortSignal): Promise<void> {
    if (!this.state.takeover) return;
    await new Promise<void>((resolve, reject) => {
      const waiter: TakeoverWaiter = {
        resolve: () => {
          cleanup();
          resolve();
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      };
      const onAbort = () => {
        this.takeoverWaiters.delete(waiter);
        reject(new Error("Операция прервана"));
      };
      const cleanup = () => {
        this.takeoverWaiters.delete(waiter);
        signal?.removeEventListener("abort", onAbort);
      };
      this.takeoverWaiters.add(waiter);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  setTakeover(enabled: boolean, reason?: string | null, note?: string | null): BrowserState {
    if (!this.state.active) {
      return this.getState();
    }
    if (enabled) {
      this.emitState({
        takeover: true,
        takeoverReason: reason ?? this.state.takeoverReason ?? "Вы управляете браузером",
        lastAction: "Управление перехвачено пользователем",
      });
    } else {
      this.emitState({
        takeover: false,
        takeoverReason: null,
        lastAction: note ? `Управление возвращено агенту (${note})` : "Управление возвращено агенту",
      });
      const waiters = Array.from(this.takeoverWaiters);
      this.takeoverWaiters.clear();
      for (const waiter of waiters) {
        waiter.resolve(note ?? null);
      }
    }
    return this.getState();
  }

  async requestHumanTakeover(
    reason: string,
    owner?: { agentId?: string | null; workspaceId?: string | null },
    signal?: AbortSignal,
  ): Promise<{ note: string | null; snapshot: PageSnapshot }> {
    await this.ensureSession(owner);
    this.emitState({
      takeover: true,
      takeoverReason: reason,
      lastAction: `Ожидание пользователя: ${reason}`,
    });

    const note = await new Promise<string | null>((resolve, reject) => {
      const waiter: TakeoverWaiter = {
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      };
      const onAbort = () => {
        this.takeoverWaiters.delete(waiter);
        reject(new Error("Ожидание пользователя отменено"));
      };
      const cleanup = () => {
        this.takeoverWaiters.delete(waiter);
        signal?.removeEventListener("abort", onAbort);
      };
      this.takeoverWaiters.add(waiter);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });

    const snapshot = await this.getSnapshot();
    return { note, snapshot };
  }

  async openUrl(
    rawUrl: string,
    actor: "agent" | "user",
    owner?: { agentId?: string | null; workspaceId?: string | null },
    signal?: AbortSignal,
  ): Promise<BrowserState> {
    if (actor === "agent") {
      await this.waitIfTakeoverActive(signal);
    }
    const page = await this.ensureSession(owner);
    const targetUrl = normalizeUrl(rawUrl);

    this.emitState({ loading: true, lastAction: `Переход: ${targetUrl}` });
    try {
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForTimeout(300);
    } finally {
      await this.refreshPageMetadata(false);
      await this.captureFallbackFrame(page);
    }
    return this.getState();
  }

  async historyAction(action: "back" | "forward" | "reload"): Promise<BrowserState> {
    const page = await this.ensureSession();
    this.emitState({ loading: true, lastAction: `Навигация: ${action}` });
    try {
      if (action === "back") await page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
      if (action === "forward") await page.goForward({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
      if (action === "reload") await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
    } finally {
      await this.refreshPageMetadata(false);
      await this.captureFallbackFrame(page);
    }
    return this.getState();
  }

  async clickAt(
    x: number,
    y: number,
    actor: "agent" | "user",
    options?: {
      button?: "left" | "right" | "middle";
      clickCount?: number;
      signal?: AbortSignal;
    },
  ): Promise<void> {
    if (actor === "agent") {
      await this.waitIfTakeoverActive(options?.signal);
    }
    const page = await this.ensureSession();
    const clampedX = Math.max(0, Math.min(VIEWPORT_WIDTH - 1, Math.round(x)));
    const clampedY = Math.max(0, Math.min(VIEWPORT_HEIGHT - 1, Math.round(y)));

    if (actor === "user" && !this.state.takeover) {
      this.setTakeover(true, "Вы нажали на страницу — управление у вас");
    }

    await page.mouse.click(clampedX, clampedY, {
      button: options?.button ?? "left",
      clickCount: options?.clickCount ?? 1,
    });
    await page.waitForTimeout(120);

    this.emitState({
      lastClick: { x: clampedX, y: clampedY, by: actor, at: Date.now() },
      lastAction:
        actor === "user"
          ? `Клик пользователя (${clampedX}, ${clampedY})`
          : `Клик агента (${clampedX}, ${clampedY})`,
    });
    await this.refreshPageMetadata();
    await this.captureFallbackFrame(page);
  }

  async clickByRefOrSelector(
    target: { ref?: number; selector?: string; x?: number; y?: number },
    actor: "agent" | "user",
    signal?: AbortSignal,
  ): Promise<string> {
    if (actor === "agent") {
      await this.waitIfTakeoverActive(signal);
    }
    const page = await this.ensureSession();

    if (typeof target.ref === "number") {
      const box = this.lastRefs.get(target.ref);
      if (box) {
        await this.clickAt(box.x, box.y, actor, { signal });
        return `Clicked ref #${target.ref} at (${box.x}, ${box.y})`;
      }
      const loc = page.locator(`[data-paseo-ref="${target.ref}"]`).first();
      await loc.click({ timeout: 10_000 });
      await this.refreshPageMetadata();
      await this.captureFallbackFrame(page);
      return `Clicked ref #${target.ref}`;
    }

    if (target.selector) {
      const loc = page.locator(target.selector).first();
      const box = await loc.boundingBox({ timeout: 10_000 }).catch(() => null);
      if (box) {
        await this.clickAt(box.x + box.width / 2, box.y + box.height / 2, actor, { signal });
        return `Clicked selector "${target.selector}"`;
      }
      await loc.click({ timeout: 10_000 });
      await this.refreshPageMetadata();
      await this.captureFallbackFrame(page);
      return `Clicked selector "${target.selector}"`;
    }

    if (typeof target.x === "number" && typeof target.y === "number") {
      await this.clickAt(target.x, target.y, actor, { signal });
      return `Clicked (${Math.round(target.x)}, ${Math.round(target.y)})`;
    }

    throw new Error("Specify ref, selector, or x/y coordinates");
  }

  async typeText(
    text: string,
    actor: "agent" | "user",
    options?: {
      ref?: number;
      selector?: string;
      clear?: boolean;
      submit?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<void> {
    if (actor === "agent") {
      await this.waitIfTakeoverActive(options?.signal);
    }
    const page = await this.ensureSession();

    if (typeof options?.ref === "number") {
      await this.clickByRefOrSelector({ ref: options.ref }, actor, options.signal);
    } else if (options?.selector) {
      await this.clickByRefOrSelector({ selector: options.selector }, actor, options.signal);
    }

    if (options?.clear) {
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Backspace");
    }

    if (text.length > 0) {
      await page.keyboard.type(text, { delay: 12 });
    }
    if (options?.submit) {
      await page.keyboard.press("Enter");
    }

    this.emitState({
      lastAction: actor === "user" ? "Пользователь ввёл текст" : "Агент ввёл текст",
    });
    await page.waitForTimeout(100);
    await this.refreshPageMetadata();
    await this.captureFallbackFrame(page);
  }

  async pressKey(key: string, actor: "agent" | "user", signal?: AbortSignal): Promise<void> {
    if (actor === "agent") {
      await this.waitIfTakeoverActive(signal);
    }
    const page = await this.ensureSession();
    await page.keyboard.press(key);
    this.emitState({ lastAction: `Клавиша: ${key}` });
    await page.waitForTimeout(80);
    await this.refreshPageMetadata();
    await this.captureFallbackFrame(page);
  }

  async scroll(
    deltaX: number,
    deltaY: number,
    actor: "agent" | "user",
    signal?: AbortSignal,
  ): Promise<void> {
    if (actor === "agent") {
      await this.waitIfTakeoverActive(signal);
    }
    const page = await this.ensureSession();
    await page.mouse.move(VIEWPORT_WIDTH / 2, VIEWPORT_HEIGHT / 2);
    await page.mouse.wheel(deltaX, deltaY);
    await page.waitForTimeout(120);
    this.emitState({ lastAction: `Прокрутка (${Math.round(deltaY)})` });
    await this.captureFallbackFrame(page);
  }

  async getSnapshot(): Promise<PageSnapshot> {
    const page = await this.ensureSession();
    const url = page.url();
    const title = await page.title().catch(() => "");

    const result = await page.evaluate(() => {
      const g = globalThis as unknown as {
        document: {
          querySelectorAll(s: string): Iterable<{
            tagName: string;
            getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number };
            setAttribute(name: string, val: string): void;
            getAttribute(name: string): string | null;
            innerText?: string;
            textContent?: string | null;
            value?: string;
            type?: string;
            placeholder?: string;
            href?: string;
          }>;
          body?: { innerText?: string };
        };
        window: {
          innerHeight: number;
          innerWidth: number;
          getComputedStyle(el: unknown): { visibility: string; display: string; opacity: string };
        };
      };
      const doc = g.document;
      const win = g.window;

      const selectors = [
        "a[href]",
        "button",
        "input",
        "textarea",
        "select",
        "[role='button']",
        "[role='link']",
        "[role='textbox']",
        "[role='checkbox']",
        "[role='tab']",
        "[contenteditable='true']",
      ];
      const seen = new Set<unknown>();
      const elements: Array<{
        ref: number;
        tag: string;
        role: string;
        type: string;
        text: string;
        placeholder: string;
        ariaLabel: string;
        href: string;
        x: number;
        y: number;
        width: number;
        height: number;
      }> = [];

      let nextRef = 1;
      for (const el of doc.querySelectorAll(selectors.join(","))) {
        if (seen.has(el)) continue;
        seen.add(el);
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) continue;
        if (rect.bottom < 0 || rect.top > win.innerHeight) continue;
        if (rect.right < 0 || rect.left > win.innerWidth) continue;

        const style = win.getComputedStyle(el);
        if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") {
          continue;
        }

        const ref = nextRef++;
        el.setAttribute("data-paseo-ref", String(ref));

        const rawText = (el.innerText || el.textContent || el.value || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 80);

        elements.push({
          ref,
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute("role") || "",
          type: el.type || "",
          text: rawText,
          placeholder: el.placeholder || "",
          ariaLabel: el.getAttribute("aria-label") || "",
          href: el.href ? String(el.href).slice(0, 120) : "",
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
        if (elements.length >= 80) break;
      }

      const textExcerpt = (doc.body?.innerText || "")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, 3000);

      return { elements, textExcerpt };
    });

    this.lastRefs.clear();
    for (const el of result.elements) {
      this.lastRefs.set(el.ref, { x: el.x, y: el.y });
    }

    return {
      url,
      title,
      elements: result.elements,
      textExcerpt: result.textExcerpt,
    };
  }

  async close(): Promise<BrowserState> {
    return this.runSessionTransition(() => this.closeSession());
  }

  private async closeSession(): Promise<BrowserState> {
    const cdp = this.cdp;
    const ctx = this.context;
    this.cdp = null;
    this.context = null;
    this.page = null;
    if (cdp) {
      await cdp.send("Page.stopScreencast").catch(() => {});
      await cdp.detach().catch(() => {});
    }
    if (ctx) {
      await ctx.close().catch(() => {});
    }
    await this.handleBrowserClosed();
    return this.getState();
  }
}
