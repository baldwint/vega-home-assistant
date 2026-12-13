import {describe, expect, it} from 'vitest';
import {
  historyRow,
  mergeDelta,
  normalizeEntities,
  numericValue,
  stateRow,
  statisticsRow,
  templateRows,
  windowMs,
} from '../src/data.js';
import type {HomeAssistant, Row} from '../src/types.js';

const hass = {
  states: {
    'sensor.temp': {
      entity_id: 'sensor.temp',
      state: '21.5',
      attributes: {friendly_name: 'Temperature', unit_of_measurement: '°C'},
      last_changed: '2026-01-01T00:00:00.000Z',
      last_updated: '2026-01-01T00:00:10.000Z',
    },
  },
} as unknown as HomeAssistant;

describe('normalizeEntities', () => {
  it('accepts strings and objects', () => {
    expect(normalizeEntities(['sensor.a', {entity: 'sensor.b', name: 'B'}])).toEqual([
      {entity: 'sensor.a'},
      {entity: 'sensor.b', name: 'B'},
    ]);
  });

  it('rejects empty lists and invalid ids', () => {
    expect(() => normalizeEntities([])).toThrow();
    expect(() => normalizeEntities(['nodomain'])).toThrow();
  });
});

describe('windowMs', () => {
  it('defaults to 24 hours', () => {
    expect(windowMs({})).toBe(24 * 3_600_000);
  });

  it('adds up the units', () => {
    expect(windowMs({days: 1, hours: 2, minutes: 30})).toBe((26 * 60 + 30) * 60_000);
  });

  it('rejects non-positive windows', () => {
    expect(() => windowMs({hours: 0})).toThrow();
  });
});

describe('numericValue', () => {
  it('parses numbers and returns null otherwise', () => {
    expect(numericValue('21.5')).toBe(21.5);
    expect(numericValue('unavailable')).toBeNull();
    expect(numericValue('')).toBeNull();
  });
});

describe('rows', () => {
  it('builds history rows', () => {
    expect(historyRow({entity: 'sensor.temp'}, {s: '20', lu: 1700000000.5}, hass)).toEqual({
      entity_id: 'sensor.temp',
      name: 'Temperature',
      time: 1700000000500,
      state: '20',
      value: 20,
      unit: '°C',
    });
  });

  it('prefers the configured name and tolerates unknown entities', () => {
    const row = historyRow({entity: 'sensor.gone', name: 'Gone'}, {s: 'unknown', lu: 1}, hass);
    expect(row).toMatchObject({name: 'Gone', value: null, unit: null});
  });

  it('builds statistics rows', () => {
    expect(statisticsRow({entity: 'sensor.temp'}, {start: 1000, end: 2000, mean: 3, min: 1, max: 5}, hass)).toEqual({
      entity_id: 'sensor.temp',
      name: 'Temperature',
      time: 1000,
      start: 1000,
      end: 2000,
      mean: 3,
      min: 1,
      max: 5,
      unit: '°C',
    });
  });

  it('builds state rows', () => {
    expect(stateRow({entity: 'sensor.temp'}, hass)).toMatchObject({
      state: '21.5',
      value: 21.5,
      time: Date.parse('2026-01-01T00:00:10.000Z'),
    });
    expect(stateRow({entity: 'sensor.gone'}, hass)).toMatchObject({state: null, value: null, time: null});
  });
});

describe('mergeDelta', () => {
  const row = (time: number, extra: Row = {}): Row => ({time, ...extra});

  it('copies the first delta', () => {
    const insert = [row(1)];
    const merged = mergeDelta(undefined, {insert});
    expect(merged.insert).toEqual(insert);
    expect(merged.insert).not.toBe(insert);
  });

  it('lets a reset discard what was pending', () => {
    const merged = mergeDelta({insert: [row(1)], remove: () => true}, {reset: true, insert: [row(2)]});
    expect(merged).toMatchObject({reset: true, insert: [row(2)]});
    expect(merged.remove).toBeUndefined();
  });

  it('keeps a pending reset', () => {
    const merged = mergeDelta({reset: true, insert: [row(1)]}, {insert: [row(2)]});
    expect(merged.reset).toBe(true);
    expect(merged.insert).toEqual([row(1), row(2)]);
  });

  it('applies later removals to pending inserts and combines predicates', () => {
    const merged = mergeDelta(
      {remove: (r) => (r.time as number) < 5, insert: [row(10), row(11, {extended: true})]},
      {remove: (r) => r.extended === true, insert: [row(12, {extended: true})]},
    );
    expect(merged.insert).toEqual([row(10), row(12, {extended: true})]);
    expect(merged.remove!(row(1))).toBe(true);
    expect(merged.remove!(row(7, {extended: true}))).toBe(true);
    expect(merged.remove!(row(7))).toBe(false);
  });
});

describe('templateRows', () => {
  it('accepts a list and a JSON string', () => {
    const rows = [{time: 1765600000000, elevation: -12.3, level: 'low'}];
    expect(templateRows(rows)).toEqual(rows);
    expect(templateRows(JSON.stringify(rows))).toEqual(rows);
  });

  it('converts an ISO time to milliseconds', () => {
    expect(templateRows('[{"time": "2026-01-01T01:00:00+01:00", "value": null}]')).toEqual([
      {time: Date.UTC(2026, 0, 1), value: null},
    ]);
  });

  it('copies the rows', () => {
    const row = {time: 1};
    expect(templateRows([row])[0]).not.toBe(row);
  });

  it('rejects results that are not an array of objects', () => {
    expect(() => templateRows('not json')).toThrow(/valid JSON/);
    expect(() => templateRows('{"time": 1}')).toThrow(/array/);
    expect(() => templateRows(42)).toThrow(/array/);
    expect(() => templateRows([1])).toThrow(/Item 0/);
    expect(() => templateRows([{time: 'yesterday'}])).toThrow(/not a date/);
  });
});
