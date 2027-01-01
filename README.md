# Manifest

Manifest is an open-source framework for building websites and apps in plain HTML. Add one script and one stylesheet, and HTML gains routing, reusable components, reactive data, localization, a theme and utility classes, and 20+ pre-styled elements. There is no bundler and no required build step.

- Website and docs: [manifestx.dev](https://manifestx.dev)
- npm package: [`mnfst`](https://www.npmjs.com/package/mnfst)
- License: MIT

<br>

## 💾 Setup

Add two lines to the `<head>` of any HTML page:

```html
<script src="https://cdn.jsdelivr.net/npm/mnfst@latest/lib/manifest.min.js" data-tailwind></script>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/mnfst@latest/lib/manifest.min.css">
```

Or start a new project from the starter template. The command takes an exact version in place of `<version>`, so the same code runs every time; `npm view mnfst-starter version` prints the current one.

```sh
npx mnfst-starter@<version> my-site
```

See [Setup](https://manifestx.dev/docs/framework/getting-started/setup) and the [Starter Project](https://manifestx.dev/docs/framework/getting-started/starter-project) for details.

<br>

## ✅ What's included

Manifest is modular. Load everything, or only the modules a project uses. It's built on [Alpine.js](https://alpinejs.dev) and is compatible with Tailwind CSS utility classes.

**Core modules**
- [Components](https://manifestx.dev/docs/framework/core-modules/components): reusable HTML files used as custom elements, such as `<x-header>`
- [Router](https://manifestx.dev/docs/framework/core-modules/router): single-page routing with the `x-route` attribute
- [Local Data](https://manifestx.dev/docs/framework/core-modules/local-data): reactive content from CSV, JSON, YAML, and APIs
- [Localization](https://manifestx.dev/docs/framework/core-modules/localization): translations and multilingual content
- [Markdown](https://manifestx.dev/docs/framework/core-modules/markdown), [Rich Text](https://manifestx.dev/docs/framework/core-modules/rich-text), and [Visual Editing](https://manifestx.dev/docs/framework/core-modules/edit)
- [Form Submissions](https://manifestx.dev/docs/framework/core-modules/submissions), [Payments](https://manifestx.dev/docs/framework/core-modules/payments), and [Chat](https://manifestx.dev/docs/framework/core-modules/chat)
- [Virtual Lists](https://manifestx.dev/docs/framework/core-modules/virtual), [Computed Values](https://manifestx.dev/docs/framework/core-modules/computed), and [Devices](https://manifestx.dev/docs/framework/core-modules/device)

**Cloud modules** (optional, using [Appwrite](https://manifestx.dev/docs/framework/appwrite-modules))
- Sign-in, users, and teams
- Databases with realtime updates
- File storage and presence

**Styles and elements**
- [Theme](https://manifestx.dev/docs/framework/styles/theme) variables, [colour modes](https://manifestx.dev/docs/framework/styles/color-modes), [utility classes](https://manifestx.dev/docs/framework/styles/utilities), and a CSS reset
- 20+ [elements](https://manifestx.dev/docs/framework/elements), including buttons, forms, dialogs, dropdowns, charts, date pickers, and comboboxes

**Publishing**
- [Websites](https://manifestx.dev/docs/framework/publishing/websites) prerendered for [search engines and AI assistants](https://manifestx.dev/docs/framework/publishing/seo-aeo), [web apps](https://manifestx.dev/docs/framework/publishing/web-apps), and [native apps](https://manifestx.dev/docs/framework/publishing/native-apps)

<br>

## 📦 Packages

| Package | What it does |
|---|---|
| [`mnfst`](https://www.npmjs.com/package/mnfst) | The framework: scripts and stylesheets |
| [`mnfst-starter`](https://www.npmjs.com/package/mnfst-starter) | Creates a new project from the starter template |
| [`mnfst-run`](https://www.npmjs.com/package/mnfst-run) | Local preview server |
| [`mnfst-render`](https://www.npmjs.com/package/mnfst-render) | Prerenders a project to static HTML |
| [`mnfst-test`](https://www.npmjs.com/package/mnfst-test) | Project checks and testing tools |
| [`mnfst-types`](https://www.npmjs.com/package/mnfst-types) | TypeScript types generated from a project |
| [`mnfst-export`](https://www.npmjs.com/package/mnfst-export) | Batch exports to PDF, images, CSV, JSON, and RSS |
| [`mnfst-publish`](https://www.npmjs.com/package/mnfst-publish) | Publishes a project to Manifest hosting |
| [`mnfst-docs`](https://www.npmjs.com/package/mnfst-docs) | Documentation site template |

<br>

## 📚 Documentation

Full documentation is at [manifestx.dev/docs](https://manifestx.dev/docs). For AI assistants, the whole site is available as Markdown at [manifestx.dev/llms-full.txt](https://manifestx.dev/llms-full.txt), with an index at [manifestx.dev/llms.txt](https://manifestx.dev/llms.txt).

To build and publish with an AI assistant instead of writing code, see the [Manifest plugin](https://manifestx.dev/docs/platform/introduction) for Claude, ChatGPT/Codex, and Grok Build.

<br>

## 🛠 Development

- `npm run start:src` — dev server for the `src/` test project
- `npm run build` — regenerate `lib/` from `src/` and re-sync `packages/*`

<br>

## 📦 Publishing

Each package publishes independently to npm. The `release:*` scripts auto-bump the patch version (e.g. `0.5.65 → 0.5.66`) and publish — no manual version edits needed. The bump is **not** auto-committed, so it lands in your working tree alongside whatever changes triggered the release.

| Command | Package | Path |
|---|---|---|
| `npm run release` | `mnfst` | (root) |
| `npm run release:run` | `mnfst-run` | `packages/run/` |
| `npm run release:render` | `mnfst-render` | `packages/render/` |
| `npm run release:publish` | `mnfst-publish` | `packages/publish/` |
| `npm run release:types` | `mnfst-types` | `packages/types/` |
| `npm run release:starter` | `mnfst-starter` | `packages/create-starter/` |

Run only the scripts whose package you actually changed (`npm run release:all` publishes everything).

For a **minor** or **major** bump, run `npm version minor` (or `major`) inside the relevant package directory before publishing:
```sh
cd packages/render
npm version minor --no-git-tag-version
npm publish --auth-type=web
```

After publishing, commit the version bump(s) along with your changes and push.

<br>

## 📄 License

Manifest is provided under MIT license.
