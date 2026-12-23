import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");
const VALID_FIXTURE = resolve(REPO_ROOT, "test/fixtures/valid-openapi.yaml");

type Node = Record<string | number, unknown>;

interface LintResult {
  readonly exitCode: number;
  readonly problems: ReadonlyArray<{ rule: string; severity: string; pointer: string | undefined }>;
}

let tempDir: string;
let fileCounter = 0;
let fixture: string;

/** The object at `keys` below `node`, which the test is about to change. */
function at(node: unknown, ...keys: Array<string | number>): Node {
  let current = node;
  for (const key of keys) {
    current = (current as Node)[key];
  }
  if (typeof current !== "object" || current === null) {
    throw new Error(`The fixture has no object at ${keys.join(" > ")}`);
  }
  return current as Node;
}

async function writeTempFile(name: string, content: string): Promise<string> {
  fileCounter += 1;
  const path = join(tempDir, `${name}-${fileCounter}.yaml`);
  await writeFile(path, content, "utf8");
  return path;
}

/**
 * Lints the valid fixture after `change` with `photon-ads/recommended`. The
 * rule settings add options and ignore entries but no severity, so every rule
 * runs at its recommended severity.
 */
async function lint(
  change: (spec: unknown) => void,
  rules: Record<string, unknown> = {},
): Promise<LintResult> {
  const spec: unknown = parseYaml(fixture);
  change(spec);
  const specPath = await writeTempFile("spec", stringifyYaml(spec));
  const configPath = await writeTempFile(
    "redocly",
    stringifyYaml({
      plugins: [PLUGIN_DIST],
      extends: ["recommended", "photon-ads/recommended"],
      rules: { "security-defined": "off", "no-server-example.com": "off", ...rules },
    }),
  );
  const result = spawnSync(
    REDOCLY_BIN,
    ["lint", specPath, "--config", configPath, "--format=json"],
    { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (!result.stdout?.trim()) {
    throw new Error(`Redocly failed without JSON output (exit ${result.status}): ${result.stderr}`);
  }
  const report = JSON.parse(result.stdout) as {
    problems: Array<{ ruleId: string; severity: string; location?: Array<{ pointer?: string }> }>;
  };
  return {
    exitCode: result.status ?? 1,
    problems: report.problems.map((problem) => ({
      rule: problem.ruleId,
      severity: problem.severity,
      pointer: problem.location?.[0]?.pointer,
    })),
  };
}

const unchanged = () => undefined;
const CREATE_PATH = "/v1/organizations/{organizationId}/projects";
const WEBHOOK_PATH = "/v1/projects/{projectId}/webhooks/{webhookId}";
const PROBLEM = "PreconditionFailedProblem";

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-recommended-"));
  fixture = await readFile(VALID_FIXTURE, "utf8");
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("photon-ads/recommended reports the review, create-key and error-reason rules as errors", () => {
  it("passes the valid fixture unchanged", async () => {
    expect(await lint(unchanged)).toEqual({ exitCode: 0, problems: [] });
  });

  it("fails a create without Idempotency-Key, and passes it with an ignore entry", async () => {
    const withoutKey = (spec: unknown) => {
      const create = at(spec, "paths", CREATE_PATH, "post");
      create.parameters = (create.parameters as Array<{ $ref?: string }>).filter(
        (parameter) => parameter.$ref !== "#/components/parameters/IdempotencyKey",
      );
    };
    expect(await lint(withoutKey)).toEqual({
      exitCode: 1,
      problems: [
        {
          rule: "photon-ads/ads-0003-create-idempotency-key",
          severity: "error",
          pointer: "#/paths/~1v1~1organizations~1{organizationId}~1projects/post",
        },
      ],
    });
    expect(
      await lint(withoutKey, {
        "photon-ads/ads-0003-create-idempotency-key": {
          ignore: [
            {
              path: CREATE_PATH,
              method: "post",
              reason:
                "Creates or returns the project by its name, so a retry creates no duplicate.",
            },
          ],
        },
      }),
    ).toEqual({ exitCode: 0, problems: [] });
  });

  it("still fails the other ADS-0003 rules with an ignore entry", async () => {
    const requiredKey = (spec: unknown) => {
      const parameters = at(spec, "paths", CREATE_PATH, "post").parameters as Node[];
      const index = parameters.findIndex(
        (parameter) => parameter.$ref === "#/components/parameters/IdempotencyKey",
      );
      parameters[index] = {
        ...at(spec, "components", "parameters", "IdempotencyKey"),
        required: true,
      };
    };
    const result = await lint(requiredKey, {
      "photon-ads/ads-0003-idempotency-key-optional": {
        ignore: [{ path: CREATE_PATH, method: "post", reason: "Every create must carry a key." }],
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.problems.map(({ rule, severity }) => ({ rule, severity }))).toEqual([
      { rule: "photon-ads/ads-0003-idempotency-key-optional", severity: "error" },
    ]);
  });

  it("fails a PATCH marked destructive: false, and passes it with an ignore entry", async () => {
    const additive = (spec: unknown) => {
      at(spec, "paths", WEBHOOK_PATH, "patch", "x-photon-behavior").destructive = false;
    };
    expect(await lint(additive)).toEqual({
      exitCode: 1,
      problems: [
        {
          rule: "photon-ads/ads-0009-behavior-review",
          severity: "error",
          pointer:
            "#/paths/~1v1~1projects~1{projectId}~1webhooks~1{webhookId}/patch/x-photon-behavior/destructive",
        },
      ],
    });
    expect(
      await lint(additive, {
        "photon-ads/ads-0009-behavior-review": {
          ignore: [
            {
              path: WEBHOOK_PATH,
              method: "patch",
              reason: "Only appends a label that the caller can remove.",
            },
          ],
        },
      }),
    ).toEqual({ exitCode: 0, problems: [] });
  });

  it("fails a listed code whose problem has no reason, and passes it with an ignore entry", async () => {
    const codes = ["PRECONDITION_FAILED"];
    expect(await lint(unchanged, { "photon-ads/ads-0010-problem-reason": { codes } })).toEqual({
      exitCode: 1,
      problems: [
        {
          rule: "photon-ads/ads-0010-problem-reason",
          severity: "error",
          pointer: `#/components/schemas/${PROBLEM}/allOf/1/properties/code`,
        },
      ],
    });
    expect(
      await lint(unchanged, {
        "photon-ads/ads-0010-problem-reason": {
          codes,
          ignore: [{ schema: PROBLEM, reason: "The precondition has one fix: read it again." }],
        },
      }),
    ).toEqual({ exitCode: 0, problems: [] });
  });

  it("fails a reason that can be empty, and passes it with an ignore entry", async () => {
    const emptyReason = (spec: unknown) => {
      const problem = at(spec, "components", "schemas", PROBLEM, "allOf", 1);
      at(problem, "properties").reason = { type: "string" };
      (problem.required as string[]).push("reason");
    };
    expect(await lint(emptyReason)).toEqual({
      exitCode: 1,
      problems: [
        {
          rule: "photon-ads/ads-0010-reason-shape",
          severity: "error",
          pointer: `#/components/schemas/${PROBLEM}/allOf/1/properties/reason`,
        },
      ],
    });
    expect(
      await lint(emptyReason, {
        "photon-ads/ads-0010-reason-shape": {
          ignore: [
            { schema: PROBLEM, reason: "Published before ADS-0010 with a free-text reason." },
          ],
        },
      }),
    ).toEqual({ exitCode: 0, problems: [] });
  });
});
