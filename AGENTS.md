# Agent guide

Experimental Home Assistant dashboard card (`custom:vega-card`) that renders Vega and Vega-Lite specs with Vega-Embed and feeds them data from Home Assistant. See `README.md` for the user-facing configuration.

## Commands

```sh
npm install
npm run dev           # demo with a mock Home Assistant at http://localhost:5173/demo/
npm run typecheck
npm test              # vitest, runs in Node without a DOM
npm run build         # dist/vega-card.js plus the Vega chunk
npm run format        # prettier; CI runs format:check
```

Run `format`, `typecheck`, `test`, and `build` before committing. CI runs all four.

## Layout

- `src/vega-card.ts`: the custom element. Lifecycle, sources, resizing, error display. Must not import Vega at runtime, only types.
- `src/chart.ts`: everything that needs Vega at runtime. Loaded with a dynamic `import()` so that Vega is a separate chunk.
- `src/sources.ts`: one class per dataset type (`history`, `statistics`, `states`, `template`). Each talks to Home Assistant and emits `Delta`s.
- `src/data.ts`: pure helpers that turn Home Assistant messages into rows, and `mergeDelta`.
- `src/spec.ts`: pure helpers for specs. Mode detection, the `entities` shorthand, responsive sizing, theme config, initial data injection.
- `src/types.ts`: config types and the minimal subset of Home Assistant types the card uses.
- `demo/`: a page with a fake `hass` object and a stand-in `ha-card`. Not part of the bundle.
- `test/`: unit tests for `data.ts` and `spec.ts`, and `readme.test.ts`, which runs every YAML example in the README with sample rows. Keep README examples complete card configs so that the test can run them. Several compile specs with Vega-Lite and run them in a headless Vega view.

## How it works

- Home Assistant calls `setConfig` and sets `hass` on every state change. The card starts once it is connected and has both.
- Each source emits deltas (`reset`, `remove` predicate, `insert`). The card merges deltas per dataset and applies them as one Vega changeset, at most once per second, because every update reruns the transforms of the spec over the whole dataset. A second `view.change` on the same dataset before a run would overwrite the first, which is why they are merged.
- The chart is created only after every dataset has delivered once. The first rows are injected into the spec so that the first render is not empty.
- `generation` is bumped on every teardown. Async callbacks compare it to drop stale work.
- A theme change (light or dark) tears the chart down and creates it again.

## Conventions and pitfalls

- Keep the entry chunk small. Anything that imports `vega`, `vega-lite`, or `vega-embed` at runtime belongs in `src/chart.ts`.
- Home Assistant deep-freezes the card configuration. Never hand objects from the config to Vega, which tags data rows with a symbol id. `chartSpec` copies the spec. The demo and the README test freeze their configs to catch this.
- Rows are plain objects. Vega tags ingested rows with a symbol id, so copy a row before reusing it in another insert.
- Timestamps in rows are milliseconds since the epoch.
- Theme colors are read from CSS custom properties and resolved through a probe element because a canvas cannot parse every CSS color function.
- Vega-Lite and Vega take different config: Vega-Lite has a top-level `font` and mark `color`, Vega needs fonts per guide and `fill` or `stroke`. See `themeConfig`.
- Hover interactions must not re-encode per-row marks or change a scale domain, or they lag with a few thousand rows. The shorthand keeps the selection marks static and positions the hover rule and points with expressions from the selection's values. Measure with the demo at `?step=30` (seconds between states) before changing it.
- The shorthand's tooltip uses Vega's `prev_value` window operation, which Vega-Lite passes through but does not declare in its schema. A test covers it.
- The README section "Writing charts" is what people and assistants follow when they write specs. Put guidance for spec authors there, not here.
- Examples in the README and the demo follow chart design best practices. Pick the mark and scales that fit the data, for instance no bars for temperatures or other quantities without a meaningful zero.
- The Home Assistant websocket message shapes (`history/stream`, `recorder/statistics_during_period`, `render_template`) are not covered by tests against a real server. Check changes to `sources.ts` on a real instance.
- Code style follows the Vega-Lite repository: prettier with the config in `prettier.config.js`, comments only where the reason is not obvious.

## Releases and HACS

- `dist/` is not committed. Pushing a tag `vX.Y.Z` triggers `.github/workflows/release.yml`, which builds and creates the GitHub release with every `dist/*.js` file attached. HACS downloads all assets of the release, so the chunk comes along with `vega-card.js`.
- Do not create releases by hand. A release that is published before its files are attached breaks HACS validation and installs until the upload finishes.
- To release: bump `version` in `package.json`, run `npm install --package-lock-only`, commit, push, wait for CI, then `git tag -a vX.Y.Z -m "<release notes>"` and `git push origin vX.Y.Z`. The tag message becomes the release notes.
- `hacs.json` names the entry file. The HACS workflow validates the repository and needs at least one release with the entry file.
- Changes to examples, the demo, or docs do not need a release.
- The README screenshot `docs/demo.png` is a capture of the demo page at 1100 px width in the light theme. Retake it when the demo cards change.
