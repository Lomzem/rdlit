import type { Sheet } from "#features/compile";

export interface Section {
  readonly key: string;
  readonly first: number;
  readonly end: number;
}

/** A group can recur after a different group, a container or an address page boundary. */
export class Sections {
  readonly byNode: (Section | undefined)[] = [];
  readonly keys = new Set<string>();

  constructor(sheet: Sheet) {
    const runs = new Map<string, number>();
    let first = 0;
    while (first < sheet.size) {
      if (!sheet.isRegister(first)) {
        const path = sheet.path(first);
        this.keys.add(path);
        this.byNode[first] = { key: path, first, end: sheet.end(first) };
        first += 1;
        continue;
      }
      const parent = sheet.parent(first);
      const named = sheet.hasGroup(first);
      let end = first + 1;
      while (
        end < sheet.size &&
        sheet.isRegister(end) &&
        sheet.parent(end) === parent &&
        sheet.folderId(end) === sheet.folderId(first) &&
        sheet.page(end) === sheet.page(first) &&
        sheet.hasGroup(end) === named
      )
        end += 1;
      if (parent < 0 || named) {
        const group = `${sheet.path(parent)}:${sheet.page(first)}:${named ? sheet.folder(first) : ""}`;
        const occurrence = runs.get(group) ?? 0;
        runs.set(group, occurrence + 1);
        const key = `${group}:${occurrence}`;
        this.keys.add(key);
        const section = { key, first, end };
        for (let node = first; node < end; node += 1) this.byNode[node] = section;
      }
      first = end;
    }
  }
}
