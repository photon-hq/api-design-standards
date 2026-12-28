---
title: "ADS-0007: Resource Representation Consistency"
sidebarTitle: "ADS-0007 · Resource Representation"
description: "Single canonical resource schemas, per-service Operation resources, cross-method response consistency, strict collection slices, mutation input symmetry, sub-resources, and the x-photon-resource and x-photon-response OpenAPI extensions across Photon public HTTP APIs."
ads: "0007"
updated: "2026-12-28"
---

# ADS-0007: Resource Representation Consistency

- **Updated**: 2026-12-28

When a resource uses one canonical schema across reads, lists, and mutations, callers, generated SDKs, CLIs, dashboards, and automated agents can cache, diff, and update state without endpoint-specific field mappers or per-method type conversions. This standard is part of Photon API Design Standards and uses the keywords **MUST**, **MUST NOT**, **SHOULD**, and **MAY** as described in RFC 2119.

## Scope

This standard governs schema consistency across every representation of a resource within Photon public HTTP APIs:

- Single canonical resource schemas anchored to single-resource `GET 200` responses.
- Per-service canonical `Operation` resource modeling for long-running operations.
- Cross-method response consistency across `GET`, `POST`, `PATCH`, and `PUT`.
- Strict subset guarantees for collection `GET` item slices.
- Field-name, type, and writability symmetry for `POST`, `PATCH`, and `PUT` request bodies.
- Declarative schema roles through the `x-photon-resource` OpenAPI extension.
- The kind of every `2xx` JSON response, a resource, a collection, or a result, through the `x-photon-response` OpenAPI extension.
- Sub-resources: owned value objects, embedded resources and nested slices, and URL-nested collection and singleton sub-resources.

Related concerns are governed by separate standards:

- Resource identifier fields (`id`, `<resource>Id`) and URL path parameter naming (`{<resource>Id}`) are defined in `ADS-0001`.
- Flat top-level JSON response objects and flat one-time creation secrets are defined in `ADS-0002`.
- Long-running operation lifecycle, polling, and `Operation` envelope fields are defined in `ADS-0004`.
- Standard HTTP methods, read symmetry, canonical status codes, URL naming, and RFC 7396 JSON Merge Patch wire rules are defined in `ADS-0005`.
- Forward cursor pagination (`pageSize`, `pageToken`, `nextPageToken`) is defined in `ADS-0006`.

## Normative Rules

### 1. Canonical Resource Model

Every addressable resource and mutable singleton **MUST** have a single authoritative **canonical resource schema** (`C`), defined by its single-resource `GET 200` representation.

- Whether a resource is retrieved at a direct child path (for example `GET /v1/projects/{projectId}/api-keys/{apiKeyId}`), at a hoisted canonical path (for example `GET /v1/projects/{projectId}` paired with `GET /v1/organizations/{organizationId}/projects`), or at a mutable singleton path (a static-ending path that also defines `PATCH`, `PUT`, or `DELETE`, such as `GET /v1/projects/{projectId}/agent-profile`), that single-resource `GET 200` schema is the source of truth for the resource's field names, types, nullability, and nested structures.
- Every addressable single-resource `GET 200` (paths ending in `{<param>}`, including per-service `Operation` resources in §2) and every mutable singleton `GET 200` returning JSON **MUST** reference a named component schema under `#/components/schemas/<Name>` declaring canonical `x-photon-resource: { type: "<domain>.<entity>" }` (or a `oneOf`/`anyOf` union whose non-null branches each reference such a named canonical component schema). See §6 for the extension format and explicit exemptions.
- Single-resource fields **MUST** appear flat at the root JSON object per `ADS-0002`.
- Server-managed attributes (such as `id`, `createdAt`, `updatedAt`, and computed status or audit fields) **SHOULD** be annotated with `readOnly: true` on `C` so documentation, SDK generators, and automated validators can distinguish output-only fields from writable attributes.
- Every other representation of that resource — collection list items, mutation responses, and mutation request bodies — **MUST** derive from `C` rather than inventing parallel field names or incompatible types.

### 2. Per-Service `Operation` Canonical Resource

Long-running operations (defined in `ADS-0004`) **MUST** be modeled as a canonical resource scoped to the owning service or domain (for example `projects.operation` or `billing.operation`), not as a single shared cross-service union across all domains.

- Each service's `Operation` canonical schema **MUST** satisfy the universal `ADS-0004` contract (`id`, `type`, `status`, `createdAt`, `updatedAt`, `completedAt`, `response`, and `error`, plus optional `cancellable`, `nextAction`, and `metadata` with all `ADS-0004` status-specific invariants), while specializing `type`, `response`, `nextAction`, and `metadata` strictly to the operation types that service owns.
- Scoping the canonical `Operation` resource per service keeps generated SDK unions small, prevents unrelated services from coupling their release cycles, and gives each service's `GET .../operations/{operationId}` endpoint a clean canonical schema `C`.
- Tracked long-running asynchronous mutations returning `202 Accepted` per `ADS-0004` return the owning service's canonical `Operation` resource rather than the target domain resource. Lifecycle-bearing resources returning `202 Accepted` with `Location` pointing to the resource itself and fire-and-forget `202 Accepted` endpoints remain governed by `ADS-0004` and `ADS-0005`.

### 3. Cross-Method Response Consistency

Every synchronous `2xx` JSON response returning a single resource — `GET 200`, `PATCH 200`, `PUT 200`/`201`, and synchronous collection `POST 200`/`201` — **MUST** be structurally consistent with the resource's canonical `GET 200` representation `C`:

- Every field returned in the response **MUST** exist on `C` with the same name and a compatible (equal or narrower) JSON type, checked recursively through nested objects and arrays.
- Responses **MUST NOT** omit required properties declared on `C`, rename canonical fields, or attach ad-hoc fields absent from `C`.
- The following narrow exceptions apply:
  - **One-time creation secrets (`ADS-0002` §3)**: A synchronous creation response (`POST 200`/`201` or `PUT 201`) **MAY** return a one-time sensitive credential (such as `secret`, `signingSecret`, `clientSecret`, `token`, or `accessToken`) as a flat sibling top-level field alongside all canonical fields of `C`. Subsequent `GET`, `PATCH`, and `DELETE` responses omit the one-time secret while keeping every canonical field identical. Creation responses **MUST NOT** wrap the resource and secret in a split two-key envelope (`{ "apiKey": { ... }, "secret": "..." }`), per `ADS-0002` §3.
  - **Asynchronous operations (`ADS-0004`)**: Tracked long-running `202 Accepted` responses (and synchronous idempotent replays on endpoints declaring `202` that return an `ADS-0004` `Operation` resource) return the owning service's `Operation` schema rather than `C`.
  - **Bodyless responses**: `204 No Content` responses (such as `DELETE 204`) return no body.
- Custom action endpoints (`POST .../{resourceId}/<action>`) and query/utility endpoints (such as `/search`, `/query`, `/preview`, `/validate`, `/batch`, `/count`, or `/status`) are governed by their own action or query contracts and are not required to return `C` unless the action updates and returns the resource itself.

### 4. Collection Slices

Collection `GET 200` endpoints **MAY** return either the full canonical schema `C` for each item in the collection array or a **slice** (strict projection) of `C` that omits expensive, bulky, or nested fields.

- Every property declared on a collection list item **MUST** exist on `C` with the exact same name and a compatible (equal or narrower) type, checked recursively through nested objects and arrays.
- Collection items **MUST NOT** introduce list-only fields absent from `C`, rename canonical fields, or widen a field's type relative to `C`.
- If a computed summary or metadata attribute is useful on collection responses, expose it on `C` as well so single-resource `GET` remains a strict superset of collection list items.
- For hoisted canonical resources (where `GET /v1/organizations/{organizationId}/projects` lists items whose canonical single-resource read lives at `GET /v1/projects/{projectId}`), the list items **MUST** remain a strict slice of the hoisted canonical `GET 200` schema.

### 5. Mutation Input Symmetry

Request bodies for `PATCH`, `PUT`, and collection `POST` **MUST** stay symmetric with canonical `C`:

- **Type and name symmetry**: Every request body property whose name matches a property on `C` **MUST** use a compatible (equal or narrower) type, checked recursively through nested objects and arrays. Fields **MUST NOT** silently change type between write and read (for example accepting an integer on `PATCH` while returning a string on `GET`).
- **No server-managed or `readOnly` inputs**:
  - `PATCH` and `PUT` request bodies **MUST NOT** accept `id`, `createdAt`, `updatedAt`, or any canonical property marked `readOnly: true`.
  - Collection `POST` request bodies **MUST NOT** accept `createdAt`, `updatedAt`, or any canonical property marked `readOnly: true`. Client-supplied `id` on creation is permitted only when `id` is writable (not marked `readOnly: true`) on `C`.
  - Request bodies **MUST NOT** accept embedded canonical resources or slices as writable inputs (see §7).
- **Merge Patch compliance on `PATCH`**: Every `PATCH` request body **MUST** additionally satisfy RFC 7396 JSON Merge Patch rules in `ADS-0005` §6 (no required top-level fields outside an explicit union discriminator, and `additionalProperties: false` or `unevaluatedProperties: false`).
- **Non-resource creation inputs**: Collection `POST` request bodies **MAY** accept creation-only input fields that are consumed during resource creation and not stored directly on `C` (for example `templateId`, `initialPlanId`, or `sendInviteEmail`). When the schema carries `x-photon-resource`, declare those inputs explicitly in `nonResourceInputs` (see §6).

### 6. The `x-photon-resource` OpenAPI Extension

The `x-photon-resource` OpenAPI vendor extension makes canonical resource ownership and derived schema roles machine-readable for SDK generation, documentation, and strict static checks.

- **Canonical form (`MUST`)**: Every addressable single-resource `GET 200` (paths ending in `{<param>}`, including per-service `Operation` resources in §2) and every mutable singleton `GET 200` (static-ending paths that also define `PATCH`, `PUT`, or `DELETE`, excluding query or utility segments such as `/status`) returning JSON **MUST** reference a named component schema under `#/components/schemas/<Name>` declaring canonical `x-photon-resource: { type: "<domain>.<entity>" }`, or a `oneOf`/`anyOf` union whose non-null branches each reference such a named canonical component schema. Inline anonymous schemas and derived-role schemas (`slice`, `create`, `patch`, `replace`) **MUST NOT** be returned directly as a single-resource `GET 200` schema.
- **Exemptions**: The canonical annotation requirement does not apply to non-JSON `GET 200` responses (such as binary downloads or PDFs), collection list `GET 200` responses, or read-only static `GET 200` endpoints without `PATCH`, `PUT`, or `DELETE` on the same path (such as aggregate summaries, usage views, counts, health or status checks, or preflight checks).
- **Derived form (`MAY`)**: Derived `x-photon-resource: { role, canonical }` annotations (`slice`, `create`, `patch`, `replace`) remain optional (**MAY**) and are recommended when declaring explicit roles, `nonResourceInputs`, or embedded resources (§7.2).

#### Canonical form

Define the authoritative component schema `C` under `components.schemas` (so derived schemas can reference it via `#/components/schemas/<Name>`) and attach the canonical form:

```yaml
x-photon-resource:
  type: "<domain>.<entity>"
```

- `type` **MUST** match `^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$` — lowercase `kebab-case` domain and entity separated by a single dot (for example `projects.project`, `projects.api-key`, `billing.operation`).
- Every canonical `type` **MUST** be globally unique within an OpenAPI document.
- The canonical object **MUST NOT** include derived keys (`role`, `canonical`, or `nonResourceInputs`).

#### Derived form

Derived schemas **MAY** attach the derived form to any slice or mutation schema derived from `C`:

```yaml
x-photon-resource:
  role: "create" # one of: "slice", "create", "patch", "replace"
  canonical: "#/components/schemas/<CanonicalSchemaName>"
  nonResourceInputs: # optional; allowed ONLY when role is "create"
    - "templateId"
```

- `role` **MUST** be one of `"slice"`, `"create"`, `"patch"`, or `"replace"`.
- `canonical` **MUST** be a local JSON Pointer (`#/components/schemas/<Name>`) referring to an existing schema under `components.schemas` that declares canonical `x-photon-resource: { type }`. Dangling pointers, self-references, and derived-to-derived chains are forbidden.
- `nonResourceInputs` is allowed **ONLY** when `role` is `"create"`. When present, it **MUST** be a non-empty array of unique property names, each of which **MUST** exist on the derived schema and **MUST NOT** exist on the canonical schema `C`.

#### Derived role contract

Each derived `role` enforces a strict contract against its canonical schema `C`:

| Role | Allowed properties | `readOnly` / server-managed fields | Additional constraints |
| --- | --- | --- | --- |
| `slice` | Strict subset of `C` with compatible types (recursively) | Allowed (`id`, `createdAt`, etc.) | Used for list summaries and reduced projections |
| `create` | Subset of `C` with compatible types, plus properties listed in `nonResourceInputs` | Forbidden (`readOnly: true`, `createdAt`, `updatedAt`, embedded resources per §7) | Unlisted extra properties are rejected |
| `patch` | Strict subset of `C` with compatible types (recursively) | Forbidden (`readOnly: true`, `id`, `createdAt`, `updatedAt`, embedded resources per §7) | No top-level `required` (except an explicit union discriminator); `additionalProperties: false` (or `unevaluatedProperties: false`) required per `ADS-0005` §6 |
| `replace` | Strict subset of `C` with compatible types (recursively) | Forbidden (`readOnly: true`, `id`, `createdAt`, `updatedAt`, embedded resources per §7) | Full-replacement `PUT` input |

### 7. Sub-Resources: Owned Value Objects, Embedded Resources, and Nested Routes

A resource can relate to a smaller resource or object in one of three ways. Choose the pattern by whether the sub-object has an identity and a lifecycle of its own:

| Pattern | Identity and endpoint | `x-photon-resource` | Where it appears | Writable through the parent |
| --- | --- | --- | --- | --- |
| Owned value object | None; exists only inside the parent | None | Inline property of `C` | Yes, in `create`, `patch`, and `replace` inputs |
| Embedded canonical resource or slice | Its own canonical resource and endpoints | `{ type }` on the canonical schema, or `{ role: "slice", canonical }` | Property of `C`, beside a flat `<resource>Id` | No; change `<resource>Id` or use the resource's own endpoints |
| URL-nested sub-resource | Its own canonical resource, mounted under the parent path | `{ type }` on the canonical schema | A separate route, not a property of `C` | Through its own `POST`, `PATCH`, or `PUT` routes |

#### 7.1 Owned value objects

An owned value object is a 1:1 sub-object owned exclusively by the parent, with no independent identity, endpoint, or `x-photon-resource` annotation (for example `notifications` or `scheduledPlanChange`).

- It **MUST** be declared inline in `C` (directly or through a `$ref` to an unannotated component schema).
- When mutable, it **MUST** be writable in `create`, `patch`, and `replace` inputs with the same shape as on `C`.
- In `PATCH` request bodies, its fields **MUST** be recursively optional, it **MUST** declare `additionalProperties: false` (or `unevaluatedProperties: false`), and it merges recursively per `ADS-0005` §6.

#### 7.2 Embedded canonical resources and slices

A parent **MAY** embed another resource (for example `Subscription.plan` embedding `Plan`) or a projection of one (for example `PaymentAction.operation` embedding `OperationSummary`) for read convenience. The embedded property:

- **MUST** reuse the embedded resource's canonical schema (`x-photon-resource: { type }`) or a strict `slice` of it (`x-photon-resource: { role: "slice", canonical }`), never an ad-hoc third shape.
- **SHOULD** sit beside a flat `<resource>Id` field (for example `planId`) that carries the identifier per `ADS-0001`.
- **MUST NOT** embed unbounded child collections; expose a separate paginated collection endpoint per `ADS-0006` instead.
- **MUST NOT** use polymorphic expand unions that return either an identifier string or the object (`string | Plan`, `string | Plan | null`, `(string | Plan)[]`, or `string[] | Plan[]`). Always return the embedded object in the same shape and pair it with the flat `<resource>Id` field.
- **MUST** remain read-only on parent mutations. Collection `POST`, `PATCH`, and `PUT` request bodies, and `create`, `patch`, and `replace` schemas, **MUST NOT** accept an embedded canonical resource or `slice` as a writable input, even when the embedded property on `C` does not carry `readOnly: true`. This also applies to an embedded resource nested inside an owned value object.
- **MUST NOT** embed a `create`, `patch`, or `replace` input schema inside a read representation.

A property embeds a resource when its schema, directly or through `$ref`, an `allOf` member, an `anyOf` or `oneOf` branch (including a nullable branch), or array `items`, resolves to a schema that declares canonical `x-photon-resource: { type }` or `x-photon-resource: { role: "slice" }`. A sub-object whose schema carries no `x-photon-resource` annotation is treated as an owned value object, so the embedded-resource rules in this section apply only to annotated targets.

**Nested slicing**: A parent `slice` (such as a collection list item) **MAY** omit an embedded resource or narrow it to a `slice` whose `x-photon-resource.canonical` points to the same canonical resource that `C` embeds. A nested slice **MUST NOT** substitute a slice of a different canonical resource, even when that slice is structurally a subset (for example narrowing `Subscription.plan` to an `InvoiceSummary` that declares only `id`). When `C` embeds a polymorphic union of canonical resources (for example `Cat | Dog`), a nested slice **MAY** narrow it to slices of any of those members.

#### 7.3 URL-nested independent sub-resources

An independent canonical resource (`x-photon-resource: { type }`) **MAY** be mounted under a parent path instead of being embedded in the parent's representation:

- **Collection sub-resources** (for example `/v1/projects/{projectId}/api-keys` with a nested or hoisted single-resource `/{apiKeyId}` route) stay decoupled from the parent's JSON representation. The parent **MUST NOT** embed the full collection; clients list it through the paginated collection endpoint.
- **Singleton sub-resources** (for example `/v1/projects/{projectId}/subscription`, `/v1/subscriptions/{subscriptionId}/usage`, or `/v1/projects/{projectId}/settings`) model a 0..1 or 1:1 sub-resource that warrants its own endpoint because it is heavy or computed, needs independent authorization, or has an independent mutation lifecycle. A singleton's `GET` defines its canonical schema `C`, and `PATCH` or `PUT` on the same path follow §3 and §5 like any other resource.

`x-photon-resource` stays URL-agnostic. It declares only `type`, `role`, `canonical`, and `nonResourceInputs`, with no parent or singleton metadata. Route hierarchy is inferred from the OpenAPI `paths` and the canonical schemas those routes return.

### 8. Response Bodies and the `x-photon-response` OpenAPI Extension

A `2xx` JSON response whose schema has no `x-photon-resource` can mean two things: the body is deliberately not a resource, such as a count or an upload ticket, or the author forgot the annotation. `x-photon-response` makes the author say which, so tools and reviewers don't have to guess.

#### Response bodies

- A `200` or `201` response, except to `HEAD`, **MUST** declare `content`. An operation that returns no body **MUST** use `204` instead. A bodyless `202` stays allowed (`ADS-0004`).
- A `2XX` range covers `200` and `201`, so it **MUST** declare `content` too, unless the operation also declares both exact codes.
- Every JSON media type of a `2xx` response **MUST** declare a `schema`. JSON media types are `application/json` and types ending in `+json`, except `application/problem+json`. Other media types, such as `application/pdf`, `text/csv`, and `text/event-stream`, are allowed without one.

#### Extension format

```yaml
x-photon-response:
  kind: "resource" # one of: "resource", "collection", "result"
```

- Every `2xx` response that declares a JSON media type **MUST** declare `x-photon-response` on its Response Object, including a response that also offers non-JSON media types.
- `kind` is required and **MUST** be `"resource"`, `"collection"`, or `"result"`. The object **MUST NOT** contain any other key.
- `x-photon-response` **MUST NOT** appear on a `1xx`, `3xx`, `4xx`, `5xx`, or `default` response, on a response without a body (such as `204` or a bodyless `202`), or on a response that declares only non-JSON media types.
- A response shared through `$ref` declares its kind once, on the referenced Response Object under `components.responses`.
- `x-photon-response` describes a response and **MUST NOT** appear on a schema. `x-photon-resource` remains the only extension that describes a resource schema.

#### Kinds

| `kind` | Use it for | The response schema |
| --- | --- | --- |
| `resource` | A single domain resource or an `Operation`, including `202 Accepted` with an `Operation` and a create that returns the new resource | **MUST** resolve to a resource schema, as described below |
| `collection` | A list, paginated or not | **MUST** be a list envelope and **MUST NOT** declare `x-photon-resource` itself |
| `result` | The outcome of a query, check, preview, or action, or a one-time ticket or credential | **MUST NOT** declare or combine `x-photon-resource` at the top level |

**`resource`**: The schema **MUST** resolve to one of the following:

- A named component that declares canonical `x-photon-resource: { type }` or `x-photon-resource: { role: "slice", canonical }`. The `create`, `patch`, and `replace` roles describe request bodies and are not allowed. A `GET` that defines the canonical representation still needs the canonical form (§6).
- A `oneOf` or `anyOf` union, with or without `type: object`, in which every non-null branch resolves to such a component.
- An `allOf` that contains a canonical component and only narrows it, such as an `Operation` whose `status` is always `pending`.
- For `POST 200`/`201` and `PUT 201` only, a canonical component plus flat one-time secret fields (§3). The schema with the secret **MUST NOT** declare `x-photon-resource`, because the secret is not a field of `C`. It either extends the canonical component with `allOf`, or repeats every field of `C` beside the secret on an endpoint that has a canonical `GET`. A union whose branches each add a secret to a variant of `C` is allowed. Secret fields are strings named `secret` or `token`, or with a name ending in `Secret` or `Token`, and may be null for a replayed request.

**`collection`**: A list envelope is an object without `id` that holds one array of items, named `items` or after the domain, such as `projects`. Pagination fields (`ADS-0006`) may sit beside the array. If the items are objects, other scalar fields may too, such as `timeZone`.

- Items **MAY** be a canonical resource, a slice, or rows that are not resources, such as usage per day.
- When the items have a canonical single-resource `GET`, they **MUST** still be a strict slice of it (§4).

**`result`**: Fields of a result **MAY** reference a canonical resource or a slice, such as an upload ticket with a `project` field. A result **MUST NOT** stand in for a resource whose annotation is missing, so `result` is not allowed on:

1. The `200` response of a `GET` on a path that ends in `{<param>}`.
2. The `200` response of a `GET` on a mutable singleton: a static-ending path that also defines `PATCH`, `PUT`, or `DELETE`, excluding query and utility segments such as `/status`.
3. The `200` or `201` response of a `POST`, `PATCH`, or `PUT` that §3 compares with a canonical `GET`. This covers a custom action only when it returns the resource. It does not cover `202`.
4. Any response that returns an `ADS-0004` `Operation`.

5. The `200` response of a `GET` that returns a list: a list envelope whose array is named `items`, that has an `ADS-0006` pagination field such as `nextPageToken`, or whose items have an `id`. A field such as `count` or `meta` doesn't make a body a list, so `{ count, failures }` can be a `result`. On the paths of 1 and 2, any list envelope counts. The kind is `collection`.

## Examples

### Canonical resource with derived slice, create, and patch schemas

**Good** — one canonical `Project` schema anchored to hoisted `GET /v1/projects/{projectId}`, paired with an explicit `slice`, a `create` input declaring `nonResourceInputs`, an RFC 7396 `patch` input, and a flat `POST 201` one-time secret on `CreatedApiKey` (`ADS-0002` §3):

```yaml
components:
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
    Project:
      x-photon-resource:
        type: projects.project
      type: object
      required:
        - id
        - organizationId
        - name
        - createdAt
      properties:
        id:
          type: string
          readOnly: true
        organizationId:
          type: string
          readOnly: true
        name:
          type: string
        description:
          type:
            - string
            - "null"
        createdAt:
          type: string
          format: date-time
          readOnly: true

    ProjectSummary:
      x-photon-resource:
        role: slice
        canonical: "#/components/schemas/Project"
      type: object
      required:
        - id
        - name
        - createdAt
      properties:
        id:
          type: string
          readOnly: true
        name:
          type: string
        createdAt:
          type: string
          format: date-time
          readOnly: true

    CreateProjectRequest:
      x-photon-resource:
        role: create
        canonical: "#/components/schemas/Project"
        nonResourceInputs:
          - templateId
      type: object
      required:
        - name
      properties:
        name:
          type: string
        description:
          type:
            - string
            - "null"
        templateId:
          type: string

    PatchProjectRequest:
      x-photon-resource:
        role: patch
        canonical: "#/components/schemas/Project"
      type: object
      additionalProperties: false
      minProperties: 1
      properties:
        name:
          type: string
        description:
          type:
            - string
            - "null"

    ApiKey:
      x-photon-resource:
        type: projects.api-key
      type: object
      required:
        - id
        - name
        - createdAt
      properties:
        id:
          type: string
          readOnly: true
        name:
          type: string
        createdAt:
          type: string
          format: date-time
          readOnly: true

    CreatedApiKey:
      allOf:
        - $ref: "#/components/schemas/ApiKey"
        - type: object
          required:
            - secret
          properties:
            secret:
              type: string
              readOnly: true

    ReplayedApiKey:
      allOf:
        - $ref: "#/components/schemas/ApiKey"
        - type: object
          required:
            - secret
          properties:
            secret:
              type: "null"
              readOnly: true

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
paths:
  /v1/projects/{projectId}:
    get:
      summary: Get a project
      responses:
        "200":
          description: Canonical project representation
          x-photon-response:
            kind: resource
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Project"
  /v1/projects/{projectId}/api-keys/{apiKeyId}:
    get:
      summary: Get an API key
      responses:
        "200":
          description: Canonical API key representation (never includes secret)
          x-photon-response:
            kind: resource
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ApiKey"
  /v1/projects/{projectId}/api-keys:
    post:
      summary: Create an API key
      description: After the key is created, a retry with the same `Idempotency-Key` and the same request returns the created API key with `secret` set to null, so a client that lost the first response must rotate or recreate the API key.
      parameters:
        - $ref: "#/components/parameters/IdempotencyKey"
      responses:
        "201":
          description: Created API key with flat one-time secret
          x-photon-response:
            kind: resource
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/CreatedApiKey"
        "200":
          description: API key that an earlier request with the same `Idempotency-Key` created, with `secret` set to null
          x-photon-response:
            kind: resource
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ReplayedApiKey"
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
```

### Per-service `Operation` canonical resource

**Good** — each service declares its own canonical `Operation` schema (`billing.operation`) on its operations route while preserving the `ADS-0004` status invariants and field names (`id`, `type`, `status`, `createdAt`, `updatedAt`, `completedAt`, `response`, `error`):

```yaml
components:
  schemas:
    BillingOperationBase:
      type: object
      required:
        - id
        - type
        - status
        - createdAt
        - updatedAt
        - completedAt
        - response
        - error
      properties:
        id:
          type: string
          readOnly: true
        type:
          type: string
          const: billing.checkout
          readOnly: true
        createdAt:
          type: string
          format: date-time
          readOnly: true
        updatedAt:
          type: string
          format: date-time
          readOnly: true
    BillingOperation:
      x-photon-resource:
        type: billing.operation
      oneOf:
        - allOf:
            - $ref: "#/components/schemas/BillingOperationBase"
            - type: object
              properties:
                status:
                  type: string
                  enum:
                    - pending
                    - running
                completedAt:
                  type: "null"
                response:
                  type: "null"
                error:
                  type: "null"
        - allOf:
            - $ref: "#/components/schemas/BillingOperationBase"
            - type: object
              properties:
                status:
                  type: string
                  const: succeeded
                completedAt:
                  type: string
                  format: date-time
                response:
                  type: object
                  required:
                    - invoiceId
                  properties:
                    invoiceId:
                      type: string
                error:
                  type: "null"
```

### Sub-resources: owned value objects, embedded resources, and nested slices

**Good** — `Subscription` embeds the canonical `Plan` beside a flat `planId` and owns an inline `notifications` value object. The list slice narrows `plan` to `PlanSummary`, a slice of the same canonical `Plan`. The `patch` input changes the plan only through `planId`, and `notifications` stays recursively optional:

```yaml
components:
  schemas:
    Plan:
      x-photon-resource:
        type: billing.plan
      type: object
      required: [id, name, amount]
      properties:
        id: { type: string, readOnly: true }
        name: { type: string }
        amount: { type: integer }

    PlanSummary:
      x-photon-resource:
        role: slice
        canonical: "#/components/schemas/Plan"
      type: object
      required: [id, name]
      properties:
        id: { type: string, readOnly: true }
        name: { type: string }

    Subscription:
      x-photon-resource:
        type: billing.subscription
      type: object
      required: [id, planId, plan, notifications]
      properties:
        id: { type: string, readOnly: true }
        planId: { type: string }
        plan:
          $ref: "#/components/schemas/Plan"
        notifications:
          type: object
          additionalProperties: false
          properties:
            email: { type: boolean }
            sms: { type: boolean }

    SubscriptionSummary:
      x-photon-resource:
        role: slice
        canonical: "#/components/schemas/Subscription"
      type: object
      required: [id, plan]
      properties:
        id: { type: string, readOnly: true }
        plan:
          $ref: "#/components/schemas/PlanSummary"

    UpdateSubscriptionRequest:
      x-photon-resource:
        role: patch
        canonical: "#/components/schemas/Subscription"
      type: object
      additionalProperties: false
      minProperties: 1
      properties:
        planId: { type: string }
        notifications:
          type: object
          additionalProperties: false
          properties:
            email: { type: boolean }
            sms: { type: boolean }
```

**Good** — a singleton sub-resource with its own endpoint. `GET` and `PATCH` share one path and one canonical schema:

```yaml
paths:
  /v1/projects/{projectId}/subscription:
    get:
      responses:
        "200":
          x-photon-response:
            kind: resource
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Subscription"
    patch:
      requestBody:
        content:
          application/merge-patch+json:
            schema:
              $ref: "#/components/schemas/UpdateSubscriptionRequest"
      responses:
        "200":
          x-photon-response:
            kind: resource
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Subscription"
```

**Bad** — a `patch` input that accepts the embedded `Plan` as a writable object instead of `planId`:

```yaml
UpdateSubscriptionRequest:
  x-photon-resource:
    role: patch
    canonical: "#/components/schemas/Subscription"
  type: object
  additionalProperties: false
  properties:
    plan:
      $ref: "#/components/schemas/Plan"
```

**Bad** — a polymorphic expand union that returns either the plan identifier or the plan object:

```yaml
Subscription:
  x-photon-resource:
    type: billing.subscription
  type: object
  properties:
    plan:
      oneOf:
        - type: string
        - $ref: "#/components/schemas/Plan"
```

**Bad** — a nested slice that narrows `Subscription.plan` to a slice of a different canonical resource. It fails even though `InvoiceSummary` declares only `id`, because `Subscription.plan` embeds `Plan`:

```yaml
InvoiceSummary:
  x-photon-resource:
    role: slice
    canonical: "#/components/schemas/Invoice"
  type: object
  properties:
    id: { type: string }

SubscriptionSummary:
  x-photon-resource:
    role: slice
    canonical: "#/components/schemas/Subscription"
  type: object
  properties:
    id: { type: string }
    plan:
      $ref: "#/components/schemas/InvoiceSummary"
```

### Response classification

**Good**: a list, an asynchronous create, a count, and an upload ticket that references a project. The `202` without a body and the PDF need no classification:

```yaml
paths:
  /v1/projects:
    get:
      responses:
        "200":
          description: A page of projects.
          x-photon-response:
            kind: collection
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ProjectPage"
  /v1/projects/{projectId}/plan-changes:
    post:
      responses:
        "202":
          description: The plan change was accepted.
          headers:
            Location:
              description: URL of the operation to poll.
              schema:
                type: string
                format: uri
          x-photon-response:
            kind: resource
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/BillingOperation"
  /v1/projects/count:
    get:
      responses:
        "200":
          description: Number of projects.
          x-photon-response:
            kind: result
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ProjectCount"
  /v1/projects/{projectId}/icon-uploads:
    post:
      responses:
        "201":
          description: A one-time upload URL.
          x-photon-response:
            kind: result
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/IconUploadTicket"
  /v1/projects/{projectId}/typing:
    post:
      responses:
        "202":
          description: The typing signal was accepted.
          x-photon-async:
            outcome: none
  /v1/invoices/{invoiceId}/pdf:
    get:
      responses:
        "200":
          description: The invoice as a PDF.
          content:
            application/pdf: {}
components:
  schemas:
    ProjectPage:
      type: object
      required: [items]
      properties:
        items:
          type: array
          items:
            $ref: "#/components/schemas/ProjectSummary"
        nextPageToken: { type: string, minLength: 1 }
    ProjectCount:
      type: object
      required: [count]
      properties:
        count: { type: integer }
    IconUploadTicket:
      type: object
      required: [uploadUrl, project]
      properties:
        uploadUrl: { type: string, format: uri }
        project:
          $ref: "#/components/schemas/ProjectSummary"
```

**Bad**: `result` on the read of a resource whose annotation is missing, a `200` without a body, an unknown kind with an extra key, and a classification on an error response:

```yaml
paths:
  /v1/projects/{projectId}:
    get:
      responses:
        "200":
          description: The project.
          x-photon-response:
            kind: result
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/UnannotatedProject"
    delete:
      responses:
        "200":
          description: The project was deleted.
  /v1/projects/count:
    get:
      responses:
        "200":
          description: Number of projects.
          x-photon-response:
            kind: aggregate
            unit: projects
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ProjectCount"
        "404":
          description: The organization does not exist.
          x-photon-response:
            kind: result
          content:
            application/problem+json:
              schema:
                $ref: "#/components/schemas/ProblemDetails"
```

### Non-conformant patterns

**Bad** — list item with extra list-only property and type drift, `PATCH` accepting `readOnly` `createdAt` and missing `additionalProperties: false`, `PATCH 200` returning a mismatched shape, and invalid `x-photon-resource` pointers:

```yaml
components:
  schemas:
    BadProjectListItem:
      x-photon-resource:
        role: slice
        canonical: "#/components/schemas/Project"
      type: object
      properties:
        id:
          type: integer
        listOnlyBadge:
          type: string

    BadPatchProjectRequest:
      x-photon-resource:
        role: patch
        canonical: "#/components/schemas/Project"
      type: object
      required:
        - name
      properties:
        id:
          type: string
        createdAt:
          type: string
          format: date-time
        name:
          type: string

    BadDerivedAnnotation:
      x-photon-resource:
        role: slice
        canonical: "#/components/schemas/NonExistentResource"
        nonResourceInputs:
          - templateId
      type: object
      properties:
        id:
          type: string
```

## Lint Rules

The `@photon-hq/api-design-standards` Redocly plugin (`photon-ads`) enforces ADS-0007 with nine deterministic OpenAPI 3 rules in three groups. All nine rules run at `error` severity in `photon-ads/recommended`.

- **Tier 1 (zero-annotation structural rules)**: `photon-ads/ads-0007-response-representation-consistency`, `photon-ads/ads-0007-collection-slice-subset`, and `photon-ads/ads-0007-mutation-input-symmetry` operate automatically on OpenAPI path topology without requiring `x-photon-resource`. Direct child routes (`.../{resourceId}`) and hoisted canonical routes (stripping one or more leading `/<scope>/{<scopeParam>}` pairs after any version prefix and confirming schema overlap) are resolved automatically.
- **Tier 2 (`x-photon-resource` rules)**: `photon-ads/ads-0007-canonical-resource-annotated`, `photon-ads/ads-0007-resource-annotation-valid`, `photon-ads/ads-0007-derived-schema-compatibility`, and `photon-ads/ads-0007-no-polymorphic-expand` require canonical `x-photon-resource: { type }` annotations on addressable single-resource and mutable singleton `GET 200` component schemas, validate every `x-photon-resource` annotation, enforce strict role contracts (`slice`, `create`, `patch`, `replace`) against the referenced canonical component schema, and reject `string | Object` expand unions over annotated resources.
- **Response rules (§8)**: `photon-ads/ads-0007-success-response-body` and `photon-ads/ads-0007-response-classification` check the responses of every operation under `paths`, following `$ref`s to path items, responses, and schemas. They skip `HEAD`, whose responses have no body, and every operation marked `"x-photon-documented": false`, which `photon-ads/ads-0012-surface-boundaries` reports outside `/v1/internal/` when origins are configured. They don't check webhooks or callbacks, whose responses the receiver returns.
- **Embedded resources (§7)**: The embedded-resource checks in the Tier 1 and Tier 2 rules recognize an embedded resource only when its target schema declares `x-photon-resource`, so unannotated owned value objects never trigger them.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0007-response-representation-consistency` | `error` | Requires `PATCH 200`, `PUT 200`/`201`, and synchronous collection `POST 200`/`201` JSON responses to be structurally consistent with the resource's canonical single-resource `GET 200` schema (allowing flat one-time creation secrets per `ADS-0002` §3 and excluding `ADS-0004` `Operation` responses and `204` responses). |
| `photon-ads/ads-0007-collection-slice-subset` | `error` | Requires every collection `GET 200` list item schema to be a strict property and type subset of its corresponding direct or hoisted canonical single-resource `GET 200` schema (recursively across nested objects and arrays), and requires a nested slice of an embedded resource to target the same canonical resource that the canonical schema embeds (§7.2). |
| `photon-ads/ads-0007-mutation-input-symmetry` | `error` | Requires every `PATCH`, `PUT`, and collection `POST` JSON request body property overlapping with the canonical `GET 200` schema to use a compatible type recursively, and rejects `readOnly: true` canonical properties, embedded canonical resources and slices (§7), and server-managed `createdAt`/`updatedAt` (and `id` on `PATCH`/`PUT`). |
| `photon-ads/ads-0007-resource-annotation-valid` | `error` | Validates every `x-photon-resource` extension: enforces canonical `type` format (`^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$`) and document-wide uniqueness, validates derived `role` (`slice`, `create`, `patch`, `replace`) and local `#/components/schemas/<Name>` pointer to an existing canonical schema (no dangling refs, self-refs, or derived chains), and validates `nonResourceInputs` (allowed only on `create`, non-empty unique strings declared on the derived schema and absent from the canonical schema). |
| `photon-ads/ads-0007-derived-schema-compatibility` | `error` | Enforces strict role compatibility for every derived `x-photon-resource` schema against its canonical schema: property/type subsetting (excluding declared `nonResourceInputs` on `create`), `readOnly`/server-managed field and embedded canonical resource or slice rejection on `create`/`patch`/`replace`, nested-slice canonical-target integrity for embedded resources (§7.2), and RFC 7396 optional-fields plus `additionalProperties: false` (or `unevaluatedProperties: false`) checks on `patch`. |
| `photon-ads/ads-0007-no-polymorphic-expand` | `error` | Rejects any `anyOf` or `oneOf` that combines a string branch (including a string array) with a branch embedding a schema that declares canonical `x-photon-resource: { type }` or `{ role: "slice" }`, directly or through `$ref`, `allOf`, or array `items` (§7.2). `string | null` and unions with unannotated objects are allowed. |
| `photon-ads/ads-0007-canonical-resource-annotated` | `error` | Requires every addressable single-resource `GET 200` (paths ending in `{<param>}`, including per-service `Operation` resources) and mutable singleton `GET 200` (static-ending paths that also define `PATCH`, `PUT`, or `DELETE`, excluding query/utility segments) JSON response to reference a named component schema under `#/components/schemas/<Name>` declaring canonical `x-photon-resource: { type }` (or a `oneOf`/`anyOf` union whose non-null branches all reference such canonical component schemas). Exempts non-JSON responses, collection list envelopes, and read-only static `GET 200` endpoints. |
| `photon-ads/ads-0007-success-response-body` | `error` | Requires every `200` and `201` response, and a `2XX` range that covers either, to declare `content`, and every JSON media type of a `2xx` response to declare a `schema`. Bodyless `202` and `204` responses and non-JSON media types without a schema are allowed. |
| `photon-ads/ads-0007-response-classification` | `error` | Requires every `2xx` response with a JSON media type to declare `x-photon-response: { kind }` with exactly one key set to `resource`, `collection`, or `result`, and rejects the extension on any other response and on any schema. For `resource`, requires a canonical or `slice` component, a union of them, a narrowed canonical component, or, on `POST 200`/`201` and `PUT 201`, a canonical component plus flat one-time secrets. For `collection`, requires a list envelope that does not declare `x-photon-resource`. For `result`, rejects a top-level `x-photon-resource` (including through `allOf`, `oneOf`, or `anyOf`), an `ADS-0004` `Operation`, a single-resource or mutable singleton `GET`, a `GET` that returns a list, and a synchronous write that `photon-ads/ads-0007-response-representation-consistency` pairs with a canonical `GET`. |

Lint cannot tell whether a `result` on any other path is really a resource without its own `GET`. Reviewers check that.

## Changelog

- **2026-11-28**: Approved and published as `ADS-0007`, defining the canonical resource model, per-service `Operation` canonical resources, cross-method response consistency, collection slices, mutation input symmetry, the `x-photon-resource` OpenAPI extension, and sub-resource rules for owned value objects, embedded resources and nested slices, and URL-nested collection and singleton sub-resources.
- **2026-12-01**: Required canonical `x-photon-resource: { type }` on named `components.schemas` entries referenced by addressable single-resource `GET 200` (including per-service `Operation` resources) and mutable singleton `GET 200` JSON responses in §1 and §6, while keeping derived `x-photon-resource: { role, canonical }` annotations optional and explicitly exempting non-JSON responses, collection list `GET 200` responses, and read-only static `GET 200` endpoints.
- **2026-12-08**: The API key create in the canonical resource example declares `Idempotency-Key` and the idempotency problem responses, as `ADS-0003` recommends for create operations, and documents the same-key retry response with `secret` set to null that `ADS-0003` requires for one-time secrets.
- **2026-12-28**: Added §8. Every `2xx` JSON response declares `x-photon-response: { kind }` as `resource`, `collection`, or `result`, and every `200` and `201` response declares a body. Two lint rules, `ads-0007-success-response-body` and `ads-0007-response-classification`, report violations as errors.
