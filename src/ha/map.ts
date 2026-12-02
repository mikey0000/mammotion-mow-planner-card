import type { FeatureCollection, Position } from "geojson";
import { projectMap, projectPosition } from "../geo/project";
import type { MapModel, Marker, Point } from "../model";
import { fetchMap, type AreaSwitch, type Mower } from "./mower";
import type { HomeAssistant } from "./types";

export type MapState =
  { readonly status: "loading" | "empty" | "error" } | { readonly status: "ready"; readonly model: MapModel };

/** The switches name unnamed areas differently from the map; the switches are what the user knows. */
function withSwitchNames(model: MapModel, switches: readonly AreaSwitch[]): MapModel {
  const names = new Map(switches.map((area) => [area.hash, area.name]));
  return {
    ...model,
    areas: model.areas.map((zone) => ({ ...zone, name: names.get(zone.hash) ?? zone.name })),
  };
}

/** Fetches and projects the mower's map; never rejects. */
export async function loadMap(hass: HomeAssistant, mower: Mower): Promise<MapState> {
  try {
    const geojson = await fetchMap(hass, mower.entityId);
    const model = geojson && projectMap(geojson);
    return model ? { status: "ready", model: withSwitchNames(model, mower.areas) } : { status: "empty" };
  } catch {
    return { status: "error" };
  }
}

/** Every line of `geojson` in the map frame; multi-lines are split into their parts. */
export function projectLines(geojson: FeatureCollection, origin: MapModel["origin"]): (readonly Point[])[] {
  const project = (line: readonly Position[]) =>
    line.map(([lon = 0, lat = 0]) => projectPosition(origin, lon, lat));
  return geojson.features.flatMap(({ geometry }) => {
    if (geometry.type === "LineString") return [project(geometry.coordinates)];
    if (geometry.type === "MultiLineString") return geometry.coordinates.map(project);
    return [];
  });
}

/** The mower's position as a map marker, once both are known. */
export function mowerMarker(mower: Mower | undefined, map: MapState): Marker | undefined {
  const position = mower?.position;
  if (!position || map.status !== "ready") return undefined;
  return {
    position: projectPosition(map.model.origin, position.lon, position.lat),
    ...(position.headingDeg !== undefined && { headingDeg: position.headingDeg }),
  };
}
