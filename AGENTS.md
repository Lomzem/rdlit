## Project Rules

- Explanatory text, prose, or copy are **banned** from the UI.
- Subtitles and subheadings are **banned** from the UI.
- You **must** structure the project to have one directory per feature.
- You **must** structure the project to have **deep modules**.

## Layout

- `src/features/<feature>/`: one feature. Other code imports it only as `#features/<feature>`, which is its `index.ts`.
- `src/lib/`: shared code. It cannot import a feature. `bunx shadcn-svelte add <name>` writes to `src/lib/ui/`.
- `src/routes/`: pages that render features.

## Commands

- `bun run check:fast`: run after each change. It needs less than 10 s.
- `bun run check:thorough`: run before each push. It needs less than 60 s, and `bun run browser` once before it.
- `bun run format`: fix the format.

Fix each lint violation. Disable comments are banned.
