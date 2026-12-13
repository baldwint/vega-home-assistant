import {
  historyRow,
  normalizeEntities,
  stateRow,
  statisticsRow,
  templateRows,
  windowMs,
  type CompressedState,
  type EntityRef,
  type StatisticValue,
} from './data.js';
import type {
  Delta,
  HassEntity,
  HistorySourceConfig,
  HomeAssistant,
  Row,
  SourceConfig,
  StatesSourceConfig,
  StatisticsSourceConfig,
  TemplateSourceConfig,
  Unsubscribe,
} from './types.js';

export interface SourceCallbacks {
  change(delta: Delta): void;
  error(error: unknown): void;
}

/** Keeps one named dataset up to date with data from Home Assistant. */
export interface Source {
  start(hass: HomeAssistant, callbacks: SourceCallbacks): void;
  /** Called whenever Home Assistant hands the card a new `hass` object. */
  update(hass: HomeAssistant): void;
  stop(): void;
}

const PRUNE_INTERVAL = 60_000;

interface HistoryStreamMessage {
  states: Record<string, CompressedState[]>;
}

/** Recorder history as a live stream: the initial window followed by every new state. */
export class HistorySource implements Source {
  private readonly entities: EntityRef[];
  private readonly window: number;
  private readonly extend: boolean;
  private hass!: HomeAssistant;
  private callbacks?: SourceCallbacks;
  private unsubscribe?: Promise<Unsubscribe>;
  private timer?: ReturnType<typeof setInterval>;
  private readonly last = new Map<string, Row>();

  constructor(config: HistorySourceConfig) {
    this.entities = normalizeEntities(config.entities);
    this.window = windowMs(config);
    this.extend = config.extend_to_now ?? false;
  }

  start(hass: HomeAssistant, callbacks: SourceCallbacks) {
    this.hass = hass;
    this.callbacks = callbacks;
    this.unsubscribe = hass.connection.subscribeMessage<HistoryStreamMessage>((message) => this.receive(message), {
      type: 'history/stream',
      entity_ids: this.entities.map((e) => e.entity),
      start_time: new Date(Date.now() - this.window).toISOString(),
      minimal_response: true,
      no_attributes: true,
      significant_changes_only: false,
    });
    this.unsubscribe.catch((error) => callbacks.error(error));
    this.timer = setInterval(() => this.emit([]), PRUNE_INTERVAL);
  }

  update(hass: HomeAssistant) {
    this.hass = hass;
  }

  stop() {
    clearInterval(this.timer);
    this.unsubscribe?.then((unsubscribe) => unsubscribe()).catch(() => undefined);
    this.unsubscribe = undefined;
    this.callbacks = undefined;
    this.last.clear();
  }

  private receive(message: HistoryStreamMessage) {
    const rows: Row[] = [];
    for (const ref of this.entities) {
      for (const state of message.states?.[ref.entity] ?? []) {
        const row = historyRow(ref, state, this.hass);
        rows.push(row);
        const last = this.last.get(ref.entity);
        if (!last || (row.time as number) >= (last.time as number)) {
          // Copy before Vega ingests the row and tags it with a tuple id.
          this.last.set(ref.entity, {...row});
        }
      }
    }
    if (rows.length > 0) {
      this.emit(rows);
    }
  }

  /** Inserts new rows, drops rows that left the time window, and moves the rows that extend the data to now. */
  private emit(rows: Row[]) {
    const now = Date.now();
    const cutoff = now - this.window;
    const insert = [...rows];
    if (this.extend) {
      for (const last of this.last.values()) {
        insert.push({...last, time: now, extended: true});
      }
    }
    this.callbacks?.change({
      remove: (row) => row.extended === true || (row.time as number) < cutoff,
      insert,
    });
  }
}

/** Long-term statistics, refetched on an interval. */
export class StatisticsSource implements Source {
  private readonly entities: EntityRef[];
  private readonly window: number;
  private readonly refresh: number;
  private hass!: HomeAssistant;
  private callbacks?: SourceCallbacks;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly config: StatisticsSourceConfig) {
    this.entities = normalizeEntities(config.entities);
    this.window = windowMs(config);
    this.refresh = Math.max(10, config.refresh_interval ?? 300) * 1000;
  }

  start(hass: HomeAssistant, callbacks: SourceCallbacks) {
    this.hass = hass;
    this.callbacks = callbacks;
    void this.fetch();
    this.timer = setInterval(() => void this.fetch(), this.refresh);
  }

  update(hass: HomeAssistant) {
    this.hass = hass;
  }

  stop() {
    clearInterval(this.timer);
    this.callbacks = undefined;
  }

  private async fetch() {
    const callbacks = this.callbacks;
    try {
      const result = await this.hass.callWS<Record<string, StatisticValue[]>>({
        type: 'recorder/statistics_during_period',
        start_time: new Date(Date.now() - this.window).toISOString(),
        statistic_ids: this.entities.map((e) => e.entity),
        period: this.config.period ?? 'hour',
        types: this.config.stat_types ?? ['mean', 'min', 'max'],
      });
      if (callbacks !== this.callbacks) {
        return;
      }
      const rows = this.entities.flatMap((ref) =>
        (result[ref.entity] ?? []).map((value) => statisticsRow(ref, value, this.hass)),
      );
      callbacks?.change({reset: true, insert: rows});
    } catch (error) {
      callbacks?.error(error);
    }
  }
}

/** The current state of each entity, one row per entity. */
export class StatesSource implements Source {
  private readonly entities: EntityRef[];
  private callbacks?: SourceCallbacks;
  private seen: (HassEntity | undefined)[] = [];

  constructor(config: StatesSourceConfig) {
    this.entities = normalizeEntities(config.entities);
  }

  start(hass: HomeAssistant, callbacks: SourceCallbacks) {
    this.callbacks = callbacks;
    this.seen = [];
    this.update(hass, true);
  }

  update(hass: HomeAssistant, force = false) {
    const current = this.entities.map((ref) => hass.states[ref.entity]);
    if (!force && current.every((entity, i) => entity === this.seen[i])) {
      return;
    }
    this.seen = current;
    this.callbacks?.change({reset: true, insert: this.entities.map((ref) => stateRow(ref, hass))});
  }

  stop() {
    this.callbacks = undefined;
  }
}

/** An event of a `render_template` subscription. */
export type RenderTemplateMessage = {result: unknown} | {error: string; level?: string};

/** Rows rendered by a Home Assistant template, rendered again whenever the entities or times it uses change. */
export class TemplateSource implements Source {
  private callbacks?: SourceCallbacks;
  private unsubscribe?: Promise<Unsubscribe>;

  constructor(private readonly config: TemplateSourceConfig) {
    if (typeof config.template !== 'string' || config.template.trim() === '') {
      throw new Error('A template dataset needs a `template`');
    }
  }

  start(hass: HomeAssistant, callbacks: SourceCallbacks) {
    this.callbacks = callbacks;
    // The websocket library subscribes again after a reconnect, and Home Assistant then sends a full result.
    this.unsubscribe = hass.connection.subscribeMessage<RenderTemplateMessage>((message) => this.receive(message), {
      type: 'render_template',
      template: this.config.template,
      ...(this.config.variables ? {variables: this.config.variables} : {}),
      strict: true,
      report_errors: true,
    });
    this.unsubscribe.catch((error) => callbacks.error(error));
  }

  update() {}

  stop() {
    this.unsubscribe?.then((unsubscribe) => unsubscribe()).catch(() => undefined);
    this.unsubscribe = undefined;
    this.callbacks = undefined;
  }

  private receive(message: RenderTemplateMessage) {
    const callbacks = this.callbacks;
    if (!callbacks) {
      return;
    }
    if ('error' in message) {
      // Warnings are logged but do not stop a result from arriving.
      if (message.level === 'WARNING') {
        console.warn('vega-card: template warning:', message.error);
      } else {
        callbacks.error(new Error(message.error));
      }
      return;
    }
    try {
      callbacks.change({reset: true, insert: templateRows(message.result)});
    } catch (error) {
      callbacks.error(error);
    }
  }
}

export function createSource(name: string, config: SourceConfig): Source {
  switch (config?.type) {
    case 'history':
      return new HistorySource(config);
    case 'statistics':
      return new StatisticsSource(config);
    case 'states':
      return new StatesSource(config);
    case 'template':
      return new TemplateSource(config);
    default:
      throw new Error(
        `Dataset "${name}" has unknown type ${JSON.stringify((config as {type?: unknown})?.type)}. ` +
          'Use "history", "statistics", "states", or "template".',
      );
  }
}
