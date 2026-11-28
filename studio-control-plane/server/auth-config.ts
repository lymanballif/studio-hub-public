import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

export function authConfiguration(options: {
  baseURL?: string;
  authSecret?: string;
  dbPath: string;
  production: boolean;
}) {
  const suppliedURL = options.baseURL ?? process.env.RADISH_BASE_URL;
  if (options.production && !suppliedURL)
    throw new Error("Production requires an explicit HTTPS RADISH_BASE_URL");
  const url = new URL(suppliedURL ?? "http://127.0.0.1:5187");
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw new Error(
      "RADISH_BASE_URL must be one exact origin, without a path, credentials, query, or fragment",
    );
  if (options.production && url.protocol !== "https:")
    throw new Error("Production RADISH_BASE_URL must use HTTPS");
  if (
    !options.production &&
    url.protocol !== "https:" &&
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  )
    throw new Error("HTTP authentication is permitted only on loopback");
  let secret = options.authSecret ?? process.env.RADISH_AUTH_SECRET;
  const secretPath = resolve(
    dirname(
      options.dbPath === ":memory:"
        ? resolve("data/studio.sqlite")
        : options.dbPath,
    ),
    "auth-secret",
  );
  if (!secret) {
    if (options.production)
      throw new Error(
        "Production requires RADISH_AUTH_SECRET with at least 32 characters",
      );
    if (options.dbPath === ":memory:")
      secret = randomBytes(48).toString("base64url");
    else {
      mkdirSync(dirname(secretPath), { recursive: true });
      if (!existsSync(secretPath)) {
        try {
          writeFileSync(secretPath, randomBytes(48).toString("base64url"), {
            mode: 0o600,
            flag: "wx",
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      }
      chmodSync(secretPath, 0o600);
      secret = readFileSync(secretPath, "utf8").trim();
    }
  }
  if (secret.length < 32)
    throw new Error("RADISH_AUTH_SECRET must contain at least 32 characters");
  return {
    baseURL: url.origin,
    secret,
    secretPath,
    secure: options.production || url.protocol === "https:",
  };
}
