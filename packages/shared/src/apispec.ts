// API specification phase: contracts drafted from the signed-off FSD (one endpoint per function, one
// contract per integration), checked against the API rules and exported as OpenAPI 3.1.
import type { FsdContent, FsdFinding } from "./fsd.js";

export const API_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type ApiMethod = (typeof API_METHODS)[number];
export const API_TYPES = ["string", "number", "integer", "boolean", "date", "date-time", "object", "array"] as const;
export type ApiType = (typeof API_TYPES)[number];

export interface ApiField {
  name: string;
  type: ApiType;
  required: boolean;
  validationId?: string; // FSD VAL-xxx
  note?: string;
}
export interface ApiError {
  status: number;
  code: string;
  message: string;
}
export interface ApiEndpoint {
  id: string; // API-001
  kind: "INTERNAL" | "INTEGRATION";
  method: ApiMethod;
  path: string;
  summary: string;
  functionIds: string[];
  intId?: string;
  roles: string[];
  request: ApiField[];
  response: ApiField[];
  errors: ApiError[];
  aiDrafted: boolean;
  confirmed: boolean;
}
export interface ApiSpecContent {
  title: string;
  fsdVersion: number;
  baseUrl: string;
  auth: string;
  endpoints: ApiEndpoint[];
}

const pad = (n: number) => String(n).padStart(3, "0");
const slug = (s: string, words = 4) =>
  s.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter((w) => w && !["the", "a", "an", "must", "should", "be", "able", "to", "can", "every", "and", "of", "for"].includes(w)).slice(0, words).join("-") || "resource";

/** FSD field types are free text ("Text, 10", "Amount", "Date of birth"); map them to OpenAPI types. */
export function apiTypeOf(fsdType: string): ApiType {
  const t = fsdType.toLowerCase();
  if (/date.?time|timestamp/.test(t)) return "date-time";
  if (/date|dob/.test(t)) return "date";
  if (/bool|yes\/no|flag|checkbox|consent/.test(t)) return "boolean";
  if (/int|count|otp|pin/.test(t)) return "integer";
  if (/num|amount|decimal|rate|percent/.test(t)) return "number";
  if (/list|multi|array/.test(t)) return "array";
  return "string";
}

const camel = (s: string) => s.replace(/[^a-zA-Z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : "")).replace(/^./, (c) => c.toLowerCase()) || "value";

export function standardErrors(validationMessage?: string): ApiError[] {
  return [
    { status: 400, code: "VALIDATION_FAILED", message: validationMessage ?? "One or more fields are not valid." },
    { status: 401, code: "UNAUTHENTICATED", message: "Sign in to continue." },
    { status: 403, code: "FORBIDDEN", message: "You do not have permission to do this." },
    { status: 500, code: "SERVER_ERROR", message: "Something went wrong. Please try again." },
  ];
}

/** First API draft from a signed-off FSD. Everything is AI-drafted until confirmed. */
export function draftApiSpec(fsd: FsdContent, fsdVersion: number, projectName: string): ApiSpecContent {
  const used = new Set<string>();
  const internal: ApiEndpoint[] = fsd.functions.map((f) => {
    let path = `/api/v1/${slug(f.title)}`;
    for (let n = 2; used.has(path); n++) path = `/api/v1/${slug(f.title)}-${n}`;
    used.add(path);
    const fields = fsd.screens.filter((s) => s.functionIds.includes(f.id)).flatMap((s) => s.fields);
    const firstMsg = fsd.validations.find((v) => fields.some((x) => x.validationId === v.id))?.message;
    return {
      id: "",
      kind: "INTERNAL" as const,
      method: "POST" as const,
      path,
      summary: f.title,
      functionIds: [f.id],
      roles: [...f.roles],
      request: fields.map((x) => ({ name: camel(x.name), type: apiTypeOf(x.type), required: x.mandatory, ...(x.validationId ? { validationId: x.validationId } : {}) })),
      response: [{ name: "id", type: "string" as const, required: true }, { name: "status", type: "string" as const, required: true }],
      errors: standardErrors(firstMsg),
      aiDrafted: true,
      confirmed: false,
    };
  });
  const integrations: ApiEndpoint[] = fsd.integrations.map((i) => {
    let path = `/integrations/${slug(i.system, 3)}`;
    for (let n = 2; used.has(path); n++) path = `/integrations/${slug(i.system, 3)}-${n}`;
    used.add(path);
    return {
    id: "",
    kind: "INTEGRATION" as const,
    method: "POST" as const,
    path,
    summary: `${i.system}: ${i.purpose}`,
    functionIds: [],
    intId: i.id,
    roles: ["System"],
    request: [{ name: "payload", type: "object" as const, required: true, note: i.data }],
    response: [{ name: "reference", type: "string" as const, required: true }],
    errors: [
      { status: 400, code: "VALIDATION_FAILED", message: "The request to the partner system is not valid." },
      { status: 502, code: "PARTNER_ERROR", message: `${i.system} returned an error. ${i.fallback}` },
      { status: 504, code: "PARTNER_TIMEOUT", message: `${i.system} did not respond in time. ${i.fallback}` },
    ],
    aiDrafted: true,
    confirmed: false,
    };
  });
  const endpoints = [...internal, ...integrations].map((e, i) => ({ ...e, id: `API-${pad(i + 1)}` }));
  return { title: `${projectName} API`, fsdVersion, baseUrl: "https://api.example.com", auth: "Bearer token (OAuth 2.0 / OIDC); roles checked on the server", endpoints };
}

export const API_RULES: { id: string; level: "BLOCK" | "WARN"; title: string }[] = [
  { id: "API-G01", level: "BLOCK", title: "Contracts validate as OpenAPI 3.1" },
  { id: "API-G02", level: "BLOCK", title: "Every FSD function is served by an endpoint" },
  { id: "API-G03", level: "BLOCK", title: "Every endpoint names the roles allowed to call it" },
  { id: "API-G04", level: "BLOCK", title: "Every endpoint defines its error responses (400, 401/403, 5xx)" },
  { id: "API-G05", level: "BLOCK", title: "Every FSD integration has a contract" },
  { id: "API-G06", level: "BLOCK", title: "AI-drafted endpoints are confirmed" },
  { id: "API-G07", level: "WARN", title: "Request fields point to existing FSD validations" },
];

/** Structural problems that would stop the spec validating as OpenAPI 3.1. */
export function contractProblems(e: ApiEndpoint): string[] {
  const p: string[] = [];
  if (!/^\/[A-Za-z0-9\-._~/{}]*$/.test(e.path)) p.push("path must start with / and use URL-safe characters");
  if ((e.path.match(/{/g) ?? []).length !== (e.path.match(/}/g) ?? []).length) p.push("unbalanced { } in path");
  if (!API_METHODS.includes(e.method)) p.push(`unknown method ${e.method}`);
  if (!e.response.length) p.push("no response fields");
  const names = [...e.request, ...e.response].map((f) => f.name);
  if ([...e.request, ...e.response].some((f) => !API_TYPES.includes(f.type))) p.push("unknown field type");
  if (e.request.length !== new Set(e.request.map((f) => f.name)).size) p.push("duplicate request field");
  if (names.some((n) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n))) p.push("field names must be identifiers");
  if ((e.method === "GET" || e.method === "DELETE") && e.request.length && !e.path.includes("{")) p.push("GET/DELETE cannot take a body; use path or query parameters");
  return p;
}

export function runApiRuleChecks(c: ApiSpecContent, fsd: Pick<FsdContent, "functions" | "integrations" | "validations">): FsdFinding[] {
  const out: FsdFinding[] = [];
  const add = (ruleId: string, detail: string, refs: string[]) => {
    const r = API_RULES.find((x) => x.id === ruleId)!;
    if (refs.length) out.push({ ruleId, level: r.level, title: r.title, detail, refs });
  };
  const keys = c.endpoints.map((e) => `${e.method} ${e.path}`);
  add("API-G01", "Endpoints that would not validate", [
    ...c.endpoints.filter((e) => contractProblems(e).length).map((e) => `${e.id} (${contractProblems(e)[0]})`),
    ...c.endpoints.filter((e, i) => keys.indexOf(`${e.method} ${e.path}`) !== i).map((e) => `${e.id} (duplicate ${e.method} ${e.path})`),
  ]);
  const served = new Set(c.endpoints.flatMap((e) => e.functionIds));
  add("API-G02", "Functions with no endpoint", fsd.functions.filter((f) => !f.technical && !served.has(f.id)).map((f) => f.id));
  add("API-G03", "Endpoints with no roles", c.endpoints.filter((e) => !e.roles.length).map((e) => e.id));
  add("API-G04", "Endpoints missing error responses", c.endpoints.filter((e) => {
    const s = e.errors.map((x) => x.status);
    const ok = s.includes(400) && (e.kind === "INTEGRATION" || s.includes(401) || s.includes(403)) && s.some((x) => x >= 500) && e.errors.every((x) => x.code.trim() && x.message.trim());
    return !ok;
  }).map((e) => e.id));
  const contracted = new Set(c.endpoints.map((e) => e.intId).filter(Boolean));
  add("API-G05", "Integrations with no contract", fsd.integrations.filter((i) => !contracted.has(i.id)).map((i) => i.id));
  add("API-G06", "Endpoints not yet confirmed", c.endpoints.filter((e) => e.aiDrafted && !e.confirmed).map((e) => e.id));
  const valIds = new Set(fsd.validations.map((v) => v.id));
  add("API-G07", "Fields pointing to a missing validation", c.endpoints.flatMap((e) => e.request.filter((f) => f.validationId && !valIds.has(f.validationId)).map((f) => `${e.id}:${f.name}`)));
  return out;
}

const schemaOf = (f: ApiField) =>
  f.type === "date" ? { type: "string", format: "date" } : f.type === "date-time" ? { type: "string", format: "date-time" } : f.type === "array" ? { type: "array", items: { type: "string" } } : { type: f.type };
const objectOf = (fields: ApiField[]) => ({
  type: "object",
  properties: Object.fromEntries(fields.map((f) => [f.name, { ...schemaOf(f), ...(f.note || f.validationId ? { description: [f.note, f.validationId].filter(Boolean).join(" · ") } : {}) }])),
  ...(fields.some((f) => f.required) ? { required: fields.filter((f) => f.required).map((f) => f.name) } : {}),
});

/** The spec as an OpenAPI 3.1 document. */
export function toOpenApi(c: ApiSpecContent, version: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const e of c.endpoints) {
    const params = [...e.path.matchAll(/{([^}]+)}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    const hasBody = e.request.length > 0 && e.method !== "GET" && e.method !== "DELETE";
    (paths[e.path] ??= {})[e.method.toLowerCase()] = {
      operationId: e.id.replace("-", ""),
      summary: e.summary,
      tags: [e.kind === "INTEGRATION" ? "Integrations" : "Application"],
      description: [e.functionIds.length ? `Implements ${e.functionIds.join(", ")}.` : "", e.intId ? `Contract for ${e.intId}.` : "", `Roles: ${e.roles.join(", ") || "none"}.`].filter(Boolean).join(" "),
      "x-krama-id": e.id,
      "x-roles": e.roles,
      ...(params.length ? { parameters: params } : {}),
      ...(hasBody ? { requestBody: { required: true, content: { "application/json": { schema: objectOf(e.request) } } } } : {}),
      responses: {
        "200": { description: "Success", content: { "application/json": { schema: objectOf(e.response) } } },
        ...Object.fromEntries(e.errors.map((x) => [String(x.status), { description: x.message, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" }, example: { code: x.code, message: x.message } } } }])),
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: c.title, version, description: `Generated by Krama from FSD v${c.fsdVersion}. ${c.auth}` },
    servers: [{ url: c.baseUrl }],
    security: [{ bearerAuth: [] }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
      schemas: { Error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } }, required: ["code", "message"] } },
    },
  };
}
