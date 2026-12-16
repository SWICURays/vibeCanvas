import { readFileSync } from "node:fs";
import { create } from "fontkit";
import { describe, expect, it } from "vitest";
import { standaloneFont } from "./font-collection.js";
import type { CanvasFontEngine } from "../domain/fonts.js";

describe("complete collection face extraction", () => {
  it.skipIf(process.platform !== "darwin")("retains cmap, outlines and layout for every Avenir Next face with a valid sfnt checksum", () => {
    const source = readFileSync("/System/Library/Fonts/Avenir Next.ttc");
    const collection = create(source) as unknown as { fonts: (CanvasFontEngine & { postscriptName: string })[] };
    for (let index = 0; index < collection.fonts.length; index++) {
      const bytes = standaloneFont(source, index);
      const font = create(bytes) as CanvasFontEngine & { postscriptName: string };
      expect(font.postscriptName).toBe(collection.fonts[index].postscriptName);
      expect(font.glyphForCodePoint(229).path.toSVG()).toBe(collection.fonts[index].glyphForCodePoint(229).path.toSVG());
      expect(font.layout("ÅÄÖ åäö", {}).positions).toEqual(collection.fonts[index].layout("ÅÄÖ åäö", {}).positions);
      let checksum = 0;
      for (let position = 0; position < bytes.length; position += 4) checksum = (checksum + bytes.readUInt32BE(position)) >>> 0;
      expect(checksum).toBe(0xb1b0afba);
    }
  });

  it("rejects nonexistent faces and out-of-bounds collection tables", () => {
    expect(() => standaloneFont(Buffer.from("plain font"), 1)).toThrow("does not exist");
    expect(() => standaloneFont(Buffer.from("ttcf"))).toThrow("Invalid font collection");
    const broken = Buffer.alloc(16);
    broken.write("ttcf"); broken.writeUInt32BE(1, 8); broken.writeUInt32BE(999, 12);
    expect(() => standaloneFont(broken)).toThrow("Invalid font directory");
    expect(() => standaloneFont(broken, 1)).toThrow("Invalid font collection face");
  });
});
