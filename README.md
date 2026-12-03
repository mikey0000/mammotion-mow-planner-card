# Mammotion Mow Planner Card

A Home Assistant dashboard card for the [Mammotion integration](https://github.com/mikey0000/Mammotion-HA). Pick the areas to mow on the map, set the pattern, and see what the mow will look like before you start it. The same file adds a [Mower card](#mower-card): one mower's live status, map, stats and controls.

![The planner on a desktop dashboard: map with mown bands, pattern settings and the angle dial](docs/planner-desktop.png)

- **Areas.** Tap areas on the map or in the list. They are mowed in the order you tap them.
- **Pattern.** Change the path angle, pattern, path spacing, perimeter laps and no-go zone laps, and watch the stripes redraw on the map as you drag. Turn the path angle with the clock dial beside the angle sliders: drag a hand, or focus it and use the arrow keys (Shift for 15° steps). **Grid** adds a second hand for the crossing angle, which turns along with the first. **More settings** holds speed, cutting height, edge coverage, obstacle detection, auto-reverse direction, start progress and, on Yuka models with a grass collector, the collection settings.
- **Review.** Check the summary, the path length and the estimated time, then start the job.

The card shows a setting only when your mower has the matching integration entity, and takes its range or choices from that entity, so each model gets the settings it actually has.

The card reads the map and your current settings from the integration. A job is only sent after you press **Start mowing** and then confirm with **Start now**. Changing a setting in the card saves it to the mower's own setting in the integration (the planning select, number and switch entities), so the next visit, on any device, starts from it. Dragging a slider or the dial saves once you let go and the value settles. If a save fails, the card says so and shows the stored value again. The chosen areas are saved too, in mowing order, to the integration's area switches. During a job nothing is saved; changes go to the running job instead (see [During a job](#during-a-job)).

After **Start now** the card shows that the job was sent, with **Start mowing** off, until the integration reports the running job; then it shows that job. If no job is reported within 30 seconds, the plan comes back so you can try again. A failed start leaves you on the review step with your plan and the error.

## Requirements

- Home Assistant 2024.11 or newer.
- The Mammotion integration, with at least one mower that has a map.
- Mammotion integration 0.6.25 or newer. The card relies on its running-job attributes, the mowing order on its area switches and `mammotion.plan_route`; for a mower on an older integration it shows only a notice to update.

## Install

### HACS

[![Open your Home Assistant instance and open this repository in HACS.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=mikey0000&repository=mammotion-mow-planner-card&category=plugin)

1. Open the repository in HACS with the button above. If HACS doesn't list it, add it first: HACS → ⋮ → **Custom repositories**, with type **Dashboard**.
2. Install **Mammotion Mow Planner Card**.
3. Reload the browser.

Both cards come in the one file, so installing it adds the Mower card too.

### Manual

1. Download `mammotion-mow-planner-card.js` from the latest release (or build it, see below).
2. Copy it to `config/www/`.
3. Settings → Dashboards → ⋮ → **Resources** → add `/local/mammotion-mow-planner-card.js` as a JavaScript module.

## Use

Add the **Mammotion Mow Planner** card from the card picker, or in YAML:

```yaml
type: custom:mammotion-mow-planner-card
```

| Option         | Type    | Default        | Description                                                                        |
| -------------- | ------- | -------------- | ---------------------------------------------------------------------------------- |
| `entities`     | list    | all mowers     | `lawn_mower` entities to offer. With more than one, the card shows a mower picker. |
| `title`        | string  | the mower name | Heading of the card.                                                               |
| `angle_offset` | number  | `0`            | Degrees added to custom path angles in the preview. See [Path angle](#path-angle). |
| `exact_route`  | boolean | `false`        | Offer **Get route from mower** in the review step. See [Limits](#limits).          |
| `background`   | object  | none           | Map imagery under the areas. See [Map background](#map-background).                |

The card works best at half a dashboard width or more. On a wide card the map sits beside the settings; on a phone it stays pinned above them while you scroll.

## Mower card

The same file also adds a **Mammotion Mower** card: one mower's live status, stats and controls, with its map.

![The mower card mid-job on a wide dashboard: progress ring, time left, the mower on its map over drone imagery, stat tiles and controls](docs/mower-card.png)

```yaml
type: custom:mammotion-mower-card
entity: lawn_mower.luba
```

| Option           | Type    | Default           | Description                                                                             |
| ---------------- | ------- | ----------------- | --------------------------------------------------------------------------------------- |
| `entity`         | string  | the first mower   | The `lawn_mower` entity to show.                                                        |
| `title`          | string  | the mower name    | Heading of the card.                                                                    |
| `show_map`       | boolean | `true`            | Show the live map with the mower, its job's areas and the ground covered so far.        |
| `show_image`     | boolean | `true`            | Show the mower's picture.                                                               |
| `image`          | string  | the model picture | URL of a picture to show instead of the model's own from [ha-mammotion-assets][assets]. |
| `stats`          | list    | the mower's stats | The stat tiles, in order. See below.                                                    |
| `background`     | object  | none              | Map imagery under the areas. See [Map background](#map-background).                     |
| `presets`        | list    | none              | Scripts offered as buttons under the controls. See below.                               |
| `heading_offset` | number  | `0`               | Degrees to turn the mower on the map, for a model whose reported heading is off.        |

Each `stats` item is one of the mower's own stats by key (`blade_used_time`, `maintenance_distance`, `maintenance_work_time`, `gps_stars`, `positioning_mode`, `wifi_rssi`), any entity id, or either of those with a `name` and an `icon`. Tapping a tile opens the entity's more-info dialog.

```yaml
stats:
  - blade_used_time
  - key: maintenance_distance
    name: Odometer
  - sensor.lawn_soil_moisture
  - entity: sensor.garden_temperature
    icon: mdi:thermometer
```

Each `presets` item is a script entity id, or `{ entity, name, icon }`. A preset shows the script's name, without the mower's name in brackets if the script is named after it, and when it last ran. Tapping one asks first, then runs the script. Presets can't be tapped while the mower is busy, and a sleeping mower is offered Wake up instead.

```yaml
presets:
  - script.front_lawn_termownator
  - entity: script.mow_outside_fence_and_road_termownator
    name: Fence & road
    icon: mdi:road-variant
```

- **Status.** A ring shows the job's progress while mowing, otherwise the battery. Beside it are the state (asleep and charging included), the area being mowed, the time left, the battery, and chips for an error, rain, blades due and a firmware update. On a wide card the minutes left, a battery bar that turns amber and then red as it runs down, and the time the job should be done show large beside them instead.
- **Map.** The mower is drawn where it is, turned the way it faces, over its job's areas and the ground covered so far.
- **Stats.** Blade hours against the blade warning, mileage, work time, satellites, RTK and Wi-Fi, each shown when the mower has the sensor.
- **Controls.** Pause, Resume, Dock and End job (asks first) as the state allows, Wake up for a mower that has gone to sleep, and **Plan a mow** for a mower that is free, which opens the area planned last. Presets, when set, follow as large buttons.
- **Tap areas to mow them.** Tap an area on the map and a panel floats over the stats with the mow's settings as large tiles: pattern, path angle, cutting height, speed, path spacing and perimeter laps. The map draws the pattern over that area. Tap more areas to add them; they are mowed in the order you tap them, shown by the numbers on the map. Tap a planned area again to take it out, and taking out the last one closes the panel. Tap **Edit**, or any tile, for the full settings; the stripes redraw as you change them, and changed tiles are marked. Changes apply to this mow only and are not saved to the mower. **Start mowing** asks first, and only the planned areas are mowed. Taps do nothing while a job runs. On a sleeping mower the card offers Wake up instead. A plan left untouched for a minute and a half is put away, so a wall tablet goes back to showing the mower.

The picture comes from [ha-mammotion-assets][assets], installed through HACS, picked by the mower's model. Models it has no picture for show the ring alone.

On the map, in both cards, the mower is a photo of its model from above, from the same assets, turned to the mower's heading and drawn to the map's scale at the model's rough length, so it grows as you zoom in. Zoomed far out it keeps a small minimum size so it stays visible. A model without a photo of its own gets the app's map icon for its family, and an unknown model, or one whose image doesn't load, gets an arrow.

[assets]: https://github.com/mikey0000/ha-mammotion-assets

## Map background

Both cards can draw imagery from a slippy-map tile server under the map, such as tiles made from your own drone photos. Set it in YAML:

```yaml
background:
  url: /local/assets/tiles/{z}/{x}/{y}.png
  zoom: 21
  offset: [0.4, -0.8]
```

| Key        | Default  | Description                                                                          |
| ---------- | -------- | ------------------------------------------------------------------------------------ |
| `url`      | required | Tile URL with `{z}`, `{x}` and `{y}`. A bare URL can be given instead of the object. |
| `zoom`     | `20`     | The tile zoom level to load; use the finest your tiles have.                         |
| `offset`   | `[0, 0]` | Metres to move the imagery east and north, to line it up with the mower's map.       |
| `rotation` | `0`      | Degrees to turn the imagery counter-clockwise.                                       |
| `opacity`  | `1`      | How strongly the imagery shows, from 0 to 1.                                         |

Over imagery the areas are drawn as outlines, so the lawn shows through. If the outlines sit off the lawn, change `offset` a little at a time until they line up. Where the imagery ends it fades out rather than stopping at a hard edge.

Areas are labelled with the map's own names, such as "Front Lawn" rather than the switch's "Area Front Lawn". Where two names would overlap, the bigger or selected area's name is shown.

## How the preview is drawn

The preview is computed in the browser from the map and your settings. It is a faithful sketch, not the mower's own plan.

- Passes are drawn as mown bands, light and dark like a striped lawn, each one path spacing wide at the map's scale. When one pass would be too thin to see, several are grouped into one band and the map says how many; zoom in to see each pass.
- **Perimeter laps** are rings inside the boundary, one path spacing apart. **No-go zone laps** are rings around each no-go zone.
- **Grid** adds a second pass at the crossing angle, so the bands overlap into a check. **Adaptive** is drawn as plain stripes, because the mower splits the area into zones itself. **Perimeter** has no stripes.
- The estimated time is path length divided by speed. It ignores turns, travel between areas and charging, so expect the real job to take longer.

### Path angle

- **Custom** uses your angle as a fixed direction on the map: 0° runs east–west, 90° north–south.
- **Optimal** lets the mower choose the efficient direction, and your angle shifts it. Until you ask, the card guesses that direction from the long side of each area and marks the preview as approximate. **Find optimal direction** asks the mower, after you confirm, to plan plain stripes over the selected areas without mowing; the card reads the direction of each area off that plan and draws the bands and the dial from it. The answer is kept per area until the map is refreshed. The card never asks while the mower is busy; the integration also refuses while the mower holds an unfinished job.
- **Random** changes direction every job. The card shows one example.

The mower measures custom angles in its own map frame, which can be rotated from true north. If the stripes on your lawn end up turned compared with the preview, set `angle_offset` to the difference.

## Limits

- The preview is a sketch, not the route the mower will take. `exact_route: true` adds **Get route from mower**, which after you confirm asks the mower to plan the job without starting and shows the route of that plan, through `mammotion.plan_route`. Planning never touches a job: the card doesn't ask a busy mower, and the integration refuses while one holds an unfinished job. If the mower shares no route, the card shows the integration's reason; over the cloud the integration's mow path fetching option has to be on.
- A setting whose entity is missing or has no value is left out of the start command unless you change it, so the job uses the integration's own value.
- Obstacle detection is offered only when its entity lists one of the option sets the integration is known to produce, because the code sent for **Off** differs between them.
- Starting a job while the mower is busy without a job to change, such as on its way home from a finished one, ends what it is doing first. The card warns you in the review step.
- Loading the map makes the integration start a five-minute status stream from the mower. The card loads the map once per mower and again when you press refresh.
- On a touchscreen one finger scrolls the dashboard; use two fingers, or the buttons, to move and zoom the map. With a mouse the wheel scrolls the dashboard too; hold Ctrl to zoom the map with it. A map moved by hand shows the whole garden again after a minute untouched.

### During a job

While the mower has a job under way, the card changes that job instead of starting a new one. Areas are locked to the job's own, and only pattern, path spacing, no-go zone laps, speed, cutting height, obstacle detection, start progress and auto-reverse direction can be changed; the rest are greyed out. **Apply changes** sends only what you changed, through `mammotion.modify_running_job`, after you confirm.

- The integration reports whether a job is running, whether it can be changed, and the job's own settings. The card shows those values; a setting the job does not report shows the integration's planning value.
- The original Luba cannot change a running job, so every setting is greyed out on it.

## Development

```sh
npm ci
npm run demo    # http://localhost:5173/demo/ with a mock Home Assistant
npm run check   # typecheck, lint, tests and build
```

The demo page runs the card against made-up mowers: a docked Luba 2, a Yuka Mini that is mowing, and a docked Yuka with a grass collector. Starting a job makes the demo report it two seconds later. Service calls are listed under the card and never leave the page. Add `?dark`, `?lang=de`, `?lang=he` (right-to-left), `?single`, `?map=empty`, `?map=error`, `?old` (an integration older than 0.6.25), `?failsave` (every save fails) or `?failstart` (every start fails) to the URL to try other states. Saved settings are kept in the browser across reloads; add `?reset` to start from the demo's defaults again.

`npm run build` writes `dist/mammotion-mow-planner-card.js`, which is what HACS installs from the latest GitHub release.

To release, bump the version in `package.json` on `main`, then push an annotated tag for it:

```sh
git tag -a v1.2.3 -m "What changed, in Markdown"
git push origin v1.2.3
```

The Build workflow checks the tag matches `package.json` and publishes the release with the bundle attached, using the tag's message as the notes. A tag with a hyphen, such as `v1.2.3-beta.1`, becomes a pre-release. Don't create the release by hand: the workflow does it.

| Dependency         | Why                                                       |
| ------------------ | --------------------------------------------------------- |
| `lit`              | The element base Home Assistant itself uses.              |
| `clipper2-ts`      | Polygon offsetting and clipping for the laps and stripes. |
| `@panzoom/panzoom` | Drag, wheel and pinch on the map.                         |
| `@mdi/js`          | Icon paths; only the icons used are bundled.              |
