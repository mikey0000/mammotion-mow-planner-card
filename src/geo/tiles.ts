import type { MapBackground } from "../background";
import type { MapModel } from "../model";
import { projectPosition, unprojectPoint } from "./project";
import { RAD } from "./shared";

/** One background tile, placed in the map's drawing units: metres east, and metres south (SVG y runs down). */
export interface Tile {
  readonly href: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** How far past the map's areas imagery is loaded, as a share of the map's size. */
const MARGIN = 0.75;
/** Enough for any garden; more means the zoom is far too fine for the map. */
const MAX_TILES = 100;
/** Hides the hairline seams between neighbouring tiles. */
const SEAM_M = 0.02;

const tileLon = (x: number, n: number) => (x / n) * 360 - 180;
const tileLat = (y: number, n: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / RAD;

/** The tiles that cover the map and a margin around it, before the background's offset and rotation. */
export function backgroundTiles(model: MapModel, background: MapBackground): Tile[] {
  const { origin, bounds } = model;
  const n = 2 ** background.zoom;
  const pad =
    Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * MARGIN +
    Math.hypot(...background.offset);
  const [west, north] = unprojectPoint(origin, { x: bounds.minX - pad, y: bounds.maxY + pad });
  const [east, south] = unprojectPoint(origin, { x: bounds.maxX + pad, y: bounds.minY - pad });
  const column = (lon: number) => Math.floor(((lon + 180) / 360) * n);
  const row = (lat: number) => Math.floor(((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2) * n);
  const [x0, x1, y0, y1] = [column(west), column(east), row(north), row(south)];
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES) return [];
  const tiles: Tile[] = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      const nw = projectPosition(origin, tileLon(x, n), tileLat(y, n));
      const se = projectPosition(origin, tileLon(x + 1, n), tileLat(y + 1, n));
      tiles.push({
        href: background.url
          .replace("{z}", String(background.zoom))
          .replace("{x}", String(x))
          .replace("{y}", String(y)),
        x: nw.x,
        y: -nw.y,
        width: se.x - nw.x + SEAM_M,
        height: nw.y - se.y + SEAM_M,
      });
    }
  }
  return tiles;
}
