import type { Feature, FeatureCollection, Position } from "geojson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MowMap } from "../src/components/map-view";
import { MowerStatusCard } from "../src/status-card";
import { normalizeStatusConfig, STATUS_CARD_TYPE } from "../src/status-config";
import {
  device,
  lubaEntities,
  makeHass,
  serviceError,
  withChanges,
  type FakeEntity,
  type FakeHass,
  type ServiceCall,
} from "./ha/_helpers";

const LUBA = "lawn_mower.luba";
const FRONT = "switch.luba_area_front";
const WAKE = "button.luba_wake_up";
const CANCEL = "button.luba_cancel_task";

const ORIGIN = { lon: 4.9, lat: 52.3 };
const DEG_PER_M = 1 / 111_111;
const lonLat = (x: number, y: number): Position => [
  ORIGIN.lon + (x * DEG_PER_M) / Math.cos((ORIGIN.lat * Math.PI) / 180),
  ORIGIN.lat + y * DEG_PER_M,
];
const square = (hash: number, Name: string, x: number, size: number): Feature => ({
  type: "Feature",
  properties: { type_name: "area", hash, Name, area: size * size },
  geometry: {
    type: "Polygon",
    coordinates: [[lonLat(x, 0), lonLat(x + size, 0), lonLat(x + size, size), lonLat(x, size)]],
  },
});
const MAP: FeatureCollection = {
  type: "FeatureCollection",
  features: [square(111, "Front", 0, 20), square(222, "Back", 30, 16)],
};
const PROGRESS: FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: [lonLat(1, 1), lonLat(9, 1)] },
    },
  ],
};

type Responder = (service: string, call: ServiceCall) => unknown;
const withMap: Responder = (service) =>
  service === "get_geojson" ? MAP : service === "get_mow_progress_geojson" ? PROGRESS : undefined;

const on = (key: string | undefined, entity_id: string, state: string, attributes = {}): FakeEntity => ({
  entity_id,
  state,
  attributes,
  translation_key: key,
  device_id: "dev1",
});

/** Luba with the sensors and buttons the status card reads. */
function statusEntities(): FakeEntity[] {
  return [
    ...withChanges(lubaEntities(), {
      [LUBA]: {
        state: "docked",
        attributes: {
          friendly_name: "Luba",
          running_job: null,
          running_job_modifiable: false,
          supported_features: 15,
        },
      },
    }),
    on("activity_mode", "sensor.luba_activity_mode", "mode_ready"),
    on(undefined, "binary_sensor.luba_charging", "on", { device_class: "battery_charging" }),
    on("rain_detected", "binary_sensor.luba_rain", "off"),
    on("blade_used_time", "sensor.luba_blade_used_time", "101.5", { unit_of_measurement: "h" }),
    on("blade_used_warn_time", "sensor.luba_blade_warn", "100", { unit_of_measurement: "h" }),
    on("maintenance_distance", "sensor.luba_mileage", "12", { unit_of_measurement: "km" }),
    on("gps_stars", "sensor.luba_sats", "unavailable"),
    on("work_area", "sensor.luba_location", "Front"),
    on("wake_up", WAKE, "unknown"),
    on("cancel_task", CANCEL, "unknown"),
  ];
}

const hassWith = (entities = statusEntities(), respond: Responder = withMap): FakeHass =>
  makeHass(entities, [device("dev1", "Luba")], respond);

/** A later `hass` with `changes` applied to states, sharing the call log. */
function next(
  hass: FakeHass,
  changes: Record<string, { state?: string; attributes?: Record<string, unknown> }>,
) {
  const states = { ...hass.states };
  for (const [id, change] of Object.entries(changes)) {
    const old = states[id];
    if (!old) throw new Error(`no ${id}`);
    states[id] = { ...old, ...change, attributes: { ...old.attributes, ...change.attributes } };
  }
  return { ...hass, states };
}

/** How a sleeping mower really reads: the cloud still says online, but its state is unknown. */
const asleep = (hass: FakeHass) =>
  next(hass, {
    [LUBA]: { state: "unknown", attributes: { running_job: undefined, running_job_modifiable: undefined } },
    "sensor.luba_activity_mode": { state: "mode_sleeping" },
  });

const mowing = (hass: FakeHass) =>
  next(hass, {
    [LUBA]: { state: "mowing", attributes: { running_job: { areas: [222] }, running_job_modifiable: true } },
  });

const mounted: MowerStatusCard[] = [];

async function settle(card: MowerStatusCard): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(0);
    await card.updateComplete;
  }
}

async function mount(hass: FakeHass, config: Record<string, unknown> = {}): Promise<MowerStatusCard> {
  const card = document.createElement(STATUS_CARD_TYPE);
  if (!(card instanceof MowerStatusCard)) throw new Error(`${STATUS_CARD_TYPE} is not registered`);
  card.setConfig({ type: `custom:${STATUS_CARD_TYPE}`, ...config });
  card.hass = hass;
  document.body.append(card);
  mounted.push(card);
  await settle(card);
  return card;
}

const root = (card: MowerStatusCard) => {
  if (!card.shadowRoot) throw new Error("no shadow root");
  return card.shadowRoot;
};
const mapOf = (card: MowerStatusCard) => root(card).querySelector<MowMap>("mow-planner-map");
const dialogOf = (card: MowerStatusCard) => root(card).querySelector("dialog");
const text = (card: MowerStatusCard) => root(card).textContent.replace(/\s+/g, " ");
const buttonNamed = (scope: ParentNode, name: string) => {
  const found = [...scope.querySelectorAll("button")].find((b) => b.textContent.trim() === name);
  if (!found) throw new Error(`no button "${name}"`);
  return found;
};
const calls = (hass: FakeHass, service: string) => hass.calls.filter((c) => c.service === service);

async function tapArea(card: MowerStatusCard, hash = 111): Promise<void> {
  mapOf(card)?.dispatchEvent(
    new CustomEvent("area-toggle", { detail: { hash }, bubbles: true, composed: true }),
  );
  await settle(card);
}

async function arm(card: MowerStatusCard): Promise<void> {
  await vi.advanceTimersByTimeAsync(700);
  await settle(card);
}

async function click(card: MowerStatusCard, button: HTMLButtonElement): Promise<void> {
  button.click();
  await settle(card);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const card of mounted.splice(0)) card.remove();
  vi.useRealTimers();
});

describe("config", () => {
  it("defaults to showing the map and rejects a non-mower entity", () => {
    expect(normalizeStatusConfig({ type: "x" })).toEqual({ type: "x", show_map: true, show_image: true });
    expect(() => normalizeStatusConfig({ entity: "sensor.x" })).toThrow(/lawn_mower/);
  });

  it("reads presets as script ids or objects, and a heading offset in degrees", () => {
    expect(
      normalizeStatusConfig({
        presets: ["script.a", { entity: "script.b", name: "B", icon: "mdi:grass" }],
        heading_offset: 43,
      }),
    ).toMatchObject({
      presets: [{ entity: "script.a" }, { entity: "script.b", name: "B", icon: "mdi:grass" }],
      heading_offset: 43,
    });
    expect(() => normalizeStatusConfig({ presets: ["switch.a"] })).toThrow(/script/);
    expect(() => normalizeStatusConfig({ presets: "script.a" })).toThrow(/list/);
    expect(() => normalizeStatusConfig({ heading_offset: 270 })).toThrow(/heading_offset/);
  });
});

describe("status", () => {
  it("shows the mower, its state and its stats", async () => {
    const card = await mount(hassWith());
    const shown = text(card);
    expect(shown).toContain("Luba");
    expect(shown).toContain("Charging");
    expect(shown).toContain("87%");
    expect(shown).toContain("101.5 of 100 h");
    expect(shown).toContain("12 km");
    expect(shown).toContain("Blades due");
    expect(shown).not.toContain("Satellites");
  });

  it("shows the chosen stats in order, with any entity, and opens more info on tap", async () => {
    const hass = hassWith([
      ...statusEntities(),
      on(undefined, "sensor.lawn_moisture", "31", {
        friendly_name: "Lawn moisture",
        unit_of_measurement: "%",
      }),
    ]);
    const card = await mount(hass, {
      stats: ["sensor.lawn_moisture", { key: "maintenance_distance", name: "Odometer" }, "sensor.gone"],
    });
    const tiles = [...root(card).querySelectorAll(".stat")];
    expect(tiles.map((tile) => tile.textContent.replace(/\s+/g, " ").trim())).toEqual([
      "Lawn moisture 31 %",
      "Odometer 12 km",
      "sensor.gone –",
    ]);
    const opened = vi.fn();
    card.addEventListener("hass-more-info", (event) => {
      opened((event as CustomEvent).detail);
    });
    (tiles[0] as HTMLButtonElement).click();
    expect(opened).toHaveBeenCalledWith({ entityId: "sensor.lawn_moisture" });
    card.hass = next(hass, { "sensor.lawn_moisture": { state: "28" } });
    await settle(card);
    expect(text(card)).toContain("28 %");
  });

  it("rejects a stat that is neither an entity nor a known stat", () => {
    expect(() => normalizeStatusConfig({ stats: ["satellites"] })).toThrow(/gps_stars/);
    expect(() => normalizeStatusConfig({ stats: "gps_stars" })).toThrow(/list/);
  });

  it("shows job progress and time left while mowing", async () => {
    const hass = next(mowing(hassWith()), {
      "sensor.luba_progress": { state: "40" },
    });
    const card = await mount(hass);
    expect(text(card)).toContain("40%");
    expect(text(card)).toContain("mowed");
    expect(text(card)).toContain("Front");
    expect(mapOf(card)?.selected).toEqual([222]);
  });

  it("calls a sleeping mower asleep and offers Wake up", async () => {
    const hass = asleep(hassWith());
    const card = await mount(hass);
    expect(text(card)).toContain("Asleep");
    await click(card, buttonNamed(root(card), "Wake up"));
    expect(calls(hass, "press")).toEqual([expect.objectContaining({ target: { entity_id: WAKE } })]);
  });

  it("still calls a mower asleep on an integration that reports MODE_SLEEPING", async () => {
    const card = await mount(
      next(asleep(hassWith()), { "sensor.luba_activity_mode": { state: "MODE_SLEEPING" } }),
    );
    expect(text(card)).toContain("Asleep");
  });

  it("pauses and docks a mowing mower", async () => {
    const hass = mowing(hassWith());
    const card = await mount(hass);
    await click(card, buttonNamed(root(card), "Pause"));
    await click(card, buttonNamed(root(card), "Dock"));
    expect(hass.calls.filter((c) => c.domain === "lawn_mower").map((c) => c.service)).toEqual([
      "pause",
      "dock",
    ]);
  });
});

describe("tap an area to mow", () => {
  const planOf = (card: MowerStatusCard) => root(card).querySelector(".plan");
  const panelOf = (card: MowerStatusCard) => {
    const panel = root(card).querySelector<HTMLElement & { settings: Record<string, unknown> }>(
      "mow-planner-settings",
    );
    if (!panel) throw new Error("no settings panel");
    return panel;
  };
  const tiles = (card: MowerStatusCard) =>
    [...root(card).querySelectorAll(".plan-tile")].map((tile) =>
      tile.textContent.replace(/\s+/g, " ").trim(),
    );
  async function edit(card: MowerStatusCard, changes: Record<string, unknown>): Promise<void> {
    const plan = planOf(card);
    if (plan && !root(card).querySelector("mow-planner-settings"))
      await click(card, buttonNamed(plan, "Edit"));
    const panel = panelOf(card);
    panel.dispatchEvent(
      new CustomEvent("settings-changed", {
        detail: { settings: { ...panel.settings, ...changes } },
        bubbles: true,
        composed: true,
      }),
    );
    await settle(card);
  }
  async function startPlan(card: MowerStatusCard): Promise<HTMLDialogElement> {
    const plan = planOf(card);
    if (!plan) throw new Error("no plan");
    await click(card, buttonNamed(plan, "Start mowing"));
    const dialog = dialogOf(card);
    if (!dialog) throw new Error("no dialog");
    return dialog;
  }

  it("opens the area's settings beside a preview of its pattern, sending nothing", async () => {
    const hass = hassWith();
    const card = await mount(hass);
    await tapArea(card);
    expect(planOf(card)?.textContent).toContain("Mow Front");
    expect(tiles(card)).toEqual(expect.arrayContaining(["Cutting height 55 mm", "Speed 0.4 m/s"]));
    expect(root(card).querySelector("mow-planner-settings")).toBeNull();
    expect(mapOf(card)?.selected).toEqual([111]);
    expect(mapOf(card)?.previews).toHaveLength(1);
    expect(mapOf(card)?.route).toBeUndefined();
    expect(root(card).querySelector<HTMLElement>(".side")?.inert).toBe(true);
    expect(dialogOf(card)?.open).toBe(false);
    expect(calls(hass, "start_mow")).toEqual([]);
  });

  it("redraws the preview as settings change and sends them for this mow only", async () => {
    const hass = hassWith();
    const card = await mount(hass);
    await tapArea(card);
    const before = mapOf(card)?.previews[0];
    await edit(card, { bladeHeight: 40, speed: 0.3, angleMode: "absolute_angle", angle: 45 });
    const after = mapOf(card)?.previews[0];
    expect(after).not.toBe(before);
    expect(after?.directionDeg).toBeCloseTo(45);
    const plan = planOf(card);
    if (!plan) throw new Error("no plan");
    await click(card, buttonNamed(plan, "Done"));
    expect(root(card).querySelector("mow-planner-settings")).toBeNull();
    // Changed settings are marked on their tiles.
    const changed = [...root(card).querySelectorAll(".plan-tile.changed")].map((t) => t.textContent);
    expect(changed).toHaveLength(3);
    const dialog = await startPlan(card);
    expect(dialog.textContent).toContain("Mow Front?");
    expect(dialog.textContent).toContain("40 mm");
    await arm(card);
    await click(card, buttonNamed(dialog, "Start now"));
    expect(calls(hass, "start_mow")[0]?.data).toMatchObject({ areas: [FRONT], blade_height: 40, speed: 0.3 });
    // The mower's own planning settings are left as they were.
    expect(hass.calls.filter((c) => c.service !== "start_mow" && !c.service.startsWith("get_"))).toEqual([]);
    expect(planOf(card)).toBeNull();
  });

  it("opens the editor from any tile", async () => {
    const card = await mount(hassWith());
    await tapArea(card);
    const tile = root(card).querySelector<HTMLButtonElement>(".plan-tile");
    if (!tile) throw new Error("no tile");
    const plan = planOf(card);
    if (!plan) throw new Error("no plan");
    const scrolled = vi.spyOn(plan, "scrollTo");
    await click(card, tile);
    expect(panelOf(card).settings).toMatchObject({ bladeHeight: 55, speed: 0.4 });
    expect(scrolled).toHaveBeenLastCalledWith({ top: 0 });
    scrolled.mockClear();
    await click(card, buttonNamed(plan, "Done"));
    expect(scrolled).toHaveBeenLastCalledWith({ top: 0 });
  });

  it("adds areas on more taps in tap order, keeping the changes, and a second tap takes one out", async () => {
    const card = await mount(hassWith());
    await tapArea(card);
    await edit(card, { speed: 0.3 });
    await tapArea(card, 222);
    expect(mapOf(card)?.selected).toEqual([111, 222]);
    expect(mapOf(card)?.previews.map((p) => p.hash)).toEqual([111, 222]);
    expect(planOf(card)?.querySelector("h3")?.textContent).toBe("Mow Front and Back lawn");
    expect(panelOf(card).settings).toMatchObject({ speed: 0.3 });
    await tapArea(card, 111);
    expect(mapOf(card)?.selected).toEqual([222]);
    expect(planOf(card)?.querySelector("h3")?.textContent).toBe("Mow Back lawn");
  });

  it("puts the plan away when its last area is tapped out", async () => {
    const hass = hassWith();
    const card = await mount(hass);
    await tapArea(card);
    await tapArea(card);
    expect(planOf(card)).toBeNull();
    expect(mapOf(card)?.selected).toEqual([]);
    expect(calls(hass, "start_mow")).toEqual([]);
  });

  it("starts every planned area in the order they were tapped", async () => {
    const hass = hassWith();
    const card = await mount(hass);
    await tapArea(card, 222);
    await tapArea(card, 111);
    const dialog = await startPlan(card);
    expect(dialog.textContent).toContain("Mow Back lawn and Front?");
    await arm(card);
    await click(card, buttonNamed(dialog, "Start now"));
    expect(calls(hass, "start_mow")[0]?.data).toMatchObject({ areas: ["switch.luba_back_lawn", FRONT] });
  });

  it("Cancel leaves the plan", async () => {
    const hass = hassWith();
    const card = await mount(hass);
    await tapArea(card);
    await tapArea(card, 222);
    const plan = planOf(card);
    if (!plan) throw new Error("no plan");
    await click(card, buttonNamed(plan, "Cancel"));
    expect(planOf(card)).toBeNull();
    expect(mapOf(card)?.previews).toEqual([]);
    expect(root(card).querySelector<HTMLElement>(".side")?.inert).toBe(false);
    expect(calls(hass, "start_mow")).toEqual([]);
  });

  it("sends one start_mow for just that area once confirmed, however often Start is pressed", async () => {
    const hass = hassWith();
    const card = await mount(hass);
    await tapArea(card);
    const dialog = await startPlan(card);
    await click(card, buttonNamed(dialog, "Start now"));
    expect(calls(hass, "start_mow")).toEqual([]);
    await arm(card);
    const start = buttonNamed(dialog, "Start now");
    start.click();
    start.click();
    await settle(card);
    const sent = calls(hass, "start_mow");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.target).toEqual({ entity_id: LUBA });
    expect(sent[0]?.data).toMatchObject({ areas: [FRONT], blade_height: 55, speed: 0.4 });
    expect(dialog.open).toBe(false);
    expect(text(card)).toContain("Mowing job sent to Luba");
    expect(mapOf(card)?.readonly).toBe(true);
  });

  it("sends nothing when the question is cancelled or dismissed, and keeps the plan", async () => {
    const hass = hassWith();
    const card = await mount(hass);
    await tapArea(card);
    const dialog = await startPlan(card);
    await click(card, buttonNamed(dialog, "Cancel"));
    expect(dialog.open).toBe(false);
    await startPlan(card);
    dialog.close();
    await settle(card);
    await arm(card);
    expect(calls(hass, "start_mow")).toEqual([]);
    expect(dialog.open).toBe(false);
    expect(planOf(card)).not.toBeNull();
  });

  it("puts an untouched plan away after a minute and a half, but not while it is being used", async () => {
    const card = await mount(hassWith());
    await tapArea(card);
    await vi.advanceTimersByTimeAsync(60_000);
    card.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(89_000);
    await settle(card);
    expect(planOf(card)).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle(card);
    expect(planOf(card)).toBeNull();
    expect(mapOf(card)?.previews).toEqual([]);
  });

  it("keeps the plan while its question is open", async () => {
    const hass = hassWith();
    const card = await mount(hass);
    await tapArea(card);
    const dialog = await startPlan(card);
    await vi.advanceTimersByTimeAsync(120_000);
    await settle(card);
    expect(dialog.open).toBe(true);
    expect(planOf(card)).not.toBeNull();
  });

  it("offers Plan a mow, opening the area planned last", async () => {
    const card = await mount(hassWith());
    await click(card, buttonNamed(root(card), "Plan a mow"));
    expect(mapOf(card)?.selected).toEqual([111]);
    await tapArea(card, 222);
    const plan = planOf(card);
    if (!plan) throw new Error("no plan");
    await click(card, buttonNamed(plan, "Cancel"));
    await click(card, buttonNamed(root(card), "Plan a mow"));
    expect(mapOf(card)?.selected).toEqual([222]);
  });

  it("tells a sleeping mower's owner to wake it, and offers no Plan a mow", async () => {
    const card = await mount(asleep(hassWith()));
    expect(mapOf(card)?.note).toBe("Wake Luba to plan a mow");
    expect(() => buttonNamed(root(card), "Plan a mow")).toThrow();
  });

  it("ignores taps while a job runs", async () => {
    const hass = mowing(hassWith());
    const card = await mount(hass);
    expect(mapOf(card)?.readonly).toBe(true);
    await tapArea(card);
    expect(planOf(card)).toBeNull();
    expect(dialogOf(card)?.open).toBe(false);
  });

  it("closes the plan and its question when a job starts elsewhere", async () => {
    const hass = hassWith();
    const card = await mount(hass);
    await tapArea(card);
    await startPlan(card);
    card.hass = mowing(hass);
    await settle(card);
    await arm(card);
    expect(dialogOf(card)?.open).toBe(false);
    expect(planOf(card)).toBeNull();
    expect(calls(hass, "start_mow")).toEqual([]);
  });

  it("offers Wake up instead of a plan when the mower is asleep", async () => {
    const hass = asleep(hassWith());
    const card = await mount(hass);
    await tapArea(card);
    expect(planOf(card)).toBeNull();
    const dialog = dialogOf(card);
    if (!dialog) throw new Error("no dialog");
    expect(dialog.textContent).toContain("Luba is asleep");
    expect(() => buttonNamed(dialog, "Start now")).toThrow();
    await click(card, buttonNamed(dialog, "Wake up"));
    expect(calls(hass, "press")).toHaveLength(1);
    expect(calls(hass, "start_mow")).toEqual([]);
  });

  it("keeps the question open with the failure when the start is refused", async () => {
    const hass = hassWith(statusEntities(), (service, call) =>
      service === "start_mow" ? serviceError("no") : withMap(service, call),
    );
    const card = await mount(hass);
    await tapArea(card);
    const dialog = await startPlan(card);
    await arm(card);
    await click(card, buttonNamed(dialog, "Start now"));
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain("Couldn't start mowing");
    expect(planOf(card)).not.toBeNull();
  });
});

describe("end job", () => {
  it("presses the integration's cancel button only after confirming", async () => {
    const hass = mowing(hassWith());
    const card = await mount(hass);
    await click(card, buttonNamed(root(card), "End job"));
    expect(calls(hass, "press")).toEqual([]);
    await arm(card);
    const dialog = dialogOf(card);
    if (!dialog) throw new Error("no dialog");
    await click(card, buttonNamed(dialog, "End job"));
    expect(calls(hass, "press")).toEqual([expect.objectContaining({ target: { entity_id: CANCEL } })]);
  });
});

describe("mow progress", () => {
  it("draws the covered ground while mowing and stops asking once the job is over", async () => {
    const hass = mowing(hassWith());
    const card = await mount(hass);
    expect(mapOf(card)?.route).toHaveLength(1);
    expect(calls(hass, "get_mow_progress_geojson")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls(hass, "get_mow_progress_geojson")).toHaveLength(2);
    card.hass = next(hass, { [LUBA]: { state: "docked", attributes: { running_job: null } } });
    await settle(card);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(calls(hass, "get_mow_progress_geojson")).toHaveLength(3);
  });

  it("never asks while docked", async () => {
    const hass = hassWith();
    await mount(hass);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(calls(hass, "get_mow_progress_geojson")).toEqual([]);
  });
});

describe("map loading", () => {
  it("offers Try again after a failed load, and loads the map when pressed", async () => {
    let fail = true;
    const hass = hassWith(statusEntities(), (service, call) =>
      service === "get_geojson" && fail ? serviceError("asleep") : withMap(service, call),
    );
    const card = await mount(hass);
    expect(text(card)).toContain("Couldn't load the map");
    fail = false;
    await click(card, buttonNamed(root(card), "Try again"));
    expect(mapOf(card)).not.toBeNull();
  });

  it("tries a failed map again once a sleeping mower wakes", async () => {
    let fail = true;
    const hass = asleep(
      hassWith(statusEntities(), (service, call) =>
        service === "get_geojson" && fail ? serviceError("asleep") : withMap(service, call),
      ),
    );
    const card = await mount(hass);
    expect(mapOf(card)).toBeNull();
    fail = false;
    card.hass = next(hass, {
      [LUBA]: { state: "docked" },
      "sensor.luba_activity_mode": { state: "mode_ready" },
    });
    await settle(card);
    expect(mapOf(card)).not.toBeNull();
    expect(calls(hass, "get_geojson")).toHaveLength(2);
  });
});

describe("mow progress across re-attaching", () => {
  it("keeps one poll loop when the card is moved while a fetch is under way", async () => {
    const pending: (() => void)[] = [];
    const hass = mowing(
      hassWith(statusEntities(), (service, call) =>
        service === "get_mow_progress_geojson"
          ? new Promise((resolve) => {
              pending.push(() => {
                resolve(PROGRESS);
              });
            })
          : withMap(service, call),
      ),
    );
    const releaseAll = () => {
      for (const release of pending.splice(0)) release();
    };
    const card = await mount(hass);
    expect(calls(hass, "get_mow_progress_geojson")).toHaveLength(1);
    card.remove();
    document.body.append(card);
    await settle(card);
    expect(calls(hass, "get_mow_progress_geojson")).toHaveLength(2);
    releaseAll();
    await settle(card);
    await vi.advanceTimersByTimeAsync(60_000);
    await settle(card);
    expect(calls(hass, "get_mow_progress_geojson")).toHaveLength(3);
  });
});

describe("picture", () => {
  const named = (name: string) => makeHass(statusEntities(), [device("dev1", name, "Luba")], withMap);
  const img = (card: MowerStatusCard) => root(card).querySelector("img");

  it("shows the model's picture from ha-mammotion-assets, falling back from WebP to PNG to none", async () => {
    const card = await mount(named("Luba-MSQ3AV84"));
    expect(img(card)?.getAttribute("src")).toBe(
      "/hacsfiles/ha-mammotion-assets/dist/assets/dc_bg_main_car_luba_mb.webp",
    );
    img(card)?.dispatchEvent(new Event("error"));
    await settle(card);
    expect(img(card)?.getAttribute("src")).toMatch(/dc_bg_main_car_luba_mb\.png$/);
    img(card)?.dispatchEvent(new Event("error"));
    await settle(card);
    expect(img(card)).toBeNull();
    expect(root(card).querySelector(".mascot")).not.toBeNull();
  });

  it("shows no picture for a model without one, a configured image instead, or none when turned off", async () => {
    expect(img(await mount(named("Luba-VS1234")))).toBeNull();
    expect(img(await mount(named("Yuka-MN1"), { image: "/local/mine.png" }))?.getAttribute("src")).toBe(
      "/local/mine.png",
    );
    expect(img(await mount(named("Yuka-MN1"), { show_image: false }))).toBeNull();
  });
});

describe("map picture", () => {
  const top = async (name: string) =>
    mapOf(await mount(makeHass(statusEntities(), [device("dev1", name, "Luba")], withMap)))?.mowerImage;
  const ASSETS = "/hacsfiles/ha-mammotion-assets/dist/assets";

  it("gives the map the model's own photo from above", async () => {
    expect(await top("Luba-MSQ3AV84")).toEqual({
      url: `${ASSETS}/car_434.png`,
      turnDeg: 0,
      fill: 0.9,
      lengthM: 0.65,
    });
    expect((await top("Yuka-MNTXVHBE"))?.url).toBe(`${ASSETS}/car_yuka_new.png`);
  });

  it("falls back to the family's map icon, turned front up, for a model without a photo", async () => {
    expect(await top("Luba-MN1234")).toEqual({
      url: `${ASSETS}/map/dc_newui_icon_map_luba2.webp`,
      turnDeg: 180,
      fill: 0.55,
      lengthM: 0.65,
    });
    expect(await top("Mower")).toBeUndefined();
  });
});

describe("offline picture", () => {
  it("shows the app's offline picture for a sleeping mower", async () => {
    const card = await mount(
      asleep(makeHass(statusEntities(), [device("dev1", "Yuka-MN1", "Luba")], withMap)),
    );
    expect(root(card).querySelector("img")?.getAttribute("src")).toMatch(
      /dc_bg_main_car_yuka_mn_offline\.webp$/,
    );
  });
});

describe("presets", () => {
  const FRONT_PRESET = "script.front_lawn_luba";
  const EDGES_PRESET = "script.edges_luba";
  const withPresets = (respond: Responder = withMap) =>
    hassWith(
      [
        ...statusEntities(),
        {
          entity_id: FRONT_PRESET,
          state: "off",
          attributes: { friendly_name: "Front Lawn (Luba) ", last_triggered: "2026-12-01T12:00:00Z" },
        },
        { entity_id: EDGES_PRESET, state: "off", attributes: { friendly_name: "Edges" } },
      ],
      respond,
    );
  const config = { presets: [FRONT_PRESET, { entity: EDGES_PRESET, name: "Just the edges" }] };
  const presets = (card: MowerStatusCard) => [...root(card).querySelectorAll<HTMLButtonElement>(".preset")];
  const presetAt = (card: MowerStatusCard, index: number) => {
    const button = presets(card)[index];
    if (!button) throw new Error(`no preset ${index}`);
    return button;
  };

  beforeEach(() => {
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
  });

  it("shows each script by name without the mower's, with when it last ran", async () => {
    const card = await mount(withPresets(), config);
    expect(presets(card).map((b) => b.textContent.replace(/\s+/g, " ").trim())).toEqual([
      "Front Lawn yesterday",
      "Just the edges",
    ]);
  });

  it("runs the script once after the confirm, then waits for the job", async () => {
    const hass = withPresets();
    const card = await mount(hass, config);
    await click(card, presetAt(card, 0));
    const dialog = dialogOf(card);
    if (!dialog) throw new Error("no dialog");
    expect(dialog.textContent).toContain("Run Front Lawn?");
    await arm(card);
    await click(card, buttonNamed(dialog, "Start now"));
    expect(calls(hass, "turn_on")).toEqual([
      expect.objectContaining({ domain: "script", target: { entity_id: FRONT_PRESET } }),
    ]);
    expect(calls(hass, "press")).toEqual([]);
    expect(dialog.open).toBe(false);
    expect(presets(card).every((b) => b.disabled)).toBe(true);
  });

  it("can't be run while the mower is busy", async () => {
    const card = await mount(mowing(withPresets()), config);
    expect(presets(card).every((b) => b.disabled)).toBe(true);
  });

  it("offers Wake up instead when the mower is asleep", async () => {
    const hass = asleep(withPresets());
    const card = await mount(hass, config);
    await click(card, presetAt(card, 0));
    const dialog = dialogOf(card);
    if (!dialog) throw new Error("no dialog");
    expect(dialog.textContent).toContain("Luba is asleep");
    expect(() => buttonNamed(dialog, "Start now")).toThrow();
    expect(calls(hass, "turn_on")).toEqual([]);
  });

  it("keeps the question open with the failure when the script is refused", async () => {
    const hass = withPresets((service, call) =>
      service === "turn_on" ? serviceError("no") : withMap(service, call),
    );
    const card = await mount(hass, config);
    await click(card, presetAt(card, 1));
    await arm(card);
    const dialog = dialogOf(card);
    if (!dialog) throw new Error("no dialog");
    await click(card, buttonNamed(dialog, "Start now"));
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain("Couldn't start mowing");
  });
});

describe("readout", () => {
  const working = (battery: string) =>
    next(
      mowing(
        hassWith([
          ...statusEntities(),
          on("left_time", "sensor.luba_left", "16", { unit_of_measurement: "min" }),
        ]),
      ),
      { "sensor.luba_battery": { state: battery } },
    );

  it("shows time left and battery large, as a bar coloured by level, and marks the details it repeats", async () => {
    const card = await mount(working("70"));
    const readout = root(card).querySelector(".readout");
    expect(readout?.textContent).toContain("16 min");
    expect(readout?.querySelector(".battery")?.getAttribute("aria-label")).toBe("70% battery");
    expect(readout?.querySelector(".battery")?.classList.contains("high")).toBe(true);
    const repeated = [...root(card).querySelectorAll(".detail.in-readout")].map((d) => d.textContent);
    expect(repeated).toEqual(["16 min left", "70% battery"]);
    expect(root(card).querySelector(".detail:not(.in-readout)")?.textContent).toBe("Front");

    card.hass = working("15");
    await settle(card);
    expect(root(card).querySelector(".battery")?.classList.contains("low")).toBe(true);
  });
});

describe("heading offset", () => {
  it("turns the mower's reported heading on the map", async () => {
    const hass = next(hassWith(), {
      "device_tracker.luba": { attributes: { latitude: ORIGIN.lat, longitude: ORIGIN.lon, direction: 100 } },
    });
    expect(mapOf(await mount(hass))?.mower?.headingDeg).toBe(100);
    expect(mapOf(await mount(hass, { heading_offset: 43 }))?.mower?.headingDeg).toBe(143);
  });
});
