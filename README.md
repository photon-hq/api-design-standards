# Photon API Design Standards

Public HTTP API design standards and deterministic [Redocly](https://redocly.com/docs/cli/) OpenAPI lint rules for Photon APIs.

Each standard in **Photon API Design Standards (ADS)** defines a service-agnostic contract guarantee for external developers, SDK consumers, and automated clients, co-located with its executable lint rules and test suite.

## Standards Index

| Standard | Title | Rules |
| --- | --- | --- |
| [ADS-0001](./ads/0001-resource-identifiers/index.md) | Resource Identifiers and Path Parameter Naming | `photon-ads/ads-0001-resource-primary-id`, `photon-ads/ads-0001-path-param-naming`, `photon-ads/ads-0001-path-param-consistency` |
| [ADS-0002](./ads/0002-top-level-json-response/index.md) | Top-Level JSON Response Structure | `photon-ads/ads-0002-top-level-json-object`, `photon-ads/ads-0002-no-single-resource-wrapper`, `photon-ads/ads-0002-flat-creation-secret` |
| [ADS-0003](./ads/0003-idempotency-key/index.md) | Idempotency-Key | `photon-ads/ads-0003-idempotency-key-method`, `photon-ads/ads-0003-idempotency-key-optional`, `photon-ads/ads-0003-idempotency-key-name`, `photon-ads/ads-0003-idempotency-key-schema`, `photon-ads/ads-0003-idempotency-no-required-problem`, `photon-ads/ads-0003-idempotent-replayed-header`, `photon-ads/ads-0003-idempotency-problems`, `photon-ads/ads-0003-create-idempotency-key` |
| [ADS-0004](./ads/0004-long-running-operations/index.md) | Long-Running Operations | `photon-ads/ads-0004-operation-resource-shape`, `photon-ads/ads-0004-operation-status-invariants`, `photon-ads/ads-0004-accepted-operation-headers`, `photon-ads/ads-0004-accepted-location`, `photon-ads/ads-0004-operation-cancel-method` |
| [ADS-0005](./ads/0005-standard-resource-methods/index.md) | Standard Resource Methods and Lifecycle | `photon-ads/ads-0005-addressable-resource-read`, `photon-ads/ads-0005-standard-http-methods`, `photon-ads/ads-0005-standard-status-codes`, `photon-ads/ads-0005-url-path-naming`, `photon-ads/ads-0005-patch-merge-semantics` |
| [ADS-0006](./ads/0006-list-pagination/index.md) | List Pagination | `photon-ads/ads-0006-standard-pagination-params`, `photon-ads/ads-0006-page-size-bounds`, `photon-ads/ads-0006-pagination-response-shape` |
| [ADS-0007](./ads/0007-resource-representation/index.md) | Resource Representation Consistency | `photon-ads/ads-0007-response-representation-consistency`, `photon-ads/ads-0007-collection-slice-subset`, `photon-ads/ads-0007-mutation-input-symmetry`, `photon-ads/ads-0007-resource-annotation-valid`, `photon-ads/ads-0007-derived-schema-compatibility`, `photon-ads/ads-0007-no-polymorphic-expand`, `photon-ads/ads-0007-canonical-resource-annotated` |
| [ADS-0008](./ads/0008-field-descriptions/index.md) | Parameter and Request Field Descriptions | `photon-ads/ads-0008-parameter-description`, `photon-ads/ads-0008-request-body-property-description` |
| [ADS-0009](./ads/0009-operation-behavior/index.md) | Operation Behavior Marks | `photon-ads/ads-0009-behavior-declared`, `photon-ads/ads-0009-mcp-extension`, `photon-ads/ads-0009-behavior-method`, `photon-ads/ads-0009-behavior-review` |
| [ADS-0010](./ads/0010-error-reasons/index.md) | Error Reasons | `photon-ads/ads-0010-problem-reason`, `photon-ads/ads-0010-reason-shape` |
| [ADS-0011](./ads/0011-specification-extensions/index.md) | Specification Extensions | `photon-ads/ads-0011-extension-name`, `photon-ads/ads-0011-union-discriminator` |
| [ADS-0012](./ads/0012-api-surface-boundaries/index.md) | API-First Principle and HTTP Surface Boundaries | `photon-ads/ads-0012-no-internal-paths`, `photon-ads/ads-0012-surface-boundaries`, `photon-ads/ads-0012-no-audience-extensions` |
| [ADS-0013](./ads/0013-api-versioning/index.md) | API Versioning | `photon-ads/ads-0013-no-legacy-version-header`, `photon-ads/ads-0013-dated-info-version`, `photon-ads/ads-0013-x-photon-versions-valid`, `photon-ads/ads-0013-photon-version-schema`, `photon-ads/ads-0013-operation-version-header`, `photon-ads/ads-0013-version-response-header`, `photon-ads/ads-0013-version-error-problems`, `photon-ads/ads-0013-webhook-api-version` |
| [ADS-0014](./ads/0014-optimistic-concurrency-and-version-hygiene/index.md) | Optimistic Concurrency Control and Internal Version Hygiene | `photon-ads/ads-0014-no-internal-version-fields`, `photon-ads/ads-0014-no-expected-version-params`, `photon-ads/ads-0014-conditional-request-contract`, `photon-ads/ads-0014-etag-field-shape` |
| [ADS-0015](./ads/0015-named-schemas/index.md) | Named Schemas | `photon-ads/ads-0015-no-unnamed-schemas`, `photon-ads/ads-0015-component-name`, `photon-ads/ads-0015-no-unresolved-references` |
| [ADS-0016](./ads/0016-platform-capabilities/index.md) | Platform Capabilities | `photon-ads/ads-0016-platforms-valid`, `photon-ads/ads-0016-platforms-coverage` |

Proposals are developed in collaborator pull requests in this repository. Every standard merged to `main` is active as a binding default for new and redesigned Photon public HTTP APIs and is published to the developer docs.

## Feedback & Reporting Issues

We do not accept external pull requests to this repository. Instead, [GitHub Issues](https://github.com/photon-hq/api-design-standards/issues) are open to everyone:

- **Report a non-conformant Photon API**: If you find any Photon API endpoint that does not follow these standards, please [open an issue](https://github.com/photon-hq/api-design-standards/issues/new) with the HTTP method, path, the standard or rule that is violated, and a sanitized or synthetic example request or response payload (with any credentials, tokens, or sensitive customer data removed) when available.
- **Suggest improvements or new standards**: [Open an issue](https://github.com/photon-hq/api-design-standards/issues/new) describing the problem, proposed convention, and motivating examples.

## Using the Redocly Plugin

`@photon-hq/api-design-standards` is published to GitHub Packages alongside [GitHub Releases](https://github.com/photon-hq/api-design-standards/releases). Configure your project's `.npmrc` to resolve the `@photon-hq` scope from GitHub Packages (authentication requires a GitHub token with `read:packages` scope):

```ini
@photon-hq:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

Install `@photon-hq/api-design-standards` alongside `@redocly/cli` (v2):

```bash
pnpm add -D @photon-hq/api-design-standards @redocly/cli
```

Register the `photon-ads` plugin and extend the profile for your kind of document in your `redocly.yaml`. For one service's full contract, that is `photon-ads/service`:

```yaml
plugins:
  - "@photon-hq/api-design-standards/redocly"

extends:
  - recommended
  - photon-ads/service
```

### Choose a document profile

Extend the profile that matches the document you lint, instead of turning rules off one by one. `recommended` in these examples is Redocly's own ruleset; this plugin has only the three profiles below.

| Configuration | Document | Rules turned off |
| --- | --- | --- |
| `photon-ads/service` | One service's full contract, whose `info` the service owns. | None |
| `photon-ads/external-info` | Operations whose `info` object another tool wrote: a contract aggregated from several services, or a document assembled around one service's operations. | `ads-0013-dated-info-version`, `ads-0013-x-photon-versions-valid` |
| `photon-ads/schemas` | Component schemas without the operations that use them, such as a shared schema package. | The two rules above, `ads-0013-webhook-api-version`, `ads-0016-platforms-valid` |

```yaml
extends:
  - recommended
  - photon-ads/external-info
```

Every other rule stays an error in every profile. A rule that checks operations finds nothing to report in a document that has none.

- **`external-info`**: when `info.version` is a date, the remaining ADS-0013 rules still read it as the document's API version.
- **`schemas`**: the ADS-0015 rules check only the schemas that an operation reaches. To check a schema package with them, list each published schema as the request body of an entry under `webhooks`. A document that describes real webhook events uses `photon-ads/service`.

The same rules are available from TypeScript. `ADS_DOCUMENT_PROFILES` lists the profile names:

```ts
import { getRulesConfigForProfile } from "@photon-hq/api-design-standards";

const rules = getRulesConfigForProfile("external-info");
```

### Exceptions belong in the standard or the contract

A finding is resolved in one of two places, never in a list of exceptions beside the linter:

- **The contract is wrong**: fix it in the service that owns it.
- **The contract is right and the exception holds for any API**: the rule recognizes it from the contract itself, either from a declared fact, such as `x-photon-async` on a `202` response (ADS-0004), or from a standard shape, such as the OpenTelemetry `InstrumentationScope` (ADS-0014). If a rule misses such a case, [open an issue](https://github.com/photon-hq/api-design-standards/issues/new).

Rules still accept the `ignore` option, so entries that a configuration already has keep working. Do not add new ones. A configuration that extends `photon-ads/recommended`, which no longer exists, must extend `photon-ads/service` instead. The create rule of [ADS-0003](./ads/0003-idempotency-key/index.md) is the one place where a standard still describes an entry.

### Configure individual rules

You can set the severity or the options of a rule under `rules:`:

```yaml
rules:
  photon-ads/ads-0001-resource-primary-id: error
  photon-ads/ads-0001-path-param-naming: error
  photon-ads/ads-0001-path-param-consistency: error
  photon-ads/ads-0002-top-level-json-object: error
  photon-ads/ads-0002-no-single-resource-wrapper: error
  photon-ads/ads-0002-flat-creation-secret: error
  photon-ads/ads-0003-create-idempotency-key: error
  photon-ads/ads-0004-operation-resource-shape: error
  photon-ads/ads-0004-operation-status-invariants: error
  photon-ads/ads-0004-accepted-operation-headers: error
  photon-ads/ads-0004-accepted-location: error
  photon-ads/ads-0004-operation-cancel-method: error
  photon-ads/ads-0005-addressable-resource-read: error
  photon-ads/ads-0005-standard-http-methods: error
  photon-ads/ads-0005-standard-status-codes: error
  photon-ads/ads-0005-url-path-naming: error
  photon-ads/ads-0005-patch-merge-semantics: error
  photon-ads/ads-0006-standard-pagination-params: error
  photon-ads/ads-0006-page-size-bounds: error
  photon-ads/ads-0006-pagination-response-shape: error
  photon-ads/ads-0007-response-representation-consistency: error
  photon-ads/ads-0007-collection-slice-subset: error
  photon-ads/ads-0007-mutation-input-symmetry: error
  photon-ads/ads-0007-resource-annotation-valid: error
  photon-ads/ads-0007-derived-schema-compatibility: error
  photon-ads/ads-0007-no-polymorphic-expand: error
  photon-ads/ads-0007-canonical-resource-annotated: error
  photon-ads/ads-0008-parameter-description: error
  photon-ads/ads-0008-request-body-property-description: error
  photon-ads/ads-0009-behavior-declared: error
  photon-ads/ads-0009-mcp-extension: error
  photon-ads/ads-0009-behavior-method: error
  photon-ads/ads-0009-behavior-review: error
  photon-ads/ads-0010-problem-reason:
    severity: error
    codes:
      - ENTITLEMENT_REQUIRED
      - PROMOTION_CODE_REJECTED
  photon-ads/ads-0010-reason-shape: error
  photon-ads/ads-0011-extension-name: error
  photon-ads/ads-0011-union-discriminator: error
  photon-ads/ads-0012-no-internal-paths: error
  photon-ads/ads-0012-surface-boundaries: error
  photon-ads/ads-0012-no-audience-extensions: error
  photon-ads/ads-0013-no-legacy-version-header: error
  photon-ads/ads-0013-dated-info-version: error
  photon-ads/ads-0013-x-photon-versions-valid: error
  photon-ads/ads-0013-photon-version-schema: error
  photon-ads/ads-0013-operation-version-header: error
  photon-ads/ads-0013-version-response-header: error
  photon-ads/ads-0013-version-error-problems: error
  photon-ads/ads-0013-webhook-api-version: error
  photon-ads/ads-0014-no-internal-version-fields: error
  photon-ads/ads-0014-no-expected-version-params: error
  photon-ads/ads-0014-conditional-request-contract: error
  photon-ads/ads-0014-etag-field-shape: error
  photon-ads/ads-0015-no-unnamed-schemas: error
  photon-ads/ads-0015-component-name: error
  photon-ads/ads-0015-no-unresolved-references: error
  photon-ads/ads-0016-platforms-valid: error
  photon-ads/ads-0016-platforms-coverage: error
```

`photon-ads/ads-0010-problem-reason` also takes a `codes` list: the problem codes that cover several fixes, so their problems must carry a `reason` (ADS-0010). The list is empty by default.

### Run the linter

Run Redocly against your OpenAPI 3 specification:

```bash
npx redocly lint openapi.yaml --config redocly.yaml
```

## Agent skill for API design and review

Use [`photon-api-design`](./skills/photon-api-design/SKILL.md) to design an endpoint or review an API change. Point your agent at that file, or install the `skills/photon-api-design` directory in your agent's skill search path.

- **Design** — “Design the public API for publishing a report. Show the client request, response and retry behavior.”
- **Review** — “Review the public endpoints in this pull request against the Photon API Design Standards and comparable existing APIs. Check the generated OpenAPI and the handlers.”

## Repository Layout

The external developer documentation overview and each standard live under `ads/`:

```text
ads/
  overview.md      # External developer documentation overview
  0001-resource-identifiers/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0002-top-level-json-response/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0003-idempotency-key/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0004-long-running-operations/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0005-standard-resource-methods/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0006-list-pagination/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0007-resource-representation/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0008-field-descriptions/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0009-operation-behavior/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0010-error-reasons/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0011-specification-extensions/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0012-api-surface-boundaries/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0013-api-versioning/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules (split by rule group)
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0014-optimistic-concurrency-and-version-hygiene/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0015-named-schemas/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
  0016-platform-capabilities/
    index.md       # Authoritative Markdown specification and rule table
    rules.ts       # Deterministic Redocly OpenAPI 3 rules
    rules.test.ts  # Unit and end-to-end Redocly CLI tests
```

## Running Checks Locally

Requires Node.js 22.12+ (CI runs Node 24) and pnpm:

```bash
pnpm install
pnpm check
```

Individual commands:

- `pnpm typecheck` — strict TypeScript check across source, rules, scripts, and tests.
- `pnpm lint` — Biome formatting and linting check.
- `pnpm build` — compiles the TypeScript plugin package into `dist/`.
- `pnpm test` — runs unit tests and end-to-end `redocly lint` verification.
- `pnpm redocly:check` — lints the reference OpenAPI 3.1 fixture with `redocly.yaml`.
- `pnpm docs:export` — builds and validates `artifacts/docs-reference.json` for documentation publishing.
- `pnpm check:public` — verifies tracked files contain only public-safe content.

## Proposing a New Standard

We do not accept external pull requests. To propose a new API Design Standard or suggest a change to an existing one, [open a GitHub issue](https://github.com/photon-hq/api-design-standards/issues/new) describing the problem, proposed contract rules, and motivating examples. Proposals are developed in collaborator pull requests in this repository, and every standard merged to `main` is active and published to the developer docs.

### Collaborator Authoring Checklist

When authoring a standard pull request:

1. Create the next sequential folder under `ads/<num>-<slug>/`.
2. Add `index.md` with YAML frontmatter (`title`, `sidebarTitle`, `description`, `ads`, `updated`), RFC 2119 normative guidance, concrete Good/Bad examples, and a Lint Rules table.
3. Implement deterministic Redocly rules in `rules.ts`, register them in `src/catalog.ts` and `src/plugin.ts`, and cover valid, invalid, and edge cases in `rules.test.ts`. Recognize a valid exception from the contract, and decide whether each document profile in `src/catalog.ts` can satisfy the rule.
4. Ensure `pnpm check` passes cleanly, including `docs:export` parity checks and Mintlify MDX safety validation.

## License

Apache-2.0. See [LICENSE](./LICENSE).
