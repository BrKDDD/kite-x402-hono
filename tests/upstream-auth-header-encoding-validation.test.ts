import { expect, test } from "bun:test";
import {
  checkConfig,
  formatConfigPreflight,
  loadConfig,
} from "../src/index.js";

const env = {
  PAY_TO: "0x1234567890123456789012345678901234567890",
  UPSTREAM_URL: "https://upstream.example",
  KITE_NETWORK: "testnet",
};

/**
 * Credentials containing non-ASCII characters cannot be represented in an HTTP
 * header value, so configuration loading must reject them. The preflight report
 * must also avoid echoing the rejected credential in either its formatted text
 * or its serialized form.
 */
test.each(["private‘fixture", "private—fixture", "private😀fixture"])(
  "configuration rejects a credential that cannot be sent in an HTTP header",
  (credential) => {
    const configEnv = { ...env, UPSTREAM_AUTH_VALUE: credential };
    expect(() => loadConfig(configEnv)).toThrow(
      "UPSTREAM_AUTH_VALUE contains invalid characters",
    );
    const report = checkConfig(configEnv);
    expect(report.ok).toBe(false);
    expect(report.errors.map((error) => error.field)).toEqual([
      "UPSTREAM_AUTH_VALUE",
    ]);
    expect(formatConfigPreflight(report)).not.toContain(credential);
    expect(JSON.stringify(report)).not.toContain(credential);
  },
);

/**
 * Valid HTTP header values, including Basic credentials and Latin-1 text, must
 * be preserved exactly as configured when passed through the Headers API.
 */
test.each(["Basic dGVzdDpmaXh0dXJl", "café"])(
  "preserves each valid existing HTTP header value",
  (credential) => {
    const config = loadConfig({ ...env, UPSTREAM_AUTH_VALUE: credential });
    expect(
      new Headers([[config.authHeader, config.authValue]]).get(
        config.authHeader,
      ),
    ).toBe(credential);
  },
);
