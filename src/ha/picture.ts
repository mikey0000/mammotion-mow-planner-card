import type { HomeAssistant } from "./types";

/** Where HACS serves the ha-mammotion-assets repository. */
const ASSETS = "/hacsfiles/ha-mammotion-assets/dist/assets";

/**
 * Picture stem by device-name prefix, after pymammotion's device types; more specific prefixes first.
 * Models without a picture of their own borrow their closest sibling's (the Luba MS is a Luba MB SE).
 */
const MODELS: readonly (readonly [prefix: string, stem: string])[] = [
  ["Yuka-MN", "yuka_mn"],
  ["Yuka-MV", "yuka_mn_231"],
  ["Yuka-ML", "yuka_ml"],
  ["Yuka-VP", "yuka_vp"],
  ["Yuka-", "yuka"],
  ["Luba-VP", "luba_vp"],
  ["Luba-MN", "luba_mn"],
  ["Luba-LD", "luba_ld"],
  ["Luba-VA", "luba_442"],
  ["Luba-LA", "new_luba_la_432"],
  ["Luba-MB", "luba_mb"],
  ["Luba-MS", "luba_mb"],
  ["Luba-HM", "new_pro"],
  ["Luba-MH", "new_pro"],
];

/**
 * The candidate URLs of the mower's model picture, best first; empty when the model has none.
 * An `offline` mower gets the app's offline look first. The repository holds each picture as either
 * WebP or PNG, so both are offered.
 */
export function modelPictures(hass: HomeAssistant, entityId: string, offline: boolean): string[] {
  const deviceId = hass.entities[entityId]?.device_id;
  const name = (deviceId === undefined ? undefined : hass.devices[deviceId]?.name) ?? "";
  const stem = MODELS.find(([prefix]) => name.startsWith(prefix))?.[1];
  if (!stem) return [];
  const stems = offline ? [`${stem}_offline`, stem] : [stem];
  return stems.flatMap((s) =>
    [".webp", ".png"].map((extension) => `${ASSETS}/dc_bg_main_car_${s}${extension}`),
  );
}
