// About two phone screens of commands. The rest stay out of the DOM.
export const PAGE_SIZE = 16;

export interface Command {
  readonly value: string;
  readonly label: string;
  /** The name to search. Other actions require an explicit selection. */
  readonly typeahead?: string;
  readonly key?: string;
  readonly disabled?: boolean;
  /** Whether a line stands above it. */
  readonly startsGroup?: boolean;
  readonly onselect: () => unknown;
}

export function grouped(...groups: readonly (readonly Command[])[]): readonly Command[] {
  const commands: Command[] = [];
  for (const [first, ...rest] of groups) {
    if (first) commands.push({ ...first, startsGroup: commands.length > 0 }, ...rest);
  }
  return commands;
}

export interface CommandGroup {
  readonly label: string;
  readonly commands: readonly Command[];
}

/** Enter picks the first result. A complete member name wins over a match in its type. */
export function matchesFor(commands: readonly Command[], query: string) {
  const part = query.trim().toLowerCase();
  if (!part) return commands;
  const exact: Command[] = [],
    prefix: Command[] = [],
    remainder: Command[] = [];
  for (const command of commands) {
    const name = command.typeahead?.toLowerCase();
    if (!name) continue;
    const label = command.label.toLowerCase();
    const result = command.startsGroup ? { ...command, startsGroup: false } : command;
    if (name === part || label === part) exact.push(result);
    else if (name.startsWith(part)) prefix.push(result);
    else if (label.includes(part)) remainder.push(result);
  }
  return [...exact, ...prefix, ...remainder];
}
