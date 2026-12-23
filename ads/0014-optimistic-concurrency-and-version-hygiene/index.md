---
title: "ADS-0014: Optimistic Concurrency Control and Internal Version Hygiene"
sidebarTitle: "ADS-0014 · Concurrency & Versions"
description: "Standard HTTP optimistic concurrency control using ETag and If-Match with RFC 9457 precondition errors (412 and 428), opaque per-item etag fields for collections and batches, and strict exclusion of internal version fields and expectedVersion parameters from Photon public HTTP APIs."
ads: "0014"
updated: "2026-12-12"
---

# ADS-0014: Optimistic Concurrency Control and Internal Version Hygiene

- **Updated**: 2026-12-12

Public HTTP contracts should expose a single, coherent versioning model and a single, standard concurrency mechanism. Exposing internal package versions, contract library versions, database schema versions, or raw storage counters leaks implementation details and confuses callers with the dated **API version** governed by [`ADS-0013`](./ads-0013). Similarly, inventing ad-hoc `expectedVersion` query parameters or body fields breaks standard HTTP tooling and forces SDKs, CLIs, and AI agents into extra read round trips for routine writes. This standard prohibits internal version leakage and ad-hoc concurrency parameters, standardizes optimistic concurrency control on HTTP `ETag` and `If-Match` headers with `412 Precondition Failed` and `428 Precondition Required` problem responses, and defines the optional per-item `etag` field for collections and batch payloads. It is part of Photon API Design Standards and uses the keywords **MUST**, **MUST NOT**, **SHOULD**, **SHOULD NOT**, and **MAY** as described in RFC 2119.

## References

- [RFC 9110, Section 8.8.3: ETag](https://www.rfc-editor.org/rfc/rfc9110#section-8.8.3) defines the `ETag` response header field and opaque entity-tag syntax (strong and weak validators).
- [RFC 9110, Section 13.1.1: If-Match](https://www.rfc-editor.org/rfc/rfc9110#section-13.1.1) defines conditional mutation preconditions using strong comparison against entity-tags or `*`.
- [RFC 9110, Section 13.1.2: If-None-Match](https://www.rfc-editor.org/rfc/rfc9110#section-13.1.2) defines conditional read validation returning `304 Not Modified`.
- [RFC 9110, Section 15.5.13: 412 Precondition Failed](https://www.rfc-editor.org/rfc/rfc9110#section-15.5.13) defines the status code returned when a request precondition such as `If-Match` evaluates to false.
- [RFC 6585, Section 3: 428 Precondition Required](https://www.rfc-editor.org/rfc/rfc6585#section-3) defines the status code returned when an origin server requires a conditional request header that the client omitted.
- [RFC 9457: Problem Details for HTTP APIs](https://www.rfc-editor.org/rfc/rfc9457) defines the `application/problem+json` error contract used for `412` and `428` responses.
- [Google AIP-154: Resource freshness validation](https://google.aip.dev/154) defines an opaque, server-computed `etag` string field for per-resource freshness validation when HTTP headers alone cannot carry per-item tokens.
- [Microsoft Azure REST API Guidelines: Conditional Requests](https://github.com/microsoft/api-guidelines/blob/vNext/azure/Guidelines.md#conditional-requests) standardizes optimistic concurrency on `ETag`, `If-Match`, `412 Precondition Failed`, and `428 Precondition Required`.
- [`ADS-0005`](./ads-0005) (Standard Resource Methods and Lifecycle) defines standard resource `GET`, `PUT`, `PATCH`, and `DELETE` semantics.
- [`ADS-0012`](./ads-0012) (API-First Principle and HTTP Surface Boundaries) defines Photon public API surfaces.
- [`ADS-0013`](./ads-0013) (API Versioning) defines the sole Photon public API version axis (`Photon-Version`, `apiVersion`, `supportedVersions`, `apiVersions`).

## Scope

This standard applies to every public HTTP endpoint, path template, query, path, header, and cookie parameter, request body, response header, and response schema across Photon API surfaces ([`ADS-0012`](./ads-0012)).

- Dated **API version** fields and headers (`Photon-Version`, `apiVersion`, `supportedVersions`, `apiVersions`) remain governed by [`ADS-0013`](./ads-0013) and are explicitly permitted.
- External open-standard wire specifications that define their own `version` field (for example, OpenTelemetry instrumentation scope `version`) are explicit documented exceptions.

## Normative Rules

### 1. No internal implementation, packaging, or storage versions in public contracts

Public API contracts **MUST NOT** expose internal build, packaging, contract library, database schema, migration, or storage version metadata.

- Public paths, parameters, headers, request bodies, and response schemas **MUST NOT** expose internal package versions, contract library versions, database or SQL schema versions, migration versions, or raw internal version counters.
- Prohibited field and parameter names include bare `version` as well as `packageVersion`, `contractsVersion`, `schemaVersion`, `dbVersion`, `rowVersion`, `migrationVersion`, `entitlementsVersion`, `resourceVersion`, `profileVersion`, `organizationVersion`, `entityVersion`, `recordVersion`, `stateVersion`, `configVersion`, and `lockVersion` (including their `snake_case` equivalents and case variants).
- The only Photon version axis exposed on public APIs is the `YYYY-MM-DD` **API version** defined by [`ADS-0013`](./ads-0013) (`Photon-Version`, `apiVersion`, `supportedVersions`, `apiVersions`).
- External open standards whose own wire specifications define a `version` field (for example, OpenTelemetry instrumentation scope `version`) are explicit documented exceptions and **MUST** remain scoped strictly to those standard protocol payloads.

### 2. No ad-hoc `expectedVersion` concurrency parameters or fields

Optimistic concurrency tokens **MUST NOT** be passed through ad-hoc parameters or body fields modeled after database row-version columns.

- Operations **MUST NOT** accept optimistic concurrency tokens via `expectedVersion`, `expected*Version` (such as `expectedIdentityVersion` or `expectedProfileVersion`, or their `snake_case` equivalents such as `expected_version`), or numeric database version columns in request bodies or URL query, path, header, or cookie parameters (for example, `DELETE /v1/resources/{resourceId}?expectedVersion=3`).
- Single-resource mutations that support optimistic concurrency control **MUST** use the canonical HTTP `If-Match` request header defined in Rule 3; batch or embedded item payloads **MAY** use the opaque `etag` field defined in Rule 5.

### 3. Standard HTTP optimistic concurrency with `ETag` and `If-Match` (RFC 9110)

Single-resource optimistic concurrency control **MUST** follow RFC 9110 conditional request semantics using `ETag` and `If-Match`.

- For resources supporting optimistic concurrency control, single-resource `GET` responses (`200`) and successful representation-returning mutations (`200`, `201`) **MUST** return a canonical `ETag` response header (exact casing `ETag`, non-nullable string schema) containing an opaque RFC 9110 entity-tag string (for example `"v1-9f8e7d"` or `W/"..."`).
- Callers **MUST** treat `ETag` values as opaque strings and **MUST NOT** parse, decode, compare numerically, or increment them.
- Mutations supporting conditional updates (`PUT`, `PATCH`, `DELETE`, or state-mutating `POST`) **MUST** accept the canonical `If-Match` request header (exact casing `If-Match`, non-nullable string schema) carrying a strong entity-tag (or `*`). Because RFC 9110 Section 13.1.1 evaluates `If-Match` with strong comparison, servers emitting entity-tags for conditional writes **MUST** emit strong entity-tags (without the `W/` prefix) on those resources.
- The `If-Match` comparison and the mutation **MUST** execute atomically with respect to concurrent writes to the same resource. When `If-Match` fails to match the current resource state, the server **MUST** reject the request with HTTP `412 Precondition Failed` and an RFC 9457 `application/problem+json` response declaring `code: "PRECONDITION_FAILED"` (`type: "https://photon.codes/docs/problems/precondition-failed"`), **MUST NOT** apply the mutation, and **MUST NOT** repurpose `409 Conflict` for stale `If-Match` preconditions.
- Conditional reads (`GET` with `If-None-Match` returning `304 Not Modified`) **MAY** be supported using the same `ETag`. When `304 Not Modified` is returned, the response **SHOULD** include the matching `ETag` header.

### 4. Optional by default; `428 Precondition Required` only for strictly gated writes

Optimistic concurrency control should protect concurrent writers without imposing unnecessary round trips on routine updates.

- `If-Match` **SHOULD** be optional (`required: false`) by default so ordinary `PATCH` updates ([`ADS-0005`](./ads-0005)), CLIs, SDKs, and AI agents do not pay an extra `GET` round trip when last-write-wins is acceptable.
- High-risk or strongly racy operations—such as ownership transfers, irreversible destructive actions, or full-object `PUT` replacements where a blind overwrite would silently drop fields—**MAY** require `If-Match` (`required: true`).
- When `If-Match` is required and omitted by the caller, the server **MUST** reject the request with HTTP `428 Precondition Required` (RFC 6585) and an RFC 9457 `application/problem+json` response declaring `code: "PRECONDITION_REQUIRED"` (`type: "https://photon.codes/docs/problems/precondition-required"`).

### 5. Per-item opaque `etag` field for collections and batch mutations (AIP-154)

HTTP response headers carry only a single `ETag` value per HTTP message and cannot attach distinct freshness tokens to individual elements of a collection or batch request.

- Resources that need per-item freshness tokens in list responses or batch mutation payloads **MAY** declare a top-level string property named exactly `etag` (lowercase `etag`; never `eTag`, `ETag`, `e_tag`, or `version`).
- Every `etag` property **MUST** use a non-nullable `type: string` schema representing an opaque RFC 9110 entity-tag string, **MUST NOT** use `integer`, `number`, or `boolean`, and **MUST** disallow empty strings (`minLength: 1` when no `enum` or `const` is declared).
- When a resource exposes both the `ETag` HTTP header on single-resource responses and a per-item `etag` property in JSON representations, both **MUST** carry the same opaque entity-tag string for a given resource state.
- In batch or embedded inputs, `etag` **SHOULD** remain optional unless every item in the batch strictly requires concurrency validation.
- When a batch or embedded mutation input supplies an item `etag`, the server **MUST** compare it against the item's current entity-tag using strong comparison, and the comparison and item write **MUST** execute atomically with respect to concurrent changes to the same item. On a mismatch, the server **MUST NOT** apply that item's change and **MUST** reject or report the stale item—with HTTP `412 Precondition Failed` (`code: "PRECONDITION_FAILED"`) for non-batch embedded mutations and atomic batches, or by recording a `PRECONDITION_FAILED` error for that item in partial-success batch responses.

## Examples

### Good: Optional `If-Match` on `PATCH` with `ETag` and `412 Precondition Failed`

```yaml
openapi: 3.1.0
info:
  title: Example Resource API
  version: "2026-07-01"
paths:
  /v1/projects/{projectId}:
    parameters:
      - name: projectId
        in: path
        required: true
        description: Unique identifier of the project.
        schema:
          type: string
    get:
      operationId: getProject
      summary: Get a project
      responses:
        "200":
          description: Project details.
          headers:
            ETag:
              $ref: "#/components/headers/ETag"
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Project"
        "304":
          description: Project representation has not changed.
          headers:
            ETag:
              $ref: "#/components/headers/ETag"
    patch:
      operationId: updateProject
      summary: Update a project
      parameters:
        - name: If-Match
          in: header
          required: false
          description: Optional strong entity-tag from a previous response for optimistic concurrency control.
          schema:
            type: string
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/UpdateProjectRequest"
      responses:
        "200":
          description: Updated project.
          headers:
            ETag:
              $ref: "#/components/headers/ETag"
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Project"
        "412":
          description: The provided If-Match entity-tag did not match the current project state.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/PreconditionFailedProblem"
components:
  headers:
    ETag:
      description: Opaque RFC 9110 entity-tag representing the current resource state.
      schema:
        type: string
  schemas:
    PreconditionFailedProblem:
      allOf:
        - $ref: "#/components/schemas/ProblemDetails"
        - type: object
          required:
            - code
          properties:
            code:
              type: string
              const: PRECONDITION_FAILED
```

```http
GET /v1/projects/pho_prj_01h455vb4pex5vsknk084sn02q HTTP/1.1
Host: api.example.com
Photon-Version: 2026-07-01

HTTP/1.1 200 OK
Content-Type: application/json
Photon-Version: 2026-07-01
ETag: "v1-9f8e7d"

{"id":"pho_prj_01h455vb4pex5vsknk084sn02q","name":"Demo"}
```

```http
GET /v1/projects/pho_prj_01h455vb4pex5vsknk084sn02q HTTP/1.1
Host: api.example.com
Photon-Version: 2026-07-01
If-None-Match: "v1-9f8e7d"

HTTP/1.1 304 Not Modified
Photon-Version: 2026-07-01
ETag: "v1-9f8e7d"
```

```http
PATCH /v1/projects/pho_prj_01h455vb4pex5vsknk084sn02q HTTP/1.1
Host: api.example.com
Photon-Version: 2026-07-01
If-Match: "v1-stale0"
Content-Type: application/json

{"name":"Renamed Demo"}

HTTP/1.1 412 Precondition Failed
Content-Type: application/problem+json
Photon-Version: 2026-07-01

{
  "type": "https://photon.codes/docs/problems/precondition-failed",
  "title": "Precondition Failed",
  "status": 412,
  "detail": "The resource has been modified since the supplied ETag was issued.",
  "code": "PRECONDITION_FAILED"
}
```

### Good: Strictly Gated Write Requiring `If-Match` with `428 Precondition Required`

```yaml
paths:
  /v1/projects/{projectId}/transfer:
    post:
      operationId: transferProject
      summary: Transfer project ownership
      parameters:
        - name: If-Match
          in: header
          required: true
          description: Required strong entity-tag matching the current project state before ownership transfer.
          schema:
            type: string
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/TransferProjectRequest"
      responses:
        "200":
          description: Project transferred.
          headers:
            ETag:
              $ref: "#/components/headers/ETag"
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Project"
        "412":
          description: The supplied If-Match entity-tag did not match the current project state.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/PreconditionFailedProblem"
        "428":
          description: Missing required If-Match header.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/PreconditionRequiredProblem"
components:
  schemas:
    PreconditionRequiredProblem:
      allOf:
        - $ref: "#/components/schemas/ProblemDetails"
        - type: object
          required:
            - code
          properties:
            code:
              type: string
              const: PRECONDITION_REQUIRED
```

```http
POST /v1/projects/pho_prj_01h455vb4pex5vsknk084sn02q/transfer HTTP/1.1
Host: api.example.com
Photon-Version: 2026-07-01
Content-Type: application/json

{"targetOrganizationId":"pho_org_01h455vb4pex5vsknk084sn99z"}

HTTP/1.1 428 Precondition Required
Content-Type: application/problem+json
Photon-Version: 2026-07-01

{
  "type": "https://photon.codes/docs/problems/precondition-required",
  "title": "Precondition Required",
  "status": 428,
  "detail": "The If-Match header is required to transfer project ownership.",
  "code": "PRECONDITION_REQUIRED"
}
```

### Good: Per-Item Opaque `etag` Field in Collections and Batch Mutations

```yaml
components:
  schemas:
    RoutingRule:
      type: object
      required:
        - id
        - name
        - etag
      properties:
        id:
          type: string
        name:
          type: string
        etag:
          type: string
          minLength: 1
          description: Opaque RFC 9110 entity-tag for optimistic concurrency in batch updates.
    BatchUpdateRoutingRulesRequest:
      type: object
      required:
        - items
      properties:
        items:
          type: array
          description: Routing rules to update.
          items:
            type: object
            required:
              - id
            properties:
              id:
                type: string
                description: Identifier of the routing rule to update.
              name:
                type: string
                description: New display name for the routing rule.
              etag:
                type: string
                minLength: 1
                description: Optional opaque entity-tag for per-item freshness validation.
```

### Bad: Internal Version Leakage, Ad-Hoc `expectedVersion`, Mis-Cased Headers, and `409` for Stale Preconditions

```yaml
paths:
  /v1/projects/{projectId}:
    patch:
      operationId: updateProjectBad
      parameters:
        - name: if-match # Bad: must use exact canonical casing "If-Match"
          in: header
          schema:
            type: integer # Bad: must be a non-nullable string
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                name:
                  type: string
                expectedVersion: # Bad: use HTTP If-Match (or batch etag), not expectedVersion
                  type: integer
      responses:
        "200":
          description: Updated project leaking internal version fields.
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
                  version: # Bad: raw internal version counter
                    type: integer
                  packageVersion: # Bad: internal package version
                    type: string
                  contractsVersion: # Bad: internal contract library version
                    type: string
                  eTag: # Bad: must be lowercase "etag" with non-nullable string and minLength: 1
                    type: string
        "409": # Bad: must use 412 Precondition Failed with code PRECONDITION_FAILED
          description: Stale version conflict.
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/ProblemDetails"
    delete:
      operationId: deleteProjectBad
      parameters:
        - name: expectedVersion # Bad: never pass optimistic-lock tokens as query parameters
          in: query
          required: true
          schema:
            type: integer
      responses:
        "204":
          description: Deleted.
```

## Lint Rules

The following deterministic Redocly rules are exported by `@photon-hq/api-design-standards` and enabled at `error` severity in `photon-ads/recommended`:

| Rule ID | Severity | Description |
| --- | --- | --- |
| `photon-ads/ads-0014-no-internal-version-fields` | `error` | Forbids internal implementation, packaging, and storage version property and parameter names (`version`, `packageVersion`, `contractsVersion`, `schemaVersion`, `dbVersion`, `rowVersion`, `migrationVersion`, `entitlementsVersion`, `resourceVersion`, `profileVersion`, `organizationVersion`, `entityVersion`, `recordVersion`, `stateVersion`, `configVersion`, `lockVersion`, and their `snake_case` equivalents) while explicitly allowing `ADS-0013` fields (`apiVersion`, `apiVersions`, `supportedVersions`, `Photon-Version`), `info.version`, `x-*` extensions, example/enum/const/default values, and OpenTelemetry OTLP `InstrumentationScope.version` schemas. |
| `photon-ads/ads-0014-no-expected-version-params` | `error` | Forbids `expectedVersion` and `expected*Version` (camelCase, `snake_case`, or kebab-case) across all parameters and request-body or component schemas, directing authors to `If-Match` or per-item `etag`. |
| `photon-ads/ads-0014-conditional-request-contract` | `error` | Requires exact canonical casing (`If-Match`, `ETag`) and non-nullable `string` schemas on any declared `If-Match` request header parameter or `ETag` response header, and for operations accepting `If-Match`, requires `412` (`PRECONDITION_FAILED`), `428` (`PRECONDITION_REQUIRED`) when `If-Match` has `required: true`, and a canonical `ETag` header on the operation's `200`/`201` JSON responses and the same path's `GET` `200` response. |
| `photon-ads/ads-0014-etag-field-shape` | `error` | Requires every entity-tag schema property matching `/^e[_-]?tag$/i` to use exact lowercase `etag`, a non-nullable `type: string` schema, and `minLength: 1` when no `enum` or `const` is declared. |

### Rule Scoping and `ignore` Support

- **OpenTelemetry OTLP `InstrumentationScope.version`**: `ads-0014-no-internal-version-fields` exempts `version` on a named component schema of the linted document that models OpenTelemetry OTLP `InstrumentationScope`: its name ends in `Scope` and names OTLP as a whole word (`Otlp`, `Otel`, or `OpenTelemetry`) or is `InstrumentationScope` itself; it declares `additionalProperties: false` without `patternProperties` or `allOf`/`anyOf`/`oneOf`; and its properties are a string `name` and `version`, optionally with OTLP `attributes` (`{ key, value }` items) and an integer `droppedAttributesCount`, using OTLP/JSON's lowerCamelCase keys. Inline schemas and every other shape remain checked; exempt them with an `ignore` entry.
- **Declarative `ignore`**: All four rules accept rule-level `ignore` entries. `ads-0014-conditional-request-contract` matches by `path` and optional `method`; `ads-0014-no-internal-version-fields`, `ads-0014-no-expected-version-params`, and `ads-0014-etag-field-shape` match by `path`, optional `method`, and `schema` (for example, exempting a minimal external-protocol `{ name, version }` schema with a documented `reason`).
- **Undocumented synthetic callback stubs (`ADS-0012` Tier 3)**: Operations marked `x-photon-documented: false` (including schemas referenced solely by synthetic stubs) are skipped across all ADS-0014 rules.

### Behavior Not Lintable on a Single OpenAPI Document

Single-document OpenAPI linting cannot verify runtime strong entity-tag generation and comparison, ETag opacity or rotation after mutations, `If-None-Match` `304 Not Modified` evaluation, parity between HTTP `ETag` headers and per-item JSON `etag` fields, or whether a write is sufficiently high-risk to justify `required: true` on `If-Match`. Enforce these through service integration tests and API design review.

## Changelog

- **2026-12-12**: Exempt OpenTelemetry OTLP `InstrumentationScope.version` directly in `ads-0014-no-internal-version-fields`.
- **2026-12-09**: Approved and published as `ADS-0014`.
