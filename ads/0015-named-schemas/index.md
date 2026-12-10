---
title: "ADS-0015: Named Schemas"
sidebarTitle: "ADS-0015 · Named Schemas"
description: "Every object, enum, and union in a Photon API contract is a named component schema with a conventional name, so every SDK gives a concept the same stable type name."
ads: "0015"
updated: "2026-12-10"
---

# ADS-0015: Named Schemas

- **Updated**: 2026-12-10

SDK generators turn every object, enum, and union in an OpenAPI contract into a type. When the schema is a named component, the component name becomes the type name in every SDK. When the schema is written inline, each generator invents a name from where the schema sits (the operation, the response status, the property, or a counter), so one concept gets different names in different languages, and the name changes when the operation, the status, or the order of schemas changes. Customer code imports these type names, so a changed name breaks it even when no payload changed. This standard requires a component for every schema that becomes a type, a naming convention for those components, and references that resolve. It is part of Photon API Design Standards and uses the keywords **MUST**, **MUST NOT**, and **MAY** as described in RFC 2119.

## References

- [OpenAPI Specification 3.1.1, Section 4.8.7: Components Object](https://spec.openapis.org/oas/v3.1.1.html#components-object) holds reusable schemas under `schemas`, keyed by name.
- [OpenAPI Specification 3.1.1, Section 4.8.25: Discriminator Object](https://spec.openapis.org/oas/v3.1.1.html#discriminator-object) maps discriminating values to schemas with `mapping`.
- [OpenAPI Specification 3.2.0, Section 4.25: Discriminator Object](https://spec.openapis.org/oas/v3.2.0.html#discriminator-object) adds `defaultMapping`, the schema for a payload whose discriminating value has no mapping.
- Other API platforms require named types for the same reason:
  - [TypeSpec Azure: no-unnamed-types](https://azure.github.io/typespec-azure/docs/libraries/azure-core/rules/no-unnamed-types/) rejects anonymous models, unions, and enums, because many SDK languages cannot represent them and need a named type.
  - [Azure OpenAPI validator: AvoidAnonymousTypes](https://github.com/Azure/azure-openapi-validator/blob/main/docs/rules.md) rejects a model defined inline instead of in the definitions section, because operations cannot share an inline model.
  - [OpenAPI Generator: Inline Schema Naming](https://openapi-generator.tech/docs/customization/) shows the names a generator invents for inline schemas, such as `meta_200_response`, and the per-schema mapping a consumer needs to replace them.
- Type names are PascalCase in [TypeSpec Azure: casing-style](https://azure.github.io/typespec-azure/docs/libraries/azure-core/rules/casing-style/) (`PetFood`, not `pet_food`) and in the [Protocol Buffers Style Guide](https://protobuf.dev/programming-guides/style/) (`TitleCase` message names).
- [`ADS-0011`](./ads-0011) (Specification Extensions) lets a union extension name the schema for unknown values.
- [`ADS-0012`](./ads-0012) (API-First Principle and HTTP Surface Boundaries) reserves `/v1/internal/...` for third-party callbacks.

## Scope

This standard applies to every operation of a published Photon OpenAPI contract, under `paths` and `webhooks`, and to every schema those operations reach: their request bodies, response bodies, parameters, and headers, and every component schema those reference, directly or through other components. It does not apply to third-party callbacks under `/v1/internal/` (`ADS-0012`): the third party defines their payloads, and no Photon SDK generates types for them. A component that no covered operation reaches is not checked.

## Normative Rules

### 1. Name every schema that becomes a type

Each of these schemas **MUST** be a `$ref` to a component under `components.schemas`, wherever it appears:

- an object: a schema with `properties` or `patternProperties`, or a closed object (`type: object` with `additionalProperties: false`);
- an enum: a schema whose `enum` lists a value other than `null`;
- a union: a `oneOf` with two or more members that are not `null`, or such an `anyOf` (each keyword counts only its own members), and each member of such a union that is itself an object, enum, union, or intersection;
- an intersection: an `allOf` with two or more members that are not annotation-only, or with one inline member.

This applies at every depth: a request or response body and the item schema of a stream (`itemSchema`, OpenAPI 3.2), a parameter or header, including the headers of a multipart part, a property, an array item, a map value, a union member, and the subschemas of `not`, `if`, `then`, `else`, `propertyNames`, `contains`, `prefixItems`, `dependentSchemas`, and `contentSchema`. A `$ref` to a location inside another schema, such as `#/components/schemas/Pet/$defs/Owner`, does not name the schema it points to: that schema needs its own component.

These schemas need no component, because no SDK names them:

- a string, number, integer, boolean, or `null`, with or without `format`, `pattern`, `const`, or other constraints;
- an array of such values, and a free-form map;
- a `oneOf` or `anyOf` of one schema and `null` (`type: null`, `const: null`, or `enum: [null]`), whose one member follows this rule itself;
- the members of an `allOf` in a named schema: they compose into that schema and carry its name.

### 2. Name components by convention

The name of every component schema that a covered operation reaches:

- **MUST** be PascalCase: ASCII letters and digits, starting with an uppercase letter, with no `_`, `-`, `.`, or spaces;
- **MUST** name the concept, not the fact that it is a schema, so it **MUST NOT** end in `Schema`. A component whose concept is itself a schema document, such as the JSON Schema of an event type, **MAY** keep the suffix with an `ignore` entry that gives this reason;
- **MUST NOT** contain parts a tool generated: a hash or a hash-like run of eight or more hexadecimal characters that mixes digits and the letters `a`–`f`, or a trailing number such as a positional counter (`Address2`). A concept whose own name ends in a number takes a noun after it (`Ipv4Address`);
- **MUST NOT** carry other generated parts either, such as a request or response direction, a date, or an HTTP status code. These parts break the PascalCase rule above.

### 3. Every referenced component exists

Every component schema named by a `$ref`, by a `discriminator.mapping` or `discriminator.defaultMapping` value, or as a union's schema for unknown values (`ADS-0011` rule 4) **MUST** exist under `components.schemas`. SDKs generate the type for unknown values like any other member, so it is part of the contract.

## Examples

### Request and response bodies

**Good**: the body and its nested object and enum are components:

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    post:
      operationId: createWebhook
      requestBody:
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/WebhookCreate"
      responses:
        "201":
          description: The webhook.
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Webhook"
components:
  schemas:
    WebhookCreate:
      type: object
      required: [url]
      properties:
        url:
          type: string
          format: uri
        target:
          $ref: "#/components/schemas/WebhookTarget"
    WebhookTarget:
      type: object
      properties:
        region:
          $ref: "#/components/schemas/WebhookRegion"
    WebhookRegion:
      type: string
      enum: [us, eu]
```

**Bad**: the request body, its `target` object, and the `region` enum are inline, so each SDK invents their names:

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    post:
      operationId: createWebhook
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required: [url]
              properties:
                url:
                  type: string
                  format: uri
                target:
                  type: object
                  properties:
                    region:
                      type: string
                      enum: [us, eu]
```

### Unions

**Good**: the union and each member are components:

```yaml
components:
  schemas:
    WebhookTarget:
      oneOf:
        - $ref: "#/components/schemas/HttpsWebhookTarget"
        - $ref: "#/components/schemas/QueueWebhookTarget"
      discriminator:
        propertyName: type
        mapping:
          https: "#/components/schemas/HttpsWebhookTarget"
          queue: "#/components/schemas/QueueWebhookTarget"
```

**Bad**: the members are inline objects:

```yaml
components:
  schemas:
    WebhookTarget:
      oneOf:
        - type: object
          properties:
            type: { type: string, const: https }
            url: { type: string, format: uri }
        - type: object
          properties:
            type: { type: string, const: queue }
            queueName: { type: string }
```

### No name needed

**Good**: scalars, a scalar array, a free-form map, and a nullable reference stay inline:

```yaml
components:
  schemas:
    Webhook:
      type: object
      properties:
        id:
          type: string
        events:
          type: array
          items:
            type: string
        metadata:
          type: object
          additionalProperties:
            type: string
        target:
          anyOf:
            - $ref: "#/components/schemas/WebhookTarget"
            - type: "null"
```

### Component names

**Good**: `Webhook`, `WebhookTarget`, `HttpsWebhookTarget`, `Ipv4Address`.

**Bad**: `webhook_target` (not PascalCase), `WebhookSchema` (`Schema` suffix), `Shared_3fa85f6c` (generated hash), `WebhookTarget2` (positional counter), `input__Webhook` (direction prefix).

## Lint Rules

The `@photon-hq/api-design-standards` Redocly plugin (`photon-ads`) enforces ADS-0015 with the following deterministic OpenAPI 3 rules. All three run at `error` severity in `photon-ads/recommended`.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0015-no-unnamed-schemas` | `error` | Reports each inline object, enum, union, union member, and intersection (rule 1) that a covered operation reaches, at the schema's location. The message names the kind and position and, when one name applies and follows rule 2, a suggested name. |
| `photon-ads/ads-0015-component-name` | `error` | Reports each reached component schema whose name is not PascalCase, ends in `Schema`, contains a hash-like hexadecimal run, or ends in a number (rule 2), once per component, at its key. |
| `photon-ads/ads-0015-no-unresolved-references` | `error` | Reports each component schema that a reached `$ref`, discriminator mapping, `defaultMapping`, or union fallback names but `components.schemas` lacks, at `#/components/schemas/<Name>`, and a union fallback that names no component schema, or that two component schemas match equally, at the fallback (rule 3). |

The rules cover every operation under `paths` and `webhooks`, including OpenAPI 3.2 `query` operations and `additionalOperations`, except operations under `/v1/internal/` followed by at least one non-empty segment, operations marked `"x-photon-documented": false` (the routed endpoints without a published definition in the unified verification document of `ADS-0012` rule 4, which `photon-ads/ads-0012-surface-boundaries` reports), and operations an `ignore` entry matches. From each covered operation they check the schemas of its parameters (an operation parameter replaces the path parameter with the same name and location), the request body, and each response's body and headers, including a media type's `itemSchema` and the headers of each part of a multipart body (`encoding`, and OpenAPI 3.2 `prefixEncoding` and `itemEncoding`, nested ones included), following local `$ref`s to path items, parameters, request bodies, responses, and headers. They then follow every local `#/components/schemas/<Name>` reference, every `discriminator.mapping` and `discriminator.defaultMapping` value, and every union fallback to the components those reach, and check each of those components once. A mapping value that is a valid component name, such as `Cat`, names that component, as OpenAPI recommends for a value that could also be a relative URI reference. A `$ref` names its schema, and the keywords beside it (OpenAPI 3.1) are checked like any other schema's. A local `$ref` to a location inside a schema is followed too, and the schema there is checked once as an unnamed `referenced subschema`. The rules reach subschemas only through JSON Schema keywords that hold schemas, so example and default payloads, `const` and `enum` values, and the values of extensions are data, and a `$ref` inside them is not followed. A `$defs` entry applies to nothing by itself, so it is checked only when a `$ref` points to it. A `Content-Type` entry in a response's or a part's headers is skipped, as OpenAPI ignores it. A `$ref` to another file counts as named and is not followed, so lint the bundled document.

A union fallback is the `unknown` member of the `x-photon-union` extension (`ADS-0011`), or the `fallback` member of `x-photon-extension`, the existing union extension that `ADS-0011` rule 2 asks to rename. A fallback of the form `#/components/schemas/<Name>` names that component. A fallback of the form `#/$defs/<Name>`, where `<Name>` holds only ASCII letters, digits, and `_`, names the definition the component was generated from: the component `<Name>`, or a component whose name ends in `_<Name>`, preferring the one whose name shares the longest prefix with the component that declares the fallback. When two candidates share that prefix equally, the rules report the fallback as ambiguous, even when a component is named `<Name>`. When none matches, they report `<Name>` as unresolved. Any other fallback, such as `#/$defs/Unknown-Value`, is reported as not a reference to a component schema: write it as `#/components/schemas/<Name>`.

Suggested names follow the schema's location: `<OperationId>Request` for a request body, `<OperationId>Response` for an operation's only success body, `<OperationId><Name>` for a parameter or header, the body's name followed by `Item` for a stream's `itemSchema`, the component name for a schema shared through `components.parameters`, `components.headers`, `components.requestBodies`, or `components.responses`, and then the parent's name followed by the PascalCase property name, `Item` for an array item, `Value` for a map value, and the PascalCase tag value for a member of a tagged union. The headers of a multipart part and a referenced subschema get no suggestion. A suggestion is a starting point: when the concept already has a name elsewhere in the contract, use that name instead.

All three rules accept rule-level `ignore` entries: `path` (a path template, or the name of a webhook, either compared without surrounding spaces or trailing slashes) with an optional `method` skips those operations, and `schema` suppresses findings inside that component schema. An entry matches an operation by the path or webhook that declares it, so a path item that `$ref`s an ignored path's item is still checked. A finding inside `components.parameters`, `components.headers`, `components.requestBodies`, or `components.responses` cannot be ignored: name the schema.

Lint cannot tell whether a name describes its concept well, or whether two contracts give the same concept the same name. Review those in API design review.

## Changelog

- **2026-12-10**: Approved and published as `ADS-0015`.
