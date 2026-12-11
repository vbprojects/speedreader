import { sugarCubeMacros } from "./passage-checks";

// Inspect call sites in passage expressions; do not evaluate debugger input.
export interface FunctionCall { name: string; start: number; end: number }

export function passageCalls(source: string, harlowe: boolean): FunctionCall[] {
  const calls: FunctionCall[] = [];
  if (harlowe) {
    const stack: (FunctionCall | undefined)[] = [];
    const tokens = /<!--[^]*?-->|(`+)[^]*?\1|\(([\w-]+)\s*:|[()"']/g;
    for (let token; (token = tokens.exec(source));) {
      if (token[2]) {
        stack.push({ name: token[2].toLowerCase(), start: token.index, end: 0 });
      } else if (token[0] === "(" && stack.length) stack.push(undefined);
      else if (token[0] === ")") {
        const call = stack.pop();
        if (call) { call.end = tokens.lastIndex; calls.push(call); }
      } else if (stack.length && (token[0] === '"' || token[0] === "'")) {
        if (token[0] === "'" && /\w/.test(source[token.index - 1]) && /^s\b/i.test(source.slice(tokens.lastIndex))) continue;
        let i = tokens.lastIndex;
        while (i < source.length && source[i] !== token[0]) { if (source[i] === "\\") i++; i++; }
        tokens.lastIndex = i + 1;
      }
    }
    return calls.sort((a, b) => a.start - b.start);
  }
  // Scan TwineScript-bearing macros only. Plain prose and literal examples
  // must not change when the same function name occurs there.
  for (const macro of source.matchAll(sugarCubeMacros())) {
    const body = macro[3];
    if (!body) continue;
    const prefix = /^\s*(?:[=-]|(?:if|elseif|switch|case|set|run|print|for|return)\b)\s*/.exec(body);
    if (!prefix) continue;
    const offset = macro.index! + 2 + prefix[0].length;
    const expression = body.slice(prefix[0].length);
    const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[^]*?\*\/|\/\/[^\n]*|([$\w]+(?:\s*\.\s*[$\w]+)*)\s*(?=\()/g;
    for (const token of expression.matchAll(tokens)) {
      if (!token[1] || !/^[$A-Z_]/i.test(token[1]) || /^(?:if|while|for|function|switch|catch)$/.test(token[1])) continue;
      const start = offset + token.index!;
      calls.push({ name: token[1].replace(/\s/g, ""), start, end: start + token[1].length });
    }
  }
  return calls;
}


export function forceResult(source: string, calls: FunctionCall[], name: string, json: string, harlowe: boolean) {
  const value: unknown = JSON.parse(json);
  if (typeof value !== "string" && typeof value !== "boolean" && !(typeof value === "number" && Number.isFinite(value))) {
    throw new Error("Enter a finite number, a boolean, or a quoted string.");
  }
  const literal = JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  let end = 0;
  const parts: string[] = [];
  for (const call of calls) {
    if (call.name !== name || call.start < end) continue;
    parts.push(source.slice(end, call.start), harlowe ? "(either:" + literal + ")" : "(() => " + literal + ")");
    end = call.end;
  }
  parts.push(source.slice(end));
  return parts.join("");
}
