#!/usr/bin/env node
/**
 * Pre-release gate: ensure migration-manifest continuity with npm.
 *
 * Contract: once a version is published to npm, its manifest is part of the
 * public update contract. `trellis update` applies manifests where
 * `v > installed && v <= current` — if any published version is missing a
 * local manifest, users upgrading from that version silently skip their
 * bucket of migrations.
 *
 * This guard runs before `pnpm version` bumps on every release track:
 *   1. Query npm for all published versions of @misaka10091/kettu-trellis
 *   2. Diff against local `src/migrations/manifests/*.json`
 *   3. Fail non-zero if any npm version lacks a local manifest
 *
 * Historical gaps (existed before this check was introduced) are listed in
 * KNOWN_GAPS below so the gate can block *new* drift without being stuck
 * on accumulated debt. Do NOT add to KNOWN_GAPS — fix the root cause instead.
 *
 * Override: `SKIP_MANIFEST_CONTINUITY=1` to bypass (for emergency re-rolls
 * that knowingly accept the tradeoff). Prints a loud banner when bypassed.
 *
 * Background:
 *   The beta.10 incident (manifest deleted from repo AFTER being published
 *   to npm) motivated this gate — see .trellis/spec/cli/backend/migrations.md.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MANIFESTS_DIR = path.join(__dirname, "../src/migrations/manifests");
const PACKAGE_NAME = "@misaka10091/kettu-trellis";

/**
 * Historical npm versions whose manifests are permanently missing from the
 * repo. Check was added AFTER these gaps existed; they're frozen as debt.
 *
 * **Do NOT extend this list.** If a new gap appears, it means someone is
 * about to repeat the beta.10 mistake — fix the root cause (restore the
 * manifest from git or change the release plan) instead of appending here.
 */
const KNOWN_GAPS = new Set([
  // Initial npm staged placeholder version before first real 0.1.0 release
  "0.0.0-stage",
  // Pre-manifest era (migration-manifest system not yet in place when these shipped)
  "0.1.0", "0.1.1", "0.1.2", "0.1.3", "0.1.4", "0.1.5", "0.1.6", "0.1.7", "0.1.8",
  // 0.2.x era (earliest local is 0.2.0; then jumps to 0.2.12)
  "0.2.1", "0.2.2", "0.2.3", "0.2.4", "0.2.5", "0.2.6", "0.2.7", "0.2.8", "0.2.9", "0.2.10", "0.2.11",
  // 0.3.x beta first public prerelease, manifest not checked in
  "0.3.10-beta.0",
]);

const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const GREEN = "\x1b[32m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

function readLocalManifestVersions() {
  return new Set(
    fs
      .readdirSync(MANIFESTS_DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.replace(/\.json$/, "")),
  );
}

export function extractPublishedVersions(packument) {
  if (
    !packument ||
    typeof packument !== "object" ||
    Array.isArray(packument)
  ) {
    throw new Error("npm registry packument must be a JSON object.");
  }
  const versions = packument.versions;
  if (!versions || typeof versions !== "object" || Array.isArray(versions)) {
    throw new Error("npm registry packument is missing a valid versions map.");
  }
  return Object.keys(versions);
}

async function fetchNpmVersions() {
  const url = `https://registry.npmjs.org/${encodeURIComponent(PACKAGE_NAME)}`;
  let res;
  try {
    res = await fetch(url, {
      headers: { accept: "application/vnd.npm.install-v1+json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new Error(
      `Failed to query npm registry for ${PACKAGE_NAME}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  // First publish ever? Package doesn't exist on npm yet — nothing to sync.
  if (res.status === 404) {
    return [];
  }
  if (!res.ok) {
    throw new Error(
      `npm registry returned ${res.status} ${res.statusText} for ${PACKAGE_NAME}.`,
    );
  }
  const data = await res.json();
  return extractPublishedVersions(data);
}

async function main() {
  if (process.env.SKIP_MANIFEST_CONTINUITY === "1") {
    console.error(
      `${YELLOW}⚠  SKIP_MANIFEST_CONTINUITY=1 set — bypassing manifest/npm continuity check.${RESET}\n` +
      `${YELLOW}   Only use this for emergency re-rolls with explicit sign-off.${RESET}\n`,
    );
    return;
  }

  const localVersions = readLocalManifestVersions();
  const npmVersions = await fetchNpmVersions();

  const newGaps = npmVersions.filter(
    (v) => !localVersions.has(v) && !KNOWN_GAPS.has(v),
  );

  if (newGaps.length > 0) {
    console.error(`${RED}✗ Manifest / npm continuity check failed.${RESET}\n`);
    console.error(
      `${RED}Published-but-missing manifests (new gaps, not in KNOWN_GAPS):${RESET}`,
    );
    newGaps.forEach((v) => console.error(`  - ${v}.json`));
    console.error(
      `\n` +
      `A version on npm without its local manifest breaks \`trellis update\`\n` +
      `for users on adjacent versions. See .trellis/spec/cli/backend/migrations.md.\n` +
      `\n` +
      `Fix options:\n` +
      `  1. Restore the manifest from git history\n` +
      `       git log --all -- src/migrations/manifests/<version>.json\n` +
      `       git checkout <commit-before-delete> -- src/migrations/manifests/<version>.json\n` +
      `     and verify its content matches what was shipped in that npm tarball.\n` +
      `  2. If the version should NEVER have been published (accidental release\n` +
      `     that cannot be unpublished), deprecate it on npm AND accept the gap\n` +
      `     by adding to KNOWN_GAPS — but think carefully: adjacent-version users\n` +
      `     still get broken update chains.\n` +
      `\n` +
      `${DIM}Emergency bypass (NOT recommended): SKIP_MANIFEST_CONTINUITY=1 <command>${RESET}\n`,
    );
    process.exit(1);
  }

  console.log(
    `${GREEN}✓${RESET} Manifest continuity OK — ${localVersions.size} local, ` +
    `${npmVersions.length} published (${KNOWN_GAPS.size} historical gaps whitelisted).`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    console.error(
      `${RED}✗ Manifest continuity check failed.${RESET}\n` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
