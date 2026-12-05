---
title: "ADS-0008: Parameter and Request Field Descriptions"
sidebarTitle: "ADS-0008 · Field Descriptions"
description: "Every parameter and request-body field of a Photon public HTTP API has a description that tells a caller what the value means."
ads: "0008"
status: "Approved"
updated: "2026-12-05"
---

# ADS-0008: Parameter and Request Field Descriptions

- **Status**: Approved
- **Updated**: 2026-12-05

Photon generates its SDK reference docs, CLI `--help` text, and MCP tool input schemas from the OpenAPI contract. A parameter or request field without a description reaches each of them as a bare name, and the caller has to guess what to send. This standard requires a description on every parameter and every request-body field, and says what a description should tell the caller. It is part of Photon API Design Standards and uses the keywords **MUST**, **SHOULD**, **SHOULD NOT**, and **MAY** as described in RFC 2119.

## References

- [Google AIP-192: Documentation](https://google.aip.dev/192) requires a public comment on every field, because many tools read these comments. It lists questions a field description should answer, such as the units, the expected input format, and the default value.
- [OpenAPI Specification 3.1.1, Parameter Object](https://spec.openapis.org/oas/v3.1.1.html#parameter-object) defines the `description` field of a parameter.
- [OpenAPI Specification 3.1.1, Reference Object](https://spec.openapis.org/oas/v3.1.1.html#reference-object) lets a `description` next to `$ref` override the description of the referenced component.
- [OpenAPI Specification 3.1.1, Schema Object](https://spec.openapis.org/oas/v3.1.1.html#schema-object) takes the `description` keyword from JSON Schema and allows CommonMark in it.
- [JSON Schema Validation 2020-12, Section 9.4](https://json-schema.org/draft/2020-12/json-schema-validation.html#section-9.4) defines `readOnly`: the owning authority manages the value, and it ignores or rejects attempts to change it.

## Normative Rules

### 1. Every parameter MUST have a description

Every path, query, header, and cookie parameter **MUST** have a non-empty `description`. This applies to parameters declared at the path level and at the operation level.

- A parameter used through `$ref` gets its description from the referenced Parameter Object or, in OpenAPI 3.1, from a `description` next to the `$ref`.
- Standard parameters need a description too. Examples are the `Idempotency-Key` header (ADS-0003) and the `pageSize` and `pageToken` query parameters (ADS-0006). ADS-0006 already requires the `pageSize` description to state the default page size.
- A description that contains only whitespace counts as missing.

### 2. Every request-body field MUST have a description

Every field of a request body **MUST** have a non-empty `description`, at every depth.

- The description goes on the property schema, next to the property's `$ref` (OpenAPI 3.1), or on the schema that the property references.
- A property marked `readOnly: true` is not a request field, so this rule does not apply to it.
- When a body schema uses `allOf`, its fragments merge. A property needs a description in at least one fragment that declares it.
- When a body schema uses `oneOf` or `anyOf`, the fields of each branch count.
- The rule applies to every media type, including `multipart/form-data` and `application/x-www-form-urlencoded`.
- A description that contains only whitespace counts as missing.

### 3. A description SHOULD tell the caller what the value means

A description **SHOULD** say what the value means to the caller. Where it applies, it **SHOULD** also state:

- The unit or format, when the schema does not show it. For example: "Time to wait for a response, in seconds."
- The default that the server applies when an optional value is omitted, and the effect of omitting it.

A description **SHOULD NOT** only repeat the field name or its type, such as "The name." for `name` or "A boolean." for `enabled`.

### 4. Out of scope

This standard does not cover response fields or examples. A later standard covers examples. It does not regulate the wording of a description beyond rule 3.

## Examples

### Parameters

**Good**: every parameter has a description. The path parameter takes it from the component, and the `pageToken` reference adds it next to the `$ref`:

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    parameters:
      - $ref: "#/components/parameters/ProjectId"
    get:
      operationId: listWebhooks
      parameters:
        - name: pageSize
          in: query
          description: Maximum number of webhooks to return. Defaults to 20 when omitted.
          schema:
            type: integer
            minimum: 1
            maximum: 100
        - $ref: "#/components/parameters/PageToken"
          description: Token from the nextPageToken of the previous page. Omit it to get the first page.
components:
  parameters:
    ProjectId:
      name: projectId
      in: path
      required: true
      description: Identifier of the project that owns the webhooks.
      schema:
        type: string
    PageToken:
      name: pageToken
      in: query
      schema:
        type: string
        minLength: 1
```

**Bad**: `projectId` and `pageToken` have no description, and the `pageSize` description is blank:

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    parameters:
      - name: projectId
        in: path
        required: true
        schema:
          type: string
    get:
      operationId: listWebhooks
      parameters:
        - name: pageSize
          in: query
          description: " "
          schema:
            type: integer
            minimum: 1
            maximum: 100
        - $ref: "#/components/parameters/PageToken"
components:
  parameters:
    PageToken:
      name: pageToken
      in: query
      schema:
        type: string
        minLength: 1
```

### Request body fields

**Good**: every field has a description that gives the unit and the default where they apply. `retryPolicy` has its description next to the `$ref`, and the nested `maxAttempts` field is described too:

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    post:
      operationId: createWebhook
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/CreateWebhookRequest"
components:
  schemas:
    CreateWebhookRequest:
      type: object
      required:
        - url
      properties:
        url:
          type: string
          format: uri
          description: HTTPS URL that receives the webhook events.
        enabled:
          type: boolean
          description: Whether the webhook receives events. Defaults to true when omitted.
        timeoutSeconds:
          type: integer
          minimum: 1
          maximum: 30
          description: Time to wait for the endpoint to respond, in seconds. Defaults to 10.
        retryPolicy:
          $ref: "#/components/schemas/RetryPolicy"
          description: How Photon retries a failed delivery. Omit it to use the default policy.
    RetryPolicy:
      type: object
      properties:
        maxAttempts:
          type: integer
          minimum: 1
          maximum: 10
          description: Maximum number of delivery attempts, including the first. Defaults to 5.
```

**Bad**: `url` and `retryPolicy` have no description, so lint fails. `enabled` and `timeout` only repeat the name or the type, and `timeout` does not give its unit. Review catches those two (rule 3):

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    post:
      operationId: createWebhook
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/CreateWebhookRequest"
components:
  schemas:
    CreateWebhookRequest:
      type: object
      required:
        - url
      properties:
        url:
          type: string
          format: uri
        enabled:
          type: boolean
          description: Enabled.
        timeout:
          type: integer
          description: An integer.
        retryPolicy:
          $ref: "#/components/schemas/RetryPolicy"
    RetryPolicy:
      type: object
      properties:
        maxAttempts:
          type: integer
          minimum: 1
          maximum: 10
          description: Maximum number of delivery attempts, including the first. Defaults to 5.
```

## Lint Rules

The `@photon-hq/api-design-standards` Redocly plugin (`photon-ads`) enforces ADS-0008 with the following deterministic OpenAPI 3 rules. Both rules run at `error` severity in `photon-ads/recommended`. They check every operation under `paths`, follow `$ref` Path Items, Parameters, Request Bodies, and Schemas, and treat a description that contains only whitespace as missing. Both rules accept rule-level `ignore` entries with `path` and an optional `method`. `photon-ads/ads-0008-request-body-property-description` also accepts `schema`, which skips the properties declared in that component schema.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0008-parameter-description` | `error` | Merges path-level and operation-level `parameters` (an operation-level parameter overrides a path-level one with the same `name` and `in`), and reports each path, query, header, and cookie parameter that has no non-empty `description` on the Parameter Object or next to its `$ref`. A shared component parameter is reported once, at the component. In OpenAPI 3.1, an empty `description` next to a `$ref` overrides the referenced one, so it is reported where it is set: at the usage, or at a component parameter that references another. OpenAPI 3.0 ignores fields next to a `$ref`, so there only the Parameter Object's description counts. |
| `photon-ads/ads-0008-request-body-property-description` | `error` | For each request body media type with a schema, reports each top-level property that has no non-empty `description` on the property, next to its `$ref`, or on a schema that it reaches through `$ref` or `allOf`. In OpenAPI 3.0, which ignores fields next to a `$ref`, a `description` there does not count. It merges `allOf` fragments, checks each `oneOf` and `anyOf` branch, and skips `readOnly: true` properties. A property declared in a component schema is reported once, at its declaration. A body whose `oneOf` and `anyOf` branches combine into more than 256 object variants is reported once, because its fields could not all be checked. |

The rules check only top-level request body properties. Review checks nested request fields (rule 2) and what a description says (rule 3).

Other OpenAPI linters have similar checks, as warnings or opt-in rules: Redocly's [`parameter-description`](https://redocly.com/docs/cli/rules/oas/parameter-description) (off in its `recommended` configuration), Spectral's [`oas3-parameter-description`](https://github.com/stoplightio/spectral/blob/develop/docs/reference/openapi-rules.md#oas3-parameter-description) (not in its recommended rule set), and the IBM OpenAPI Validator's [`ibm-parameter-description`](https://github.com/IBM/openapi-validator/blob/main/docs/ibm-cloud-rules.md#ibm-parameter-description) and [`ibm-property-description`](https://github.com/IBM/openapi-validator/blob/main/docs/ibm-cloud-rules.md#ibm-property-description) (warnings). The ADS-0008 rules report errors.

## Changelog

- **2026-12-04**: Drafted as `ADS-0008`.
- **2026-12-05**: Approved as `ADS-0008`.
