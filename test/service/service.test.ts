import { afterEach, describe, expect, it } from "vitest";

import {
  deriveServiceCallerContext,
  getSubagentsService,
  publishSubagentsService,
  type ServiceCallerContext,
  SUBAGENT_EVENTS,
  type SubagentsService,
  unpublishSubagentsService,
} from "#src/service/service";

const SERVICE_KEY = Symbol.for("@andornaut/pi-subagents:service");

describe("SubagentsService accessors", () => {
  const parent: ServiceCallerContext = { sessionId: "parent" };
  const child: ServiceCallerContext = {
    sessionId: "child",
    parentSessionId: "parent",
  };
  const other: ServiceCallerContext = { sessionId: "other" };

  afterEach(() => {
    // Clean up globalThis after each test
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- The key is a symbol on globalThis.
    delete (globalThis as Record<symbol, unknown>)[SERVICE_KEY];
  });

  function makeService(): SubagentsService {
    return { spawn: () => "id" } as unknown as SubagentsService;
  }

  it("returns undefined before a top-level owner publishes", () => {
    expect(getSubagentsService()).toBeUndefined();
  });

  it("publishes and retrieves a top-level owner's service", () => {
    const service = makeService();

    expect(publishSubagentsService(service, parent)).toBe(true);
    expect(getSubagentsService()).toBe(service);
  });

  it("refuses child publication with or without an existing parent service", () => {
    const childService = makeService();
    expect(publishSubagentsService(childService, child)).toBe(false);
    expect(getSubagentsService()).toBeUndefined();

    const parentService = makeService();
    publishSubagentsService(parentService, parent);
    expect(publishSubagentsService(childService, child)).toBe(false);
    expect(getSubagentsService()).toBe(parentService);
  });

  it("allows same-owner replacement but not different-owner replacement", () => {
    const original = makeService();
    const replacement = makeService();
    const differentOwner = makeService();
    publishSubagentsService(original, parent);

    expect(publishSubagentsService(replacement, { ...parent })).toBe(true);
    expect(getSubagentsService()).toBe(replacement);
    expect(publishSubagentsService(differentOwner, other)).toBe(false);
    expect(getSubagentsService()).toBe(replacement);
  });

  it("does not unpublish for a missing or mismatched owner", () => {
    const service = makeService();
    publishSubagentsService(service, parent);

    unpublishSubagentsService(service, undefined);
    unpublishSubagentsService(service, other);
    unpublishSubagentsService(service, child);

    expect(getSubagentsService()).toBe(service);
  });

  it("does not let a stale same-owner instance unpublish its replacement", () => {
    const stale = makeService();
    const replacement = makeService();
    publishSubagentsService(stale, parent);
    publishSubagentsService(replacement, parent);

    unpublishSubagentsService(stale, parent);
    expect(getSubagentsService()).toBe(replacement);

    unpublishSubagentsService(replacement, parent);
    expect(getSubagentsService()).toBeUndefined();
  });

  it("ignores an unowned value left at the publication key", () => {
    (globalThis as Record<symbol, unknown>)[SERVICE_KEY] = makeService();

    expect(getSubagentsService()).toBeUndefined();
  });
});

describe("deriveServiceCallerContext", () => {
  it("derives top-level and child identities from session lineage", () => {
    expect(
      deriveServiceCallerContext({
        getSessionId: () => "parent",
        getHeader: () => ({}),
      }),
    ).toEqual({ sessionId: "parent" });
    expect(
      deriveServiceCallerContext({
        getSessionId: () => "child",
        getHeader: () => ({ parentSession: "parent" }),
      }),
    ).toEqual({ sessionId: "child", parentSessionId: "parent" });
  });

  it("fails closed when lineage or an ID is unknown", () => {
    expect(() =>
      deriveServiceCallerContext({ getSessionId: () => "parent" }),
    ).toThrow(/lineage is unavailable/);
    expect(() =>
      deriveServiceCallerContext({
        getSessionId: () => "parent",
        getHeader: () => null,
      }),
    ).toThrow(/header is unavailable/);
    expect(() =>
      deriveServiceCallerContext({
        getSessionId: () => "",
        getHeader: () => ({}),
      }),
    ).toThrow(/invalid ID/);
  });
});

describe("SUBAGENT_EVENTS", () => {
  it("exports expected event channel constants", () => {
    expect(SUBAGENT_EVENTS.STARTED).toBe("subagents:started");
    expect(SUBAGENT_EVENTS.COMPLETED).toBe("subagents:completed");
    expect(SUBAGENT_EVENTS.FAILED).toBe("subagents:failed");
    expect(SUBAGENT_EVENTS.COMPACTED).toBe("subagents:compacted");
    expect(SUBAGENT_EVENTS.CREATED).toBe("subagents:created");
    expect(SUBAGENT_EVENTS.STEERED).toBe("subagents:steered");
    expect(SUBAGENT_EVENTS.UPDATE).toBe("subagents:update");
    expect(SUBAGENT_EVENTS.SETTINGS_LOADED).toBe("subagents:settings_loaded");
    expect(SUBAGENT_EVENTS.SETTINGS_CHANGED).toBe("subagents:settings_changed");
  });

  it("does not declare a vacant activity channel", () => {
    expect("ACTIVITY" in SUBAGENT_EVENTS).toBe(false);
  });
});
