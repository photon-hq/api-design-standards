import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildDocsReference,
  exportDocsReference,
  resolveExportVersion,
  rewriteOverviewLinksForDocs,
  stripFrontmatterAndH1,
  stripLintRulesSection,
  validateMintlifyMdxSafety,
} from "../scripts/export-docs.js";
import { ADS_STANDARDS } from "../src/catalog.js";
import { createPhotonAdsPlugin } from "../src/plugin.js";
import type { AdsStandardMetadata } from "../src/types.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const FORBIDDEN_DOCS_PATTERNS = [
  /redocly/i,
  /photon-ads\//i,
  /\.npmrc/i,
  /pnpm\s+check/i,
  /@photon-hq\//i,
];

async function createTempRepoFixture(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "photon-ads-export-test-"));
  await cp(resolve(REPO_ROOT, "package.json"), resolve(dir, "package.json"));
  await cp(resolve(REPO_ROOT, "ads"), resolve(dir, "ads"), { recursive: true });
  return dir;
}

async function addFixtureStandard(
  rootDir: string,
  folder: string,
  ads: string,
  extraFrontmatterLines: readonly string[] = [],
): Promise<AdsStandardMetadata> {
  const dir = resolve(rootDir, "ads", folder);
  await mkdir(dir, { recursive: true });
  await writeFile(
    resolve(dir, "index.md"),
    [
      "---",
      `title: "ADS-${ads}: Example Standard"`,
      `sidebarTitle: "ADS-${ads} · Example"`,
      'description: "Example standard for docs-reference export tests."',
      `ads: "${ads}"`,
      ...extraFrontmatterLines,
      'updated: "2026-11-21"',
      "---",
      "",
      `# ADS-${ads}: Example Standard`,
      "",
      "- **Updated**: 2026-11-21",
      "",
      "## Normative Rules",
      "",
      "Resources **MUST** follow the example convention.",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(resolve(dir, "rules.ts"), "export {};\n", "utf8");
  await writeFile(resolve(dir, "rules.test.ts"), "export {};\n", "utf8");
  return {
    ads,
    slug: `ads-${ads}`,
    folder,
    rules: [],
  };
}

describe("docs-reference export", () => {
  let originalReleaseVersion: string | undefined;
  let originalGithubSha: string | undefined;

  beforeEach(() => {
    originalReleaseVersion = process.env.RELEASE_VERSION;
    originalGithubSha = process.env.GITHUB_SHA;
    delete process.env.RELEASE_VERSION;
  });

  afterEach(() => {
    if (originalReleaseVersion === undefined) {
      delete process.env.RELEASE_VERSION;
    } else {
      process.env.RELEASE_VERSION = originalReleaseVersion;
    }
    if (originalGithubSha === undefined) {
      delete process.env.GITHUB_SHA;
    } else {
      process.env.GITHUB_SHA = originalGithubSha;
    }
  });
  it("builds a deterministic schemaVersion 1 ads docs reference matching the contract", async () => {
    const first = await buildDocsReference(REPO_ROOT);
    const second = await buildDocsReference(REPO_ROOT);

    expect(first).toEqual(second);
    expect(first.schemaVersion).toBe(1);
    expect(first.family).toBe("ads");
    expect(first.source.package).toBe("@photon-hq/api-design-standards");
    expect(first.source.repository).toBe("photon-hq/api-design-standards");
    expect(first.source.revision).toMatch(/^[a-f0-9]{40}$/);
    expect(first.source.version).toMatch(/^\d+\.\d+\.\d+$/);

    expect(first.overview.title).toBe("API Design Standards");
    expect(first.overview.sidebarTitle).toBe("Overview");
    expect(first.overview.description).toBe(
      "Design conventions behind Photon's public HTTP APIs, why we publish them openly, and how to report inconsistencies.",
    );
    expect(first.overview.body).not.toMatch(/^#\s+/m);
    expect(first.overview.body).not.toContain("./ads/");
    expect(first.overview.body).toContain("## Why We Publish These Standards");
    expect(first.overview.body).toContain("## Feedback & Reporting Issues");
    expect(first.overview.body).toContain("do not accept external pull requests");
    expect(first.overview.body).toContain(
      "https://github.com/photon-hq/api-design-standards/issues/new",
    );
    expect(first.overview.body).not.toMatch(/^#{2,3}\s+Status\s+Lifecycle\b/im);
    expect(first.overview.body).not.toMatch(/^#{2,3}\s+Standards(?:\s+Index)?\b/im);
    for (const pattern of FORBIDDEN_DOCS_PATTERNS) {
      expect(first.overview.description).not.toMatch(pattern);
      expect(first.overview.body).not.toMatch(pattern);
    }

    expect(first.standards).toHaveLength(16);
    expect(first.standards.map((standard) => standard.slug)).toEqual([
      "ads-0001",
      "ads-0002",
      "ads-0003",
      "ads-0004",
      "ads-0005",
      "ads-0006",
      "ads-0007",
      "ads-0008",
      "ads-0009",
      "ads-0010",
      "ads-0011",
      "ads-0012",
      "ads-0013",
      "ads-0014",
      "ads-0015",
      "ads-0016",
    ]);
    const ads0001 = first.standards[0];
    expect(ads0001).toBeDefined();
    expect(ads0001?.ads).toBe("0001");
    expect(ads0001?.slug).toBe("ads-0001");
    expect(ads0001?.folder).toBe("0001-resource-identifiers");
    expect(ads0001?.title).toBe("ADS-0001: Resource Identifiers and Path Parameter Naming");
    expect(ads0001?.sidebarTitle).toBe("ADS-0001 · Resource Identifiers");
    expect(ads0001?.description).toBe(
      "Consistent primary identifier fields, qualified foreign keys, and URL path parameter naming across Photon public HTTP APIs.",
    );
    expect(ads0001?.updated).toBe("2026-11-21");
    expect(ads0001?.rules).toEqual([
      {
        id: "photon-ads/ads-0001-resource-primary-id",
        severity: "error",
        summary:
          "Resource objects must use `id` as their primary identifier field rather than a resource-prefixed key.",
      },
      {
        id: "photon-ads/ads-0001-path-param-naming",
        severity: "error",
        summary:
          "URL path parameters must use lowerCamelCase, with resource-qualified names for resource identifiers (for example `{projectId}`), never generic `{id}`.",
      },
      {
        id: "photon-ads/ads-0001-path-param-consistency",
        severity: "error",
        summary:
          "Routes sharing the same parent resource path prefix must use the same path parameter name.",
      },
    ]);
    expect(ads0001?.body).not.toMatch(/^---/);
    expect(ads0001?.body).not.toMatch(/^#\s+/);
    expect(ads0001?.body).toContain("## Normative Rules");
    expect(ads0001?.body).toContain("## Examples");
    expect(ads0001?.body).toContain("## Changelog");
    expect(ads0001?.body).toContain("Approved and published as `ADS-0001`.");
    expect(ads0001?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);

    const ads0002 = first.standards[1];
    expect(ads0002).toBeDefined();
    expect(ads0002?.ads).toBe("0002");
    expect(ads0002?.slug).toBe("ads-0002");
    expect(ads0002?.folder).toBe("0002-top-level-json-response");
    expect(ads0002?.title).toBe("ADS-0002: Top-Level JSON Response Structure");
    expect(ads0002?.sidebarTitle).toBe("ADS-0002 · Top-Level JSON Responses");
    expect(ads0002?.description).toBe(
      "Flat top-level JSON objects for Photon public HTTP API responses, prohibiting bare arrays, single-resource wrapper envelopes, and split resource-and-secret creation wrappers.",
    );
    expect(ads0002?.updated).toBe("2026-11-22");
    expect(ads0002?.rules).toEqual([
      {
        id: "photon-ads/ads-0002-top-level-json-object",
        severity: "error",
        summary:
          "Every 2xx JSON response must have a JSON object at the top level rather than a bare array or primitive value.",
      },
      {
        id: "photon-ads/ads-0002-no-single-resource-wrapper",
        severity: "error",
        summary:
          "Single-resource 2xx JSON responses must return resource fields directly at the top level rather than wrapping them in a single-key resource envelope or a generic `data`, `result`, or `payload` envelope.",
      },
      {
        id: "photon-ads/ads-0002-flat-creation-secret",
        severity: "error",
        summary:
          "POST creation responses that return a one-time secret or token must return the resource flat at the top level with the secret as a sibling field rather than wrapping the resource and secret in a two-key envelope.",
      },
    ]);
    expect(ads0002?.body).not.toMatch(/^---/);
    expect(ads0002?.body).not.toMatch(/^#\s+/);
    expect(ads0002?.body).toContain("## Normative Rules");
    expect(ads0002?.body).toContain("## Examples");
    expect(ads0002?.body).toContain("## Changelog");
    expect(ads0002?.body).toContain("Approved and published as `ADS-0002`.");
    expect(ads0002?.body).toContain('"nextPageToken": "eyJjIjoiMjAyNi0xMS0yNiJ9"');
    expect(ads0002?.body).toContain("`ADS-0006`");
    expect(ads0002?.body).not.toContain("nextCursor");
    expect(ads0002?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);

    const ads0003 = first.standards[2];
    expect(ads0003?.ads).toBe("0003");
    expect(ads0003?.folder).toBe("0003-idempotency-key");
    expect(ads0003?.title).toBe("ADS-0003: Idempotency-Key");
    expect(ads0003?.updated).toBe("2026-12-04");
    expect(ads0003?.rules).toHaveLength(8);
    expect(ads0003?.rules.filter((rule) => rule.severity === "error")).toHaveLength(7);
    expect(ads0003?.rules.at(-1)).toEqual({
      id: "photon-ads/ads-0003-create-idempotency-key",
      severity: "warn",
      summary:
        "A `POST` operation that creates a resource in a collection should declare an `Idempotency-Key` header parameter.",
    });
    expect(ads0003?.body).toContain("Approved and published as `ADS-0003`.");
    expect(() =>
      validateMintlifyMdxSafety("ads/0003-idempotency-key/index.md", ads0003?.body ?? ""),
    ).not.toThrow();

    const ads0004 = first.standards[3];
    expect(ads0004).toBeDefined();
    expect(ads0004?.ads).toBe("0004");
    expect(ads0004?.slug).toBe("ads-0004");
    expect(ads0004?.folder).toBe("0004-long-running-operations");
    expect(ads0004?.title).toBe("ADS-0004: Long-Running Operations");
    expect(ads0004?.sidebarTitle).toBe("ADS-0004 · Long-Running Operations");
    expect(ads0004?.description).toBe(
      "Canonical flat Operation schema, status lifecycle invariants, structured nextAction contract, and HTTP polling and cancellation conventions for asynchronous Photon public HTTP APIs.",
    );
    expect(ads0004?.updated).toBe("2026-12-07");
    expect(ads0004?.rules).toEqual([
      {
        id: "photon-ads/ads-0004-operation-resource-shape",
        severity: "error",
        summary:
          "Operation responses must be flat JSON objects using the canonical ADS-0004 field names (`id`, `type`, `status`, `createdAt`, `updatedAt`, `completedAt`, `response`, `error`), canonical status values, date-time formats, and RFC 9457 error objects.",
      },
      {
        id: "photon-ads/ads-0004-operation-status-invariants",
        severity: "error",
        summary:
          "Operation status branches must preserve ADS-0004 nullability and nextAction invariants across non-terminal, requires_action, succeeded, failed, and cancelled states without exposing sensitive credentials.",
      },
      {
        id: "photon-ads/ads-0004-accepted-operation-headers",
        severity: "error",
        summary:
          "Every 202 Accepted response returning an Operation resource must declare a Location response header pointing to the poll URL.",
      },
      {
        id: "photon-ads/ads-0004-accepted-location",
        severity: "error",
        summary:
          "Every non-Operation 202 Accepted response must declare either a Location response header or a valid x-photon-async extension (mutually exclusive), and x-photon-async must not appear on Operation 202 or non-202 responses.",
      },
      {
        id: "photon-ads/ads-0004-operation-cancel-method",
        severity: "error",
        summary:
          "Operation cancellation must use POST .../operations/{operationId}/cancel returning a 200 JSON response and must not use DELETE on operation routes.",
      },
    ]);
    expect(ads0004?.body).not.toMatch(/^---/);
    expect(ads0004?.body).not.toMatch(/^#\s+/);
    expect(ads0004?.body).toContain("## References");
    expect(ads0004?.body).toContain("x-photon-async");
    expect(ads0004?.body).toContain("## Normative Rules");
    expect(ads0004?.body).toContain("## Examples");
    expect(ads0004?.body).toContain("## Changelog");
    expect(ads0004?.body).toContain("Approved and published as `ADS-0004`.");
    expect(ads0004?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);

    const ads0005 = first.standards[4];
    expect(ads0005).toBeDefined();
    expect(ads0005?.ads).toBe("0005");
    expect(ads0005?.slug).toBe("ads-0005");
    expect(ads0005?.folder).toBe("0005-standard-resource-methods");
    expect(ads0005?.title).toBe("ADS-0005: Standard Resource Methods and Lifecycle");
    expect(ads0005?.sidebarTitle).toBe("ADS-0005 · Standard Resource Methods");
    expect(ads0005?.description).toBe(
      "Standard HTTP methods, read symmetry for addressable resources, canonical success status codes, representation consistency, URL path naming, and RFC 7396 JSON Merge Patch semantics across Photon public HTTP APIs.",
    );
    expect(ads0005?.updated).toBe("2026-12-08");
    expect(ads0005?.rules).toEqual([
      {
        id: "photon-ads/ads-0005-addressable-resource-read",
        severity: "error",
        summary:
          "Addressable resources that support mutation, custom actions, or collection listing must expose a corresponding single-resource GET endpoint (directly or via a schema-compatible hoisted canonical route).",
      },
      {
        id: "photon-ads/ads-0005-standard-http-methods",
        severity: "error",
        summary:
          "Endpoints must use standard HTTP method semantics without CRUD verbs in URL segments, without combining PUT and PATCH on the same path, without GET request bodies, without collection-level DELETE request bodies, and without non-deprecated Idempotency-Key headers or state-mutating terminal action verbs on GET or HEAD.",
      },
      {
        id: "photon-ads/ads-0005-standard-status-codes",
        severity: "error",
        summary:
          "Standard resource operations must use canonical 2xx success status codes (200 for GET, 201 or 202 for collection POST creation, 200 with body or 202 for PATCH, and 204 without body or 200/202 for DELETE).",
      },
      {
        id: "photon-ads/ads-0005-url-path-naming",
        severity: "error",
        summary:
          "Static URL path segments (excluding path parameters and leading version prefixes) must use lowercase kebab-case.",
      },
      {
        id: "photon-ads/ads-0005-patch-merge-semantics",
        severity: "error",
        summary:
          "PATCH operations must use RFC 7396 JSON Merge Patch over JSON without RFC 6902 patch arrays, field/update mask parameters or properties, top-level required properties (outside explicit union discriminators), or open undeclared properties.",
      },
    ]);
    expect(ads0005?.body).not.toMatch(/^---/);
    expect(ads0005?.body).not.toMatch(/^#\s+/);
    expect(ads0005?.body).toContain("## Scope");
    expect(ads0005?.body).toContain("## Normative Rules");
    expect(ads0005?.body).toContain("## Examples");
    expect(ads0005?.body).toContain("## Changelog");
    expect(ads0005?.body).toContain("Approved and published as `ADS-0005`.");
    expect(ads0005?.body).toContain(
      "#### Protocol-mandated browser callbacks (`GET .../callback`)",
    );
    expect(ads0005?.body).toContain("RFC 6749 Section 4.1.2");
    expect(ads0005?.body).toContain("### 6. Partial updates (`PATCH`)");
    expect(ads0005?.body).toContain("JSON Merge Patch (RFC 7396)");
    expect(ads0005?.body).toContain('"nextPageToken": "eyJjIjoiMjAyNi0xMS0yNiJ9"');
    expect(ads0005?.body).not.toContain('"nextPageToken": null');
    expect(ads0005?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);

    const ads0006 = first.standards[5];
    expect(ads0006).toBeDefined();
    expect(ads0006?.ads).toBe("0006");
    expect(ads0006?.slug).toBe("ads-0006");
    expect(ads0006?.folder).toBe("0006-list-pagination");
    expect(ads0006?.title).toBe("ADS-0006: List Pagination");
    expect(ads0006?.sidebarTitle).toBe("ADS-0006 · List Pagination");
    expect(ads0006?.description).toBe(
      "Forward opaque token pagination using pageSize, pageToken, and nextPageToken, strict bounds validation, end-of-list omission, deterministic ordering, and unified error contracts across Photon public HTTP APIs.",
    );
    expect(ads0006?.updated).toBe("2026-11-28");
    expect(ads0006?.rules).toEqual([
      {
        id: "photon-ads/ads-0006-standard-pagination-params",
        severity: "error",
        summary:
          "GET operations must use optional pageSize, pageToken, and top-level nextPageToken symmetrically without non-standard pagination query parameters.",
      },
      {
        id: "photon-ads/ads-0006-page-size-bounds",
        severity: "error",
        summary:
          "GET query parameters pageSize (optional non-nullable integer with 1 <= minimum <= maximum <= 1000) and pageToken (optional non-nullable string with minLength >= 1) must declare strict schemas and bounds.",
      },
      {
        id: "photon-ads/ads-0006-pagination-response-shape",
        severity: "error",
        summary:
          "GET 200/2XX JSON responses must declare nextPageToken as an optional non-nullable string with minLength >= 1 at the top level, without legacy pagination properties or nested pagination wrappers.",
      },
    ]);
    expect(ads0006?.body).not.toMatch(/^---/);
    expect(ads0006?.body).not.toMatch(/^#\s+/);
    expect(ads0006?.body).toContain("## Scope");
    expect(ads0006?.body).toContain("## Normative Rules");
    expect(ads0006?.body).toContain("## Examples");
    expect(ads0006?.body).toContain("## Changelog");
    expect(ads0006?.body).toContain("Approved and published as `ADS-0006`.");
    expect(ads0006?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
    expect(() =>
      validateMintlifyMdxSafety("ads/0006-list-pagination/index.md", ads0006?.body ?? ""),
    ).not.toThrow();

    const ads0007 = first.standards[6];
    expect(ads0007).toBeDefined();
    expect(ads0007?.ads).toBe("0007");
    expect(ads0007?.slug).toBe("ads-0007");
    expect(ads0007?.folder).toBe("0007-resource-representation");
    expect(ads0007?.title).toBe("ADS-0007: Resource Representation Consistency");
    expect(ads0007?.sidebarTitle).toBe("ADS-0007 · Resource Representation");
    expect(ads0007?.updated).toBe("2026-12-08");
    expect(ads0007?.rules.map((rule) => rule.id)).toEqual([
      "photon-ads/ads-0007-response-representation-consistency",
      "photon-ads/ads-0007-collection-slice-subset",
      "photon-ads/ads-0007-mutation-input-symmetry",
      "photon-ads/ads-0007-resource-annotation-valid",
      "photon-ads/ads-0007-derived-schema-compatibility",
      "photon-ads/ads-0007-no-polymorphic-expand",
      "photon-ads/ads-0007-canonical-resource-annotated",
    ]);
    expect(ads0007?.rules.every((rule) => rule.severity === "error")).toBe(true);
    expect(ads0007?.body).not.toMatch(/^---/);
    expect(ads0007?.body).not.toMatch(/^#\s+/);
    expect(ads0007?.body).toContain("## Scope");
    expect(ads0007?.body).toContain("## Normative Rules");
    expect(ads0007?.body).toContain("## Examples");
    expect(ads0007?.body).toContain("## Changelog");
    expect(ads0007?.body).toContain("Approved and published as `ADS-0007`");
    expect(ads0007?.body).toContain(
      "Forward cursor pagination (`pageSize`, `pageToken`, `nextPageToken`) is defined in `ADS-0006`.",
    );
    expect(ads0007?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
    expect(() =>
      validateMintlifyMdxSafety("ads/0007-resource-representation/index.md", ads0007?.body ?? ""),
    ).not.toThrow();

    const ads0008 = first.standards[7];
    expect(ads0008).toBeDefined();
    expect(ads0008?.ads).toBe("0008");
    expect(ads0008?.slug).toBe("ads-0008");
    expect(ads0008?.folder).toBe("0008-field-descriptions");
    expect(ads0008?.title).toBe("ADS-0008: Parameter and Request Field Descriptions");
    expect(ads0008?.sidebarTitle).toBe("ADS-0008 · Field Descriptions");
    expect(ads0008?.description).toBe(
      "Every parameter and request-body field of a Photon public HTTP API has a description that tells a caller what the value means.",
    );
    expect(ads0008?.updated).toBe("2026-12-05");
    expect(ads0008?.rules).toEqual([
      {
        id: "photon-ads/ads-0008-parameter-description",
        severity: "error",
        summary:
          "Every path, query, header, and cookie parameter must have a non-empty `description` on the Parameter Object or next to its `$ref`.",
      },
      {
        id: "photon-ads/ads-0008-request-body-property-description",
        severity: "error",
        summary:
          "Every top-level request body property that is not `readOnly` must have a non-empty `description` on the property, next to its `$ref`, or on the schema it references.",
      },
    ]);
    expect(ads0008?.body).not.toMatch(/^---/);
    expect(ads0008?.body).not.toMatch(/^#\s+/);
    expect(ads0008?.body).toContain("## References");
    expect(ads0008?.body).toContain("## Normative Rules");
    expect(ads0008?.body).toContain("## Examples");
    expect(ads0008?.body).toContain("## Changelog");
    expect(ads0008?.body).toContain("Drafted as `ADS-0008`.");
    expect(ads0008?.body).toContain("Approved as `ADS-0008`.");
    expect(ads0008?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
    expect(() =>
      validateMintlifyMdxSafety("ads/0008-field-descriptions/index.md", ads0008?.body ?? ""),
    ).not.toThrow();

    const ads0012 = first.standards[11];
    expect(ads0012).toBeDefined();
    expect(ads0012?.ads).toBe("0012");
    expect(ads0012?.slug).toBe("ads-0012");
    expect(ads0012?.folder).toBe("0012-api-surface-boundaries");
    expect(ads0012?.title).toBe("ADS-0012: API-First Principle and HTTP Surface Boundaries");
    expect(ads0012?.sidebarTitle).toBe("ADS-0012 · API Surface Boundaries");
    expect(ads0012?.updated).toBe("2026-12-08");
    expect(ads0012?.rules).toEqual([
      {
        id: "photon-ads/ads-0012-no-internal-paths",
        severity: "error",
        summary:
          "Root paths in published public and dashboard OpenAPI specifications must not contain an exact static internal path segment (case-insensitive), including /v1/internal and /v1/internal/... routes.",
      },
      {
        id: "photon-ads/ads-0012-surface-boundaries",
        severity: "error",
        summary:
          "Enforces ADS-0012 HTTP surface boundaries when apiOrigins or dashboardOrigins are configured: requires non-internal routed endpoints to be documented, forbids reserved internal paths on Dashboard origins, and forbids browser-session-only endpoints on programmatic API origins.",
      },
      {
        id: "photon-ads/ads-0012-no-audience-extensions",
        severity: "error",
        summary:
          "No element of a published or served OpenAPI specification may carry an extension that marks it for a limited audience or hides it from some readers, such as `x-internal`.",
      },
    ]);
    expect(ads0012?.body).not.toMatch(/^---/);
    expect(ads0012?.body).not.toMatch(/^#\s+/);
    expect(ads0012?.body).toContain("## Scope");
    expect(ads0012?.body).toContain("## Normative Rules");
    expect(ads0012?.body).toContain("## Examples");
    expect(ads0012?.body).toContain("## Changelog");
    expect(ads0012?.body).toContain("Approved and published as `ADS-0012`");
    expect(ads0012?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
    expect(() =>
      validateMintlifyMdxSafety("ads/0012-api-surface-boundaries/index.md", ads0012?.body ?? ""),
    ).not.toThrow();

    const ads0013 = first.standards[12];
    expect(ads0013).toBeDefined();
    expect(ads0013?.ads).toBe("0013");
    expect(ads0013?.slug).toBe("ads-0013");
    expect(ads0013?.folder).toBe("0013-api-versioning");
    expect(ads0013?.title).toBe("ADS-0013: API Versioning");
    expect(ads0013?.sidebarTitle).toBe("ADS-0013 · API Versioning");
    expect(ads0013?.updated).toBe("2026-12-09");
    expect(ads0013?.rules).toHaveLength(8);
    expect(ads0013?.body).not.toMatch(/^---/);
    expect(ads0013?.body).not.toMatch(/^#\s+/);
    expect(ads0013?.body).toContain("## Scope");
    expect(ads0013?.body).toContain("## Normative Rules");
    expect(ads0013?.body).toContain("## Examples");
    expect(ads0013?.body).toContain("## Changelog");
    expect(ads0013?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
    expect(() =>
      validateMintlifyMdxSafety("ads/0013-api-versioning/index.md", ads0013?.body ?? ""),
    ).not.toThrow();

    const ads0014 = first.standards[13];
    expect(ads0014).toBeDefined();
    expect(ads0014?.ads).toBe("0014");
    expect(ads0014?.slug).toBe("ads-0014");
    expect(ads0014?.folder).toBe("0014-optimistic-concurrency-and-version-hygiene");
    expect(ads0014?.title).toBe(
      "ADS-0014: Optimistic Concurrency Control and Internal Version Hygiene",
    );
    expect(ads0014?.sidebarTitle).toBe("ADS-0014 · Concurrency & Versions");
    expect(ads0014?.updated).toBe("2026-12-09");
    expect(ads0014?.rules).toHaveLength(4);
    expect(ads0014?.body).not.toMatch(/^---/);
    expect(ads0014?.body).not.toMatch(/^#\s+/);
    expect(ads0014?.body).toContain("## References");
    expect(ads0014?.body).toContain("## Scope");
    expect(ads0014?.body).toContain("## Normative Rules");
    expect(ads0014?.body).toContain("## Examples");
    expect(ads0014?.body).toContain("## Changelog");
    expect(ads0014?.body).toContain("Approved and published as `ADS-0014`.");
    expect(ads0014?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
    expect(() =>
      validateMintlifyMdxSafety(
        "ads/0014-optimistic-concurrency-and-version-hygiene/index.md",
        ads0014?.body ?? "",
      ),
    ).not.toThrow();

    const ads0015 = first.standards[14];
    expect(ads0015).toBeDefined();
    expect(ads0015?.ads).toBe("0015");
    expect(ads0015?.slug).toBe("ads-0015");
    expect(ads0015?.folder).toBe("0015-named-schemas");
    expect(ads0015?.title).toBe("ADS-0015: Named Schemas");
    expect(ads0015?.sidebarTitle).toBe("ADS-0015 · Named Schemas");
    expect(ads0015?.updated).toBe("2026-12-10");
    expect(ads0015?.rules.map((rule) => rule.id)).toEqual([
      "photon-ads/ads-0015-no-unnamed-schemas",
      "photon-ads/ads-0015-component-name",
      "photon-ads/ads-0015-no-unresolved-references",
    ]);
    expect(ads0015?.body).not.toMatch(/^---/);
    expect(ads0015?.body).not.toMatch(/^#\s+/);
    expect(ads0015?.body).toContain("## References");
    expect(ads0015?.body).toContain("## Scope");
    expect(ads0015?.body).toContain("## Normative Rules");
    expect(ads0015?.body).toContain("## Examples");
    expect(ads0015?.body).toContain("## Changelog");
    expect(ads0015?.body).toContain("Approved and published as `ADS-0015`.");
    expect(ads0015?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
    expect(() =>
      validateMintlifyMdxSafety("ads/0015-named-schemas/index.md", ads0015?.body ?? ""),
    ).not.toThrow();

    const ads0016 = first.standards[15];
    expect(ads0016).toBeDefined();
    expect(ads0016?.ads).toBe("0016");
    expect(ads0016?.slug).toBe("ads-0016");
    expect(ads0016?.folder).toBe("0016-messaging-operations");
    expect(ads0016?.title).toBe("ADS-0016: Messaging Operations");
    expect(ads0016?.sidebarTitle).toBe("ADS-0016 · Messaging Operations");
    expect(ads0016?.updated).toBe("2026-12-11");
    expect(ads0016?.rules).toHaveLength(2);
    expect(ads0016?.body).not.toMatch(/^---/);
    expect(ads0016?.body).not.toMatch(/^#\s+/);
    expect(ads0016?.body).toContain("## References");
    expect(ads0016?.body).toContain("## Normative Rules");
    expect(ads0016?.body).toContain("## Examples");
    expect(ads0016?.body).toContain("## Changelog");
    expect(ads0016?.body).toContain("Approved and published as `ADS-0016`.");
    expect(ads0016?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
    expect(() =>
      validateMintlifyMdxSafety("ads/0016-messaging-operations/index.md", ads0016?.body ?? ""),
    ).not.toThrow();

    for (const standard of first.standards) {
      expect("status" in standard).toBe(false);
      expect(standard.body).not.toMatch(/^- \*\*Status\*\*:/m);
      for (const pattern of FORBIDDEN_DOCS_PATTERNS) {
        expect(standard.description).not.toMatch(pattern);
        expect(standard.body).not.toMatch(pattern);
      }
    }
  });

  it("exports the ADS-0010 page and rules", async () => {
    const exported = await buildDocsReference(REPO_ROOT);
    const exportedAds0010 = exported.standards.find((standard) => standard.slug === "ads-0010");
    expect(exportedAds0010?.title).toBe("ADS-0010: Error Reasons");
    expect(exportedAds0010?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);

    const ads0010 = ADS_STANDARDS.find((standard) => standard.ads === "0010");
    expect(ads0010?.folder).toBe("0010-error-reasons");
    expect(ads0010?.rules.map((rule) => [rule.id, rule.severity])).toEqual([
      ["photon-ads/ads-0010-problem-reason", "warn"],
      ["photon-ads/ads-0010-reason-shape", "warn"],
    ]);

    const label = "ads/0010-error-reasons/index.md";
    const { frontmatter, body } = stripFrontmatterAndH1(
      await readFile(resolve(REPO_ROOT, label), "utf8"),
    );
    expect(frontmatter?.title).toBe("ADS-0010: Error Reasons");
    expect(frontmatter?.sidebarTitle).toBe("ADS-0010 · Error Reasons");
    expect(frontmatter?.status).toBeUndefined();
    expect(frontmatter?.updated).toBe("2026-12-07");
    expect(body).toContain("## Normative Rules");
    expect(body).toContain("## Examples");
    expect(body).toContain("## Changelog");
    expect(body).toContain("Approved and published as `ADS-0010`.");
    expect(() => validateMintlifyMdxSafety(label, body)).not.toThrow();

    const publishableBody = stripLintRulesSection(body);
    expect(publishableBody).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
    for (const pattern of FORBIDDEN_DOCS_PATTERNS) {
      expect(publishableBody).not.toMatch(pattern);
    }
  });

  it("writes byte-identical artifacts/docs-reference.json across repeated runs", async () => {
    const out1 = await exportDocsReference(REPO_ROOT);
    const content1 = await readFile(out1, "utf8");
    const out2 = await exportDocsReference(REPO_ROOT);
    const content2 = await readFile(out2, "utf8");

    expect(out1).toBe(out2);
    expect(content1).toBe(content2);
    expect(content1.endsWith("\n")).toBe(true);
  });

  it("strips ## Lint Rules sections while preserving surrounding sections and code fences", () => {
    const withChangelog = [
      "## Normative Rules",
      "",
      "Use `id`.",
      "",
      "## Examples",
      "",
      "```markdown",
      "## Lint Rules",
      "Inside a fenced block, keep verbatim.",
      "```",
      "",
      "## Lint Rules",
      "",
      "Internal plugin details.",
      "",
      "### Nested subsection",
      "",
      "```markdown",
      "## Fake Heading Inside Fence",
      "```",
      "",
      "## Changelog",
      "",
      "- **2026-11-21**: Approved.",
    ].join("\n");

    expect(stripLintRulesSection(withChangelog)).toBe(
      [
        "## Normative Rules",
        "",
        "Use `id`.",
        "",
        "## Examples",
        "",
        "```markdown",
        "## Lint Rules",
        "Inside a fenced block, keep verbatim.",
        "```",
        "",
        "## Changelog",
        "",
        "- **2026-11-21**: Approved.",
      ].join("\n"),
    );

    const atEnd = [
      "## Normative Rules",
      "",
      "Use `id`.",
      "",
      "## Lint Rules",
      "",
      "Removed through EOF.",
    ].join("\n");
    expect(stripLintRulesSection(atEnd)).toBe("## Normative Rules\n\nUse `id`.");

    const withoutLintRules = "## Normative Rules\n\nUse `id`.";
    expect(stripLintRulesSection(withoutLintRules)).toBe(withoutLintRules);

    const withSetextNextSection = [
      "## Normative Rules",
      "",
      "Use `id`.",
      "",
      "## Lint Rules",
      "",
      "Internal plugin details.",
      "",
      "```markdown",
      "Examples",
      "--------",
      "```",
      "",
      "Examples",
      "--------",
      "",
      "Keep these examples.",
    ].join("\n");
    expect(stripLintRulesSection(withSetextNextSection)).toBe(
      [
        "## Normative Rules",
        "",
        "Use `id`.",
        "",
        "Examples",
        "--------",
        "",
        "Keep these examples.",
      ].join("\n"),
    );

    const withSetextLintRules = [
      "## Normative Rules",
      "",
      "Use `id`.",
      "",
      "Lint Rules",
      "----------",
      "",
      "Removed setext lint section.",
      "",
      "Changelog",
      "=========",
      "",
      "- **2026-11-21**: Approved.",
    ].join("\n");
    expect(stripLintRulesSection(withSetextLintRules)).toBe(
      [
        "## Normative Rules",
        "",
        "Use `id`.",
        "",
        "Changelog",
        "=========",
        "",
        "- **2026-11-21**: Approved.",
      ].join("\n"),
    );
  });

  it("exports all registered standards unconditionally without emitting a status field", async () => {
    const fixtureRoot = await createTempRepoFixture();
    process.env.GITHUB_SHA = "a".repeat(40);
    try {
      const extraMeta = await addFixtureStandard(fixtureRoot, "0099-extra-example", "0099");

      const exported = await buildDocsReference(fixtureRoot, {
        standardsCatalog: [...ADS_STANDARDS, extraMeta],
        plugin: createPhotonAdsPlugin(),
      });

      expect(exported.standards.map((standard) => standard.slug)).toEqual([
        "ads-0001",
        "ads-0002",
        "ads-0003",
        "ads-0004",
        "ads-0005",
        "ads-0006",
        "ads-0007",
        "ads-0008",
        "ads-0009",
        "ads-0010",
        "ads-0011",
        "ads-0012",
        "ads-0013",
        "ads-0014",
        "ads-0015",
        "ads-0016",
        "ads-0099",
      ]);
      expect(exported.standards.every((standard) => !("status" in standard))).toBe(true);
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("exports ADS-0009 cleanly with Mintlify MDX safety and stripped Lint Rules", async () => {
    const fixtureRoot = await createTempRepoFixture();
    process.env.GITHUB_SHA = "d".repeat(40);
    try {
      const exported = await buildDocsReference(fixtureRoot);
      expect(exported.standards.map((standard) => standard.slug)).toEqual([
        "ads-0001",
        "ads-0002",
        "ads-0003",
        "ads-0004",
        "ads-0005",
        "ads-0006",
        "ads-0007",
        "ads-0008",
        "ads-0009",
        "ads-0010",
        "ads-0011",
        "ads-0012",
        "ads-0013",
        "ads-0014",
        "ads-0015",
        "ads-0016",
      ]);

      const ads0009 = exported.standards[8];
      expect(ads0009?.ads).toBe("0009");
      expect(ads0009?.folder).toBe("0009-operation-behavior");
      expect(ads0009?.title).toBe("ADS-0009: Operation Behavior Marks");
      expect(ads0009?.sidebarTitle).toBe("ADS-0009 · Operation Behavior");
      expect(ads0009?.updated).toBe("2026-12-08");
      expect(ads0009?.rules).toEqual([
        {
          id: "photon-ads/ads-0009-behavior-declared",
          severity: "error",
          summary:
            "Every operation under `paths` must declare `x-photon-behavior` as an object with exactly the four boolean marks `readOnly`, `destructive`, `idempotent`, and `openWorld`.",
        },
        {
          id: "photon-ads/ads-0009-mcp-extension",
          severity: "error",
          summary:
            "`x-photon-mcp` must be an object whose only key is the boolean `enabled`. Behavior marks belong in `x-photon-behavior`.",
        },
        {
          id: "photon-ads/ads-0009-behavior-method",
          severity: "error",
          summary:
            "Behavior marks must agree with the HTTP method: a `GET` or `HEAD` is `readOnly: true` and `idempotent: true`, `readOnly: true` never goes with `destructive: true`, and a `POST` or `PATCH` that declares `Idempotency-Key` is `idempotent: false`.",
        },
        {
          id: "photon-ads/ads-0009-behavior-review",
          severity: "warn",
          summary:
            "Flags a `PUT`, `PATCH`, or `DELETE` that is not `destructive: true`, and a `PUT` or `DELETE` that is not `idempotent: true`.",
        },
      ]);
      expect(ads0009?.body).not.toMatch(/^---/);
      expect(ads0009?.body).not.toMatch(/^#\s+/);
      expect(ads0009?.body).toContain("## References");
      expect(ads0009?.body).toContain("## Normative Rules");
      expect(ads0009?.body).toContain("## Examples");
      expect(ads0009?.body).toContain("## Changelog");
      expect(ads0009?.body).toContain("Approved and published as `ADS-0009`.");
      expect(ads0009?.body).not.toMatch(/^##\s+(?:Deterministic\s+)?Lint\s+Rules\b/im);
      expect(() =>
        validateMintlifyMdxSafety("ads/0009-operation-behavior/index.md", ads0009?.body ?? ""),
      ).not.toThrow();
      for (const pattern of FORBIDDEN_DOCS_PATTERNS) {
        expect(ads0009?.description).not.toMatch(pattern);
        expect(ads0009?.body).not.toMatch(pattern);
      }
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("rejects any standard whose frontmatter declares a status key", async () => {
    for (const statusLine of ['status: "Draft"', 'status: "Approved"', "status:"]) {
      const fixtureRoot = await createTempRepoFixture();
      process.env.GITHUB_SHA = "b".repeat(40);
      try {
        const legacyMeta = await addFixtureStandard(fixtureRoot, "0098-legacy-status", "0098", [
          statusLine,
        ]);

        await expect(
          buildDocsReference(fixtureRoot, {
            standardsCatalog: [...ADS_STANDARDS, legacyMeta],
            plugin: createPhotonAdsPlugin(),
          }),
        ).rejects.toThrow(
          /ads\/0098-legacy-status\/index\.md: frontmatter must not declare "status"/,
        );
      } finally {
        await rm(fixtureRoot, { recursive: true, force: true });
      }
    }
  });

  it("still enforces index.md rule parity before stripping ## Lint Rules", async () => {
    const fixtureRoot = await createTempRepoFixture();
    process.env.GITHUB_SHA = "c".repeat(40);
    try {
      const indexPath = resolve(fixtureRoot, "ads/0001-resource-identifiers/index.md");
      const original = await readFile(indexPath, "utf8");
      await writeFile(
        indexPath,
        original.replaceAll("photon-ads/ads-0001-path-param-consistency", "removed-rule"),
        "utf8",
      );

      await expect(buildDocsReference(fixtureRoot)).rejects.toThrow(
        /Rule "photon-ads\/ads-0001-path-param-consistency" exported by ads\/0001-resource-identifiers\/rules\.ts is not documented in ads\/0001-resource-identifiers\/index\.md/,
      );
    } finally {
      await rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("validates Mintlify MDX safety for braces, angle brackets, wrapped code spans, and links", () => {
    expect(() =>
      validateMintlifyMdxSafety(
        "safe.md",
        [
          "Use `{projectId}` and `<resource>Id` inside inline code.",
          "Wrapped spans like `/v1/projects/{",
          "projectId}` across a single line break are valid CommonMark.",
          "- Wrapped spans inside a single list item like `/v1/projects/{",
          "  projectId}` are also valid.",
          "",
          "> Lazy blockquote continuation `/v1/projects/{",
          "projectId}` is valid CommonMark.",
          "",
          "| `one | two |",
          "| {projectId}` | four |",
          "",
          "Escaped comparisons like values \\< 10 are also safe.",
          "Explicit links like [Example](https://example.com) and bare URLs like https://example.com are safe.",
          "",
          "```json",
          '{ "id": "prj_123" }',
          "```",
        ].join("\n"),
      ),
    ).not.toThrow();

    expect(() =>
      validateMintlifyMdxSafety("bad-autolink.md", "See <https://example.com>."),
    ).toThrow(/unescaped "<"/);

    expect(() =>
      validateMintlifyMdxSafety("bad-indented-code.md", "Example:\n\n    {projectId"),
    ).toThrow(/indented code blocks are not supported in MDX/);

    expect(() => validateMintlifyMdxSafety("bad-list-blocks.md", "- `one\n- {projectId}`")).toThrow(
      /unescaped curly brace/,
    );

    expect(() =>
      validateMintlifyMdxSafety(
        "bad-piped-table-blocks.md",
        "| Col A | Col B |\n| --- | --- |\n| `one | two |\n| {projectId}` | four |",
      ),
    ).toThrow(/unescaped curly brace/);

    expect(() =>
      validateMintlifyMdxSafety(
        "bad-pipeless-table-blocks.md",
        "Field | Note\n--- | ---\n`a | b\n{projectId}` | c",
      ),
    ).toThrow(/unescaped curly brace/);

    expect(() =>
      validateMintlifyMdxSafety("bad-unclosed-fence.md", '```json\n{ "id": "prj_123" }'),
    ).toThrow(/Unclosed fenced code block/);

    expect(() =>
      validateMintlifyMdxSafety("bad-brace.md", "Never write raw {projectId} in prose."),
    ).toThrow(/unescaped curly brace/);

    expect(() =>
      validateMintlifyMdxSafety("bad-tag.md", "Never write raw <resource>Id in prose."),
    ).toThrow(/unescaped "<"/);

    expect(() =>
      validateMintlifyMdxSafety("bad-lt.md", "Values must be < 10 without escaping."),
    ).toThrow(/unescaped "<"/);

    expect(() =>
      validateMintlifyMdxSafety("bad-link.md", "See [ADS-0001](./ads/0001/index.md)."),
    ).toThrow(/Invalid relative \.md link/);

    expect(() =>
      validateMintlifyMdxSafety("bad-ref-link.md", "See [Guide][guide].\n\n[guide]: ./guide.md"),
    ).toThrow(/Invalid relative \.md link/);
  });

  it("strips frontmatter and leading H1 cleanly and rewrites overview links", () => {
    const parsed = stripFrontmatterAndH1("---\ntitle: Hello\n---\n\n# Heading\n\nBody text.\n");
    expect(parsed.frontmatter).toEqual({ title: "Hello" });
    expect(parsed.body).toBe("Body text.");

    expect(
      rewriteOverviewLinksForDocs(
        "See [ADS-0001](./ads/0001-resource-identifiers/index.md), [ADS-0001 relative](./0001-resource-identifiers/index.md#normative-rules), and [LICENSE](../LICENSE).",
      ),
    ).toBe(
      "See [ADS-0001](./ads-0001), [ADS-0001 relative](./ads-0001#normative-rules), and [LICENSE](https://github.com/photon-hq/api-design-standards/blob/main/LICENSE).",
    );
  });

  it("supports RELEASE_VERSION override and rejects invalid versions", async () => {
    expect(resolveExportVersion("0.1.0", undefined)).toBe("0.1.0");
    expect(resolveExportVersion("0.1.0", "0.2.0")).toBe("0.2.0");
    expect(resolveExportVersion("0.1.0", "0.2.0-staging.123.1")).toBe("0.2.0-staging.123.1");
    expect(resolveExportVersion("0.1.0", "1.2.3-rc.1+build.7")).toBe("1.2.3-rc.1+build.7");
    expect(() => resolveExportVersion("0.1.0", "")).toThrow(/Invalid RELEASE_VERSION/);
    expect(() => resolveExportVersion("0.1.0", "v0.2.0")).toThrow(/Invalid RELEASE_VERSION/);
    expect(() => resolveExportVersion("0.1.0", "01.2.3")).toThrow(/Invalid RELEASE_VERSION/);
    expect(() => resolveExportVersion("0.1.0", "1.2.3-rc..1")).toThrow(/Invalid RELEASE_VERSION/);
    expect(() => resolveExportVersion("0.1.0", "1.2.3-01")).toThrow(/Invalid RELEASE_VERSION/);
    expect(() => resolveExportVersion("0.1.0", "1.2.3+build..7")).toThrow(
      /Invalid RELEASE_VERSION/,
    );
    expect(() => resolveExportVersion("0.1.0", "not-a-version")).toThrow(/Invalid RELEASE_VERSION/);

    const previous = process.env.RELEASE_VERSION;
    const previousSha = process.env.GITHUB_SHA;
    try {
      const baseline = await buildDocsReference(REPO_ROOT);
      process.env.RELEASE_VERSION = "0.2.0";
      process.env.GITHUB_SHA = "0".repeat(40);
      const overridden = await buildDocsReference(REPO_ROOT);
      expect(overridden.source.version).toBe("0.2.0");
      expect(overridden.source.revision).toBe(baseline.source.revision);

      process.env.RELEASE_VERSION = "invalid";
      await expect(buildDocsReference(REPO_ROOT)).rejects.toThrow(/Invalid RELEASE_VERSION/);
    } finally {
      if (previous === undefined) {
        delete process.env.RELEASE_VERSION;
      } else {
        process.env.RELEASE_VERSION = previous;
      }
      if (previousSha === undefined) {
        delete process.env.GITHUB_SHA;
      } else {
        process.env.GITHUB_SHA = previousSha;
      }
    }
  });
});
