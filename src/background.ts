/** Map imagery from a slippy-map tile server, drawn under the map and nudged into line with it. */
export interface MapBackground {
  /** Tile URL with `{z}`, `{x}` and `{y}`. */
  readonly url: string;
  /** The tile zoom level to load. */
  readonly zoom: number;
  /** Metres to move the imagery east and north. */
  readonly offset: readonly [east: number, north: number];
  /** Degrees to turn the imagery counter-clockwise. */
  readonly rotation: number;
  readonly opacity: number;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Reads the `background` option: a tile URL, or `{ url, zoom?, offset?, rotation?, opacity? }`. */
export function normalizeBackground(value: unknown): MapBackground | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = (typeof value === "string" ? { url: value } : value) as Record<string, unknown>;
  const { url, zoom = 20, offset = [0, 0], rotation = 0, opacity = 1 } = raw;
  if (typeof url !== "string" || !["{z}", "{x}", "{y}"].every((part) => url.includes(part))) {
    throw new Error(`"background.url" must be a tile URL with {z}, {x} and {y}.`);
  }
  if (!Number.isInteger(zoom) || (zoom as number) < 0 || (zoom as number) > 24) {
    throw new Error(`"background.zoom" must be a whole number from 0 to 24.`);
  }
  if (!Array.isArray(offset) || offset.length !== 2 || !offset.every(finite)) {
    throw new Error(`"background.offset" must be [east, north] in metres.`);
  }
  if (!finite(rotation) || Math.abs(rotation) > 180) {
    throw new Error(`"background.rotation" must be degrees from -180 to 180.`);
  }
  if (!finite(opacity) || opacity < 0 || opacity > 1) {
    throw new Error(`"background.opacity" must be from 0 to 1.`);
  }
  const [east, north] = offset as [number, number];
  return { url, zoom: zoom as number, offset: [east, north], rotation, opacity };
}
