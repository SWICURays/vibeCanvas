import { describe, expect, it } from "vitest";
import { makeNode } from "../shared/types.js";
import { resolveCanvasFont } from "./fonts.js";
import { layoutNodeText, measureCanvasText } from "./text.js";

// Contract-lived: documents retain requests, and environments without local fonts
// must use the same named bundled fallback for measurement and rendering.
describe("font selection without system font bootstrap", () => {
  it("preserves scientific defaults and makes named/semantic fallbacks explicit", () => {
    expect(resolveCanvasFont()).toMatchObject({ requestedFamily: "DejaVu Sans", resolvedFamily: "DejaVu Sans", fontWeight: 400 });
    expect(resolveCanvasFont().fallbackReason).toBeUndefined();
    expect(resolveCanvasFont("system-serif")).toMatchObject({ resolvedFamily: "DejaVu Serif", fontFamily: "DejaVu Serif" });
    expect(resolveCanvasFont("system-serif").fallbackReason).toContain("not the Apple system serif");
    expect(resolveCanvasFont("system-rounded").fallbackReason).toContain("not rounded");
    expect(resolveCanvasFont("Uninstalled named face")).toMatchObject({ requestedFamily: "Uninstalled named face", resolvedFamily: "DejaVu Sans" });
    expect(measureCanvasText("α β γ Δ μ ± β₂ x²", 20, 400)).toBe(measureCanvasText("α β γ Δ μ ± β₂ x²", 20, 400, "DejaVu Sans"));
  });

  it.each(["DejaVu Sans", "DejaVu Serif", "system-serif", "system-rounded", "Missing face"])("wraps long Swedish text consistently for %s, including normalized accents and bold", (family) => {
    const copy = "Förmåga, självkänsla och övning hjälper dig att våga fråga igen. ÅÄÖ åäö.";
    const node = makeNode({ id: "swedish", name: "Swedish", type: "Text", width: 165, height: 240, content: { text: copy }, style: { fontFamily: family, fontSize: 17, fontWeight: 700 } });
    const layout = layoutNodeText(node, node.width, node.height);
    expect(layout.lines.length).toBeGreaterThan(2);
    expect(layout.lines.map((line) => line.text).join(" ")).toBe(copy);
    expect(layout.lines.every((line) => measureCanvasText(line.text, 17, 700, family) <= 165)).toBe(true);
    expect(measureCanvasText(copy.normalize("NFD"), 17, 700, family)).toBe(measureCanvasText(copy, 17, 700, family));
    expect(measureCanvasText(copy, 17, 700, family)).toBeGreaterThan(measureCanvasText(copy, 17, 400, family));
    expect(node.style.fontFamily).toBe(family);
  });
});
