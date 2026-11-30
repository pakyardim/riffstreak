# RiffStreak

A desktop app for practicing guitar: import a Guitar Pro, MIDI or MusicXML file, play along with
the tab, and get a report on every note you played (pitch and timing). It also tracks your daily
practice time and streak.

## Download

Get the latest version from the [Releases](../../releases) page:

| System                | File                                 |
| --------------------- | ------------------------------------ |
| macOS (Apple Silicon) | `RiffStreak_<version>_aarch64.dmg`   |
| macOS (Intel)         | `RiffStreak_<version>_x64.dmg`       |
| Windows               | `RiffStreak_<version>_x64-setup.exe` |
| Linux                 | `.AppImage` or `.deb`                |

The app works on its own. Your songs and practice history are stored on your computer and are not
sent anywhere.

### Opening the app

The builds are not code signed yet, so macOS and Windows warn the first time you open them.

**macOS:** if you see _"RiffStreak is damaged and can't be opened"_ or _"cannot be opened because
the developer cannot be verified"_, move the app to Applications and run this once in Terminal:

```sh
xattr -cr /Applications/RiffStreak.app
```

Then open it normally.

**Windows:** if SmartScreen shows _"Windows protected your PC"_, click **More info**, then
**Run anyway**.

## Data modes

The desktop app can store its data in two ways. The mode is chosen at build time with
`VITE_DATA_MODE`:

| Mode              | Where the data lives                                        | Commands                                |
| ----------------- | ----------------------------------------------------------- | --------------------------------------- |
| `local` (default) | A SQLite file in the app's data folder. No services needed. | `pnpm dev:app`, `pnpm build:app`        |
| `server`          | `apps/api-hub` (Postgres) over HTTP, plus `apps/api-ml`.    | `pnpm dev:all`, `pnpm build:app:server` |

In server mode the API address is `http://localhost:3000/api` unless `VITE_API_URL` is set.
In local mode a microphone is checked for a clear pitch in the guitar range instead of the
YAMNet classifier in `apps/api-ml`.

Both modes go through the same interface (`apps/desktop/src/app/api/data-backend.ts`):
`http-backend.ts` for api-hub and `local/local-backend.ts` for SQLite. A change to what the app
stores must be made in both.

## Releasing

1. Bump `version` in `apps/desktop/src-tauri/tauri.conf.json` (and `APP_VERSION` in
   `apps/desktop/src/app/components/settings/about-settings.tsx`).
2. Tag and push: `git tag v0.1.0 && git push origin v0.1.0`.
3. The [Release workflow](.github/workflows/release.yml) builds macOS, Windows and Linux installers
   and attaches them to a draft release. Review it on the Releases page and publish it.

# Development

## 📝 ESLint Documentation

This project uses ESLint with TypeScript for code quality and consistency. All ESLint documentation is located in the [`docs/eslint`](./docs/eslint) folder.

**Quick start:** See [`docs/eslint/ESLINT_SETUP.md`](./docs/eslint/ESLINT_SETUP.md)

```bash
# Lint all files
pnpm lint

# Auto-fix issues
pnpm lint:fix

# Lint only changed files
pnpm lint:affected
```

## Run tasks

To run tasks with Nx use:

```sh
npx nx <target> <project-name>
```

For example:

```sh
npx nx build myproject
```

These targets are either [inferred automatically](https://nx.dev/concepts/inferred-tasks?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects) or defined in the `project.json` or `package.json` files.

[More about running tasks in the docs &raquo;](https://nx.dev/features/run-tasks?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)

## Add new projects

While you could add new projects to your workspace manually, you might want to leverage [Nx plugins](https://nx.dev/concepts/nx-plugins?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects) and their [code generation](https://nx.dev/features/generate-code?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects) feature.

To install a new plugin you can use the `nx add` command. Here's an example of adding the React plugin:

```sh
npx nx add @nx/react
```

Use the plugin's generator to create new projects. For example, to create a new React app or library:

```sh
# Generate an app
npx nx g @nx/react:app demo

# Generate a library
npx nx g @nx/react:lib some-lib
```

You can use `npx nx list` to get a list of installed plugins. Then, run `npx nx list <plugin-name>` to learn about more specific capabilities of a particular plugin. Alternatively, [install Nx Console](https://nx.dev/getting-started/editor-setup?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects) to browse plugins and generators in your IDE.

[Learn more about Nx plugins &raquo;](https://nx.dev/concepts/nx-plugins?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects) | [Browse the plugin registry &raquo;](https://nx.dev/plugin-registry?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)

[Learn more about Nx on CI](https://nx.dev/ci/intro/ci-with-nx#ready-get-started-with-your-provider?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)

## Install Nx Console

Nx Console is an editor extension that enriches your developer experience. It lets you run tasks, generate code, and improves code autocompletion in your IDE. It is available for VSCode and IntelliJ.

[Install Nx Console &raquo;](https://nx.dev/getting-started/editor-setup?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)

## Useful links

Learn more:

- [Learn more about this workspace setup](https://nx.dev/getting-started/intro#learn-nx?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)
- [Learn about Nx on CI](https://nx.dev/ci/intro/ci-with-nx?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)
- [Releasing Packages with Nx release](https://nx.dev/features/manage-releases?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)
- [What are Nx plugins?](https://nx.dev/concepts/nx-plugins?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)

And join the Nx community:

- [Discord](https://go.nx.dev/community)
- [Follow us on X](https://twitter.com/nxdevtools) or [LinkedIn](https://www.linkedin.com/company/nrwl)
- [Our Youtube channel](https://www.youtube.com/@nxdevtools)
- [Our blog](https://nx.dev/blog?utm_source=nx_project&utm_medium=readme&utm_campaign=nx_projects)
