import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { endpoints, origin } from "../dist/http.js";

// The runtime table identifies the only operations this package calls. Both
// verbs matter here: GET /markets is public API surface for the participant,
// while POST /markets is a different operation outside this package.
const annotations = new Set([
  "description",
  "summary",
  "example",
  "examples",
  "title",
  "externalDocs",
  "tags",
]);
const namedMaps = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "headers",
  "content",
  "mapping",
  "dependentSchemas",
  "dependentRequired",
  "responses",
]);

function canonical(value, document, namedMap = false, active = new Set()) {
  if (Array.isArray(value))
    return value.map((v) => canonical(v, document, false, active));
  if (value === null || typeof value !== "object") return value;
  let entries = Object.entries(value);
  if (!namedMap && value.$ref !== undefined) {
    const ref = value.$ref;
    assert.ok(
      typeof ref === "string" && ref.startsWith("#/") && !active.has(ref),
      "Unsupported or circular OpenAPI reference: " + ref,
    );
    const target = ref
      .slice(2)
      .split("/")
      .reduce(
        (obj, part) => obj?.[part.replaceAll("~1", "/").replaceAll("~0", "~")],
        document,
      );
    assert.ok(target, "Missing OpenAPI reference: " + ref);
    const next = new Set(active).add(ref);
    const resolved = canonical(target, document, false, next);
    entries = [
      ...Object.entries(resolved),
      ...entries.filter(([key]) => key !== "$ref"),
    ];
  }
  return Object.fromEntries(
    entries
      .filter(([key]) => namedMap || !annotations.has(key))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => {
        const normalized = canonical(
          item,
          document,
          !namedMap && namedMaps.has(key),
          active,
        );
        if (
          !namedMap &&
          ["required", "enum"].includes(key) &&
          Array.isArray(normalized)
        )
          normalized.sort();
        return [key, normalized];
      }),
  );
}

function project(document) {
  const operations = {};
  for (const [method, template, authenticated] of Object.values(endpoints)) {
    const path = template.replace("{id}", "{marketId}");
    const pathItem = document.paths?.[path];
    const op = pathItem?.[method.toLowerCase()];
    assert.ok(
      op?.operationId && op.responses,
      "Missing operation: " + method + " " + path,
    );
    assert.ok(
      !Object.hasOwn(operations, op.operationId),
      "Duplicate operation ID: " + op.operationId,
    );
    const operation = {
      ...op,
      method,
      path,
      security: op.security ?? document.security ?? [],
    };
    const parameters = [
      ...(pathItem.parameters ?? []),
      ...(op.parameters ?? []),
    ].map((p) => canonical(p, document));
    // Operation parameters may override a path parameter with the same name and location.
    const byName = new Map(parameters.map((p) => [p.in + ":" + p.name, p]));
    operation.parameters = [...byName.keys()]
      .sort()
      .map((key) => byName.get(key));
    if (authenticated)
      assert.ok(
        operation.security.some((requirement) =>
          Object.hasOwn(requirement, "bearerAuth"),
        ),
        "Participant bearer auth missing: " + method + " " + path,
      );
    operation.securitySchemes = {};
    for (const requirement of operation.security) {
      for (const name of Object.keys(requirement)) {
        const scheme = document.components?.securitySchemes?.[name];
        assert.ok(scheme, "Missing security scheme: " + name);
        operation.securitySchemes[name] = scheme;
      }
    }
    operations[op.operationId] = canonical(operation, document);
  }
  return Object.fromEntries(
    Object.entries(operations).sort(([a], [b]) => a.localeCompare(b, "en")),
  );
}

async function readLive(path) {
  const res = await fetch(origin + path, {
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(path + " returned HTTP " + res.status);
  return res.json();
}

const [command, file, ...extra] = process.argv.slice(2);
assert.ok(
  ["update", "check"].includes(command) && !extra.length,
  "Usage: contract.mjs check|update [openapi.json]",
);
const document = file
  ? JSON.parse(await readFile(file, "utf8"))
  : await readLive("/openapi.json");
const operations = project(document);
const lock = Object.fromEntries(
  Object.entries(operations).map(([id, op]) => [
    id,
    {
      method: op.method,
      path: op.path,
      sha256: createHash("sha256").update(JSON.stringify(op)).digest("hex"),
    },
  ]),
);
const snapshotFile = new URL(
  "../contract/openapi.allowlist.json",
  import.meta.url,
);
const lockFile = new URL("../contract/lock.json", import.meta.url);
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const health = file ? null : await readLive("/health");
if (health)
  assert.ok(
    health.status === "ok" &&
      health.service === "rish-api" &&
      typeof health.version === "string",
    "Unexpected Rish health response",
  );

if (command === "update") {
  await writeFile(snapshotFile, json(operations));
  await writeFile(
    lockFile,
    json({
      tested_against: {
        openapi_info_version: document.info.version,
        health_version: health?.version ?? null,
      },
      operations: lock,
    }),
  );
} else {
  const saved = JSON.parse(await readFile(snapshotFile, "utf8"));
  const previous = JSON.parse(await readFile(lockFile, "utf8"));
  const ids = new Set([
    ...Object.keys(saved),
    ...Object.keys(previous.operations),
    ...Object.keys(operations),
  ]);
  const changed = [...ids].filter(
    (id) =>
      JSON.stringify(saved[id]) !== JSON.stringify(operations[id]) ||
      JSON.stringify(previous.operations[id]) !== JSON.stringify(lock[id]),
  );
  if (changed.length)
    throw new Error(
      "OpenAPI contract drift: " +
        changed.join(", ") +
        ". Review the API change before updating the snapshot.",
    );
}
console.log(
  Object.keys(operations).length +
    " participant and support operations " +
    (command === "update" ? "recorded" : "matched") +
    " (OpenAPI " +
    document.info.version +
    (health ? ", API " + health.version : ", offline") +
    ").",
);
