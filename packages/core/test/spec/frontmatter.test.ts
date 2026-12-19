import { describe, expect, it } from "vitest";

import { parseSpecFrontmatter, SpecFrontmatterError } from "../../src/spec/index.js";

describe("parseSpecFrontmatter", () => {
  it("reads recognized key lines and ignores correctly indented block scalars", () => {
    expect(parseSpecFrontmatter([
      "\uFEFF---", "name: 'my # spec' # comment", "ignored: |-", "  paths: invalid",
      "  ---", "description: >", "  description: ignored", "paths:", " - src/**",
      ' - "routes/[id].ts" # comment', "-", "---", "body",
    ].join("\r\n"))).toEqual({
      name: "my # spec", description: null, paths: ["src/**", "routes/[id].ts", ""],
    });
  });

  it("accepts a flow list and treats horizontal-rule prose as ordinary Markdown", () => {
    expect(parseSpecFrontmatter("---\npaths: [a, 'b c',,]\ndescription: hello#world\n---")).toEqual({
      name: null, description: "hello#world", paths: ["a", "b c"],
    });
    expect(parseSpecFrontmatter("---\nunknown: value\nthis is prose")).toBeNull();
    expect(parseSpecFrontmatter(" ---\npaths: [a]\n---")).toBeNull();
  });

  it.each(["paths: foo", "paths: [unclosed", "paths: >+", "paths: |"])("diagnoses %s", line => {
    expect(() => parseSpecFrontmatter(`---\n${line}\n---`)).toThrow(SpecFrontmatterError);
  });

  it("counts bytes and lines including their respective boundary markers", () => {
    expect(parseSpecFrontmatter(`---\npaths: [a]\n${"\n".repeat(197)}---`)?.paths).toEqual(["a"]);
    expect(() => parseSpecFrontmatter(`---\npaths: [a]\n${"\n".repeat(198)}---`)).toThrow(/200 lines/u);
    const prefix = "---\npaths: [a]\n#";
    const fill = 16384 - Buffer.byteLength(prefix) - 4;
    expect(parseSpecFrontmatter(`${prefix}${"x".repeat(fill)}\n---`)?.paths).toEqual(["a"]);
    expect(() => parseSpecFrontmatter(`${prefix}${"é".repeat(fill)}\n---`)).toThrow(/16384 bytes/u);
    expect(() => parseSpecFrontmatter("---\nname: no closing marker")).toThrow(/never closed/u);
  });
});
