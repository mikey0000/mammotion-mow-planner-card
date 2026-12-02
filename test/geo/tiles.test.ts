import { describe, expect, it } from "vitest";
import { normalizeBackground } from "../../src/background";
import { backgroundTiles } from "../../src/geo/tiles";
import type { MapModel } from "../../src/model";

// A small garden in Hamilton, New Zealand, where the tile server's z21 tile 2069876/1288238 lies.
const model: MapModel = {
  origin: { lon: 175.3178804686042, lat: -38.00244703825291 },
  bounds: { minX: -18, maxX: 18, minY: -11, maxY: 11 },
  areas: [],
  obstacles: [],
  channels: [],
};
const background = normalizeBackground({ url: "/t/{z}/{x}/{y}.png", zoom: 21 });

describe("backgroundTiles", () => {
  it("places each tile where it lies on the ground", () => {
    if (!background) throw new Error("no background");
    const tiles = backgroundTiles(model, background);
    const home = tiles.find((tile) => tile.href === "/t/21/2069876/1288238.png");
    if (!home) throw new Error("the garden's own tile is missing");
    // The map centre (0, 0) falls inside the tile known to hold it.
    expect(home.x).toBeLessThanOrEqual(0);
    expect(home.x + home.width).toBeGreaterThan(0);
    expect(home.y).toBeLessThanOrEqual(0);
    expect(home.y + home.height).toBeGreaterThan(0);
    // A z21 tile is 19.1 m of longitude at the equator, scaled by cos(latitude).
    expect(home.width).toBeCloseTo((40_075_016.7 / 2 ** 21) * Math.cos(38.00245 * (Math.PI / 180)), 0);
  });

  it("covers the map and its margin, and loads nothing when the zoom is far too fine", () => {
    if (!background) throw new Error("no background");
    const tiles = backgroundTiles(model, background);
    const left = Math.min(...tiles.map((t) => t.x));
    const right = Math.max(...tiles.map((t) => t.x + t.width));
    expect(left).toBeLessThan(model.bounds.minX);
    expect(right).toBeGreaterThan(model.bounds.maxX);
    expect(backgroundTiles(model, { ...background, zoom: 24 })).toEqual([]);
  });
});

describe("normalizeBackground", () => {
  it("takes a bare URL or the full form, and rejects what can't be drawn", () => {
    expect(normalizeBackground("/t/{z}/{x}/{y}.png")).toEqual({
      url: "/t/{z}/{x}/{y}.png",
      zoom: 20,
      offset: [0, 0],
      rotation: 0,
      opacity: 1,
    });
    expect(normalizeBackground(undefined)).toBeUndefined();
    expect(() => normalizeBackground("/t/tile.png")).toThrow(/\{z\}/);
    expect(() => normalizeBackground({ url: "/t/{z}/{x}/{y}", offset: [1] })).toThrow(/offset/);
    expect(() => normalizeBackground({ url: "/t/{z}/{x}/{y}", zoom: 30 })).toThrow(/zoom/);
  });
});
