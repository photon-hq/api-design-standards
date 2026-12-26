---
title: "ADS-0013: API Versioning"
sidebarTitle: "ADS-0013 · API Versioning"
description: "Dated API version identifiers, lifecycle states, compatibility guarantees, HTTP header selection and echo, dated OpenAPI documents, and event channel bindings across Photon APIs."
ads: "0013"
updated: "2026-12-23"
---

# ADS-0013: API Versioning

- **Updated**: 2026-12-23

## Summary

Photon APIs evolve using exact calendar-date **API versions** (for example `2026-07-01`) shared across HTTP endpoints, dated OpenAPI documents, webhooks, WebSocket subscriptions, and Apps. Every public programmatic HTTP request selects one exact API version through the `Photon-Version` request header, receives an explicit confirmation in the `Photon-Version` response header, and gets deterministic RFC 9457 error contracts when a version is missing, unknown, unsupported, or retired.

Every normative requirement in this standard defaults to **MUST** or **MUST NOT**. Any **MAY** clause carries an explicit rationale.

## Scope

This standard applies to:

- Every programmatic public HTTP operation on Photon API surfaces (`ADS-0012`), except narrowly justified protocol or binary exemptions (standard OAuth 2.0, OIDC, or RFC 8628 discovery and token endpoints; standard OTLP ingestion endpoints; third-party provider callbacks; browser-session-only setup flows; and raw non-JSON binary or multipart transfer routes).
- Every dated OpenAPI 3.1 document served by a service. Downstream OpenAPI aggregators own the aggregated `info` object and enforce per-service document metadata at source ingestion, so document-root rules (`info.version` and `x-photon-versions`) apply to dated service documents rather than aggregated bundles.
- Every public event channel contract: outbound webhooks, WebSocket subscriptions, App event bindings, and subscription control-plane bindings of external standard event protocols (such as MCP Events). Outbound deliveries whose wire envelope and schema-evolution rules are defined by an external standard protocol follow that protocol's native envelope (Rule 25).

## Terminology

The canonical term across documentation, schemas, error messages, SDKs, CLIs, and developer tooling **MUST** be **API version**. Terms such as "API date", "contract date", or bare "Date" **MUST NOT** be used in public contracts or documentation.

## Normative Rules

### 1. Version Identifiers and Shared Catalog

1. **Exact calendar-date format**: Every API version identifier **MUST** be a valid Gregorian calendar date in `YYYY-MM-DD` format (ISO 8601 extended calendar date). SemVer strings, partial dates, and dynamic aliases such as `latest`, `preview`, `current`, or `beta` **MUST NOT** be accepted as API versions.
2. **Single shared catalog**: HTTP APIs, dated OpenAPI documents, outbound webhooks, WebSocket subscriptions, and Apps **MUST** share one authoritative API version catalog. Services **MUST NOT** invent service-local catalogs or parallel content-version axes for embedded resources.
3. **Lifecycle states and monotonicity**: Every cataloged API version **MUST** have exactly one lifecycle state from `preview`, `latest`, `maintain`, or `retired`. Non-retired versions in catalog order **MUST** progress monotonically from `maintain` to `latest` to `preview`, with at most one `latest` and at most one `preview` at any time.
   - **Retirement schedule and ownership**: The shared API version catalog (`public-api-versions`) is the sole owner of each API version's lifecycle, successor, and retirement details. Services and other repositories, including those that define contracts, **MUST NOT** maintain independent copies of these details; they **MUST** read them from a pinned catalog version and derive any lifecycle data they publish (such as Rule 18's `x-photon-versions` entries) from that same version.
     - A `maintain` entry **MAY** carry `retiresOn` (`YYYY-MM-DD`) to announce a scheduled retirement. When present, `retiresOn` **MUST** be strictly later than `version`. Entries in other lifecycles **MUST NOT** carry `retiresOn`.
     - A `retired` entry **MUST** carry `retiredOn` (`YYYY-MM-DD`), `reason`, and `migrationGuide` (an absolute `https` URL). `retiredOn` **MUST** be strictly later than `version`. Entries in other lifecycles **MUST NOT** carry these fields. Once released, a `retired` entry **MUST NOT** change.
   - **Date-only and timestamp field names**: In catalog metadata and dated-version fields defined by this standard, a field that represents a calendar date without a time (`format: date`, `YYYY-MM-DD`) **MUST** end in `On` (for example, `retiresOn` or `retiredOn`). A timestamp field (`format: date-time`) **MUST** end in `At` (for example, `createdAt` or `completedAt`). API version identifiers such as `version` and `apiVersion` retain their names.
4. **Catalog ordering and exact matching**: Version ordering **MUST** come solely from the authoritative catalog rather than ad-hoc string comparison or local tables. Version matching **MUST** be exact: servers **MUST NOT** silently substitute a nearest version, an account default, or a project default.

### 2. Compatibility Guarantees and Breaking Changes

5. **Lifecycle commitments**:
   - `preview`: Breaking changes are permitted before stabilization.
   - `latest`: Changes **MUST** be backward-compatible and additive only. Any breaking change **MUST** open a new API version.
   - `maintain`: Contracts **MUST** remain strictly frozen with zero schema, field, status-code, or observable contract drift.
   - `retired`: Requests and bindings targeting a retired API version **MUST** be permanently refused on every surface.
6. **Breaking-change classification**: Once an API version is `latest` or `maintain`, any of the following changes **MUST** be classified as breaking and **MUST** open a new API version:
   - Removing or renaming a resource, endpoint, path parameter, query parameter, header parameter, request field, response field, webhook event type, or enum value.
   - Tightening request validation (making an optional field required, narrowing type, format, bounds, or allowed enum values, removing a supported media type, or observably changing a default value).
   - Changing a response field type, nullability (non-null to nullable), format, unit, or meaning, or adding a value to a closed response or event enum not declared open.
   - Adding, removing, or changing a success HTTP status code, or changing a `maintain` error `code` or `reason` contract.
   - Changing pagination, idempotency, authentication scope, or observable behavioral side effects for existing callers.
7. **Non-breaking changes**: Allowed on `latest` (and prohibited on `maintain`) only when adding an optional request field with backward-compatible behavior, adding a new response field (clients **MUST** ignore unknown fields), adding a new endpoint or event type, relaxing request validation, or adding a value to an explicitly open enum.
8. **In-place URL evolution**: Services **MUST** evolve versioned HTTP contracts in place on existing URL paths (for example `/v1/...`) through adjacent version conversions around a single business implementation. Opening a new URL major prefix (such as `/v2/...`) **MUST NOT** be used to avoid contract versioning.

### 3. HTTP Selection, Echo, Caching, and Errors

9. **Canonical header name**: The HTTP version selection header **MUST** use the exact canonical name `Photon-Version`. Services **MUST NOT** read, accept, or document the legacy `X-Photon-Version` header as an alias or fallback.
10. **Strict request selection**: Every versioned HTTP request **MUST** include exactly one `Photon-Version` header naming one non-retired API version supported by that operation. Missing, empty, malformed, duplicate (including comma-joined values, even when identical), unknown, alias (`latest` or `preview`), or pre-introduction versions **MUST** be rejected before authorization, validation, idempotency, or business execution with HTTP `400` and RFC 9457 Problem `code: "INVALID_API_VERSION"` carrying a top-level `supportedVersions` string array of the operation's supported API versions.
    - *Controlled migration exception (**MAY**)*: During a controlled fleet migration window only, a deployment **MAY** configure a single fixed fallback API version for headerless requests; when serving via fallback, the server **MUST NOT** echo `Photon-Version` in the response. *Rationale*: Allows existing callers to migrate without downtime while preventing the server from claiming the client pinned a version it did not send; the target contract remains strictly `required: true`.
11. **Retired API versions**: Requests naming a cataloged `retired` API version **MUST** be rejected before business execution with HTTP `410` and RFC 9457 Problem `code: "RETIRED_API_VERSION"` carrying a top-level `supportedVersions` string array.
12. **Response header echo**: After successful explicit version selection, the server **MUST** echo the exact served API version in the `Photon-Version` response header on every `2xx` (including bodyless `202` and `204`), `304`, and post-selection error response (including business `401` or `403` responses raised after version selection). Pre-selection failures (`400 INVALID_API_VERSION`, `410 RETIRED_API_VERSION`, and gateway authentication rejections that run before version selection) and fallback-served responses **MUST NOT** echo `Photon-Version`.
13. **`Vary` and CORS**: Every versioned HTTP response (including errors) **MUST** append `Photon-Version` to the `Vary` response header (case-insensitively deduplicated, preserving all existing tokens and never replacing `*`). Browser-accessible routes **MUST** include `Photon-Version` in both `Access-Control-Allow-Headers` and `Access-Control-Expose-Headers`.
14. **Post-write transformation failure**: If a response fails to transform or serialize for the selected API version after business execution, the server **MUST** return HTTP `502` with `code: "UPSTREAM_FAILURE"`, **MUST NOT** re-execute the business operation, and **MUST NOT** include customer payload values in error messages or cause chains.
15. **Idempotent replay**: Idempotent request fingerprints (`ADS-0003`) **MUST NOT** include the API version. Replays **MUST** render the stored business outcome for the retry request's `Photon-Version`.
16. **JSON-body scope and bodyless responses**: Only JSON request bodies, JSON response bodies, and operation error contracts vary across API versions on an operation; path parameters, query parameters, and ordinary headers **MUST** remain invariant across API versions. Bodyless `202` and `204` operations **MUST** still perform version selection and echo `Photon-Version` without emitting a response body or `Content-Type`.

### 4. Dated OpenAPI Documents

17. **Service-served dated documents**: Each dated OpenAPI 3.1 document served by a service **MUST** describe exactly one non-retired API version, be retrievable via `?version=YYYY-MM-DD` with response header `Photon-Version` matching that date, and set `info.version` to that exact `YYYY-MM-DD` value.
18. **Document catalog metadata**: Each dated OpenAPI document served by a service **MUST** declare the root extension `x-photon-versions` as a non-empty array of `{ version, lifecycle }` objects with unique, strictly ascending `YYYY-MM-DD` dates, lifecycle values in `maintain`, `latest`, or `preview` (never `retired`), monotonic lifecycle progression (`maintain` then `latest` then `preview`, at most one `latest` and one `preview`), and containing `info.version`. Retirement details live only in the shared catalog, not in dated service OpenAPI documents.
19. **Single-version header schema**: Every `Photon-Version` header parameter and `Photon-Version` response header in a dated OpenAPI document **MUST** constrain its schema to a string with one exact valid `YYYY-MM-DD` value (via single-element `enum` or `const`). Every `Photon-Version` header in a document **MUST** name the exact same API version, and when `info.version` is a `YYYY-MM-DD` date, that value **MUST** equal `info.version`.
20. **Operation contract declarations**: Every non-exempt versioned operation in a dated OpenAPI document **MUST** declare:
    - Exactly one header parameter with canonical name `Photon-Version`, `in: header`, `required: true`, and the single-date schema from Rule 19.
    - Response header `Photon-Version` on every declared `2xx` (including `202` and `204`) and `304` response, and **MUST NOT** declare `Photon-Version` on any response whose every schema branch is `INVALID_API_VERSION` or `RETIRED_API_VERSION`.
    - `application/problem+json` error responses for `400` (`INVALID_API_VERSION` with `supportedVersions: string[]`), `410` (`RETIRED_API_VERSION` with `supportedVersions: string[]`), and `502` (`UPSTREAM_FAILURE`).
    - Zero occurrences of legacy `X-Photon-Version` in parameters or response headers.
21. **Document discovery and omission**: Operations introduced after an API version **MUST** be omitted from that API version's OpenAPI document. Under strict mode, requesting an undated document without `?version=` **MUST** return `400 INVALID_API_VERSION` with `supportedVersions`; requesting an unknown, alias, or retired `?version=` **MUST** return `404 ROUTE_NOT_FOUND`.
22. **Dated webhooks in OpenAPI**: When a dated OpenAPI document includes root `webhooks`, every webhook event **MUST** belong to that API version, any event envelope schema containing `apiVersion` **MUST** constrain it to that exact `YYYY-MM-DD` version, and outbound webhook definitions **MUST NOT** declare a `Photon-Version` or `X-Photon-Version` HTTP header parameter.

### 5. Event Channels: Webhooks, WebSocket, and Apps

23. **Explicit event version binding**: Every event binding (`apiVersion` on webhook destinations, WebSocket `subscribe` frames, Apps, and external event protocol subscriptions) **MUST** validate `apiVersion` as a strict `YYYY-MM-DD` date, **MUST** require an explicit pin with no implicit server default, and **MUST** reject unknown or retired versions.
    - *Controlled migration exception (**MAY**)*: During a controlled fleet migration window only, a deployment **MAY** serve a WebSocket `subscribe` frame that omits `apiVersion` as one fixed API version. *Rationale*: Allows existing WebSocket callers to migrate without downtime alongside HTTP callers before strict rejection is enabled; the target contract remains strictly required.
24. **Version-independent event identity**: Event identifiers (`event.id`, `webhook-id`, and external protocol event identifiers such as `EventOccurrence.eventId`) **MUST** be independent of the rendered API version so the same underlying occurrence shares one identifier regardless of the binding's API version.
25. **Webhooks**: Outbound webhook deliveries (except as specified below for external standard event protocols) **MUST** carry `apiVersion` in the signed event envelope alongside Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`), and **MUST NOT** send a `Photon-Version` HTTP header. A destination's `apiVersion` **MUST** change only while the destination is disabled, or in the same request that disables it, preserving destination identity and signing secrets while rejecting retired versions (the destination receives no events while disabled).
    - *External standard event protocols (such as MCP Events)*: When an outbound webhook delivery implements an external standard event protocol whose wire envelope and schema-evolution contract are defined outside Photon (for example, MCP Events `EventOccurrence`, where a top-level `type` field is reserved for control notifications and receivers evolve by event `name` and additive `payloadSchema`), outbound deliveries **MUST** emit that protocol's native envelope, **MUST NOT** wrap the Photon event envelope or inject `apiVersion` into the external payload, and **MUST NOT** send a `Photon-Version` HTTP header. The subscription control-plane API remains a versioned Photon HTTP surface (`Photon-Version` header plus an explicit non-retired `YYYY-MM-DD` `apiVersion` binding under Rule 23), and delivery telemetry **MUST** record the bound `apiVersion` per subscription for auditing and retirement. External protocol event channels **MUST** preserve backward-compatible projected `payloadSchema` contracts under each external event `name` (publishing any breaking payload change under a new external event `name`) and keep payloads bounded within the external protocol's size limits.
    - *In-place refresh exception (**MAY**)*: Where an external-protocol event subscription is ephemeral (TTL-bounded) and has no disabled state, its bound `apiVersion` **MAY** be updated in place during an idempotent subscription refresh **only** while the projected external `payloadSchema` for every subscribed event remains backward-compatible. *Rationale*: External protocol clients cannot select Photon API versions or branch on `apiVersion`, and requiring delete-and-recreate on refresh would drop in-flight deliveries and re-trigger callback verification while preventing smooth rollout ahead of version retirement.
26. **WebSocket subscriptions**: WebSocket transport framing (such as `/v1`) and event payload `apiVersion` **MUST** remain orthogonal. Every `subscribe` frame **MUST** supply `apiVersion`: missing, malformed, alias, or unknown versions **MUST** fail with fatal, non-retryable `protocol_violation` (`reason: "api_version_invalid"`, carrying `supportedVersions`); retired versions **MUST** fail with fatal, non-retryable `protocol_violation` (`reason: "api_version_retired"`, carrying `supportedVersions`); and valid catalog versions that the running server cannot temporarily render **MUST** fail with fatal, retryable `upstream_unavailable` (`reason: "api_version_unsupported"`, carrying `retryAfterMs` and omitting `supportedVersions`).
27. **Apps**: An App owns a single event `apiVersion` applied in place across installations without requiring customer re-approval. Installations **MUST** expose event delivery reachability through `eventDelivery` with values `"deliverable"`, `"undeliverable"`, or `null`.
28. **Retirement and temporary unrenderability**: Retiring an API version **MUST** disable remaining bound webhook destinations (and refuse or let expire remaining external-protocol event subscriptions) through an audited process and **MUST NOT** silently rebind them to another version. A delivery worker encountering a valid catalog version it cannot temporarily render **MUST** defer and retry with alerting rather than permanently dead-lettering the event.
    - *Client default exception (**MAY**)*: Generated SDKs and CLIs **MAY** embed their build-time API version as a default `Photon-Version` pin provided callers can override it explicitly per client or per request. *Rationale*: Keeps wire requests explicitly pinned without forcing callers to repeat the header manually on every call.

## Examples

### Good: Dated OpenAPI Operation with Explicit Version Contract

```yaml
openapi: 3.1.0
info:
  title: Example Resource API
  version: "2026-07-01"
x-photon-versions:
  - version: "2026-07-01"
    lifecycle: preview
paths:
  /v1/projects/{projectId}:
    get:
      operationId: getProject
      parameters:
        - name: projectId
          in: path
          required: true
          description: Unique identifier of the project.
          schema:
            type: string
        - name: Photon-Version
          in: header
          required: true
          description: Selects the API version for this request.
          schema:
            type: string
            enum:
              - "2026-07-01"
      responses:
        "200":
          description: Project details.
          headers:
            Photon-Version:
              description: API version that shaped this response.
              schema:
                type: string
                enum:
                  - "2026-07-01"
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Project"
        "400":
          description: Invalid or missing API version.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/InvalidApiVersionProblem"
        "410":
          description: Retired API version.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/RetiredApiVersionProblem"
        "502":
          description: Upstream failure while rendering the selected API version.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/UpstreamFailureProblem"
```

### Bad: Legacy Header, Optional Pin, and Missing Error Contracts

```yaml
openapi: 3.1.0
info:
  title: Example Resource API
  version: "1.0.0"
paths:
  /v1/projects/{projectId}:
    get:
      operationId: getProject
      parameters:
        - name: X-Photon-Version
          in: header
          required: false
          description: Legacy beta header.
          schema:
            type: string
      responses:
        "200":
          description: Project details without echoed Photon-Version header.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Project"
```

### Good: HTTP Selection and Error Responses

```http
GET /v1/projects/pho_prj_01h455vb4pex5vsknk084sn02q HTTP/1.1
Host: api.example.com
Photon-Version: 2026-07-01

HTTP/1.1 200 OK
Content-Type: application/json
Photon-Version: 2026-07-01
Vary: Photon-Version

{"id":"pho_prj_01h455vb4pex5vsknk084sn02q","name":"Demo"}
```

```http
GET /v1/projects/pho_prj_01h455vb4pex5vsknk084sn02q HTTP/1.1
Host: api.example.com
Photon-Version: 2025-01-01

HTTP/1.1 410 Gone
Content-Type: application/problem+json
Vary: Photon-Version

{
  "type": "https://photon.codes/docs/problems/retired-api-version",
  "title": "Retired API Version",
  "status": 410,
  "detail": "API version 2025-01-01 has been retired.",
  "code": "RETIRED_API_VERSION",
  "supportedVersions": ["2026-07-01"]
}
```

## Lint Rules

The following deterministic Redocly rules are exported by `@photon-hq/api-design-standards` and enabled at `error` severity in `photon-ads/recommended`:

| Rule ID | Severity | Description |
| --- | --- | --- |
| `photon-ads/ads-0013-no-legacy-version-header` | `error` | Forbids `X-Photon-Version` (case-insensitive) in any header parameter or response header. |
| `photon-ads/ads-0013-dated-info-version` | `error` | Requires `info.version` on a dated service OpenAPI document to be a valid calendar date in `YYYY-MM-DD` format (skipped for unversioned browser-session-only Dashboard documents per `ADS-0012` §2.2, and for documents that contain only undocumented stubs). |
| `photon-ads/ads-0013-x-photon-versions-valid` | `error` | Requires root `x-photon-versions` on a dated service OpenAPI document to be a non-empty, unique, ascending list of active `{ version, lifecycle }` entries (`maintain`, `latest`, `preview`) in monotonic lifecycle order containing `info.version` (skipped for unversioned browser-session-only Dashboard documents per `ADS-0012` §2.2, and for documents that contain only undocumented stubs). |
| `photon-ads/ads-0013-photon-version-schema` | `error` | Requires every `Photon-Version` header parameter and response header to use a string schema constrained to one valid `YYYY-MM-DD` date, consistent across the document and matching `info.version` when `info.version` is a date. |
| `photon-ads/ads-0013-operation-version-header` | `error` | Requires every public operation (and any browser-session-only operation that opts into versioning) to declare exactly one `Photon-Version` header parameter with exact canonical casing and `required: true`. |
| `photon-ads/ads-0013-version-response-header` | `error` | Requires every versioned operation to declare a `Photon-Version` response header on all `2xx` and `304` responses, and forbids it on responses whose every problem branch is `INVALID_API_VERSION` or `RETIRED_API_VERSION`. |
| `photon-ads/ads-0013-version-error-problems` | `error` | Requires every versioned operation to declare `400` (`INVALID_API_VERSION` with `supportedVersions`), `410` (`RETIRED_API_VERSION` with `supportedVersions`), and `502` (`UPSTREAM_FAILURE`) `application/problem+json` responses. |
| `photon-ads/ads-0013-webhook-api-version` | `error` | Forbids `Photon-Version` and `X-Photon-Version` request headers on root `webhooks` operations and requires webhook envelope `apiVersion` fields to constrain to the document's single `YYYY-MM-DD` API version. |

### Scope Notes for Aggregated, Dashboard-Scoped, and Synthetic Stub Operations

- **Aggregated multi-service documents**: `photon-ads/ads-0013-dated-info-version` and `photon-ads/ads-0013-x-photon-versions-valid` validate dated documents served directly by services. Consumers linting an aggregated multi-service document whose `info` object is owned by an aggregator should explicitly disable those two rules in `redocly.yaml` with that reason; all remaining six rules apply directly to both service documents and aggregated documents.
- **Dashboard-scoped (browser-session-only) surfaces (`ADS-0012` §2.2)**: An operation whose effective OpenAPI `security` permits only cookie-based `apiKey` schemes (`type: apiKey`, `in: cookie` resolved in `components.securitySchemes`) is browser-session-only and outside the programmatic Public API surface. `ads-0013-operation-version-header` does not require `Photon-Version` on such an operation unless it opts into versioning (if it declares `Photon-Version`, canonical naming, uniqueness, `required: true`, schema, echo, and error rules still apply). A document containing exclusively unversioned browser-session-only operations (and no root `x-photon-versions` or `webhooks`) is likewise exempt from `ads-0013-dated-info-version` and `ads-0013-x-photon-versions-valid`. `ads-0013-no-legacy-version-header` always applies. Anonymous, bearer, OAuth, header/query API key, and unresolved security schemes fail closed and remain in scope.
- **Undocumented synthetic callback stubs (`ADS-0012` Tier 3)**: Operations marked `x-photon-documented: false` (synthetic stubs generated for undocumented internal callback routes in unified OpenAPI bundles) are skipped by operation-level ADS-0013 rules so only `ads-0012-surface-boundaries` reports undocumented non-internal routes without secondary versioning noise. A document that contains only such stubs has no published contract to date, so it is also exempt from `ads-0013-dated-info-version` and `ads-0013-x-photon-versions-valid`. The exemption requires at least one operation under `paths`, `x-photon-documented: false` on every operation there, and no root `x-photon-versions` or `webhooks`. A document with no operations, or with a single documented one, remains in scope.

### Behavior Not Lintable on a Single OpenAPI Document

Single-document OpenAPI linting cannot verify cross-commit contract freezing (`maintain` locks), cross-version breaking-change diffs, runtime `Vary` merging, browser CORS middleware headers, post-write `502` non-retry semantics, payload-free error sanitization, idempotent cross-version replay, or asynchronous webhook, WebSocket, App, and external-protocol event runtime delivery rules. Enforce these through service tests, versioning locks, contract diff gates, and deployment readiness checks.

## Changelog

- **2026-12-05**: Approved and published as `ADS-0013`.
- **2026-12-09**: Clarified how external standard event protocols (such as MCP Events) interact with API versioning across Scope and Rules 23–25 and 28: subscription control-plane APIs bind an explicit `YYYY-MM-DD` `apiVersion` recorded in delivery telemetry, outbound deliveries emit the external protocol's native envelope without wrapping the Photon event envelope, injecting `apiVersion`, or sending `Photon-Version`, event identity independence includes external protocol identifiers (such as `EventOccurrence.eventId`), ephemeral TTL-bounded subscriptions without a disabled state allow in-place `apiVersion` refresh only while projected `payloadSchema` contracts remain backward-compatible, and API version retirement refuses or lets expire remaining external-protocol event subscriptions without silent rebinding.
- **2026-12-11**: Established the shared catalog as the sole owner of retirement details, specified retirement fields by lifecycle, and defined `On` and `At` suffixes for date-only and timestamp fields in ADS-0013. Rule 18's `x-photon-versions` shape is unchanged.
- **2026-12-23**: The lint no longer requires a dated `info.version` or root `x-photon-versions` in a document that contains only operations marked `x-photon-documented: false`, because such a document has no published contract.
