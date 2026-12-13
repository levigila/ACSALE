import { describe, expect, it, vi } from "vitest";
import { resolveRuntimeConfig } from "./config.mjs";

const renderEnvironment = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://render.internal/acsale",
  SESSION_SECRET: "a-secure-session-secret-with-more-than-32-characters",
  ADMIN_USERNAME: "admin",
  ADMIN_PASSWORD: "generated-secret-with-more-than-16-characters",
  RENDER_EXTERNAL_HOSTNAME: "acsale-example.onrender.com"
};

describe("automatic Render configuration", () => {
  it("derives the HTTPS origin and hashes a generated password without logging it", async () => {
    const hashPassword = vi.fn(async () => "$2b$12$" + "a".repeat(53));
    const config = await resolveRuntimeConfig(renderEnvironment, hashPassword);
    expect(config.publicOrigin).toBe("https://acsale-example.onrender.com");
    expect(config.username).toBe("admin");
    expect(config.passwordHash).toBe("$2b$12$" + "a".repeat(53));
    expect(config.production).toBe(true);
    expect(hashPassword).toHaveBeenCalledWith(renderEnvironment.ADMIN_PASSWORD, 12);
  });

  it("accepts a manually supplied bcrypt hash without exposing a plain password", async () => {
    const hashPassword = vi.fn();
    const config = await resolveRuntimeConfig({
      NODE_ENV: "production",
      DATABASE_URL: renderEnvironment.DATABASE_URL,
      SESSION_SECRET: renderEnvironment.SESSION_SECRET,
      ADMIN_USERNAME: "admin",
      ADMIN_PASSWORD_HASH: "$2b$12$" + "b".repeat(53),
      PUBLIC_ORIGIN: "https://acsale.example"
    }, hashPassword);
    expect(config.publicOrigin).toBe("https://acsale.example");
    expect(hashPassword).not.toHaveBeenCalled();
  });

  it("rejects weak, conflicting, or incomplete configuration", async () => {
    const hashPassword = vi.fn();
    await expect(resolveRuntimeConfig({ ...renderEnvironment, ADMIN_PASSWORD: "short" }, hashPassword)).rejects.toThrow("16 e 72 bytes");
    await expect(resolveRuntimeConfig({ ...renderEnvironment, ADMIN_PASSWORD_HASH: "$2b$12$" + "a".repeat(53) }, hashPassword)).rejects.toThrow("Configure apenas");
    await expect(resolveRuntimeConfig({ ...renderEnvironment, RENDER_EXTERNAL_HOSTNAME: undefined, PUBLIC_ORIGIN: undefined }, hashPassword)).rejects.toThrow("Configuração incompleta");
    await expect(resolveRuntimeConfig({ ...renderEnvironment, PUBLIC_ORIGIN: "http://acsale.example" }, hashPassword)).rejects.toThrow("HTTPS");
    expect(hashPassword).not.toHaveBeenCalled();
  });
});
