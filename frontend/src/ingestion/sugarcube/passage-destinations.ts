import type { TwineEngine } from "../twine-formats";

function linkTarget(markup: string) {
  const [left, separator, right] = markup.split(/(->|<-|\|)/);
  return separator === "<-" || !separator ? left : right;
}

// Inspect authored branches without running conditions, setters, or random draws.
export function possibleDestinations(
  origin: string, catalog: ReadonlyMap<string, string>, engine: TwineEngine,
) {
  const destinations = new Set<string>();
  const visited = new Set<string>();
  const pending = [origin];
  const assigned = new Map<string, string[]>();

  function add(name: string) {
    if (catalog.has(name)) destinations.add(name);
  }
  function reference(expression: string | undefined, include = false) {
    if (!expression) return;
    const value = expression.trim().replace(/^`([\s\S]*)`$/, "$1");
    if (/^[$_]\w+$/.test(value)) {
      for (const literal of assigned.get(value) ?? []) reference(literal, include);
      return;
    }
    // Only expand random choices whose arguments are literal names. An
    // arbitrary script expression may produce other destinations at runtime.
    const choice = /^(?:either\((.*)\)|\(either:\s*(.*)\))$/i.exec(value);
    if (choice) {
      for (const part of (choice[1] ?? choice[2]).matchAll(/(?:^|,)\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*(?=,|$)/g)) reference(part[1], include);
      return;
    }
    const name = value.replace(/^(["'])([\s\S]*)\1$/, "$2").replace(/\\(["'\\])/g, "$1");
    if (include && catalog.has(name)) pending.push(name);
    else if (!include) add(name);
  }
  while (pending.length) {
    const title = pending.pop()!;
    if (visited.has(title)) continue;
    visited.add(title);
    let source = (catalog.get(title) ?? "").replace(/<!--[\s\S]*?-->|\/%[\s\S]*?%\/|\/\*[\s\S]*?\*\//g, "");
    // A common branching pattern assigns a literal in each conditional arm,
    // then navigates via the same variable. Keep alternatives local to their
    // source passage. Never evaluate arbitrary author code to resolve a name.
    assigned.clear();
    const assignments = engine === "Harlowe"
      ? /\(set:\s*([$_]\w+)\s+to\s+("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\(either:[^)]*\))\s*\)/gi
      : /<<set\s+([$_]\w+)\s*(?:to\b|=)\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|either\([^)]*\))\s*>>/gi;
    for (const [, variable, literal] of source.matchAll(assignments)) {
      const values = assigned.get(variable) ?? [];
      values.push(literal);
      assigned.set(variable, values);
    }
    if (engine === "SugarCube" || engine === "Sugarcane" || engine === "Jonah") {
      // Link markup is also accepted as the argument to a transclusion. Its
      // links belong to this passage, but the included passage is not a move.
      source = source.replace(/<<(?:include|display)\s+\[\[([^\]\n]+)\]\][^>]*>>/gi, (_, link: string) => {
        reference(linkTarget(link), true);
        return "";
      });
    }
    for (const [, link] of source.matchAll(/\[\[(?!\[)([^\]\n]+?)(?:\]\[[^\n]*?)?\]\]/g)) {
      reference(linkTarget(link));
    }
    for (const [, , target] of source.matchAll(/<[\w:-]+\b[^<>]*?\sdata-passage\s*=\s*(["'])(.*?)\1/gi)) reference(target);
    if (engine === "SugarCube" || engine === "Sugarcane" || engine === "Jonah") {
      for (const [, macro, args] of source.matchAll(/<<(goto|link|button|choice|actions|include|display|textbox|numberbox)\s+([\s\S]*?)>>/gi)) {
        if (args.includes("[[")) continue; // Link markup above already supplies its destination.
        const tokens = args.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|either\([^)]*\)|[^\s]+/gi) ?? [];
        switch (macro.toLowerCase()) {
          case "link": case "button": reference(tokens[1]); break;
          case "textbox": case "numberbox": reference(tokens[2] === "autofocus" ? tokens[3] : tokens[2]); break;
          case "actions": for (const token of tokens) reference(token); break;
          case "display": case "include": reference(tokens[0], true); break;
          default: reference(tokens[0]);
        }
      }
    }
    if (engine === "Snowman" || engine === "SugarCube") {
      const play = engine === "Snowman"
        ? /\bstory\.show\(\s*(["'])(.*?)\1\s*\)/g
        : /\bEngine\.play\(\s*(["'])(.*?)\1\s*\)/g;
      for (const [, , name] of source.matchAll(play)) add(name);
    }
    if (engine === "Harlowe") {
      // Capture one destination argument, including a nested (either:) choice.
      for (const [, macro, target] of source.matchAll(/\((go-?to|display|redirect|link-?goto):\s*(?:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[$_]\w+)\s*,\s*)?("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\(either:[^)]*\)|[$_]\w+)\s*\)/gi)) {
        reference(target, macro.toLowerCase() === "display");
      }
    }
    if (engine === "Chapbook") {
      for (const [, insert, target] of source.matchAll(/\{(link to|embed passage(?: named)?):\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi)) {
        reference(target, insert.toLowerCase() !== "link to");
      }
    }
  }
  return [...destinations];
}
