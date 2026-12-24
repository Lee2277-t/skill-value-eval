# skill-value-eval

[中文说明](README.md) · **English** · [Live Report](https://lee2277-t.github.io/skill-value-eval/)

Zero-dependency Node.js (>=20) static evaluator that scores local `SKILL.md` libraries using verifiable signals from indexes, docs, scripts, and Git history — flagging broken references, missing sections, syntax errors, local absolute paths, and duplicates.

![Dashboard](docs/dashboard.png)

## Quick Start

```bash
node bin/skill-value.mjs eval --root ./skills --index ./index.json --out report --site docs/index.html --date 2026-12-09
node --test
```

Pass `--date` for reproducible maintenance scores and `--json` to also emit the report to stdout.

## License

[MIT](LICENSE) © 2026 LeeConstantine
