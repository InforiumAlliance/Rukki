import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDotEnv } from "../src/env.js";

describe(".env loading", () => {
  it("parses KEY=VALUE, strips quotes, ignores comments and blanks", () => {
    const p = join(tmpdir(), `rukki-env-${Date.now()}.env`);
    writeFileSync(
      p,
      [
        "# comment line",
        "",
        "ADMIN_API_TOKEN=dd",
        'SESSION_SECRET="quoted secret"',
        "EMPTY=",
        "ALREADY_SET=from-file",
      ].join("\n"),
    );
    process.env.ALREADY_SET = "preset";

    const loaded = loadDotEnv(p);
    expect(process.env.ADMIN_API_TOKEN).toBe("dd");
    expect(process.env.SESSION_SECRET).toBe("quoted secret");
    expect(loaded["ADMIN_API_TOKEN"]).toBe("dd");
    expect(process.env.ALREADY_SET).toBe("preset");
    expect(loaded["ALREADY_SET"]).toBeUndefined();

    delete process.env.ADMIN_API_TOKEN;
    delete process.env.SESSION_SECRET;
  });
});
