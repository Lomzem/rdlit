# rdlit

SystemRDL editor

## Development

Install [Bun](https://bun.sh) at the version in `package.json`, then:

```sh
bun install
bun run dev
```

| Command                  | Purpose                                             |
| ------------------------ | --------------------------------------------------- |
| `bun run check:fast`     | Types, lint, format and unit tests                  |
| `bun run check:thorough` | Build, browser tests, Bombadil and a deploy dry run |
| `bun run browser`        | Download the Chromium that `check:thorough` needs   |
| `bun run format`         | Format all files                                    |
| `bun run preview`        | Build, then serve with the production headers       |

`bun install` also installs a pre-commit hook that checks staged files. CI fails if the
fast checks take more than 10 s or the thorough checks take more than 60 s.
