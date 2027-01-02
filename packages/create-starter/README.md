# mnfst-starter

Creates a new [Manifest](https://manifestx.dev) project from the starter template. Manifest is an open-source framework for building websites and apps in plain HTML, with no build step.

## Usage

Each command takes an exact version in place of `<version>`, so the same code runs every time. `npm view mnfst-starter version` prints the current one.

In a new folder:

```sh
npx mnfst-starter@<version> my-site
```

In the current folder:

```sh
npx mnfst-starter@<version> --here
```

Add `--name "My Site"` to set a project name that differs from the folder name. Run `npx mnfst-starter@<version> --help` to list every option.

## What you get

An `index.html`, a `manifest.json`, a `manifest.theme.css`, and example components, data, and assets. Preview it from inside the project folder with `mnfst-run`, versioned the same way:

```sh
cd my-site
npx mnfst-run@<version>
```

## Documentation

- [Starter Project](https://manifestx.dev/docs/framework/getting-started/starter-project)
- [Framework docs](https://manifestx.dev/docs/framework)

## License

MIT
