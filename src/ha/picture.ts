import type { MowerImage } from "../model";
import type { HomeAssistant } from "./types";

/** Where HACS serves the ha-mammotion-assets repository. */
const ASSETS = "/hacsfiles/ha-mammotion-assets/dist/assets";

/**
 * Picture stem and top view by device-name prefix, after pymammotion's device types; more specific
 * prefixes first. Pictures missing for a model are borrowed from its closest sibling (the Luba MS is
 * a Luba MB SE). The top view is the model's own photo from above; a model without one gets the
 * app's generic map icon for its family.
 */
const MODELS: readonly (readonly [prefix: string, picture: string, top: MowerImage])[] = [
  ["Yuka-MN", "yuka_mn", photo("yuka_new")],
  ["Yuka-MV", "yuka_mn_231", photo("yuka_mn_231")],
  ["Yuka-ML", "yuka_ml", photo("yuka_ml")],
  ["Yuka-VP", "yuka_vp", photo("yuka_vp")],
  ["Yuka-", "yuka", photo("yuka")],
  ["Luba-VS", "", photo("luba2_new")],
  ["Luba-VP", "luba_vp", mapIcon("luba2")],
  ["Luba-MN", "luba_mn", mapIcon("luba2")],
  ["Luba-LD", "luba_ld", photo("luba_ld")],
  ["Luba-VA", "luba_442", photo("luba_442")],
  ["Luba-LA", "new_luba_la_432", photo("432")],
  ["Luba-MB", "luba_mb", photo("434")],
  ["Luba-MS", "luba_mb", photo("434")],
  ["Luba-HM", "new_pro", mapIcon("luba2")],
  ["Luba-MH", "new_pro", mapIcon("luba2")],
  ["Luba-", "", mapIcon("luba")],
];

/** A photo from above, front up, filling its square. */
function photo(stem: string): MowerImage {
  return { url: `${ASSETS}/car_${stem}.png`, turnDeg: 0, fill: 1 };
}

/** The app's map icon, drawn front down with a heading chevron, in the middle of its square. */
function mapIcon(stem: string): MowerImage {
  return { url: `${ASSETS}/map/dc_newui_icon_map_${stem}.webp`, turnDeg: 180, fill: 0.6 };
}

function model(hass: HomeAssistant, entityId: string) {
  const deviceId = hass.entities[entityId]?.device_id;
  const name = (deviceId === undefined ? undefined : hass.devices[deviceId]?.name) ?? "";
  return MODELS.find(([prefix]) => name.startsWith(prefix));
}

/** Each stem as WebP and PNG, since the repository holds each image in one or the other. */
const candidates = (base: string, stems: readonly string[]) =>
  stems.flatMap((s) => [".webp", ".png"].map((extension) => `${base}${s}${extension}`));

/**
 * The candidate URLs of the mower's model picture, best first; empty when the model has none.
 * An `offline` mower gets the app's offline look first.
 */
export function modelPictures(hass: HomeAssistant, entityId: string, offline: boolean): string[] {
  const stem = model(hass, entityId)?.[1];
  if (!stem) return [];
  return candidates(`${ASSETS}/dc_bg_main_car_`, offline ? [`${stem}_offline`, stem] : [stem]);
}

/** A picture of the mower's model from above, for the map; undefined when the model is unknown. */
export function modelTopView(hass: HomeAssistant, entityId: string): MowerImage | undefined {
  return model(hass, entityId)?.[2];
}
