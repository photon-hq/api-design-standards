---
title: "ADS-0012: API-First Principle and HTTP Surface Boundaries"
sidebarTitle: "ADS-0012 · API Surface Boundaries"
description: "API-First default for Photon capabilities, the three-tier HTTP surface taxonomy (Public API, Dashboard-scoped API, and reserved /v1/internal/ third-party integration callbacks), OpenAPI path hygiene, and what a published OpenAPI specification may contain."
ads: "0012"
updated: "2026-12-28"
---

# ADS-0012: API-First Principle and HTTP Surface Boundaries

- **Updated**: 2026-12-28

An API-First platform gives external developers, SDKs, CLIs, AI agents, and first-party web applications the same reliable HTTP contracts, while keeping browser-bound flows and third-party provider callbacks clearly separated from public APIs. This standard defines Photon's API-First principle, the three-tier HTTP surface taxonomy, graduation rules from Dashboard-scoped endpoints to the Public API, OpenAPI path hygiene, and what a published OpenAPI specification may contain. It is part of Photon API Design Standards and uses the keywords **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** as described in RFC 2119.

## Scope

This standard governs HTTP surface boundaries across Photon APIs:

- The API-First default for designing and shipping core product capabilities.
- The three-tier HTTP surface taxonomy: Public API, Dashboard-scoped API, and third-party integration callbacks.
- URL path and design rules that allow eligible Dashboard-scoped endpoints to graduate into the Public API without breaking URLs.
- OpenAPI path hygiene prohibiting the reserved `/v1/internal/` namespace and static `internal` path segments in published public and Dashboard OpenAPI specifications.
- The contents of every published or served OpenAPI specification, in every environment: only what customers can call, with first-party-only operations omitted rather than marked.

Other contract layers are specified in companion standards:

- `ADS-0001`: resource identifier fields (`id`, `<resource>Id`) and path parameter naming (`{<resource>Id}`).
- `ADS-0002`: top-level JSON response object shapes and flat creation secrets.
- `ADS-0005`: HTTP method semantics, read symmetry, status codes, kebab-case URL segments, and JSON Merge Patch.
- `ADS-0006`: forward opaque token pagination (`pageSize`, `pageToken`, `nextPageToken`).
- `ADS-0007`: canonical resource schemas and cross-method representation consistency.

## Normative Rules

### 1. API-First principle

Core Photon product capabilities **MUST** be designed and exposed first as public, documented, versioned HTTP APIs under `/v1/...`.

- Official Photon clients — including the Photon Dashboard, CLI, generated SDKs, and agent integrations (such as MCP tools) — **MUST** consume the same public HTTP API contracts by default rather than relying on undocumented private counterparts.
- Product capabilities **MUST NOT** be placed behind Dashboard-scoped endpoints solely to bypass API design review, public documentation, or programmatic access.
- When an endpoint begins life as a temporary pre-GA Dashboard-scoped route, its URL path, resource model, and payload shapes **MUST** still follow Photon API Design Standards so it can graduate cleanly to the Public API without URL renames or parallel contracts.

### 2. Three-tier HTTP surface taxonomy

Every Photon HTTP endpoint **MUST** belong to exactly one of the following three surface tiers:

| Tier | Origins | Path prefix | Authentication | OpenAPI & clients | ADS compliance |
| --- | --- | --- | --- | --- | --- |
| Public API (default) | Programmatic API and Dashboard API origins | `/v1/<resource>...` | Programmatic credentials (API keys, OAuth tokens, service identities) and browser sessions where applicable | Published public OpenAPI, generated SDKs, CLI, MCP tools, and Dashboard | All approved ADS standards |
| Dashboard-scoped API | Dashboard API origin exclusively | `/v1/<resource>...` (never `/v1/internal/...`) | Authenticated browser sessions exclusively | Dashboard client; excluded from public SDKs, CLI, and MCP tools | Applicable ADS naming, method, and payload standards for URL-stable graduation |
| Third-party integration callbacks | Dedicated callback routes | `/v1/internal/...` (reserved) | Provider-specific signatures, shared secrets, or mutual-trust mechanisms | Excluded from public and Dashboard OpenAPI, SDKs, CLI, and MCP tools | Outside Public API compatibility guarantees |

#### 2.1 Public API (default; API and Dashboard)

Public API is the default tier for Photon HTTP endpoints.

- Public API endpoints **MUST** be served under standard versioned resource paths (`/v1/<resource>...`) on both programmatic API origins (for example, `https://api.photon.codes`) and Dashboard API origins.
- Public API endpoints **MUST** support programmatic credentials appropriate to the operation's authorization model (such as API keys, OAuth tokens, or service identities) and **MAY** also accept authenticated browser sessions when used by the Dashboard.
- Public API endpoints **MUST** comply with all approved Photon API Design Standards and carry Photon's public API versioning, documentation, generated SDK, CLI, and MCP compatibility guarantees.

#### 2.2 Dashboard-scoped API (narrow browser-session exception)

Dashboard-scoped endpoints are a narrow exception reserved for browser-bound workflows and temporary pre-GA staging.

- Dashboard-scoped endpoints **MUST** be served exclusively on the Dashboard API origin and **MUST** require an authenticated browser session (or an explicit interactive browser authentication handshake such as sign-in).
- Dashboard-scoped endpoints **MUST NOT** be exposed on programmatic API origins, published in public SDKs, or surfaced in the CLI or MCP catalogs.
- Eligibility for the Dashboard-scoped tier is strictly limited to:
  1. Flows inherently bound to interactive browser security contexts (for example, browser sign-in, multi-factor authentication enrollment, OAuth consent, or hosted payment checkout setup).
  2. Pure UI interaction helpers that have no meaningful or stable programmatic contract.
  3. Temporary pre-GA staging endpoints explicitly planned for promotion to the Public API.
- Dashboard-scoped endpoints **MUST** use standard versioned paths under `/v1/<resource>...` and **MUST NOT** use `/v1/internal/...` or any static `internal` path segment.
- Dashboard-scoped endpoints **MUST** follow applicable ADS resource naming, HTTP method, error, and payload conventions (including `ADS-0001`, `ADS-0002`, `ADS-0005`, `ADS-0006`, and `ADS-0007`) so eligible endpoints can graduate to the Public API by expanding origin and credential access without breaking URLs or Dashboard callers.

#### 2.3 Third-party integration callbacks (reserved `/v1/internal/...` namespace)

The `/v1/internal/` URL prefix is reserved exclusively for inbound third-party provider webhooks and non-public integration callbacks.

- Endpoints under `/v1/internal/...` **MUST** authenticate callers using provider-specific verification mechanisms (such as cryptographic webhook signatures, shared secrets, or provider-bound tokens) rather than Photon user browser sessions or customer API credentials.
- Endpoints under `/v1/internal/...` **MUST NOT** be served as Dashboard browser-session endpoints and **MUST NOT** host general product or UI functionality.
- Endpoints under `/v1/internal/...` **MUST NOT** appear in published public or Dashboard OpenAPI specifications.
- Endpoints under `/v1/internal/...` **MUST NOT** be exposed in generated public SDKs, CLI commands, or MCP catalogs, and carry no public API versioning or backward-compatibility guarantees.

### 3. OpenAPI path hygiene

Published public and Dashboard OpenAPI specifications **MUST** keep non-public callback paths out of their `paths` object.

- Every path template in a published public or Dashboard OpenAPI specification **MUST NOT** equal `/v1/internal`, begin with `/v1/internal/`, or contain an exact static `internal` path segment anywhere in the path (matched case-insensitively).
- Examples of prohibited paths include `/v1/internal`, `/v1/internal/provider/events`, `/v1/Internal/webhooks`, `/internal/health`, and `/v1/projects/{projectId}/internal/preview`.
- Path template parameters enclosed in braces (such as `{internalId}` or `{internal}`) are dynamic parameter slots, not static segments, and are permitted by this rule (subject to `ADS-0001` parameter naming rules).
- Static segments that merely contain `internal` as part of a larger word or hyphenated identifier (such as `/v1/international-rates` or `/v1/internal-tools`) are not exact `internal` segments and are not prohibited by this rule.
- Services that implement inbound third-party integration callbacks under `/v1/internal/...` **MUST** exclude those routes from published public and Dashboard OpenAPI documents.

### 4. Unified OpenAPI surface verification

Automated surface verification **MAY** inspect a unified OpenAPI 3.1 document representing every routed HTTP endpoint of a service, attaching resolved serving origins via standard OpenAPI `servers` (`Operation.servers`, falling back to `PathItem.servers` and root `servers`) and marking routed endpoints that lack a published OpenAPI definition with `"x-photon-documented": false`.

In unified surface verification:

- Every routed endpoint outside a valid callback path (exact lowercase `/v1/internal/` prefix followed by at least one non-empty path segment) **MUST** have a published OpenAPI definition and **MUST NOT** be marked `"x-photon-documented": false`.
- Any endpoint whose path equals `/v1/internal`, begins with `/v1/internal/` (case-insensitive), or contains an exact static `internal` segment **MUST NOT** declare a Dashboard origin in its effective `servers`.
- Any Dashboard-scoped endpoint whose effective `security` requires browser-session authentication in every security alternative (every security requirement object is non-empty and includes at least one configured browser-session scheme, including combined AND requirements such as `[{ sessionCookie: [], csrfToken: [] }]` or `[{ sessionCookie: [], bearerAuth: [] }]`) **MUST NOT** declare a programmatic API origin in its effective `servers`. Endpoints that offer a programmatic-only or unauthenticated alternative (for example, `[{ sessionCookie: [] }, { bearerAuth: [] }]`) are not browser-session-bound and **MAY** be served on both origins.
- Synthetic undocumented callback stubs under the exact lowercase `/v1/internal/` prefix with at least one non-empty suffix segment (`"x-photon-documented": false`) represent non-public third-party integration callbacks outside Public API compatibility guarantees and are exempt from published OpenAPI schema, identifier, method, pagination, field-description, and resource-representation rules (`ADS-0001`–`ADS-0008`) while remaining subject to origin boundary verification.

### 5. Published OpenAPI specifications describe only what customers can call

An OpenAPI specification that a Photon service publishes or serves is a contract with customers, and everything in it is open to them. This applies in every environment, including staging and preview environments, because anyone who can fetch a specification can read all of it. The unified document that automated surface verification inspects under rule 4 is a verification input, not a published specification. Its `"x-photon-documented": false` marker is not an audience flag under this rule, so the stubs it marks are outside this rule. Any extension listed below is still an audience flag, in a unified document too.

- Every operation in a published public OpenAPI specification **MUST** be callable by a customer with a credential that Photon issues to customers, such as an API key, an OAuth access token, or a service identity. Every operation in a published Dashboard OpenAPI specification **MUST** be callable from a customer user's browser, either with a signed-in session or as the interactive sign-in handshake that rule 2.2 allows.
- An operation, parameter, header, or field that only Photon's own services, staff tools, or other first-party callers can use **MUST** be omitted from every published OpenAPI specification. It **MUST NOT** be published with a flag that hides it from some readers or tools, because the flag hides nothing from a reader of the specification. This bullet does not let a first-party-only operation be routed on a programmatic API or Dashboard origin. Rules 2 and 4 still require every endpoint there to belong to one of rule 2's tiers and, outside the `/v1/internal/` callback namespace, to have a published definition.
- An element of a published OpenAPI specification, including the document itself and its operations, path items, parameters, schemas, properties, and tags, **MUST NOT** carry an extension that marks it for a limited audience or hides it from some readers. Examples are `x-internal`, `x-audience`, `x-fern-audiences`, `x-ms-visibility`, `x-hidden`, `x-excluded`, and Photon-named equivalents such as `x-photon-internal`.

## Examples

### Valid public and Dashboard-scoped OpenAPI paths

**Good** — Public API resource endpoints live on the programmatic API origin under standard `/v1/<resource>...` paths without `/v1/internal/...`, and non-reserved segments such as `/v1/international-rates` or path parameters such as `{internalId}` remain valid:

```yaml
openapi: 3.1.0
info:
  title: Example Photon Public API
  version: 1.0.0
servers:
  - url: https://api.photon.codes
security:
  - bearerAuth: []
paths:
  /v1/projects/{projectId}:
    parameters:
      - name: projectId
        in: path
        required: true
        description: Project identifier.
        schema:
          type: string
    get:
      operationId: getProject
      summary: Get a project (Public API)
      responses:
        "200":
          description: Project details.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Project"
  /v1/international-rates:
    get:
      operationId: listInternationalRates
      summary: List international calling rates (non-reserved segment)
      responses:
        "200":
          description: Supported international rates.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/InternationalRateList"
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
  schemas:
    Project:
      x-photon-resource:
        type: projects.project
      type: object
      required:
        - id
        - name
      properties:
        id:
          type: string
          readOnly: true
        name:
          type: string
    InternationalRateList:
      type: object
      required:
        - items
      properties:
        items:
          type: array
          items:
            type: object
            required:
              - countryCode
              - rateCents
            properties:
              countryCode:
                type: string
              rateCents:
                type: integer
```

**Good** — A browser-session Dashboard-scoped endpoint is served exclusively on the Dashboard API origin with browser-session authentication while still using a standard `/v1/<resource>...` path (never `/v1/internal/...`) so eligible endpoints can graduate cleanly without breaking URLs:

```yaml
openapi: 3.1.0
info:
  title: Example Photon Dashboard API
  version: 1.0.0
servers:
  - url: https://dashboard.example.com
paths:
  /v1/auth/mfa-enrollments:
    post:
      operationId: createMfaEnrollment
      summary: Start browser MFA enrollment (Dashboard-scoped, standard /v1 path)
      security:
        - browserSession: []
      parameters:
        - $ref: "#/components/parameters/IdempotencyKey"
      responses:
        "201":
          description: MFA enrollment challenge created.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/MfaEnrollment"
        "400":
          description: The idempotency key is invalid.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/IdempotencyKeyInvalidProblem"
        "409":
          $ref: "#/components/responses/IdempotencyRequestInProgress"
        "422":
          $ref: "#/components/responses/IdempotencyKeyReused"
        "503":
          $ref: "#/components/responses/IdempotencyUnavailable"
  /v1/auth/mfa-enrollments/{mfaEnrollmentId}:
    parameters:
      - name: mfaEnrollmentId
        in: path
        required: true
        description: MFA enrollment identifier.
        schema:
          type: string
    get:
      operationId: getMfaEnrollment
      summary: Get browser MFA enrollment status (Dashboard-scoped)
      security:
        - browserSession: []
      responses:
        "200":
          description: MFA enrollment details.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/MfaEnrollment"
components:
  securitySchemes:
    browserSession:
      type: apiKey
      in: cookie
      name: session
  parameters:
    IdempotencyKey:
      name: Idempotency-Key
      in: header
      required: false
      description: Optional client-generated key that lets a client retry the request without repeating its effect.
      schema:
        type: string
        minLength: 1
        maxLength: 255
        pattern: '^[\x21-\x7e]{1,255}$'
  responses:
    IdempotencyRequestInProgress:
      description: A request with this key is still running.
      headers:
        Retry-After:
          description: Seconds to wait before retrying with the same key.
          required: true
          schema:
            type: integer
      content:
        application/problem+json:
          schema:
            $ref: "#/components/schemas/IdempotencyRequestInProgressProblem"
    IdempotencyKeyReused:
      description: The key was used with a different request.
      content:
        application/problem+json:
          schema:
            $ref: "#/components/schemas/IdempotencyKeyReusedProblem"
    IdempotencyUnavailable:
      description: Idempotency is temporarily unavailable.
      content:
        application/problem+json:
          schema:
            $ref: "#/components/schemas/IdempotencyUnavailableProblem"
  schemas:
    MfaEnrollment:
      x-photon-resource:
        type: auth.mfa-enrollment
      type: object
      required:
        - id
        - status
      properties:
        id:
          type: string
          readOnly: true
        status:
          type: string
          enum:
            - pending
            - verified
    IdempotencyKeyInvalidProblem:
      type: object
      required:
        - code
      properties:
        code:
          type: string
          const: IDEMPOTENCY_KEY_INVALID
    IdempotencyRequestInProgressProblem:
      type: object
      required:
        - code
      properties:
        code:
          type: string
          const: IDEMPOTENCY_REQUEST_IN_PROGRESS
    IdempotencyKeyReusedProblem:
      type: object
      required:
        - code
      properties:
        code:
          type: string
          const: IDEMPOTENCY_KEY_REUSED
    IdempotencyUnavailableProblem:
      type: object
      required:
        - code
      properties:
        code:
          type: string
          const: IDEMPOTENCY_UNAVAILABLE
```

### Invalid audience flags in a published OpenAPI specification

**Bad** — An operation that only first-party callers use stays in the specification with `x-internal`, and a field is hidden with a Photon-named flag. Omit the operation and the field instead:

```yaml
paths:
  /v1/projects/{projectId}/reconciliations:
    post:
      operationId: reconcileProject
      summary: Reconcile project state (first-party callers only)
      x-internal: true
      responses:
        "202":
          description: Reconciliation started.
components:
  schemas:
    Project:
      type: object
      properties:
        id:
          type: string
        shardKey:
          type: string
          x-photon-internal: true
```

### Invalid internal paths in a published OpenAPI specification

**Bad** — Exposing third-party callbacks, health probes, or nested preview helpers under `/v1/internal/...` or any static `internal` segment in a published OpenAPI document:

```yaml
paths:
  /v1/internal/provider/events:
    post:
      operationId: handleProviderWebhook
      summary: Third-party provider callback leaked into published OpenAPI
      responses:
        "200":
          description: Accepted.
  /v1/Internal/webhooks:
    post:
      operationId: handleMixedCaseCallback
      summary: Case-variant internal prefix
      responses:
        "200":
          description: Accepted.
  /internal/health:
    get:
      operationId: getInternalHealth
      summary: Unversioned internal health route
      responses:
        "200":
          description: Healthy.
  /v1/projects/{projectId}/internal/preview:
    get:
      operationId: getInternalProjectPreview
      summary: Nested static internal segment
      responses:
        "200":
          description: Preview payload.
```

## Lint Rules

The `@photon-hq/api-design-standards` Redocly plugin (`photon-ads`) enforces ADS-0012 with the following deterministic OpenAPI 3 rules. All three rules run at `error` severity in `photon-ads/recommended`.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0012-no-internal-paths` | `error` | Checks path templates under root `paths` and rejects any containing an exact static `internal` path segment (case-insensitive, ignoring empty segments and `{param}` path template parameters) — catching `/v1/internal`, `/v1/internal/...`, `/internal/...`, and nested `.../internal/...` paths while allowing `{internalId}` parameters and non-exact segments such as `/v1/international-rates` or `/v1/internal-tools`. Accepts optional `allowUndocumentedInternal: true` for unified routing verification so PathItems starting with the exact lowercase `/v1/internal/` prefix (followed by at least one non-empty segment) whose declared operations are each marked `"x-photon-documented": false` are exempted here and checked by `ads-0012-surface-boundaries` instead (any documented operation, bare `/v1/internal`, `/v1/internal/`, mixed-case `/v1/Internal/...`, `/internal/...`, and nested `.../internal/...` paths outside the `/v1/internal/` prefix such as `/v1/projects/{projectId}/internal/preview` remain errors). |
| `photon-ads/ads-0012-surface-boundaries` | `error` | Parameterized surface-boundary enforcement accepting `apiOrigins`, `dashboardOrigins`, and `sessionSecuritySchemes` (defaults to `["sessionCookie"]`). No-ops cleanly when both `apiOrigins` and `dashboardOrigins` are omitted or empty (standalone published OpenAPI mode). When configured, resolves effective `servers` (`operation.servers ?? pathItem.servers ?? root.servers` with OpenAPI's default `/` root server when root `servers` is omitted or empty, normalizing scheme/host case and trailing slashes while preserving path prefixes; compares normalized server URL strings directly without resolving relative URLs against the document's serving URL, so matching absolute configured origins requires absolute server URLs) and effective `security` (`operation.security !== undefined ? operation.security : root.security`), rejecting: (1) operations marked `"x-photon-documented": false` outside valid `/v1/internal/<segment>...` paths, (2) operations on reserved `internal` paths exposed on `dashboardOrigins`, and (3) browser-session-only operations exposed on `apiOrigins`. |
| `photon-ads/ads-0012-no-audience-extensions` | `error` | Reports an audience or visibility extension on any OpenAPI object that allows specification extensions, at any depth, including the fields beside a `$ref`: `x-internal`, `x-audience`, `x-fern-audiences`, `x-ms-visibility`, `x-hidden`, `x-excluded`, `x-photon-internal`, `x-photon-audience`, `x-photon-visibility`, and `x-photon-hidden`, matched in any letter case. The `names` option adds names to the list. It does not read schema property names, `example`, `examples`, `default`, `const`, or `enum` values, or the values of other extensions. `x-photon-documented` is not on the list: it marks the routed endpoints without a published definition in the unified verification document of rule 4, which is not a published specification. The rule still reports a listed extension in a unified verification document, including on a stub. Lint does not check whether every operation is callable with a customer credential, or whether first-party-only operations are omitted. |

All `ADS-0001`–`ADS-0008` rules automatically skip synthetic third-party callback stubs (operations marked `"x-photon-documented": false` under the exact lowercase `/v1/internal/` prefix with at least one non-empty suffix segment, and PathItems whose declared operations are all such stubs). With one exception, these rules never skip non-internal operations, so setting `"x-photon-documented": false` on a non-internal path cannot bypass their contract checks in standalone mode. The exception is `photon-ads/ads-0007-success-response-body` and `photon-ads/ads-0007-response-classification`, which skip every operation with that marker: a stub has no published response to describe, and `photon-ads/ads-0012-surface-boundaries` reports it outside `/v1/internal/` when `apiOrigins` or `dashboardOrigins` is configured. In standalone mode, nothing reports it.

Example parameterized Redocly configuration for unified routing verification:

```yaml
rules:
  photon-ads/ads-0012-no-internal-paths:
    severity: error
    allowUndocumentedInternal: true
  photon-ads/ads-0012-surface-boundaries:
    severity: error
    apiOrigins:
      - https://api.example.com
    dashboardOrigins:
      - https://dashboard.example.com/api
    sessionSecuritySchemes:
      - sessionCookie
```

## Changelog

- **2026-12-05**: Approved and published as `ADS-0012`, establishing Photon's API-First principle, the three-tier HTTP surface taxonomy (Public API, Dashboard-scoped API, and reserved `/v1/internal/...` third-party integration callbacks), OpenAPI path hygiene, and unified OpenAPI surface-boundary verification (`Operation.servers` and `x-photon-documented`).
- **2026-12-05**: Added rule 5, which limits every published or served OpenAPI specification to what customers can call, requires first-party-only operations to be omitted rather than flagged, and forbids audience extensions, with a lint rule for the extensions.
- **2026-12-08**: The create operation in the Dashboard-scoped example declares `Idempotency-Key` and the idempotency problem responses, as `ADS-0003` recommends for create operations.
- **2026-12-28**: Noted that the two response rules of `ADS-0007` §8 skip every operation marked `"x-photon-documented": false`.
