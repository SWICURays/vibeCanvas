import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

const origin = process.env.VIBE_CANVAS_TEST_ORIGIN;
if (!origin) throw new Error("Provide VIBE_CANVAS_TEST_ORIGIN for an isolated test runtime. Never target a user's library.");
const matlab = process.env.VIBE_CANVAS_MATLAB;
const rscript = process.env.VIBE_CANVAS_RSCRIPT;
if (!matlab && !rscript) throw new Error("Provide VIBE_CANVAS_MATLAB and/or VIBE_CANVAS_RSCRIPT executable paths.");
for (const [language, executable] of [["matlab", matlab], ["r", rscript]]) {
  if (!executable) continue;
  const response = await fetch(`${origin}/api/documents`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: `${language} real adapter control` }) });
  assert.equal(response.ok, true);
  const document = await response.json();
  const source = path.resolve(`scripts/fixtures/${language === "matlab" ? "adapter_control.m" : "adapter-control.R"}`);
  const args = language === "matlab" ? ["-batch", `run('${source.replaceAll("'", "''")}')`] : [source];
  await new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: "inherit", env: {
      ...process.env, VIBE_CANVAS_TEST_DOCUMENT: document.id, VIBE_CANVAS_TEST_SOURCE: source,
      VIBE_CANVAS_MATLAB_ADAPTER: path.resolve("adapters/matlab"), VIBE_CANVAS_R_ADAPTER: path.resolve("adapters/r/vibe_canvas_export.R"),
    } });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${language} adapter exited ${code}`)));
  });
  const stored = await fetch(`${origin}/api/documents/${document.id}`).then((r) => r.json());
  assert.equal(stored.revision, 4);
  const hash = createHash("sha256").update(await readFile(source)).digest("hex");
  for (let count = 0; count <= 2; count++) {
    const item = stored.scene.figureSources[`${language}-control-${count}`];
    assert.equal(item.inputFiles.length, count);
    assert.equal(item.sourceHash, hash);
    for (const input of item.inputFiles) assert.equal(input.sha256, hash);
    assert.ok(item.render.svg.length > 100);
  }
  console.log(JSON.stringify({ language, documentId: document.id, revision: stored.revision, inputFileCounts: [0, 1, 2], sourceHash: hash, result: "passed" }));
}
