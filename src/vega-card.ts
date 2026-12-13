import type {Result} from './chart.js';
import {mergeDelta} from './data.js';
import {createSource, type Source} from './sources.js';
import {chartSpec, injectData, resolveSources, themeConfig} from './spec.js';
import type {Delta, HomeAssistant, Row, VegaCardConfig} from './types.js';

type ChartModule = typeof import('./chart.js');
let chartModule: Promise<ChartModule> | undefined;

/** Loads Vega the first time a card needs it. A failed download is retried by the next card. */
function loadChartModule(): Promise<ChartModule> {
  chartModule ??= import('./chart.js').catch((error) => {
    chartModule = undefined;
    throw error;
  });
  return chartModule;
}

/** Width inside the padding, which Vega-Embed uses to make room for the actions menu. */
function contentWidth(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
}

/** Minimum time between updates of a chart with new data, in milliseconds. */
const UPDATE_INTERVAL = 1000;

const STYLE = `
  :host {
    display: block;
  }
  .content {
    padding: 16px;
  }
  ha-card[header] .content,
  ha-card.has-title .content {
    padding-top: 0;
  }
  .chart.vega-embed {
    display: block;
    width: 100%;
    box-sizing: border-box;
  }
  .error {
    color: var(--error-color, #db4437);
    font-family: var(--ha-font-family-code, monospace);
    font-size: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .error:empty {
    display: none;
  }
`;

export class VegaCard extends HTMLElement {
  private config?: VegaCardConfig;
  private _hass?: HomeAssistant;
  private card?: HTMLElement;
  private chart?: HTMLElement;
  private errorElement?: HTMLElement;

  /** Bumped whenever the chart is torn down so that stale async work can be ignored. */
  private generation = 0;
  private running = false;
  private result?: Result;
  private lib?: ChartModule;
  private responsive = false;
  private dark?: boolean;
  private sources = new Map<string, Source>();
  private pending = new Map<string, Delta>();
  private missing = new Set<string>();
  /** Datasets that have not delivered anything yet. The chart is created once this is empty. */
  private waiting = new Set<string>();
  private frame?: number;
  private timer?: ReturnType<typeof setTimeout>;
  private lastFlush = 0;
  /** The dataset whose error is shown. A full update of that dataset (a reset) clears it. */
  private errorDataset?: string;
  private resizeObserver?: ResizeObserver;

  static getStubConfig(_hass: HomeAssistant, entities: string[]): Partial<VegaCardConfig> {
    const entity = entities.find((e) => e.startsWith('sensor.')) ?? 'sun.sun';
    return {entities: [entity], hours: 24};
  }

  setConfig(config: VegaCardConfig) {
    if (!config || typeof config !== 'object') {
      throw new Error('Invalid configuration');
    }
    if (config.spec !== undefined && (typeof config.spec !== 'object' || config.spec === null)) {
      throw new Error('`spec` must be a Vega or Vega-Lite specification');
    }
    // Validate eagerly so that the dashboard editor reports problems.
    for (const [name, source] of Object.entries(resolveSources(config))) {
      createSource(name, source);
    }
    this.config = config;
    this.restart();
  }

  set hass(hass: HomeAssistant) {
    this._hass = hass;
    if (!this.running) {
      this.start();
      return;
    }
    for (const source of this.sources.values()) {
      source.update(hass);
    }
    if ((hass.themes?.darkMode ?? false) !== this.dark) {
      this.restart();
    }
  }

  get hass(): HomeAssistant | undefined {
    return this._hass;
  }

  connectedCallback() {
    this.start();
  }

  disconnectedCallback() {
    this.stop();
  }

  getCardSize(): number {
    return 4;
  }

  getGridOptions() {
    return {columns: 12, min_columns: 4};
  }

  private render() {
    if (this.chart) {
      return;
    }
    const root = this.attachShadow({mode: 'open'});
    const style = document.createElement('style');
    style.textContent = STYLE;
    this.card = document.createElement('ha-card');
    const content = document.createElement('div');
    content.className = 'content';
    this.chart = document.createElement('div');
    this.chart.className = 'chart';
    this.errorElement = document.createElement('div');
    this.errorElement.className = 'error';
    content.append(this.chart, this.errorElement);
    this.card.append(content);
    root.append(style, this.card);
  }

  private restart() {
    this.stop();
    this.start();
  }

  private start() {
    const hass = this._hass;
    const config = this.config;
    if (this.running || !this.isConnected || !hass || !config) {
      return;
    }
    this.render();
    this.running = true;
    this.dark = hass.themes?.darkMode ?? false;
    const generation = ++this.generation;
    this.showError(undefined);
    if (config.title) {
      this.card!.setAttribute('header', config.title);
      (this.card as HTMLElement & {header?: string}).header = config.title;
    } else {
      this.card!.removeAttribute('header');
      (this.card as HTMLElement & {header?: string}).header = undefined;
    }

    // Download Vega while the data is being fetched.
    loadChartModule().catch(() => undefined);

    try {
      for (const [name, sourceConfig] of Object.entries(resolveSources(config))) {
        const source = createSource(name, sourceConfig);
        this.sources.set(name, source);
        this.waiting.add(name);
      }
    } catch (error) {
      this.showError(error);
      return;
    }

    // Create the chart once every dataset has data so that it does not first render empty.
    const settled = (name: string) => {
      if (this.waiting.delete(name) && this.waiting.size === 0) {
        void this.embed(config, hass, generation);
      }
    };
    for (const [name, source] of this.sources) {
      source.start(hass, {
        change: (delta) => {
          if (generation === this.generation) {
            if (delta.reset && this.errorDataset === name) {
              this.showError(undefined);
            }
            this.pending.set(name, mergeDelta(this.pending.get(name), delta));
            this.scheduleFlush();
            settled(name);
          }
        },
        error: (error) => {
          if (generation === this.generation) {
            this.showError(error, `Dataset "${name}"`);
            this.errorDataset = name;
            settled(name);
          }
        },
      });
    }
    if (this.sources.size === 0) {
      void this.embed(config, hass, generation);
    }
  }

  private async embed(config: VegaCardConfig, hass: HomeAssistant, generation: number) {
    const chart = this.chart!;
    try {
      const lib = await loadChartModule();
      if (generation !== this.generation) {
        return;
      }
      const {spec: sized, mode, responsive} = chartSpec(config, hass);
      const initial = new Map<string, Row[]>();
      for (const [name, delta] of this.pending) {
        initial.set(name, delta.insert ?? []);
      }
      this.pending.clear();
      const spec = injectData(sized, mode, initial);
      const result = await lib.embedChart(chart, spec, {
        mode,
        actions: config.actions ?? false,
        renderer: config.renderer ?? 'canvas',
        config: themeConfig(this, mode),
        tooltip: {theme: this.dark ? 'dark' : 'light'},
      });
      if (generation !== this.generation) {
        result.finalize();
        return;
      }
      this.result = result;
      this.lib = lib;
      this.responsive = responsive;
      for (const name of this.sources.keys()) {
        try {
          result.view.data(name);
        } catch {
          this.missing.add(name);
          this.showError(`The spec does not use the dataset "${name}". Reference it with \`data: {name: ${name}}\`.`);
        }
      }
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(chart);
      this.resize();
      this.flush();
    } catch (error) {
      if (generation === this.generation) {
        this.showError(error);
      }
    }
  }

  private stop() {
    this.generation++;
    this.running = false;
    for (const source of this.sources.values()) {
      source.stop();
    }
    this.sources.clear();
    this.pending.clear();
    this.missing.clear();
    this.waiting.clear();
    if (this.frame !== undefined) {
      cancelAnimationFrame(this.frame);
      this.frame = undefined;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    this.lastFlush = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.result?.finalize();
    this.result = undefined;
    this.chart?.replaceChildren();
  }

  /**
   * Updates the chart with what the sources delivered, at most once per interval. Each update reruns the transforms
   * of the spec over the whole dataset, which is too slow to do for every state of a busy sensor.
   */
  private scheduleFlush() {
    if (this.frame !== undefined || this.timer !== undefined || !this.result) {
      return;
    }
    const nextFrame = () => {
      this.frame = requestAnimationFrame(() => {
        this.frame = undefined;
        this.flush();
      });
    };
    const wait = this.lastFlush + UPDATE_INTERVAL - performance.now();
    if (wait <= 0) {
      nextFrame();
    } else {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        nextFrame();
      }, wait);
    }
  }

  /** Applies all pending changes in a single dataflow run. */
  private flush() {
    const view = this.result?.view;
    if (!view || this.pending.size === 0) {
      return;
    }
    this.lastFlush = performance.now();
    const pending = this.pending;
    this.pending = new Map();
    for (const name of this.missing) {
      pending.delete(name);
    }
    this.lib!.applyDeltas(view, pending);
    view.runAsync().catch((error) => this.showError(error));
  }

  private resize() {
    const view = this.result?.view;
    const width = this.chart ? contentWidth(this.chart) : 0;
    if (!view || !this.responsive || width <= 0 || view.width() === width) {
      return;
    }
    view
      .width(width)
      .runAsync()
      .catch((error) => this.showError(error));
  }

  private showError(error: unknown, context?: string) {
    this.errorDataset = undefined;
    if (!this.errorElement) {
      return;
    }
    if (error === undefined) {
      this.errorElement.textContent = '';
      return;
    }
    const message =
      error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error
          ? String((error as {message: unknown}).message)
          : String(error);
    this.errorElement.textContent = context ? `${context}: ${message}` : message;
    console.error('vega-card:', error);
  }
}

declare global {
  interface Window {
    customCards?: {type: string; name: string; description: string; documentationURL?: string}[];
  }
}

if (!customElements.get('vega-card')) {
  customElements.define('vega-card', VegaCard);
  window.customCards = window.customCards ?? [];
  window.customCards.push({
    type: 'vega-card',
    name: 'Vega Card',
    description: 'Charts with Vega and Vega-Lite (experimental)',
    documentationURL: 'https://github.com/vega/vega-home-assistant',
  });
}
