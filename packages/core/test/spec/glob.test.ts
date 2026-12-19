import { describe, expect, it } from "vitest";

import { globToRegExp, validateSpecGlob } from "../../src/spec/index.js";

describe("spec glob", () => {
  it.each(["", "/src", "a/../b", "a\\b", "a\u0000b", "a\u001fb", "a\u007fb"])("rejects %j", glob => {
    expect(validateSpecGlob(glob)).not.toBeNull();
  });

  it.each([
    ["packages/**/index.ts", "packages/index.ts", "package/index.ts"],
    ["packages/**/index.ts", "packages/core/src/index.ts", "packages/core/src/index.tsx"],
    ["src/", "src/a/b", "src"],
    ["src/util?.ts", "src/util😀.ts", "src/utilXY.ts"],
    ["src/a**b.ts", "src/axyb.ts", "src/a/x/b.ts"],
    ["@scope/[slug]/(marketing)/*.ts", "@scope/[slug]/(marketing)/x.ts", "@scope/s/m/x.ts"],
    ["x..x/*.ts", "x..x/a.ts", "x..x/a/b.ts"],
  ])("uses the POSIX grammar for %s", (glob, yes, no) => {
    expect(validateSpecGlob(glob)).toBeNull();
    const regex = globToRegExp(glob, false);
    expect(regex.test(yes)).toBe(true);
    expect(regex.test(no)).toBe(false);
  });

  it("honors explicit case-folding including Python's Unicode I variants", () => {
    expect(globToRegExp("src/index.ts", false).test("SRC/INDEX.TS")).toBe(false);
    expect(globToRegExp("src/index.ts", true).test("SRC/İNDEX.TS")).toBe(true);
  });
});
