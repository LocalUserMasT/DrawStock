import { describe, expect, it } from "vitest";
import { RULES } from "../shared/rules";
import { ALL_PROMPTS, PROMPTS } from "./prompts";

describe("お題", () => {
  it("id とお題は重複しない", () => {
    expect(new Set(ALL_PROMPTS.map((p) => p.id)).size).toBe(ALL_PROMPTS.length);
    expect(new Set(ALL_PROMPTS.map((p) => p.answer)).size).toBe(ALL_PROMPTS.length);
  });

  it("出題されるのは最低難易度以上のお題だけ", () => {
    expect(PROMPTS.length).toBe(76);
    expect(PROMPTS.every((p) => p.difficulty >= RULES.minPromptDifficulty)).toBe(true);
  });
});
