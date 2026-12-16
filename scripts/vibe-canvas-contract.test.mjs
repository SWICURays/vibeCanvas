import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

async function read(relativePath) {
  return readFile(path.join(repositoryRoot, relativePath), "utf8");
}

describe("Vibe Canvas Codex contract", () => {
  it("keeps the declared local MCP dependency and invocation policy wired", async () => {
    const [metadata, manifest, mcp] = await Promise.all([
      read("skills/vibe-canvas/agents/openai.yaml"),
      read(".codex-plugin/plugin.json"),
      read(".mcp.json"),
    ]);

    expect(metadata).toContain('value: "agent-canvas"');
    expect(metadata).toContain('transport: "streamable_http"');
    expect(metadata).toContain('url: "http://127.0.0.1:4173/mcp"');
    expect(metadata).toContain("allow_implicit_invocation: true");
    const parsedManifest = JSON.parse(manifest);
    expect(parsedManifest.mcpServers).toBe("./.mcp.json");
    expect(parsedManifest.interface.defaultPrompt).toHaveLength(3);
    expect(parsedManifest.interface.defaultPrompt[0]).toContain(
      "current build exactly",
    );
    expect(JSON.parse(mcp).mcpServers["agent-canvas"].url).toBe(
      "http://127.0.0.1:4173/mcp",
    );
  });

  it("ships every routed reference without missing or unreachable guidance files", async () => {
    const skill = await read("skills/vibe-canvas/SKILL.md");
    const links = [...skill.matchAll(/\[[^\]]+\]\((references\/[^)]+\.md)\)/g)]
      .map((match) => match[1]);
    const shipped = (await readdir(path.join(repositoryRoot, "skills/vibe-canvas/references")))
      .filter((file) => file.endsWith(".md"))
      .map((file) => `references/${file}`);

    expect(links.length).toBeGreaterThan(0);
    expect(new Set(links).size).toBe(links.length);
    expect([...links].sort()).toEqual(shipped.sort());
    for (const link of links) {
      const target = path.resolve(repositoryRoot, "skills/vibe-canvas", link);
      expect(path.dirname(target)).toBe(path.join(repositoryRoot, "skills/vibe-canvas/references"));
      expect((await readFile(target, "utf8")).trim().length).toBeGreaterThan(0);
    }
  });
});
