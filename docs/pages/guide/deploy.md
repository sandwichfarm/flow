# Build and deploy

The site is a static [VitePress build](https://vitepress.dev/guide/deploy) with local search, self-hosted fonts, two browser examples and generated references. Its production origin is `https://flow.wubl.one`.

## Build locally

Use Node.js 26, pnpm 10.24.0, Rust with Cargo and the Wasm target. The workflow pins Rust 1.99.1. Install the build inputs once, then use the package and Cargo lockfiles for subsequent builds.

```sh
rustup target add wasm32-unknown-unknown
pnpm install --frozen-lockfile
pnpm exec playwright install chromium firefox webkit
pnpm generate
pnpm docs:build
pnpm docs:test
```

For authoring, run `pnpm docs:dev` after generating the runtime. Edit Markdown in `docs/pages` or the normative documents in `spec`. Restart the dev server after changing the lab, examples, API declarations, static assets or Rust sources. Regenerate the browser runtime after processor or binding changes.

During development, the manifest identifies its scope as `development-static-assets`. Its checksums cover local static files. Generated VitePress pages and search bundles enter the checksums in the release build. Source links point to the protocol branch for previews and the merged branch for main builds in GitHub Actions.

To inspect the production artifact, serve `docs/dist` at the root of a local HTTP server.

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory docs/dist
```

Open `http://127.0.0.1:4173/`. Check the home page, search, <a href="/lab/" target="_self" rel="external">lab</a>, [machine index](/manifest.json) and [runtime license notices](/licenses.txt). The separate <a href="/flow-lab.html" download="flow-lab.html">offline HTML lab</a> also works as a saved file.

## Verify the artifact

The build emits `SHA256SUMS` over every other file in the release tree. On Linux, run `sha256sum --check SHA256SUMS` inside `docs/dist`. On macOS use `shasum -a 256 -c SHA256SUMS`. Keep the workflow artifact and its digest with the commit ID.

The browser checks run headlessly against a local static server. They cover HTML and Wasm, bad input, local links, navigation, Markdown twins, responsive layouts and the saved offline file. The identical source examples and vector bytes are available under [agent resources](../agents/index.md).

## Production configuration

The [Bunny Sites CLI](https://bunny.net/docs/cli/commands/sites) publishes a directory as the live site. Use the dedicated site `wubl-flow` and serve from the root with SPA fallback disabled. Routes include both directory indexes and explicit `.html` pages. An unknown resource should return a real 404.

For a new environment, attach the custom domain to the intended site before changing DNS. Check ownership and conflicting records. Follow the generated CNAME target for that site's pull zone, wait for the domain certificate and verify HTTPS on `flow.wubl.one`. Keep unrelated DNS records unchanged. Test the final hostname, TLS chain and MIME types, especially JavaScript, JSON, CSS, Markdown and `application/wasm`.

## Publish a reviewed build

The **FLOW documentation** workflow builds and checks pull requests and main without deployment credentials. To publish, dispatch the workflow on `main` and select **Publish**. The job checks that its verified commit is still the tip of `main`. Only the publish step receives the Bunny API key. Maintainers can add review and branch rules to the [production environment](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments).

The publish job downloads the current run's checked artifact, verifies its checksums and uses the full commit SHA as the deployment ID. The workflow does not provision infrastructure. After publishing, verify the live checksum list, open a deep link directly, check search and run both lab examples. Confirm a missing page returns 404.

## Roll back

Record the current and previous deploy IDs before release. If verification fails, use the authorized operator account to inspect the available deployments, then publish the last verified ID.

```sh
bunny sites deployments list wubl-flow --no-link
bunny sites deployments publish "$VERIFIED_DEPLOY_ID" --site wubl-flow --no-link --force
```

Confirm the active ID and check the same production URLs and checksums again. Retain the failed release and its diagnostics for investigation.
