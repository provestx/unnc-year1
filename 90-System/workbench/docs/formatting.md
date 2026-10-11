<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Workbench formatting

Run these commands from `90-System/workbench/` with Node.js 24 and npm:

```sh
npm ci
npm run format
npm run format:check
```

Prettier is pinned to an exact version in `package.json` and `package-lock.json`, following the [official installation guidance](https://prettier.io/docs/install). The configuration uses an 80-column target and official defaults, with embedded-language formatting disabled to preserve the contents of HTML, SQL and other template strings. `scripts/publish-cloud.mjs` retains single quotes because the existing migration test checks that source text.

The commands target first-party JavaScript, TypeScript, CSS and root configuration files inside the workbench. `.prettierignore` excludes generated files, local state, data, Markdown, prototypes and third-party code. Long strings, URLs and regular expressions can exceed 80 columns; Prettier does not split their contents.

`cloud/tasks.ts` and `tests/tasks-and-archives.mjs` are temporarily excluded while the task-sync fix is developed in parallel. After applying that fix, remove their two entries from `.prettierignore`, run `npm run format`, then `npm run format:check`. Apply task-sync logic changes before formatting `cloud/handler.ts`; if cherry-picking the formatting commit conflicts there, retain the fixed handler and run the locked formatter on it instead of choosing the older formatted file.

The independent `workbench-format.yml` workflow runs only a format check for pull requests or manual requests. It has read-only repository access, ignores dependency installation scripts and contains no deployment step, secrets or release permissions. Existing deployment workflows remain separate.
