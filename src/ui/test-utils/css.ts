import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The stylesheets in the order src/main.tsx imports them. */
export const STYLE_FILES = [
  "src/ui/styles/tokens.css",
  "src/ui/styles/readout.css",
] as const;

export interface CssDeclaration {
  property: string;
  value: string;
  important: boolean;
}

export interface CssRule {
  selector: string;
  declarations: CssDeclaration[];
}

/** Parse top-level CSS rules. Nested at-rule blocks are skipped. */
export function parseCssRules(css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i] ?? "")) i += 1;
    if (i >= text.length) break;
    if (text[i] === "@") {
      let j = i;
      while (j < text.length && text[j] !== ";" && text[j] !== "{") j += 1;
      if (text[j] === ";") {
        i = j + 1;
        continue;
      }
      let depth = 0;
      while (j < text.length) {
        if (text[j] === "{") depth += 1;
        else if (text[j] === "}") {
          depth -= 1;
          if (depth === 0) {
            j += 1;
            break;
          }
        }
        j += 1;
      }
      i = j;
      continue;
    }
    const brace = text.indexOf("{", i);
    if (brace === -1) break;
    const selector = text.slice(i, brace).trim();
    let j = brace + 1;
    let depth = 1;
    while (j < text.length && depth > 0) {
      if (text[j] === "{") depth += 1;
      else if (text[j] === "}") depth -= 1;
      j += 1;
    }
    const body = text.slice(brace + 1, j - 1);
    const declarations: CssDeclaration[] = [];
    for (const raw of body.split(";")) {
      const colon = raw.indexOf(":");
      if (colon === -1) continue;
      const property = raw.slice(0, colon).trim().toLowerCase();
      if (!property) continue;
      const rawValue = raw.slice(colon + 1).trim();
      const important = /!important\s*$/i.test(rawValue);
      const value = rawValue.replace(/!important\s*$/i, "").trim();
      declarations.push({ property, value, important });
    }
    if (selector && !selector.startsWith("@")) rules.push({ selector, declarations });
    i = j;
  }
  return rules;
}

function specificity(selector: string): [number, number, number] {
  const s = selector
    .replace(/:not\(([^)]*)\)/g, " $1 ")
    .replace(/::[\w-]+/g, "");
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const attrs = (s.match(/\[[^\]]*\]/g) ?? []).length;
  const classes = (s.match(/\.[\w-]+/g) ?? []).length;
  const pseudos = (s.match(/(^|[^:]):(?!:)[\w-]+/g) ?? []).length;
  const rest = s
    .replace(/\[[^\]]*\]/g, "")
    .replace(/#[\w-]+/g, "")
    .replace(/\.[\w-]+/g, "")
    .replace(/:{1,2}[\w-]+(\([^)]*\))?/g, "");
  const elements = rest.split(/[\s>+~*,]+/).filter((token) => /^[a-zA-Z][\w-]*$/.test(token)).length;
  return [ids, classes + attrs + pseudos, elements];
}

function compareSpecificity(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function splitSelectors(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    else if (char === "," && depth === 0) {
      parts.push(selector.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(selector.slice(start));
  return parts;
}

/**
 * The winning declaration for an element across the stylesheets in load order.
 * Returns the declared value (still a var(...) reference).
 */
export function effectiveDeclaration(
  element: Element,
  properties: readonly string[],
  files: readonly string[] = STYLE_FILES,
): string | null {
  let best: {
    value: string;
    important: boolean;
    specificity: [number, number, number];
    order: number;
  } | null = null;
  let order = 0;
  for (const file of files) {
    const css = readFileSync(join(process.cwd(), file), "utf8");
    for (const rule of parseCssRules(css)) {
      for (const selector of splitSelectors(rule.selector).map((part) => part.trim())) {
        if (!selector) continue;
        let matches = false;
        try {
          matches = element.matches(selector);
        } catch {
          matches = false;
        }
        if (!matches) continue;
        const spec = specificity(selector);
        for (const declaration of rule.declarations) {
          if (!properties.includes(declaration.property)) continue;
          order += 1;
          const candidate = {
            value: declaration.value,
            important: declaration.important,
            specificity: spec,
            order,
          };
          if (
            best === null ||
            (candidate.important && !best.important) ||
            (candidate.important === best.important &&
              (compareSpecificity(candidate.specificity, best.specificity) > 0 ||
                (compareSpecificity(candidate.specificity, best.specificity) === 0 &&
                  candidate.order > best.order)))
          ) {
            best = candidate;
          }
        }
      }
    }
  }
  return best?.value ?? null;
}

/** The winning background declaration for an element, across the stylesheets in load order. */
export function effectiveBackground(
  element: Element,
  files: readonly string[] = STYLE_FILES,
): string | null {
  return effectiveDeclaration(element, ["background", "background-color"], files);
}

/** The winning clip-path declaration for an element, across the stylesheets in load order. */
export function effectiveClipPath(
  element: Element,
  files: readonly string[] = STYLE_FILES,
): string | null {
  return effectiveDeclaration(element, ["clip-path"], files);
}
