const FAMILIES = {
  label: ["400", '"Atkinson Hyperlegible Next"'],
  active: ["500", '"Atkinson Hyperlegible Next"'],
  source: ["400", '"Spline Sans Mono"'],
} as const;
export type Family = keyof typeof FAMILIES;

function fontOf(family: Family, size: number) {
  const [weight, name] = FAMILIES[family];
  return `${weight} ${size}px ${name}`;
}

let context: CanvasRenderingContext2D | null | undefined;
/** Typing in a name makes a new text for each key, so old ones go at some point. */
const MOST_WIDTHS = 20_000;
const widths = new Map<string, Map<string, number>>();

/** Canvas text can use a font only after the browser loaded it. */
export function loadFonts() {
  const fonts = [fontOf("label", 15), fontOf("active", 15), fontOf("source", 13)];
  return Promise.all(fonts.map((font) => document.fonts.load(font)));
}

/** Measures text in pixels, without a layout of the page. */
export function measureIn(family: Family, size: number) {
  const font = fontOf(family, size);
  const known = widths.get(font) ?? new Map<string, number>();
  widths.set(font, known);
  return (text: string) => {
    const width = known.get(text);
    if (width !== undefined) return width;
    context ??= document.createElement("canvas").getContext("2d");
    if (!context) return 0;
    context.font = font;
    const measured = context.measureText(text).width;
    if (known.size >= MOST_WIDTHS) known.clear();
    known.set(text, measured);
    return measured;
  };
}

/** Breaks lines after a space, or inside a word that is longer than a line. */
export function wrapLines(text: string, columns: number): readonly string[] {
  return text.split("\n").flatMap((line) => {
    const parts: string[] = [];
    let rest = line;
    while (rest.length > columns) {
      const space = rest.lastIndexOf(" ", columns);
      const end = rest.slice(0, space + 1).trim() === "" ? columns : space + 1;
      parts.push(rest.slice(0, end));
      rest = rest.slice(end);
    }
    return [...parts, rest];
  });
}
