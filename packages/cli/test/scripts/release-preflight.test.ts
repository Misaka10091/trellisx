import { describe, expect, it } from "vitest";

import {
  computeNpmTag,
  isNpmNotFoundError,
  parseTagVersion,
  unwrapSingleVersion,
} from "../../scripts/release-preflight.js";
import { extractPublishedVersions } from "../../scripts/check-manifest-continuity.js";

describe("unwrapSingleVersion", () => {
  it("accepts npm 11 string output", () => {
    expect(unwrapSingleVersion("0.7.0-beta.4")).toBe("0.7.0-beta.4");
  });

  it("accepts npm 12 single-element array output", () => {
    expect(unwrapSingleVersion(["0.7.0-beta.4"])).toBe("0.7.0-beta.4");
  });

  it("rejects an empty array", () => {
    expect(() => unwrapSingleVersion([])).toThrow(/empty array/);
  });

  it("rejects a multi-element array", () => {
    expect(() =>
      unwrapSingleVersion(["0.7.0-beta.4", "0.7.0-beta.5"]),
    ).toThrow(/received 2/);
  });

  it("rejects non-string values", () => {
    expect(() => unwrapSingleVersion(42)).toThrow(/to be a string/);
    expect(() => unwrapSingleVersion([42])).toThrow(/to be a string/);
    expect(() => unwrapSingleVersion(null)).toThrow(/to be a string/);
  });

  it("rejects empty and whitespace-only strings in both shapes", () => {
    for (const value of ["", "   ", [""], ["   "]]) {
      expect(() => unwrapSingleVersion(value)).toThrow(/non-empty string/);
    }
  });
});

describe("isNpmNotFoundError", () => {
  it("matches an npm E404 error code", () => {
    expect(
      isNpmNotFoundError(
        "npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/pkg",
      ),
    ).toBe(true);
  });

  it("does not treat other failures mentioning not found as E404", () => {
    expect(
      isNpmNotFoundError("npm error code E500\nnpm error package not found"),
    ).toBe(false);
  });
});

describe("extractPublishedVersions", () => {
  it("returns published version keys from a valid packument", () => {
    expect(
      extractPublishedVersions({
        versions: {
          "0.7.0-beta.4": {},
          "0.7.0": {},
        },
      }),
    ).toEqual(["0.7.0-beta.4", "0.7.0"]);
    expect(extractPublishedVersions({ versions: {} })).toEqual([]);
  });

  it("rejects malformed packuments instead of treating them as empty", () => {
    for (const value of [
      null,
      [],
      {},
      { versions: null },
      { versions: [] },
    ]) {
      expect(() => extractPublishedVersions(value)).toThrow(/packument/);
    }
  });
});

describe("parseTagVersion", () => {
  it("accepts a bare version tag", () => {
    expect(parseTagVersion("v0.7.0-beta.4")).toBe("0.7.0-beta.4");
  });

  it("accepts a full refs/tags ref", () => {
    expect(parseTagVersion("refs/tags/v0.7.0-beta.4")).toBe("0.7.0-beta.4");
  });

  it("rejects a tag prefix embedded in another ref", () => {
    expect(parseTagVersion("other-v0.7.0-beta.4")).toBeNull();
  });
});

describe("computeNpmTag", () => {
  it("maps prerelease and stable versions to npm dist-tags", () => {
    expect(computeNpmTag("0.7.0-beta.4")).toBe("beta");
    expect(computeNpmTag("0.7.0-rc.1")).toBe("rc");
    expect(computeNpmTag("0.7.0-alpha.0")).toBe("alpha");
    expect(computeNpmTag("0.7.0")).toBe("latest");
  });
});
