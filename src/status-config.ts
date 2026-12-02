import type { MapBackground } from "./background";
import { optionalBackground } from "./config";
import { STAT_KEYS, type StatKey } from "./ha/status";

export interface StatusCardConfig {
  readonly type: string;
  /** The mower to show; the first Mammotion mower when omitted. */
  readonly entity?: string;
  readonly title?: string;
  /** Show the live map, where an area can be tapped to mow it. */
  readonly show_map: boolean;
  /** Show the mower's picture: `image` when set, else its model's from ha-mammotion-assets. */
  readonly show_image: boolean;
  readonly image?: string;
  /** The stat tiles, in order; the mower's own stats when omitted. */
  readonly stats?: readonly StatTile[];
  /** Imagery drawn under the map. */
  readonly background?: MapBackground;
  /** Scripts offered as buttons, each run after a confirm while the mower is free. */
  readonly presets?: readonly Preset[];
  /** Degrees added to the mower's reported heading, for a model that reports it turned. */
  readonly heading_offset?: number;
}

/** A script offered as a button, with an optional name and icon. */
export interface Preset {
  readonly entity: string;
  readonly name?: string;
  readonly icon?: string;
}

/** One stat tile: one of the mower's own stats by key, or any entity, with an optional name and icon. */
export type StatTile = ({ readonly key: StatKey } | { readonly entity: string }) & {
  readonly name?: string;
  readonly icon?: string;
};

export const STATUS_CARD_TYPE = "mammotion-mower-card";

const isStatKey = (value: unknown): value is StatKey => STAT_KEYS.some((key) => key === value);

/** Reads a tile written as a stat key, an entity id, or `{ key | entity, name?, icon? }`. */
function statTile(item: unknown): StatTile {
  const { key, entity, name, icon } = (
    typeof item === "string" ? (item.includes(".") ? { entity: item } : { key: item }) : (item ?? {})
  ) as Record<string, unknown>;
  if (name !== undefined && typeof name !== "string") throw new Error(`A stat's "name" must be text.`);
  if (icon !== undefined && typeof icon !== "string") throw new Error(`A stat's "icon" must be text.`);
  const extra = { ...(name && { name }), ...(icon && { icon }) };
  if (isStatKey(key)) return { key, ...extra };
  if (typeof entity === "string" && entity.includes(".")) return { entity, ...extra };
  throw new Error(
    `Each of "stats" must be an entity id or one of ${STAT_KEYS.join(", ")}, got ${JSON.stringify(item)}.`,
  );
}

/** Reads a preset written as a script entity id or \`{ entity, name?, icon? }\`. */
function preset(item: unknown): Preset {
  const { entity, name, icon } = (typeof item === "string" ? { entity: item } : (item ?? {})) as Record<
    string,
    unknown
  >;
  if (typeof entity !== "string" || !entity.startsWith("script.")) {
    throw new Error(`Each of "presets" must be a script entity id, got ${JSON.stringify(item)}.`);
  }
  if (name !== undefined && typeof name !== "string") throw new Error(`A preset's "name" must be text.`);
  if (icon !== undefined && typeof icon !== "string") throw new Error(`A preset's "icon" must be text.`);
  return { entity, ...(name && { name }), ...(icon && { icon }) };
}

const flag = (name: string, value: unknown): boolean => {
  if (value === undefined) return true;
  if (typeof value !== "boolean") throw new Error(`"${name}" must be true or false.`);
  return value;
};

/** Validates what Lovelace hands to `setConfig`; unknown keys are dropped so newer options don't break. */
export function normalizeStatusConfig(config: unknown): StatusCardConfig {
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new Error("The card configuration must be an object.");
  }
  const { type, entity, title, show_map, show_image, image, stats, background, presets, heading_offset } =
    config as Record<string, unknown>;
  if (entity !== undefined && !(typeof entity === "string" && entity.startsWith("lawn_mower."))) {
    throw new Error(`"entity" must be a lawn_mower entity id, got ${JSON.stringify(entity)}.`);
  }
  if (title !== undefined && typeof title !== "string") throw new Error(`"title" must be text.`);
  if (image !== undefined && typeof image !== "string") throw new Error(`"image" must be a URL.`);
  if (stats !== undefined && !Array.isArray(stats)) throw new Error(`"stats" must be a list.`);
  if (presets !== undefined && !Array.isArray(presets)) throw new Error(`"presets" must be a list.`);
  if (
    heading_offset !== undefined &&
    (typeof heading_offset !== "number" || !Number.isFinite(heading_offset) || Math.abs(heading_offset) > 180)
  ) {
    throw new Error(`"heading_offset" must be a number of degrees between -180 and 180.`);
  }
  return {
    type: typeof type === "string" ? type : `custom:${STATUS_CARD_TYPE}`,
    ...(entity && { entity }),
    ...(title && { title }),
    show_map: flag("show_map", show_map),
    show_image: flag("show_image", show_image),
    ...(image && { image }),
    ...(Array.isArray(stats) && { stats: stats.map(statTile) }),
    ...(Array.isArray(presets) && { presets: presets.map(preset) }),
    ...(heading_offset !== undefined && { heading_offset }),
    ...optionalBackground(background),
  };
}

export function statusStubConfig(): Pick<StatusCardConfig, "type"> {
  return { type: `custom:${STATUS_CARD_TYPE}` };
}

const OPTION_TEXT: Readonly<Record<string, { readonly label: string; readonly helper: string }>> = {
  entity: { label: "Mower", helper: "The mower to show; leave empty for the first Mammotion mower." },
  title: { label: "Title", helper: "Shown instead of the mower's name." },
  show_map: { label: "Show map", helper: "Show the live map. Tap an area on it to mow that area." },
  show_image: {
    label: "Show picture",
    helper: "Show the mower's picture, from ha-mammotion-assets unless an image is set.",
  },
  image: { label: "Image", helper: "URL of a picture to show instead of the model's own." },
};

/** What `static getConfigForm()` returns for HA's built-in card editor. */
export const statusConfigForm = {
  schema: [
    { name: "entity", selector: { entity: { filter: { integration: "mammotion", domain: "lawn_mower" } } } },
    { name: "title", selector: { text: {} } },
    { name: "show_map", default: true, selector: { boolean: {} } },
    { name: "show_image", default: true, selector: { boolean: {} } },
    { name: "image", selector: { text: {} } },
  ],
  computeLabel: (schema: { readonly name: string }): string => OPTION_TEXT[schema.name]?.label ?? schema.name,
  computeHelper: (schema: { readonly name: string }): string => OPTION_TEXT[schema.name]?.helper ?? "",
};
