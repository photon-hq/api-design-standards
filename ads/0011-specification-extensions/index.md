---
title: "ADS-0011: Specification Extensions"
sidebarTitle: "ADS-0011 · Extensions"
description: "When OpenAPI has a field for a fact, the contract uses the field. A Photon extension starts with x-photon- and is named for what it describes."
ads: "0011"
updated: "2026-12-07"
---

# ADS-0011: Specification Extensions

- **Updated**: 2026-12-07

Code generators, documentation renderers, and linters understand the fields that OpenAPI defines. A specification extension is understood only by the tools that know it. A fact that a contract states only in an extension is lost to every other tool. An extension with a generic or unprefixed name cannot be traced to its definition, and it cannot be kept apart from another tool's extension with the same name. This standard defines when a contract uses an OpenAPI field instead of an extension, how Photon names its own extensions, and which tool extensions a contract may use. It is part of Photon API Design Standards and uses the keywords **MUST**, **MUST NOT**, and **MAY** as described in RFC 2119.

## References

- [OpenAPI Specification 3.1.1, Section 4.9: Specification Extensions](https://spec.openapis.org/oas/v3.1.1.html#specification-extensions) defines extensions as fields whose names begin with `x-`, reserves `x-oai-` and `x-oas-` for the OpenAPI Initiative, and makes support for any one extension optional.
- [OpenAPI Specification 3.1.1, Section 4.8.25: Discriminator Object](https://spec.openapis.org/oas/v3.1.1.html#discriminator-object) names the property that holds the discriminating value (`propertyName`) and maps its values to schemas (`mapping`).
- [OpenAPI Specification 3.1.1, Section 4.8.30: Security Requirement Object](https://spec.openapis.org/oas/v3.1.1.html#security-requirement-object) lists the scopes an operation requires for `oauth2` and `openIdConnect` schemes, and lets the array list the required role names for other scheme types.
- [OpenAPI Specification 3.1.1, Section 4.8.24.4.3: Annotated Enumerations](https://spec.openapis.org/oas/v3.1.1.html#annotated-enumerations) states that the `enum` keyword cannot carry a description for each value, and leaves support for a `oneOf` or `anyOf` of `const` subschemas to each implementation.
- [OpenAPI Specification 3.2.0, Section 4.25: Discriminator Object](https://spec.openapis.org/oas/v3.2.0.html#discriminator-object) adds `defaultMapping`, the schema for a payload whose discriminating property is missing or has a value with no mapping.
- [OpenAPI Initiative Extensions Registry](https://spec.openapis.org/registry/extension/) lists extensions with what each one describes, such as `x-codeSamples` and the `x-oai-` extensions that carry OpenAPI 3.2 fields to earlier versions.
- [OpenAPI Initiative Namespace Registry](https://spec.openapis.org/registry/namespace/) lets the creator of a set of extensions register a prefix of the form `x-{namespace}-`, so that new extensions do not collide with those of others.
- Vendors put their own prefix on their extensions and name each one for what it describes:
  - [Microsoft AutoRest extensions](https://github.com/Azure/autorest/blob/main/docs/extensions/readme.md) include `x-ms-enum` (more information about an enum) and `x-ms-pageable` (paging through lists).
  - [Google Cloud Endpoints OpenAPI extensions](https://docs.cloud.google.com/endpoints/docs/openapi/openapi-extensions) include `x-google-backend`, which sets how requests are routed to a backend.
  - [Amazon API Gateway: x-amazon-apigateway-integration object](https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-swagger-extensions-integration.html) describes the backend integration of an operation.

## Normative Rules

### 1. Use the OpenAPI field when one exists

When OpenAPI has a field for a fact, the contract **MUST** state the fact in that field. An extension **MAY** add only what the field cannot express.

- The property that tells the schemas of a `oneOf` or `anyOf` apart goes in `discriminator` (`propertyName`, and `mapping` where needed). An extension **MUST NOT** be the only place that names it (rule 4).
- Deprecation goes in `deprecated` on the operation, parameter, header, or schema.
- The permissions an operation needs go in its security requirement. An `oauth2` or `openIdConnect` requirement lists scopes, and OpenAPI 3.1 lets a requirement for another scheme type list role names. An extension **MUST NOT** be the only place that states them.
- The `enum` keyword cannot carry a description for each value, so a schema that lists its values in `enum` puts their descriptions in `x-enumDescriptions` (rule 3). A schema that lists its values as `oneOf` or `anyOf` subschemas, each with `const` and `description`, already states them in OpenAPI and needs no extension.
- OpenAPI has no field for the behavior marks of an operation, so these marks go in `x-photon-behavior` (ADS-0009).

### 2. Photon extensions start with `x-photon-` and are named for what they describe

- An extension that Photon defines **MUST** start with `x-photon-`, in lowercase.
- Its name **MUST** say what it describes, such as `x-photon-resource` (ADS-0007), `x-photon-behavior` (ADS-0009), and `x-photon-mcp`.
- It **MUST NOT** use a generic name that does not say what it describes, such as `x-photon-extension`, `x-photon-metadata`, or `x-photon-data`. The Lint Rules section lists the generic names that lint rejects.
- The structure and meaning of each Photon extension **MUST** be defined in a standard.

The prefix keeps Photon's extensions apart from the extensions of other tools, and it tells a reader where to find the definition. Microsoft, Google, and Amazon name their extensions the same way (see References).

### 3. Tool extensions keep their names

An extension that a widely used tool defines keeps its name when a contract uses it with the same structure and meaning.

- A contract **MUST NOT** use a tool's extension name with another structure or meaning.
- A contract **MUST NOT** copy a tool's extension under `x-photon-`, such as `x-photon-enumDescriptions`.
- A contract **MAY** use only the tool extensions in the reviewed list below. Adding a tool extension to the list is a change to this standard.

| Extension | Structure and meaning |
| --- | --- |
| `x-enumDescriptions` | On a schema with `enum`: a map from each enum value to its description, which API reference renderers show next to the value. |

### 4. Union extensions keep the discriminating property in OpenAPI

When an extension on a `oneOf` or `anyOf` schema names the union's discriminating property, for example with an object value that has a `discriminator` member, the schema **MUST** declare OpenAPI's `discriminator` with the same `propertyName`.

- The extension **MAY** repeat the discriminating property. Beyond that, it **MAY** add only what OpenAPI 3.1 cannot express, such as the schema for unknown values and the values reserved for later.
- OpenAPI 3.2 adds `discriminator.defaultMapping` for a payload whose discriminating value is missing or has no mapping. When a contract moves to OpenAPI 3.2, the schema for unknown values **MUST** move to `defaultMapping`.

### 5. Existing extensions

A contract **MAY** keep an existing extension that breaks these rules with an `ignore` entry for its path, path and method, or component schema. Each such entry **MUST** give a `reason`. An `ignore` entry cannot match an extension anywhere else, such as under `info` or `components.parameters`, so such an extension **MUST** be renamed or removed before the contract adopts ADS-0011.

## Examples

### OpenAPI fields first

**Good**: role names in the security requirement, `deprecated` on the parameter, and enum descriptions in `x-enumDescriptions`:

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    get:
      operationId: listWebhooks
      security:
        - bearerAuth: [webhooks.read]
      parameters:
        - name: state
          in: query
          deprecated: true
          schema:
            type: string
            enum: [active, paused]
            x-enumDescriptions:
              active: The webhook receives events.
              paused: The webhook receives no events until it is resumed.
```

**Bad**: the same facts only in extensions, with a generic Photon name and an unprefixed name:

```yaml
paths:
  /v1/projects/{projectId}/webhooks:
    get:
      operationId: listWebhooks
      x-required-roles: [webhooks.read]
      parameters:
        - name: state
          in: query
          x-deprecated: true
          schema:
            type: string
            enum: [active, paused]
            x-photon-metadata:
              active: The webhook receives events.
              paused: The webhook receives no events until it is resumed.
```

### Extension names

**Good**: a Photon extension named for what it describes:

```yaml
components:
  schemas:
    Webhook:
      type: object
      x-photon-resource:
        type: webhooks.webhook
```

**Bad**: a Photon extension with an uppercase prefix, and an unprefixed extension:

```yaml
components:
  schemas:
    Webhook:
      type: object
      X-Photon-Resource:
        type: webhooks.webhook
      x-internal: true
```

### Union discriminator

**Good**: the union declares `discriminator`, and the extension adds only the schema for unknown values:

```yaml
components:
  schemas:
    WebhookTarget:
      oneOf:
        - $ref: "#/components/schemas/HttpsWebhookTarget"
        - $ref: "#/components/schemas/UnknownWebhookTarget"
      discriminator:
        propertyName: type
        mapping:
          https: "#/components/schemas/HttpsWebhookTarget"
      x-photon-union:
        discriminator: type
        unknown: "#/components/schemas/UnknownWebhookTarget"
```

**Bad**: the extension names the discriminating property, and the union declares no `discriminator`:

```yaml
components:
  schemas:
    WebhookTarget:
      oneOf:
        - $ref: "#/components/schemas/HttpsWebhookTarget"
        - $ref: "#/components/schemas/UnknownWebhookTarget"
      x-photon-union:
        discriminator: type
        unknown: "#/components/schemas/UnknownWebhookTarget"
```

## Lint Rules

The `@photon-hq/api-design-standards` Redocly plugin (`photon-ads`) enforces ADS-0011 with the following deterministic OpenAPI 3 rules. Both rules run at `error` severity in `photon-ads/recommended`. They check the keys of every OpenAPI object that allows specification extensions, at any depth, including schemas and the fields beside a `$ref`. A key that starts with `x-` in any letter case counts as an extension. The keys of maps that the API author names are not extensions: schema property names, header names, paths, response codes, media types, component names, webhook names, `discriminator.mapping`, OAuth `scopes`, and server `variables`. The rules do not look inside example payloads (an `example` value, the items of a schema's `examples`, or the `value` of an Example Object), inside `default`, `const`, and `enum` values, or inside the value of an extension. The name rule still checks the extensions of each Example Object under `examples`, and the union rule reads the `discriminator` member of an extension value (rule 4). Both rules support declarative rule-level `ignore` entries: `path` and optional `method` for an extension under `paths`, and `schema` for an extension under `components.schemas`.

| Rule ID | Default Severity | What it enforces |
| --- | --- | --- |
| `photon-ads/ads-0011-extension-name` | `error` | Rejects an extension that starts with `x-` in any letter case but not with the lowercase `x-photon-`, unless it is on the reviewed list (`x-enumDescriptions`, spelled exactly). Also rejects the bare prefix `x-photon-` and the generic names `x-photon-extension`, `x-photon-extensions`, `x-photon-ext`, `x-photon-meta`, `x-photon-metadata`, `x-photon-data`, `x-photon-info`, `x-photon-custom`, `x-photon-config`, `x-photon-options`, `x-photon-extra`, and `x-photon-misc` in any letter case. |
| `photon-ads/ads-0011-union-discriminator` | `error` | Rejects a schema with `oneOf` or `anyOf` that has an `x-photon-` extension whose value is an object with a string `discriminator` member, when the schema declares no OpenAPI `discriminator` or its `propertyName` differs. For an extension beside a `$ref`, the rule reads the union and `discriminator` from the fields beside the `$ref`, from the fields beside each `$ref` it follows, and from the referenced schema. |

The reviewed list in rule 3 holds one tool extension: [`x-enumDescriptions`, defined by Redocly](https://redocly.com/docs/platform/content/api-docs/openapi-extensions/x-enum-descriptions) as a map from each enum value to its description.

Lint cannot tell whether OpenAPI has a field for the fact that an extension states (rule 1), whether a standard defines a Photon extension (rule 2), or whether a tool extension keeps the tool's structure and meaning (rule 3).

## Changelog

- **2026-12-07**: Approved and published as `ADS-0011`.
