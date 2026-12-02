import type { FeatureCollection, Position } from "geojson";
import { projectMap, projectPosition } from "../geo/project";
import type { MapModel, Marker, Point } from "../model";
import { fetchMap, type AreaSwitch, type Mower } from "./mower";
import type { HomeAssistant } from "./types";

export type MapState =
  { readonly status: "loading" | "empty" | "error" } | { readonly status: "ready"; readonly model: MapModel };

/**
 * Names areas as their switches do, since the switches are what the user knows and they name unnamed
 * areas differently from the map. A switch named after the map's name plus a prefix, such as
 * "Area Front Lawn", keeps the map's shorter name.
 */
function withSwitchNames(model: MapModel, switches: readonly AreaSwitch[]): MapModel {
  const names = new Map(switches.map((area) => [area.hash, area.name]));
  const nameOf = (zone: MapModel["areas"][number]) => {
    const name = names.get(zone.hash);
    return name === undefined || (zone.name && name.toLowerCase().endsWith(zone.name.toLowerCase()))
      ? zone.name
      : name;
  };
  return { ...model, areas: model.areas.map((zone) => ({ ...zone, name: nameOf(zone) })) };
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

/** The mower's position as a map marker, once both are known; \`headingOffset\` turns its reported heading. */
export function mowerMarker(mower: Mower | undefined, map: MapState, headingOffset = 0): Marker | undefined {
  const position = mower?.position;
  if (!position || map.status !== "ready") return undefined;
  return {
    position: projectPosition(map.model.origin, position.lon, position.lat),
    ...(position.headingDeg !== undefined && { headingDeg: position.headingDeg + headingOffset }),
  };
}
