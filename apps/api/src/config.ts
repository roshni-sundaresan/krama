import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((v) => v === "true" || v === "1");

const EnvSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(4000),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1),

  API_JWT_SECRET: z.string().min(16, "API_JWT_SECRET must be at least 16 chars"),
  API_JWT_TTL: z.string().default("8h"),
  /** Enables POST /auth/dev-login (mock login). Never enable in production. */
  AUTH_DEV_LOGIN: bool,
  DEFAULT_TENANT_SLUG: z.string().default("idealake"),
  /** Extra email domains accepted by dev login only (for local testing). Empty: @idealake.com only. */
  DEV_EXTRA_EMAIL_DOMAINS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((d) => d.trim().toLowerCase()).filter(Boolean)),
  /** Upload limits (FSD VAL-UPL-02). */
  MAX_UPLOAD_MB: z.coerce.number().default(25),
  MAX_PROJECT_ZIP_MB: z.coerce.number().default(200),
  /** Largest JSON body the API accepts (AI run events carry whole requirement sets, BRDs and FSDs). */
  API_BODY_LIMIT: z.string().default("1gb"),
  /** Optional ClamAV daemon for upload scanning (BRD-DG-01). Without it, a built-in signature check runs. */
  CLAMAV_HOST: z.string().optional(),
  CLAMAV_PORT: z.coerce.number().default(3310),
  /** Optional token for reading private GitHub repositories in the optional project check. */
  GITHUB_TOKEN: z.string().optional(),
  /** "Connect your account" sign-in for repositories: a GitHub OAuth app and a Microsoft (Entra) app for Azure DevOps. */
  GITHUB_OAUTH_CLIENT_ID: z.string().optional(),
  GITHUB_OAUTH_CLIENT_SECRET: z.string().optional(),
  AZURE_OAUTH_CLIENT_ID: z.string().optional(),
  AZURE_OAUTH_CLIENT_SECRET: z.string().optional(),
  AZURE_OAUTH_TENANT: z.string().default("organizations"),
  /** The Krama GitHub App (team-wide pushes without personal tokens). The private key is the PEM text, newlines written as \n. */
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_SLUG: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),

  /** Entra ID token exchange (POST /auth/entra/exchange). */
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),

  /**
   * Outgoing email (access-rights alerts). "graph": Microsoft Graph sendMail from MAIL_FROM with the Entra app
   * (needs the Mail.Send application permission); "smtp": any SMTP relay; "log": write to the API log only.
   */
  MAIL_DRIVER: z.enum(["graph", "smtp", "log"]).default("log"),
  MAIL_FROM: z.string().optional(),
  /** Client secret for Graph; defaults to AUTH_MICROSOFT_ENTRA_ID_SECRET (same Entra app). */
  MAIL_GRAPH_CLIENT_SECRET: z.string().optional(),
  AUTH_MICROSOFT_ENTRA_ID_SECRET: z.string().optional(),
  AUTH_MICROSOFT_ENTRA_ID_ID: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_SECURE: bool,
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  /** Roles whose grant or removal triggers an email to the person and to every Super Admin. */
  NOTIFY_ADMIN_ROLES: z
    .string()
    .default("SuperAdmin,TechArchitect")
    .transform((v) => v.split(",").map((r) => r.trim()).filter(Boolean)),
  /** Link used in emails. */
  APP_URL: z.string().default("http://localhost:3000"),

  /** Encrypts personal AI API keys at rest. Falls back to API_JWT_SECRET; set its own value in production. */
  AI_KEY_SECRET: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(16, "AI_KEY_SECRET must be at least 16 chars").optional()),

  /** Shared secret for worker → API callbacks. */
  INTERNAL_API_TOKEN: z.string().min(16, "INTERNAL_API_TOKEN must be at least 16 chars"),

  TEMPORAL_ADDRESS: z.string().default("localhost:7233"),
  TEMPORAL_NAMESPACE: z.string().default("default"),

  /** "s3" (MinIO / S3) or "local" (filesystem, dev only). */
  STORAGE_DRIVER: z.enum(["s3", "local"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default(".data/uploads"),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default("ap-south-1"),
  S3_BUCKET: z.string().default("krama-sources"),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool,

  /** "mock" (canned meetings) or "http" (real iDhi API — TODO). */
  IDHI_MODE: z.enum(["mock", "http"]).default("mock"),
  IDHI_BASE_URL: z.string().optional(),
  IDHI_API_KEY: z.string().optional(),
});

export type AppConfig = z.infer<typeof EnvSchema>;

let cached: AppConfig | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (!cached) {
    const parsed = EnvSchema.safeParse(env);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
      throw new Error(`Invalid API configuration:\n${issues}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** For tests. */
export function resetConfig(): void {
  cached = undefined;
}

export const APP_CONFIG = Symbol("APP_CONFIG");
