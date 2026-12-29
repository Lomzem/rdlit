export interface Command {
  readonly value: string;
  readonly label: string;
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
