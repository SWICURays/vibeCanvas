import { DOMParser } from "@xmldom/xmldom";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const ALLOWED_ELEMENTS = new Set([
  "svg", "g", "defs", "symbol", "use", "path", "rect", "circle", "ellipse",
  "line", "polyline", "polygon", "text", "tspan", "textpath", "title", "desc",
  "metadata", "style", "image", "lineargradient", "radialgradient", "stop",
  "clippath", "mask", "pattern", "marker", "filter", "feblend", "fecolormatrix",
  "fecomponenttransfer", "fecomposite", "feconvolvematrix", "fediffuselighting",
  "fedisplacementmap", "fedistantlight", "fedropshadow", "feflood", "fefunca",
  "fefuncb", "fefuncg", "fefuncr", "fegaussianblur", "femerge", "femergenode",
  "femorphology", "feoffset", "fepointlight", "fespecularlighting", "fespotlight",
  "fetile", "feturbulence",
]);

/** The only non-fragment resource a passive SVG may contain. Never resolves paths. */
export function embeddedRasterImage(href: string): Buffer {
  const match = /^data:image\/(png|jpeg|webp);base64,((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)$/.exec(href);
  if (!match || !match[2] || match[2].length > 12 * 1024 * 1024) {
    throw new Error("SVG image must be an embedded PNG, JPEG or WebP; external/local resources are forbidden");
  }
  const bytes = Buffer.from(match[2], "base64");
  const matches = match[1] === "png"
    ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : match[1] === "jpeg"
      ? bytes[0] === 0xff && bytes[1] === 0xd8
      : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!matches || bytes.toString("base64") !== match[2]) {
    throw new Error("SVG embedded image bytes do not match its media type");
  }
  return bytes;
}

function assertPassiveCss(value: string): void {
  // Escapes, comments and at-rules are unnecessary in our passive interchange subset.
  // Reject them instead of trying to implement a second, permissive CSS parser.
  if (/[\\@]|\/\*|\*\//.test(value) || /(?:expression|behavior|-moz-binding)\s*[:(]/i.test(value)) {
    throw new Error("SVG contains unsupported executable or external stylesheet content");
  }
  const withoutUrls = value.replace(/url\s*\(([^)]*)\)/gi, (_all, raw: string) => {
    const reference = raw.trim().replace(/^(['"])(.*)\1$/, "$2");
    if (!/^#[A-Za-z_][\w:.-]*$/.test(reference)) {
      throw new Error("SVG stylesheet resources must be local fragment references");
    }
    return "";
  });
  if (/\burl\s*\(/i.test(withoutUrls)) throw new Error("SVG contains malformed stylesheet resource");
}

/** Parse and fail closed on active elements, malformed XML and all external resources. */
export function assertPassiveSvg(svg: string, options: { maxBytes?: number } = {}): void {
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error("Invalid SVG validation size limit");
  if (Buffer.byteLength(svg, "utf8") > maxBytes) throw new Error(`SVG exceeds ${maxBytes} bytes`);
  if (/<!DOCTYPE|<!ENTITY/i.test(svg)) throw new Error("SVG contains a document type or entity");
  const document = new DOMParser({
    onError: (level, message) => { throw new Error(`Malformed SVG (${level}): ${message}`); },
  }).parseFromString(svg, "image/svg+xml");
  const root = document.documentElement;
  if (!root || root.localName !== "svg" || (root.namespaceURI && root.namespaceURI !== SVG_NAMESPACE)) {
    throw new Error("Render must be SVG");
  }
  for (let child = document.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 7 && child.nodeName.toLowerCase() !== "xml") {
      throw new Error("SVG processing instructions are forbidden");
    }
  }
  const elements = [root, ...Array.from(root.getElementsByTagName("*"))];
  for (const element of elements) {
    const name = (element.localName ?? element.tagName).toLowerCase();
    if (!ALLOWED_ELEMENTS.has(name) || (element.namespaceURI && element.namespaceURI !== SVG_NAMESPACE)) {
      throw new Error(`SVG contains active or unsupported element ${element.tagName}`);
    }
    if (name === "style") assertPassiveCss(element.textContent ?? "");
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 7) throw new Error("SVG processing instructions are forbidden");
    }
    for (const attribute of Array.from(element.attributes)) {
      const attributeName = (attribute.localName ?? attribute.name).toLowerCase();
      const value = attribute.value.trim();
      if (/^on/i.test(attributeName) || attributeName === "base" || attributeName === "src") {
        throw new Error(`SVG contains forbidden attribute ${attribute.name}`);
      }
      if (attributeName === "href") {
        if (name === "image") embeddedRasterImage(value);
        else if (!/^#[A-Za-z_][\w:.-]*$/.test(value)) {
          throw new Error("SVG resources must be local fragment references");
        }
      }
      if (attributeName !== "href" && attributeName !== "xmlns") assertPassiveCss(value);
    }
  }
}
