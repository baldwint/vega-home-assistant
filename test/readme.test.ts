import fs from 'node:fs';
import {describe, expect, it} from 'vitest';
import * as vega from 'vega';
import {compile} from 'vega-lite';
import {parse, type Tags} from 'yaml';
import {normalizeEntities} from '../src/data.js';
import {chartSpec, injectData, resolveSources} from '../src/spec.js';
import type {HomeAssistant, Row, SourceConfig, VegaCardConfig} from '../src/types.js';

/** The examples in the README are what people and assistants copy, so make sure that they run. */

/** Home Assistant freezes the configuration of a card, including the spec and any inline data in it. */
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
/**
 * Home Assistant reads YAML 1.1 with PyYAML, where a bare `on` key is the boolean true. Unlike the YAML 1.1 schema of
 * the yaml package, PyYAML does not read `y` and `n` as booleans.
 */
const pyyamlBooleans = (tags: Tags) =>
  tags.map((tag) =>
    typeof tag === 'object' && tag.tag === 'tag:yaml.org,2002:bool' && 'test' in tag && tag.test
      ? {
          ...tag,
          test: tag.test.test('y')
            ? /^(?:[Yy]es|YES|[Tt]rue|TRUE|[Oo]n|ON)$/
            : /^(?:[Nn]o|NO|[Ff]alse|FALSE|[Oo]ff|OFF)$/,
        }
      : tag,
  );
const examples = [...readme.matchAll(/```yaml\n([\s\S]*?)```/g)].map((match) =>
  deepFreeze(parse(match[1], {version: '1.1', customTags: pyyamlBooleans}) as VegaCardConfig),
);
const hass = {states: {}} as HomeAssistant;

/** A few rows of the shape that a source of this type produces. */
function sampleRows(source: SourceConfig): Row[] {
  if (source.type === 'template') {
    // Template rows have whatever fields the template renders. The README examples render `time` and `value`.
    return [0, 1, 2, 3].map((step) => ({time: Date.UTC(2026, 0, 1) + step * 3_600_000, value: 0.1 * step}));
  }
  const type = source.type;
  return normalizeEntities(source.entities).flatMap((ref, i) =>
    [0, 1, 2, 3].map((step) => {
      const time = Date.UTC(2026, 0, 1) + (step * 4 + i) * 60_000;
      const base = {entity_id: ref.entity, name: ref.name ?? ref.entity, time, unit: null};
      if (type === 'statistics') {
        return {...base, start: time, end: time + 60_000, mean: 10 + step, min: 9 + step, max: 11 + step};
      }
      const value = step === 2 && i === 0 ? null : 10 * (i + 1) + step;
      const attributes = {elevation: 20, azimuth: 180};
      return {...base, state: String(value), value, ...(type === 'states' ? {attributes} : {})};
    }),
  );
}

async function run(config: VegaCardConfig) {
  const rows = new Map<string, Row[]>();
  for (const [name, source] of Object.entries(resolveSources(config))) {
    rows.set(name, sampleRows(source));
  }
  const {spec: sized, mode} = chartSpec(config, hass);
  const spec = injectData(sized, mode, rows);
  const warnings: string[] = [];
  const logger = vega.logger(vega.Warn);
  // There is no window to listen to in Node, and Vega-Lite always reports the autosize of an ordinal axis.
  const expected = /event source: window|Dropping "fit-y"/;
  logger.warn = (...args: unknown[]) => {
    const message = args.join(' ');
    if (!expected.test(message)) {
      warnings.push(message);
    }
    return logger;
  };
  const vegaSpec = mode === 'vega-lite' ? compile(spec as never, {logger: logger as never}).spec : (spec as vega.Spec);
  const view = new vega.View(vega.parse(vegaSpec), {renderer: 'none', logger});
  view.width(300);
  await view.runAsync();
  return {view, warnings};
}

describe('README examples', () => {
  it('has examples', () => {
    expect(examples.length).toBeGreaterThanOrEqual(5);
  });

  it('quotes keys that Home Assistant would read as booleans, such as "on"', () => {
    const booleanKeys = (value: unknown): string[] =>
      value && typeof value === 'object'
        ? Object.entries(value).flatMap(([key, child]) => [
            ...(key === 'true' || key === 'false' ? [key] : []),
            ...booleanKeys(child),
          ])
        : [];
    expect(examples.flatMap(booleanKeys)).toEqual([]);
  });

  it.each(examples.map((config, i) => [`${i + 1}: ${config.title ?? 'untitled'}`, config] as const))(
    'runs example %s',
    async (_name, config) => {
      const {view, warnings} = await run(config);
      expect(warnings).toEqual([]);
      view.finalize();
    },
  );

  it('keeps the tooltip recipes working when a point is selected', async () => {
    const recipes = examples.filter((config) => JSON.stringify(config.spec ?? {}).includes('"hover"'));
    expect(recipes).toHaveLength(2);

    for (const config of recipes) {
      const {view, warnings} = await run(config);
      const select = JSON.stringify(config.spec).match(/"fields":(\[[^\]]*\])/)!;
      const fields = JSON.parse(select[1]) as string[];
      const values = fields.map((field) =>
        field === 'time' ? Date.UTC(2026, 0, 1) : field === 'name' ? 'Bedroom' : 12,
      );
      view.data('hover_store', [{unit: 'layer_1', fields: fields.map((field) => ({type: 'E', field})), values}]);
      await view.runAsync();
      expect(warnings).toEqual([]);

      // The highlight marks are positioned by expressions that read the selection.
      const items: {x: number; y: number; opacity: number}[] = [];
      const collect = (node: any) => {
        if (node.marktype === 'symbol' && node.items.length <= 2) {
          items.push(...node.items);
        }
        (node.items ?? []).forEach((item: any) => (item.items ?? []).forEach(collect));
      };
      collect((view.scenegraph() as any).root);
      const visible = items.filter((item) => item.opacity === 1);
      expect(visible.length).toBeGreaterThan(0);
      for (const item of visible) {
        expect(Number.isFinite(item.x) && Number.isFinite(item.y)).toBe(true);
      }
      view.finalize();
    }
  });
});
