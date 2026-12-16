declare module "fontkit" {
  export function create(bytes: Uint8Array): import("../domain/fonts.js").CanvasFontEngine;
}
