import { describe, expect, it } from "vitest";
import {
  buildLaunchAgent,
  SERVICE_LABEL,
  SERVICE_PORT,
  xmlEscape,
} from "./local-service.mjs";

describe("local Vibe Canvas service", () => {
  it("builds a bounded production launch agent", () => {
    const plist = buildLaunchAgent({
      repositoryRoot: "/tmp/Vibe & Canvas",
      nodePath: "/tmp/node <current>",
    });

    expect(plist).toContain(`<string>${SERVICE_LABEL}</string>`);
    expect(plist).toContain("<string>/tmp/Vibe &amp; Canvas</string>");
    expect(plist).toContain("<string>/tmp/node &lt;current&gt;</string>");
    expect(plist).toContain("tsx/dist/loader.mjs");
    expect(plist).toContain("src/server/index.ts");
    expect(plist).toContain("<key>NODE_ENV</key>");
    expect(plist).toContain("<string>production</string>");
    expect(plist).toContain(`<string>${SERVICE_PORT}</string>`);
    expect(plist).toContain("<key>KeepAlive</key>");
  });

  it("escapes every XML metacharacter", () => {
    expect(xmlEscape(`a&<b>\"c'd`)).toBe(
      "a&amp;&lt;b&gt;&quot;c&apos;d",
    );
  });
});
