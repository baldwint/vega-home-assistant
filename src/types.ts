/** Minimal subset of the Home Assistant frontend types that the card relies on. */

export interface HassEntity {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
}

export type Unsubscribe = () => Promise<void> | void;

export interface HomeAssistant {
  states: Record<string, HassEntity>;
  themes?: {darkMode?: boolean};
  connection: {
    subscribeMessage<T>(callback: (message: T) => void, message: Record<string, unknown>): Promise<Unsubscribe>;
  };
  callWS<T>(message: Record<string, unknown>): Promise<T>;
}

export type EntityConfig = string | {entity: string; name?: string};

export interface TimeWindowConfig {
  minutes?: number;
  hours?: number;
  days?: number;
}

export interface HistorySourceConfig extends TimeWindowConfig {
  type: 'history';
  entities: EntityConfig[];
  /** Repeat the most recent state of every entity at the current time. Useful for step charts. */
  extend_to_now?: boolean;
}

export type StatisticsPeriod = '5minute' | 'hour' | 'day' | 'week' | 'month';
export type StatisticType = 'mean' | 'min' | 'max' | 'sum' | 'state' | 'change';

export interface StatisticsSourceConfig extends TimeWindowConfig {
  type: 'statistics';
  entities: EntityConfig[];
  period?: StatisticsPeriod;
  stat_types?: StatisticType[];
  /** Seconds between refetches. Defaults to 300. */
  refresh_interval?: number;
}

export interface StatesSourceConfig {
  type: 'states';
  entities: EntityConfig[];
}

export interface TemplateSourceConfig {
  type: 'template';
  /** A Jinja template that renders to a JSON array of row objects. */
  template: string;
  variables?: Record<string, unknown>;
}

export type SourceConfig = HistorySourceConfig | StatisticsSourceConfig | StatesSourceConfig | TemplateSourceConfig;

export interface VegaCardConfig extends TimeWindowConfig {
  type: string;
  title?: string;
  /** A Vega or Vega-Lite specification. Named datasets are filled from `data`. */
  spec?: Record<string, unknown>;
  /** Force the spec language instead of detecting it from `$schema`. */
  mode?: 'vega' | 'vega-lite';
  /** Named datasets that the card keeps up to date. */
  data?: Record<string, SourceConfig>;
  /** Shorthand: plot the history of these entities as a line chart. */
  entities?: EntityConfig[];
  renderer?: 'canvas' | 'svg';
  /** Show the vega-embed actions menu (export, view source, open in editor). */
  actions?: boolean;
}

/** A row of a dataset. All timestamps are milliseconds since the epoch. */
export type Row = Record<string, unknown>;

/** A change to a named dataset. */
export interface Delta {
  /** Drop all existing rows before inserting. */
  reset?: boolean;
  /** Drop existing rows that match. */
  remove?: (row: Row) => boolean;
  insert?: Row[];
}
