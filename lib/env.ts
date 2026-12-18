import { z } from "zod";

// Validated once, at request-boundary boot (proxy.ts), not re-exported as
// a parsed singleton every module reads from — that would force every var
// to be eagerly present at import time. This function exists to fail loudly
// and early with one aggregated message, not to replace per-call checks.
//
// GOLDAPI_IO_API_KEY is deliberately not here: gold-api.com (keyless) is the
// primary price provider, and goldapi.io is only a fallback. Without the key
// the app runs; the fallback just fails (and is logged) when it is reached.
const envSchema = z.object({
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, {
      message: "must be a postgres/postgresql connection string",
    }),
});

export function validateEnv(): void {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid or missing environment variables:\n${issues}`);
  }
}
