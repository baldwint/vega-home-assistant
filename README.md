# Vega Card for Home Assistant

A [Home Assistant](https://www.home-assistant.io/) dashboard card that renders [Vega](https://vega.github.io/vega/) and [Vega-Lite](https://vega.github.io/vega-lite/) charts with [Vega-Embed](https://github.com/vega/vega-embed). The card loads history, long-term statistics, and current states from Home Assistant into named datasets and keeps them up to date, so a spec only has to describe the chart.

![Three example cards: a line chart, a heatmap, and the position of the sun](docs/demo.png)

## Installation

This card requires [HACS](https://hacs.xyz/).

[![Open your Home Assistant instance and open the Vega Card repository in HACS.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=vega&repository=vega-home-assistant&category=plugin)

Then:

1. Select **Download** to install the card.
2. Reload the browser.

<details>
<summary>Add the repository manually</summary>

1. In HACS, open ⋮ → _Custom repositories_.
2. Add `https://github.com/vega/vega-home-assistant` with type _Dashboard_.
3. Search for _Vega Card_, download it, and reload the browser.

</details>

<details>
<summary>Install without HACS</summary>

1. Download all `.js` files from the [latest release](https://github.com/vega/vega-home-assistant/releases/latest).
2. Copy them to the same directory in Home Assistant, for example `config/www/`. Keep the file names.
3. Add `/local/vega-card.js` as a dashboard resource of type _JavaScript module_ (Settings → Dashboards → ⋮ → Resources).

</details>

## Usage

### Shorthand

List entities to get a line chart of their history.

```yaml
type: custom:vega-card
title: Temperature
entities:
  - sensor.living_room_temperature
  - entity: sensor.outdoor_temperature
    name: Outside
hours: 24
```

Hovering anywhere over the chart shows the value of every entity at the nearest point in time.

### Vega-Lite

Define datasets under `data` and reference them by name in the spec.

```yaml
type: custom:vega-card
title: Outdoor temperature by hour
data:
  stats:
    type: statistics
    entities:
      - sensor.outdoor_temperature
    period: hour
    days: 14
spec:
  $schema: https://vega.github.io/schema/vega-lite/v6.json
  data:
    name: stats
  mark:
    type: rect
    tooltip: true
  encoding:
    x:
      field: time
      timeUnit: yearmonthdate
      type: ordinal
      title: null
    y:
      field: time
      timeUnit: hours
      type: ordinal
      title: null
    color:
      field: mean
      type: quantitative
      title: °C
```

### Vega

Full Vega specs work the same way. Declare the dataset by name and leave it empty. This example plots where the sun is in the sky from the attributes of `sun.sun`, which every installation has.

```yaml
type: custom:vega-card
title: Sun position
data:
  now:
    type: states
    entities:
      - sun.sun
spec:
  $schema: https://vega.github.io/schema/vega/v6.json
  height: 240
  padding: 5
  signals:
    - {name: cx, update: width / 2}
    - {name: cy, update: height / 2}
    # Radius of the horizon. The zenith is at the centre.
    - {name: horizon, update: 'min(width, height) / 2 - 20'}
  title:
    text:
      signal: >-
        length(data('now')) ? 'Elevation ' + format(data('now')[0].attributes.elevation, '.1f') + '°, azimuth ' + format(data('now')[0].attributes.azimuth, '.0f') + '°' : ''
    orient: bottom
    fontWeight: normal
    fontSize: 12
  data:
    - name: now
      transform:
        # Below the horizon, the sun stays on the horizon ring.
        - {type: formula, as: r, expr: '(90 - max(datum.attributes.elevation, 0)) / 90 * horizon'}
        - {type: formula, as: angle, expr: datum.attributes.azimuth * PI / 180}
    - name: rings
      values: [0, 30, 60]
    - name: compass
      values:
        - {label: N, angle: 0}
        - {label: E, angle: 90}
        - {label: S, angle: 180}
        - {label: W, angle: 270}
  marks:
    - type: arc
      encode:
        update:
          x: {signal: cx}
          y: {signal: cy}
          startAngle: {value: 0}
          endAngle: {signal: 2 * PI}
          outerRadius: {signal: horizon}
          fill: {value: '#4c9be8'}
          fillOpacity: {value: 0.12}
    - type: symbol
      from: {data: rings}
      encode:
        update:
          x: {signal: cx}
          y: {signal: cy}
          # The size of a symbol is the area of its bounding box.
          size: {signal: 'pow(2 * (90 - datum.data) / 90 * horizon, 2)'}
          fill: {value: transparent}
          stroke: {value: '#888'}
          strokeOpacity: {value: 0.5}
    - type: text
      from: {data: rings}
      encode:
        update:
          x: {signal: cx + 4}
          y: {signal: cy - (90 - datum.data) / 90 * horizon + 12}
          text: {signal: "datum.data + '°'"}
          fontSize: {value: 10}
          opacity: {value: 0.6}
    - type: text
      from: {data: compass}
      encode:
        update:
          x: {signal: 'cx + (horizon + 12) * sin(datum.angle * PI / 180)'}
          y: {signal: 'cy - (horizon + 12) * cos(datum.angle * PI / 180)'}
          text: {field: label}
          align: {value: center}
          baseline: {value: middle}
    - type: symbol
      from: {data: now}
      encode:
        update:
          x: {signal: cx + datum.r * sin(datum.angle)}
          y: {signal: cy - datum.r * cos(datum.angle)}
          size: {value: 300}
          fill: {signal: "datum.attributes.elevation > 0 ? '#f5a623' : '#888'"}
```

## Configuration

| Option | Description |
| --- | --- |
| `title` | Card header. |
| `spec` | A Vega or Vega-Lite specification. The language is detected from `$schema`. |
| `mode` | `vega` or `vega-lite`, to override the detection. Specs without `$schema` are Vega-Lite. |
| `data` | Named datasets that the card maintains. See below. |
| `entities` | Shorthand for a line chart of these entities. Creates a `history` dataset. Ignored if `spec` is set. |
| `minutes`, `hours`, `days` | Time window of the shorthand. Defaults to 24 hours. |
| `renderer` | `canvas` (default) or `svg`. |
| `actions` | Show the Vega-Embed menu for exporting the chart and opening it in the Vega Editor. Defaults to `false`. |

Entities are either an entity id or an object with `entity` and an optional `name`.

### Datasets

Every dataset has a `type`. All but `template` take a list of `entities`. All timestamps are milliseconds since the epoch, which Vega and Vega-Lite read as temporal values.

#### `history`

State changes from the recorder. New states are streamed into the chart and states that leave the time window are dropped. The chart updates at most once per second.

| Option | Description |
| --- | --- |
| `minutes`, `hours`, `days` | Time window. Defaults to 24 hours. |
| `extend_to_now` | Repeat the latest state of each entity at the current time, marked with `extended: true`. Useful for step charts. Defaults to `false`. |

Fields: `entity_id`, `name`, `time`, `state` (string), `value` (the state as a number, or `null`), `unit`.

#### `statistics`

[Long-term statistics](https://www.home-assistant.io/docs/backend/database/#long-term-statistics), refetched periodically.

| Option | Description |
| --- | --- |
| `minutes`, `hours`, `days` | Time window. Defaults to 24 hours. |
| `period` | `5minute`, `hour` (default), `day`, `week`, or `month`. |
| `stat_types` | Any of `mean`, `min`, `max`, `sum`, `state`, `change`. Defaults to `mean`, `min`, `max`. |
| `refresh_interval` | Seconds between refetches. Defaults to 300. |

Fields: `entity_id`, `name`, `time` and `start` (start of the period), `end`, one field per statistic type, `unit`.

#### `states`

The current state of each entity, one row per entity, updated on every state change.

Fields: `entity_id`, `name`, `time` (last updated), `last_changed`, `state`, `value`, `unit`, `attributes`.

#### `template`

Rows rendered by a [template](https://www.home-assistant.io/docs/configuration/templating/), for data that is not in the recorder, such as forecasts, schedules, or values computed from attributes. The template renders a JSON array of objects, one per row. Home Assistant renders it again whenever an entity that it uses changes, and every minute if it uses `now()`. Each result replaces the rows of the dataset.

| Option      | Description                          |
| ----------- | ------------------------------------ |
| `template`  | The template. Required.              |
| `variables` | Variables that the template can use. |

Fields: whatever the template renders. A `time` that is a date string, for example from `isoformat()`, becomes milliseconds since the epoch. Templates are rendered in strict mode, so an undefined variable is an error. Errors are shown below the chart until the template renders again.

```yaml
type: custom:vega-card
title: Electricity price today
data:
  prices:
    type: template
    template: >-
      {% set ns = namespace(rows=[]) %} {% for hour in state_attr('sensor.nordpool_kwh_se3_eur', 'raw_today') or [] %}
        {% set ns.rows = ns.rows + [{'time': hour.start.isoformat(), 'value': hour.value}] %}
      {% endfor %} {{ ns.rows | tojson }}
spec:
  $schema: https://vega.github.io/schema/vega-lite/v6.json
  data:
    name: prices
  height: 200
  mark:
    type: line
    interpolate: step-after
  encoding:
    x:
      field: time
      type: temporal
      title: null
    y:
      field: value
      type: quantitative
      title: EUR/kWh
```

## Writing charts

This section is for people and AI assistants who write specs for the card.

- Name the entities in `data` (`entity` plus `name`). The `name` field of the rows is then under your control and does not change when someone renames a device.
- `time` is in milliseconds. Encode it as `temporal`.
- `value` is `null` when a state is not a number, for example `unavailable`. Filter with `isValid(datum.value)` where that matters.
- History is a series of state changes, not evenly sampled. Draw it with `interpolate: step-after`.
- Leave out `width` so that the chart follows the card. Set `height`.
- Quote the key `"on"`, for example in the `select` of a parameter. Home Assistant reads YAML 1.1, where a bare `on` is the boolean `true`, and Vega-Lite then ignores it without a warning. The same goes for `off`, `yes`, and `no`.
- Do not set text or axis colors. They follow the Home Assistant theme in light and dark mode.
- Follow chart design best practices: pick marks and scales that fit the data, and start bars at zero.
- Give line charts a tooltip that does not require hitting the line. Use one of the two recipes below.

### Tooltips for line charts

A tooltip on a line mark only appears when the pointer is exactly on the line. Both recipes below add a layer of invisible marks, let a point selection with `nearest: true` pick the closest one, and draw the highlight with a separate mark that reads the selection in an expression.

Keep that structure. The well-known alternative, a conditional `opacity` on the invisible marks, updates every mark on every pointer move and makes the tooltip lag once there are a few thousand states. For the same reason, do not give the highlight mark a `field` or `datum` encoding: it would change the scales on every move.

#### Nearest point

Shows the series, time, and value of the point closest to the pointer. Works for any number of series without listing them.

```yaml
type: custom:vega-card
title: CO₂
data:
  history:
    type: history
    hours: 48
    entities:
      - entity: sensor.bedroom_co2
        name: Bedroom
      - entity: sensor.office_co2
        name: Office
spec:
  $schema: https://vega.github.io/schema/vega-lite/v6.json
  data: {name: history}
  height: 220
  layer:
    - mark: {type: line, interpolate: step-after}
      encoding:
        x: {field: time, type: temporal, title: null}
        y: {field: value, type: quantitative, title: ppm, scale: {zero: false}}
        color: {field: name, type: nominal, title: null}
    # Invisible points that the selection picks from.
    - transform:
        - filter: isValid(datum.value)
      params:
        - name: hover
          select:
            type: point
            fields: [time, value, name]
            nearest: true
            'on': pointerover
            clear: pointerout
            toggle: false
      mark: {type: point, opacity: 0}
      encoding:
        x: {field: time, type: temporal}
        y: {field: value, type: quantitative}
        tooltip:
          - {field: name, title: Sensor}
          - {field: time, type: temporal, title: Time, format: '%b %d, %I:%M %p'}
          - {field: value, type: quantitative, title: ppm}
    # One visible point that follows the selection.
    - data: {values: [{}]}
      mark:
        type: point
        filled: true
        size: 60
        x: {expr: "scale('x', isArray(hover.time) ? hover.time[0] : null)"}
        y: {expr: "scale('y', isArray(hover.value) ? hover.value[0] : null)"}
        fill: {expr: "isArray(hover.name) ? scale('color', hover.name[0]) : null"}
        opacity: {expr: 'isArray(hover.time) ? 1 : 0'}
```

#### All series at the same time

Shows a vertical rule and the value of every series at the nearest point in time. This is what the `entities` shorthand does. Sensors report at different times, so the recipe turns the rows into one row per point in time (`pivot`) and carries the last value of each series forward (`window` with `prev_value`). List every series by its `name` in the four marked places.

```yaml
type: custom:vega-card
title: CO₂
data:
  history:
    type: history
    hours: 48
    entities:
      - entity: sensor.bedroom_co2
        name: Bedroom
      - entity: sensor.office_co2
        name: Office
spec:
  $schema: https://vega.github.io/schema/vega-lite/v6.json
  data: {name: history}
  height: 220
  params:
    - name: hoverTime
      expr: 'isArray(hover.time) ? hover.time[0] : null'
  layer:
    - mark: {type: line, interpolate: step-after}
      encoding:
        x: {field: time, type: temporal, title: null}
        y: {field: value, type: quantitative, title: ppm, scale: {zero: false}}
        color: {field: name, type: nominal, title: null}
    # Invisible rules, one per point in time, that the selection picks from.
    - transform:
        - {pivot: name, value: value, groupby: [time], op: max}
        - window: # 1. one entry per series
            - {op: prev_value, field: Bedroom, as: Bedroom}
            - {op: prev_value, field: Office, as: Office}
          sort: [{field: time}]
          frame: [null, 0]
      params:
        - name: hover
          select:
            type: point
            fields: [time, Bedroom, Office] # 2. time and every series
            nearest: true
            'on': pointerover
            clear: pointerout
            toggle: false
      mark: {type: rule, opacity: 0}
      encoding:
        x: {field: time, type: temporal}
        tooltip: # 3. time and every series
          - {field: time, type: temporal, title: Time, format: '%b %d, %I:%M %p'}
          - {field: Bedroom, type: quantitative, format: ',.0f'}
          - {field: Office, type: quantitative, format: ',.0f'}
    # The visible rule.
    - data: {values: [{}]}
      mark:
        type: rule
        opacity: {expr: 'isValid(hoverTime) ? 1 : 0'}
      encoding:
        x: {value: {expr: "scale('x', hoverTime)"}}
    # A visible point on every line.
    - data:
        values: # 4. one entry per series
          - {name: Bedroom}
          - {name: Office}
      mark:
        type: point
        filled: true
        size: 40
        x: {expr: "scale('x', hoverTime)"}
        y: {expr: "scale('y', isArray(hover[datum.name]) ? hover[datum.name][0] : null)"}
        fill: {expr: "scale('color', datum.name)"}
        opacity: {expr: 'isArray(hover[datum.name]) && isValid(hover[datum.name][0]) ? 1 : 0'}
```

`prev_value` is an operation of Vega that Vega-Lite passes through. Editors that validate against the Vega-Lite schema may flag it.

## Sizing and theming

- Vega-Lite charts with a single view and Vega specs without `autosize` follow the width of the card unless the spec sets `width`. Set the height in the spec.
- Text, axis, and grid colors and the font come from the active Home Assistant theme and can be overridden with `config` in the spec.

## Limitations

- Specs are trusted in the same way as the rest of the dashboard configuration. Vega expressions are compiled to JavaScript.
- There is no visual editor. The card is configured in YAML.
- History rows carry the state but not the attributes of an entity. Attributes are only available in `states` datasets.
- In the shorthand tooltip, a sensor that is unavailable shows its last known value.
- Faceted and concatenated Vega-Lite charts do not follow the width of the card.
- Vega and Vega-Lite are about 1.1 MB (330 kB compressed). They are in a separate file that is only downloaded when a dashboard shows a Vega card.
- The card is young and has been used on few installations. The configuration format may still change.

## Development

```sh
npm install
npm run dev       # demo with a mock Home Assistant connection at http://localhost:5173/demo/
npm test
npm run build     # writes dist/vega-card.js and the Vega chunk it loads on demand
```
