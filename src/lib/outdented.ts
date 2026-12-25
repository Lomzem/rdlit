/** A declaration without the indentation of its last line, which every line of it has. */
export function outdented(declaration: string) {
  const lines = declaration.replaceAll("\r", "").split("\n");
  const [, indent = ""] = /^([ \t]*)/u.exec(lines.at(-1) ?? "") ?? [];
  return lines
    .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
}
