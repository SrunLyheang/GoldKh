import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validateEnv } from "./env";

describe("validateEnv", () => {
  const original = { ...process.env };
  const valid = {
    DATABASE_URL: "postgres://user:pass@host/db",
    GOLDAPI_IO_API_KEY: "goldapi-abc123",
  };

  beforeEach(() => {
    Object.assign(process.env, valid);
  });

  afterEach(() => {
    process.env = { ...original };
  });

  it("passes when every var is present and well-formed", () => {
    expect(() => validateEnv()).not.toThrow();
  });

  it("throws when DATABASE_URL is missing", () => {
    delete process.env.DATABASE_URL;
    expect(() => validateEnv()).toThrow("DATABASE_URL");
  });

  it("throws when DATABASE_URL isn't a postgres connection string", () => {
    process.env.DATABASE_URL = "mysql://user:pass@host/db";
    expect(() => validateEnv()).toThrow("DATABASE_URL");
  });

  // goldapi.io is only the fallback provider; gold-api.com needs no key.
  it("passes when GOLDAPI_IO_API_KEY is missing or empty", () => {
    delete process.env.GOLDAPI_IO_API_KEY;
    expect(() => validateEnv()).not.toThrow();
    process.env.GOLDAPI_IO_API_KEY = "";
    expect(() => validateEnv()).not.toThrow();
  });

  it("lists the invalid var in one aggregated error", () => {
    delete process.env.DATABASE_URL;
    try {
      validateEnv();
      expect.unreachable();
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain("Invalid or missing environment variables");
      expect(message).toContain("DATABASE_URL");
    }
  });
});
