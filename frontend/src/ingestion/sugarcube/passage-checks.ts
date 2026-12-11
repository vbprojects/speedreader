// Read authored macro arguments without running story JavaScript.
interface Edit { start: number; end: number; text: string }
interface Branch { edit: Edit; parent?: Branch; previous?: Branch }
export interface PassageCheck { expression: string; refs: string[]; branch: Branch }

export function sugarCubeMacros() {
  return /<!--[^]*?-->|\/\*[^]*?\*\/|\/%[^]*?%\/|"""[^]*?"""|\{\{\{[^]*?\}\}\}|<<(script|stylesheet)\b[^]*?<<\/\1>>|<(nowiki|script|style|pre)\b[^>]*>[^]*?<\/\2>|<<((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|(?!>>)[^"'`])*)>>/gi;
}

export function passageChecks(source: string): PassageCheck[] {
  const checks: PassageCheck[] = [];
  const stack: (Branch | undefined)[] = [];
  // Consume whole macros, including quoted delimiters. Ignore literal/code regions.
  const tokens = sugarCubeMacros();
  for (const token of source.matchAll(tokens)) {
    const body = token[3]?.trim();
    if (!body) continue;
    if (body === "/if" || body === "endif") { stack.pop(); continue; }
    const match = /^(if|elseif|else)(?:\s+([\s\S]+))?$/.exec(body);
    if (!match) continue;
    if (match[1] === "if") stack.push(undefined);
    if (!stack.length) continue;
    const expression = match[2] ?? "";
    const start = token.index!;
    const end = start + token[0].length;
    const macro = match[1];
    // Select the enclosing branch at every depth; suppress its earlier siblings.
    const edit = { start, end, text: macro === "else" ? "<<else>>" : "<<" + macro + " true>>" };
    const branch = { edit, parent: stack[stack.length - 2], previous: stack[stack.length - 1] };
    stack[stack.length - 1] = branch;
    const refs = new Set<string>();
    for (const part of expression.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|([$_]\w+(?:\.\w+)*)/g)) {
      if (part[1]) refs.add(part[1]);
    }
    checks.push({ expression: expression || "else", refs: [...refs], branch });
  }
  return checks;
}

export function assumeBranch(source: string, check: PassageCheck) {
  const pieces = [];
  let end = source.length;
  for (let level: Branch | undefined = check.branch; level; level = level.parent) {
    for (let branch: Branch | undefined = level; branch; branch = branch.previous) {
      const { edit } = branch;
      pieces.push(source.slice(edit.end, end), branch === level ? edit.text : edit.text.replace(/ true>>$/, " false>>"));
      end = edit.start;
    }
  }
  pieces.push(source.slice(0, end));
  return pieces.reverse().join("");
}

export function harloweChecks(source: string): PassageCheck[] {
  const checks: PassageCheck[] = [];
  const hooks: (Branch | undefined)[] = [];
  let pending: { branch: Branch; end: number } | undefined;
  const tokens = /<!--[^]*?-->|(`+)[^]*?\1|\((if|unless)\s*:|\[|\]/gi;
  for (let token; (token = tokens.exec(source));) {
    if (token[0] === "[") {
      const attached = pending && !source.slice(pending.end, token.index).trim();
      hooks.push(attached ? pending!.branch : hooks[hooks.length - 1]);
      pending = undefined;
    } else if (token[0] === "]") hooks.pop();
    if (!token[2]) continue;
    const start = tokens.lastIndex;
    let depth = 1, quote = "", end = start;
    for (; end < source.length; end++) {
      const c = source[end];
      if (quote) {
        if (c === "\\") end++;
        else if (c === quote) quote = "";
      } else if (c === '"' || (c === "'" && !(/[\w)\]]/.test(source[end - 1]) && /^'s\b/i.test(source.slice(end, end + 3))))) quote = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) break;
    }
    if (depth) break;
    const expression = source.slice(start, end);
    const refs = [...new Set(Array.from(expression.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|([$_]\w+)/g), m => m[1]).filter(Boolean))];
    const branch = { parent: hooks[hooks.length - 1], edit: { start, end, text: token[2].toLowerCase() === "if" ? "true" : "false" } };
    pending = { branch, end: end + 1 };
    checks.push({ expression: token[2] + ": " + expression.trim(), refs,
      branch });
    tokens.lastIndex = end + 1;
  }
  return checks;
}
