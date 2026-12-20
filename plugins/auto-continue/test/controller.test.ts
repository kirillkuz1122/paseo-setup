import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import { AutoContinueController } from "../server/controller";
import { parseResetTimeFromError } from "../server/reset-time";
import { LimitStateStore } from "../server/state-store";
import { isLimitError } from "../shared/limit-detection";
import { DEFAULT_SETTINGS, type AutoContinueSettings } from "../shared/settings";

function makeAgentSnapshot(overrides: Partial<PaseoAgent> = {}): PaseoAgent {
  return {
    id: "agent-1",
    provider: "claude",
    cwd: "/home/user",
    workspaceId: "wks_1",
    model: "claude-opus-5-5",
    createdAt: "2026-12-08T16:00:00.000Z",
    updatedAt: "2026-12-08T16:50:00.000Z",
    lastUserMessageAt: "2026-12-08T16:49:00.000Z",
    status: "error",
    lastError: "You've hit your 5-hour limit · resets 1pm (America/New_York)",
    requiresAttention: false,
    attentionReason: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    availableModes: [],
    currentModeId: "bypassPermissions",
    thinkingOptionId: "medium",
    pendingPermissions: [],
    title: "Test chat",
    labels: {},
    metadata: {},
    ...overrides,
  } as PaseoAgent;
}

function makeHookAgent(overrides: Partial<PluginHookAgent> = {}): PluginHookAgent {
  return {
    id: "agent-1",
    workspaceId: "wks_1",
    parentAgentId: null,
    provider: "claude",
    cwd: "/home/user",
    title: "Test chat",
    background: false,
    metadata: {},
    ...overrides,
  };
}

function createFakePaseo(initialAgents: PaseoAgent[]) {
  const agentsMap = new Map(initialAgents.map((a) => [a.id, a]));
  const sentPrompts: Array<{ agentId: string; text: string }> = [];

  const api = {
    agents: {
      list: async () => ({
        requestId: "req-1",
        entries: Array.from(agentsMap.values()).map((agent) => ({
          agent,
          project: null,
        })),
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      ref: (id: string) => ({
        refresh: async () => {
          const agent = agentsMap.get(id);
          return agent ? { agent, project: null } : null;
        },
        send: async (text: string) => {
          sentPrompts.push({ agentId: id, text });
          const current = agentsMap.get(id);
          if (current) {
            agentsMap.set(id, { ...current, status: "running", lastError: undefined });
          }
        },
        timeline: {
          refetch: async () => ({
            entries: [],
            pageInfo: { hasMore: false },
          }),
        },
      }),
    },
    providers: {
      listUsage: async () => ({
        requestId: "usage-1",
        fetchedAt: new Date().toISOString(),
        providers: [],
      }),
    },
  } as unknown as PaseoApi;

  return { api, agentsMap, sentPrompts };
}

test("isLimitError detects real provider limit messages and ignores normal errors", () => {
  assert.equal(
    isLimitError("You've hit your 5-hour limit · resets 1pm (America/New_York)"),
    true,
  );
  assert.equal(
    isLimitError(
      "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 7:38 AM.",
    ),
    true,
  );
  assert.equal(
    isLimitError("You have exhausted your capacity on this model. Your quota will reset after 2h 15m 30s."),
    true,
  );
  assert.equal(isLimitError("API Error: 429 rate_limit_error"), true);

  assert.equal(isLimitError("TypeScript compile error in src/index.ts"), false);
  assert.equal(isLimitError("Rate limiter unit test failed: expected 200 got 500"), false);
  assert.equal(isLimitError("JavaScript heap out of memory"), false);
  assert.equal(isLimitError(""), false);
  assert.equal(isLimitError(null), false);
});

test("parseResetTimeFromError parses Claude timezone resets, Codex clock resets, and relative durations", () => {
  // 2026-12-08T17:30:00Z is 12:30 PM America/New_York (EST, UTC-5)
  const refMs = Date.parse("2026-12-08T17:30:00.000Z");

  const claude = parseResetTimeFromError(
    "You've hit your 5-hour limit · resets 1pm (America/New_York)",
    refMs,
  );
  assert.ok(claude);
  // 1:00 PM EST = 18:00 UTC
  assert.equal(new Date(claude.resetsAtMs).toISOString(), "2026-12-08T18:00:00.000Z");

  const claudeWithMins = parseResetTimeFromError(
    "You've hit your 5-hour limit · resets 1:10pm (America/New_York)",
    refMs,
  );
  assert.ok(claudeWithMins);
  assert.equal(
    new Date(claudeWithMins.resetsAtMs).toISOString(),
    "2026-12-08T18:10:00.000Z",
  );

  const claudeWithDate = parseResetTimeFromError(
    "You've hit your weekly limit · resets Dec 10, 1pm (America/New_York)",
    refMs,
  );
  assert.ok(claudeWithDate);
  assert.equal(
    new Date(claudeWithDate.resetsAtMs).toISOString(),
    "2026-12-10T18:00:00.000Z",
  );

  const relative = parseResetTimeFromError(
    "You have exhausted your capacity on this model. Your quota will reset after 2h 15m 30s.",
    refMs,
  );
  assert.ok(relative);
  assert.equal(relative.resetsAtMs, refMs + ((2 * 60 + 15) * 60 + 30) * 1000);
});

test("AutoContinueController retries across multiple limit hits and stops once completed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ac-test-"));
  try {
    const store = new LimitStateStore(join(dir, "state.json"));
    const settings: AutoContinueSettings = {
      ...DEFAULT_SETTINGS,
      bufferSeconds: 0,
      maxAttempts: 5,
    };
    const controller = new AutoContinueController(store, async () => settings);
    const agent = makeAgentSnapshot({
      // Reset time already in the past so arm() triggers immediately!
      lastError: "You've hit your 5-hour limit · resets 2020-01-01T00:00:00Z",
    });
    const { api, agentsMap, sentPrompts } = createFakePaseo([agent]);
    const hookAgent = makeHookAgent();

    await controller.onTurnAfter(
      hookAgent,
      {
        kind: "failed",
        error: { message: "You've hit your 5-hour limit · resets 2020-01-01T00:00:00Z" },
      },
      api,
    );

    let snap = controller.snapshot();
    assert.equal(snap.length, 1);
    assert.equal(snap[0].phase, "limit_hit");
    assert.equal(snap[0].autoContinue, false);

    // User clicks button -> arms & resumes immediately because reset time passed
    await controller.arm("agent-1", api);
    assert.equal(sentPrompts.length, 1);

    // Simulate turn_before -> running_auto
    await controller.onTurnBefore(hookAgent);
    snap = controller.snapshot();
    assert.equal(snap[0].phase, "running_auto");
    assert.equal(snap[0].attemptCount, 1);

    // Simulate hitting limit a SECOND time during auto-continue!
    agentsMap.set(
      "agent-1",
      makeAgentSnapshot({
        status: "error",
        lastError: "You've hit your 5-hour limit · resets in 1h",
      }),
    );
    await controller.onTurnAfter(
      hookAgent,
      {
        kind: "failed",
        error: { message: "You've hit your 5-hour limit · resets in 1h" },
      },
      api,
    );

    snap = controller.snapshot();
    assert.equal(snap.length, 1);
    assert.equal(snap[0].phase, "waiting_for_reset");
    assert.equal(snap[0].autoContinue, true);
    assert.ok(snap[0].nextAttemptAt);

    // User triggers or timer runs 2nd attempt
    await controller.continueNow("agent-1", true, api);
    assert.equal(sentPrompts.length, 2);
    await controller.onTurnBefore(hookAgent);

    // Now the agent completes normally -> state MUST disappear!
    agentsMap.set(
      "agent-1",
      makeAgentSnapshot({ status: "idle", lastError: undefined }),
    );
    await controller.onTurnAfter(hookAgent, { kind: "completed" }, api);

    snap = controller.snapshot();
    assert.equal(snap.length, 0);
    controller.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("AutoContinueController does NOT send continuation if agent already completed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ac-test-guard-"));
  try {
    const store = new LimitStateStore(join(dir, "state.json"));
    const controller = new AutoContinueController(store, async () => DEFAULT_SETTINGS);
    const agent = makeAgentSnapshot({
      status: "idle",
      lastError: undefined,
    });
    const { api, sentPrompts } = createFakePaseo([agent]);

    const armed = await controller.arm("agent-1", api);
    assert.equal(armed, null);
    assert.equal(sentPrompts.length, 0);

    const cont = await controller.continueNow("agent-1", true, api);
    assert.equal(cont.ok, false);
    assert.equal(sentPrompts.length, 0);
    controller.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
