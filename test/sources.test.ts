import {describe, expect, it, vi} from 'vitest';
import {createSource, TemplateSource, type RenderTemplateMessage} from '../src/sources.js';
import type {Delta, HomeAssistant} from '../src/types.js';

/** A connection that records `render_template` subscriptions and lets the test send their events. */
function fakeHass(reject?: unknown) {
  const subscriptions: {message: Record<string, unknown>; send: (event: RenderTemplateMessage) => void}[] = [];
  const unsubscribe = vi.fn();
  const hass = {
    states: {},
    connection: {
      subscribeMessage(callback: (event: RenderTemplateMessage) => void, message: Record<string, unknown>) {
        subscriptions.push({message, send: callback});
        return reject === undefined ? Promise.resolve(unsubscribe) : Promise.reject(reject);
      },
    },
  } as unknown as HomeAssistant;
  return {hass, subscriptions, unsubscribe};
}

function start(source: TemplateSource, hass: HomeAssistant) {
  const changes: Delta[] = [];
  const errors: unknown[] = [];
  source.start(hass, {change: (delta) => changes.push(delta), error: (error) => errors.push(error)});
  return {changes, errors};
}

describe('TemplateSource', () => {
  it('is created for the template type and needs a template', () => {
    expect(createSource('t', {type: 'template', template: '[]'})).toBeInstanceOf(TemplateSource);
    expect(() => createSource('t', {type: 'template'} as never)).toThrow(/template/);
  });

  it('subscribes to render_template in strict mode', () => {
    const {hass, subscriptions} = fakeHass();
    start(new TemplateSource({type: 'template', template: '{{ x }}', variables: {x: 1}}), hass);
    expect(subscriptions.map((s) => s.message)).toEqual([
      {type: 'render_template', template: '{{ x }}', variables: {x: 1}, strict: true, report_errors: true},
    ]);
  });

  it('replaces the rows on every result', () => {
    const {hass, subscriptions} = fakeHass();
    const {changes, errors} = start(new TemplateSource({type: 'template', template: '…'}), hass);
    subscriptions[0].send({result: [{time: '2026-01-01T00:00:00Z', value: 1}]});
    subscriptions[0].send({result: '[{"time": 5, "value": null}]', listeners: {}} as RenderTemplateMessage);
    expect(changes).toEqual([
      {reset: true, insert: [{time: Date.UTC(2026, 0, 1), value: 1}]},
      {reset: true, insert: [{time: 5, value: null}]},
    ]);
    expect(errors).toEqual([]);
  });

  it('reports template errors and results that are not rows', () => {
    const {hass, subscriptions} = fakeHass();
    const {changes, errors} = start(new TemplateSource({type: 'template', template: '…'}), hass);
    subscriptions[0].send({error: "UndefinedError: 'x' is undefined", level: 'ERROR'});
    subscriptions[0].send({result: 'hello'});
    expect(changes).toEqual([]);
    expect(errors.map((e) => (e as Error).message)).toEqual([
      "UndefinedError: 'x' is undefined",
      expect.stringMatching(/valid JSON/),
    ]);
  });

  it('logs warnings without reporting them as errors', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const {hass, subscriptions} = fakeHass();
    const {errors} = start(new TemplateSource({type: 'template', template: '…'}), hass);
    subscriptions[0].send({error: 'Template variable warning', level: 'WARNING'});
    expect(errors).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('reports a failed subscription', async () => {
    const {hass} = fakeHass({code: 'template_error', message: 'TemplateSyntaxError'});
    const {errors} = start(new TemplateSource({type: 'template', template: '{{'}), hass);
    await Promise.resolve();
    expect(errors).toEqual([{code: 'template_error', message: 'TemplateSyntaxError'}]);
  });

  it('unsubscribes and ignores late results after stop', async () => {
    const {hass, subscriptions, unsubscribe} = fakeHass();
    const source = new TemplateSource({type: 'template', template: '…'});
    const {changes} = start(source, hass);
    source.stop();
    await Promise.resolve();
    expect(unsubscribe).toHaveBeenCalledOnce();
    subscriptions[0].send({result: []});
    expect(changes).toEqual([]);
  });
});
