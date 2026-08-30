import { describe, expect, it } from "vitest";
import { assertTransition, canTransition, isTerminal, InvalidTransitionError } from "../src/index.js";

describe("partnership state machine (PRD §12.7)", () => {
  it("follows the primary happy path", () => {
    const path = [
      "draft",
      "eligible",
      "queued",
      "matched",
      "reserved",
      "delivering",
      "completed",
    ] as const;
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransition(path[i]!, path[i + 1]!), `${path[i]} -> ${path[i + 1]}`).toBe(true);
    }
    expect(isTerminal("completed")).toBe(true);
  });

  it("allows transient failure to retry and compensate", () => {
    expect(canTransition("delivering", "retrying")).toBe(true);
    expect(canTransition("retrying", "delivering")).toBe(true);
    expect(canTransition("partially_delivered", "compensated")).toBe(true);
    expect(canTransition("failed", "compensated")).toBe(true);
    expect(isTerminal("compensated")).toBe(true);
  });

  it("rejects illegal shortcuts", () => {
    expect(canTransition("draft", "completed")).toBe(false);
    expect(canTransition("reserved", "completed")).toBe(false);
    expect(() => assertTransition("draft", "completed")).toThrow(InvalidTransitionError);
  });

  it("never leaves terminal states", () => {
    expect(canTransition("completed", "eligible")).toBe(false);
    expect(canTransition("cancelled", "draft")).toBe(false);
    expect(canTransition("skipped", "eligible")).toBe(false);
    expect(canTransition("compensated", "reserved")).toBe(false);
  });
});
