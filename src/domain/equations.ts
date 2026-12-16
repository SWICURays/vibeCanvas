import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import "mathjax-full/js/input/tex/base/BaseConfiguration.js";

const commands = new Set(("alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega frac sqrt sum prod int infty pm mp times div cdot le leq ge geq neq approx sim equiv in notin subset subseteq superset supset supseteq cup cap to rightarrow leftarrow leftrightarrow partial nabla sin cos tan log ln exp lim min max left right text mathrm mathbf mathit overline underline hat bar vec dot ddot quad qquad" ).split(" "));

/** No macro definition, package loading, HTML, URL, file access, or execution. */
export function validateEquation(expression: string): void {
  if (!expression.trim() || expression.length > 2000) throw new Error("Equations need one to 2000 characters");
  if (/[<>%&$#\u0000-\u001f]/.test(expression)) throw new Error("Equation contains unsupported markup or control characters");
  let depth = 0, tokens = 0;
  for (let index = 0; index < expression.length; index++) {
    const character = expression[index];
    if (character === "{") { if (++depth > 12) throw new Error("Equation nesting exceeds 12 levels"); }
    if (character === "}" && --depth < 0) throw new Error("Unbalanced equation braces");
    if (character === "\\") {
      const command = /^[A-Za-z]+/.exec(expression.slice(index + 1))?.[0];
      if (!command || !commands.has(command)) throw new Error(`Unsupported equation command: \\${command ?? expression[index + 1] ?? ""}`);
      index += command.length;
    }
    if (++tokens > 500) throw new Error("Equation exceeds 500 tokens");
  }
  if (depth !== 0) throw new Error("Unbalanced equation braces");
}

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const document = mathjax.document("", {
  InputJax: new TeX({ packages: ["base"], maxBuffer: 2000, maxMacros: 500, formatError: (_jax: unknown, error: Error) => { throw new Error(`Invalid equation: ${error.message}`); } }),
  OutputJax: new SVG({ fontCache: "none" }),
});
const cache = new Map<string, { body: string; viewBox: string; width: number; height: number }>();

/** Same deterministic vector paths on the canvas, in inspected PNGs, SVG and PDF. */
export function equationSvg(expression: string, fontSize = 20, color = "#17191d"): { svg: string; width: number; height: number } {
  validateEquation(expression);
  if (!Number.isFinite(fontSize) || fontSize <= 0 || fontSize > 512) throw new Error("Invalid equation font size");
  let rendered = cache.get(expression);
  if (!rendered) {
    const output = adaptor.outerHTML(document.convert(expression, { display: true }));
    const svg = /<svg\b[^>]*viewBox="([^"]+)"[^>]*>([\s\S]*)<\/svg>/.exec(output);
    if (!svg) throw new Error("Equation did not produce vector output");
    const [, viewBox, body] = svg;
    if (/<(?:text|image|foreignObject)\b/i.test(body)) throw new Error("Equation contains a glyph outside the bundled vector math subset");
    const [, , width, height] = viewBox.split(/\s+/).map(Number);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || body.length > 500_000) throw new Error("Equation output exceeds supported dimensions");
    rendered = { body, viewBox, width, height };
    if (cache.size >= 100) cache.delete(cache.keys().next().value!);
    cache.set(expression, rendered);
  }
  const width = rendered.width / 1000 * fontSize, height = rendered.height / 1000 * fontSize;
  const safeColor = color.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${rendered.viewBox}" color="${safeColor}" role="img">${rendered.body}</svg>`, width, height };
}
