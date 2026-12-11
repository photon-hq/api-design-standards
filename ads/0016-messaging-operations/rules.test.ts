import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import {
  ADS_0016_METADATA,
  MESSAGING_OPERATION_EXTENSION,
  MESSAGING_OPERATIONS,
  messagingOperationProblem,
} from "./rules.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const REDOCLY_BIN = resolve(REPO_ROOT, "node_modules/.bin/redocly");
const REDOCLY_CONFIG = resolve(REPO_ROOT, "redocly.yaml");
const PLUGIN_DIST = resolve(REPO_ROOT, "dist/src/redocly-plugin.js");

const VALUE_RULE = "ads-0016-messaging-operation-value";
const COMPLETE_RULE = "ads-0016-messaging-operation-complete";

interface RedoclyJsonProblem {
  ruleId: string;
  message: string;
  location?: Array<{ pointer?: string }>;
}

interface Ads0016Problem {
  readonly rule: string;
  readonly pointer: string | undefined;
  readonly message: string;
}

let tempDir: string;
let fileCounter = 0;

function runLint(specPath: string, configPath: string): Ads0016Problem[] {
  const result = spawnSync(
    REDOCLY_BIN,
    ["lint", specPath, "--config", configPath, "--format=json", "--max-problems=10000"],
    { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (!result.stdout?.trim()) {
    throw new Error(`Redocly failed without JSON output (exit ${result.status}): ${result.stderr}`);
  }
  const report = JSON.parse(result.stdout) as { problems: RedoclyJsonProblem[] };
  return report.problems
    .filter((problem) => problem.ruleId.startsWith("photon-ads/ads-0016-"))
    .map((problem) => ({
      rule: problem.ruleId.replace("photon-ads/", ""),
      pointer: problem.location?.[0]?.pointer,
      message: problem.message,
    }))
    .sort((a, b) => `${a.rule}${a.pointer}`.localeCompare(`${b.rule}${b.pointer}`));
}

async function writeTempFile(prefix: string, content: unknown): Promise<string> {
  fileCounter += 1;
  const path = join(tempDir, `${prefix}-${fileCounter}.yaml`);
  await writeFile(path, stringifyYaml(content), "utf8");
  return path;
}

async function lintAds0016(
  schemas: Record<string, unknown>,
  ruleOptions?: Record<string, unknown>,
): Promise<Ads0016Problem[]> {
  const specPath = await writeTempFile("spec", {
    openapi: "3.1.0",
    info: {
      title: "Test API",
      version: "1.0.0",
      description: "Test specification for ADS-0016.",
      license: { name: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
    },
    servers: [{ url: "https://api.photon.codes" }],
    paths: {},
    components: { schemas },
  });
  if (!ruleOptions) {
    return runLint(specPath, REDOCLY_CONFIG);
  }
  const configPath = await writeTempFile("redocly", {
    plugins: [PLUGIN_DIST],
    extends: ["recommended", "photon-ads/recommended"],
    rules: { "security-defined": "off", "no-server-example.com": "off", ...ruleOptions },
  });
  return runLint(specPath, configPath);
}

function pointer(...segments: string[]): string {
  return `#/${segments.map((segment) => segment.replaceAll("~", "~0").replaceAll("/", "~1")).join("/")}`;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

function content(type: string, operation?: unknown, extra: Record<string, unknown> = {}) {
  return {
    type: "object",
    ...(operation === undefined ? {} : { [MESSAGING_OPERATION_EXTENSION]: operation }),
    required: ["type"],
    properties: { type: { type: "string", const: type }, ...extra },
  };
}

const parts = { parts: { type: "array", minItems: 1, items: ref("SendContentPart") } };

function goodSchemas(): Record<string, unknown> {
  return {
    SendContent: {
      anyOf: [ref("SendTextContent"), ref("SendReactionContent"), ref("SendGroupContent")],
    },
    SendContentPart: { anyOf: [ref("SendTextContent"), ref("SendReactionContent")] },
    SendTextContent: content("text", "send"),
    SendReactionContent: content("reaction", "react"),
    SendGroupContent: content("group", "from_parts", parts),
  };
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "photon-ads-0016-"));
});

afterAll(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

describe("ADS-0016 unit helpers", () => {
  it("exposes metadata for both ADS-0016 rules", () => {
    expect(ADS_0016_METADATA.ads).toBe("0016");
    expect(ADS_0016_METADATA.folder).toBe("0016-messaging-operations");
    expect(ADS_0016_METADATA.rules.map((rule) => rule.name)).toEqual([VALUE_RULE, COMPLETE_RULE]);
    expect(ADS_0016_METADATA.rules.every((rule) => rule.severity === "error")).toBe(true);
  });

  it("defines the values of rule 2", () => {
    expect(MESSAGING_OPERATIONS).toEqual([
      "send",
      "react",
      "vote",
      "mark_read",
      "delete",
      "edit",
      "typing",
      "share_profile",
      "update_background",
      "from_parts",
    ]);
  });

  it("accepts every defined value on a content schema", () => {
    for (const value of MESSAGING_OPERATIONS) {
      const extra = value === "from_parts" ? parts : {};
      expect(messagingOperationProblem(content("example", value, extra))).toBeUndefined();
    }
    expect(messagingOperationProblem(content("text"))).toBeUndefined();
  });

  it("rejects an undefined value, a union, a schema without a content type, and from_parts without parts", () => {
    expect(messagingOperationProblem(content("poll.vote", "poll_vote"))).toMatch(/does not define/);
    expect(messagingOperationProblem(content("text", 1))).toMatch(/does not define/);
    expect(
      messagingOperationProblem({ [MESSAGING_OPERATION_EXTENSION]: "send", anyOf: [ref("A")] }),
    ).toMatch(/not on a "oneOf" or "anyOf"/);
    expect(
      messagingOperationProblem({
        type: "object",
        [MESSAGING_OPERATION_EXTENSION]: "send",
        properties: { type: { type: "string" } },
      }),
    ).toMatch(/no string "const"/);
    expect(messagingOperationProblem(content("group", "from_parts"))).toMatch(/no array property/);
    expect(
      messagingOperationProblem(content("group", "from_parts", { parts: { type: "string" } })),
    ).toMatch(/no array property/);
  });
});

describe("ADS-0016 reference chains", () => {
  it("stops at a $ref cycle instead of looping", () => {
    const schemas = { A: ref("B"), B: ref("A") };
    expect(
      messagingOperationProblem(
        { [MESSAGING_OPERATION_EXTENSION]: "send", properties: { type: ref("A") } },
        schemas,
      ),
    ).toContain('has no string "const"');
  });
});

describe("ADS-0016 lint", () => {
  it("accepts a complete content union", async () => {
    expect(await lintAds0016(goodSchemas())).toEqual([]);
  });

  it("ignores unions whose members declare no messaging operation", async () => {
    expect(
      await lintAds0016({
        Pet: { anyOf: [ref("Cat"), ref("Dog")] },
        Cat: content("cat"),
        Dog: content("dog"),
      }),
    ).toEqual([]);
  });

  it("reports each problem of the Bad example", async () => {
    const problems = await lintAds0016({
      SendContent: {
        [MESSAGING_OPERATION_EXTENSION]: "send",
        anyOf: [ref("SendTextContent"), ref("SendPollVoteContent"), ref("SendTypingContent")],
      },
      SendTextContent: content("text", "from_parts"),
      SendPollVoteContent: content("poll.vote", "poll_vote"),
      SendTypingContent: content("typing"),
    });
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      { rule: COMPLETE_RULE, pointer: pointer("components", "schemas", "SendContent", "anyOf") },
      {
        rule: VALUE_RULE,
        pointer: pointer("components", "schemas", "SendContent", MESSAGING_OPERATION_EXTENSION),
      },
      {
        rule: VALUE_RULE,
        pointer: pointer(
          "components",
          "schemas",
          "SendPollVoteContent",
          MESSAGING_OPERATION_EXTENSION,
        ),
      },
      {
        rule: VALUE_RULE,
        pointer: pointer("components", "schemas", "SendTextContent", MESSAGING_OPERATION_EXTENSION),
      },
    ]);
    expect(problems[0]?.message).toContain('"SendTypingContent" declares no');
  });

  it("names every member that declares no messaging operation", async () => {
    const schemas = goodSchemas();
    schemas.SendContent = {
      oneOf: [ref("SendTextContent"), ref("SendVoiceContent"), content("app")],
    };
    schemas.SendVoiceContent = content("voice");
    const problems = await lintAds0016(schemas);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.rule).toBe(COMPLETE_RULE);
    expect(problems[0]?.pointer).toBe(pointer("components", "schemas", "SendContent", "oneOf"));
    expect(problems[0]?.message).toContain('"SendVoiceContent", member 2 declare no');
  });

  it("checks inline content schemas listed in a component union", async () => {
    const problems = await lintAds0016({
      ...goodSchemas(),
      InlineContent: {
        anyOf: [
          ref("SendTextContent"),
          content("poll.vote", "poll_vote"),
          content("bundle", "from_parts"),
        ],
      },
    });
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      {
        rule: VALUE_RULE,
        pointer: pointer(
          "components",
          "schemas",
          "InlineContent",
          "anyOf",
          "1",
          MESSAGING_OPERATION_EXTENSION,
        ),
      },
      {
        rule: VALUE_RULE,
        pointer: pointer(
          "components",
          "schemas",
          "InlineContent",
          "anyOf",
          "2",
          MESSAGING_OPERATION_EXTENSION,
        ),
      },
    ]);
  });

  it("follows $ref to the parts array and the type property", async () => {
    const schemas = goodSchemas();
    schemas.SendGroupContent = {
      type: "object",
      [MESSAGING_OPERATION_EXTENSION]: "from_parts",
      required: ["type", "parts"],
      properties: { type: ref("GroupType"), parts: ref("ContentParts") },
    };
    schemas.GroupType = { type: "string", const: "group" };
    schemas.ContentParts = { type: "array", minItems: 1, items: ref("SendContentPart") };
    expect(await lintAds0016(schemas)).toEqual([]);

    schemas.ContentParts = { type: "string" };
    const problems = await lintAds0016(schemas);
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      {
        rule: VALUE_RULE,
        pointer: pointer(
          "components",
          "schemas",
          "SendGroupContent",
          MESSAGING_OPERATION_EXTENSION,
        ),
      },
    ]);
  });

  it("applies keywords written beside a $ref", async () => {
    const schemas = goodSchemas();
    schemas.StringType = { type: "string" };
    schemas.SendTextContent = {
      ...content("text", "send"),
      properties: { type: { ...ref("StringType"), const: "text" } },
    };
    expect(await lintAds0016(schemas)).toEqual([]);
  });

  it("checks unions and values written in place at any depth", async () => {
    const problems = await lintAds0016({
      ...goodSchemas(),
      PlainContent: content("plain"),
      Container: {
        anyOf: [
          { oneOf: [ref("SendTextContent"), ref("PlainContent")] },
          { ...ref("SendReactionContent"), [MESSAGING_OPERATION_EXTENSION]: "poll_vote" },
        ],
      },
    });
    expect(problems.map(({ rule, pointer }) => ({ rule, pointer }))).toEqual([
      {
        rule: COMPLETE_RULE,
        pointer: pointer("components", "schemas", "Container", "anyOf", "0", "oneOf"),
      },
      {
        rule: VALUE_RULE,
        pointer: pointer(
          "components",
          "schemas",
          "Container",
          "anyOf",
          "1",
          MESSAGING_OPERATION_EXTENSION,
        ),
      },
    ]);
    expect(problems[0]?.message).toContain(
      '"Container" at anyOf/0 lists content schemas in "oneOf", but "PlainContent" declares no',
    );
  });

  it("counts only content schemas in a union", async () => {
    const schemas = goodSchemas();
    schemas.NullableText = { anyOf: [ref("SendTextContent"), { type: "null" }] };
    schemas.TextUnion = {
      properties: { type: { type: "string", const: "text" } },
      oneOf: [ref("SendTextContent"), ref("SendTextContent")],
    };
    schemas.Container = { anyOf: [ref("SendReactionContent"), ref("TextUnion")] };
    expect(await lintAds0016(schemas)).toEqual([]);
  });

  it("reads a schema and the schemas its $ref chain reaches together", async () => {
    const schemas = goodSchemas();
    schemas.TextBase = {
      type: "object",
      required: ["type"],
      properties: { type: { type: "string", const: "text" } },
    };
    schemas.SendTextContent = {
      $ref: "#/components/schemas/TextBase",
      [MESSAGING_OPERATION_EXTENSION]: "send",
      properties: { text: { type: "string" } },
    };
    schemas.Type0 = { type: "string", const: "reaction" };
    for (let index = 1; index <= 16; index += 1) {
      schemas[`Type${index}`] = ref(`Type${index - 1}`);
    }
    schemas.SendReactionContent = content("reaction", "react");
    (schemas.SendReactionContent as { properties: Record<string, unknown> }).properties.type =
      ref("Type16");
    expect(await lintAds0016(schemas)).toEqual([]);
  });

  it("honours ignore entries by schema", async () => {
    const problems = await lintAds0016(
      {
        ...goodSchemas(),
        LegacyContent: { anyOf: [ref("SendTextContent"), ref("OldContent")] },
        OldContent: content("old", "unsend"),
      },
      {
        [`photon-ads/${VALUE_RULE}`]: {
          severity: "error",
          ignore: [{ schema: "OldContent", reason: "Retired content kept for old clients." }],
        },
        [`photon-ads/${COMPLETE_RULE}`]: {
          severity: "error",
          ignore: [{ schema: "LegacyContent", reason: "Retired content kept for old clients." }],
        },
      },
    );
    expect(problems).toEqual([]);
  });
});
