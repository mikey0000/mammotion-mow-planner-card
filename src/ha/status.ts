import { siblings, type Sibling } from "./mower";
import type { HassEntity, HomeAssistant } from "./types";

/** Integration buttons the status card presses, by translation key. */
export const STATUS_BUTTONS = ["wake_up", "cancel_task", "release_from_dock"] as const;
export type StatusButton = (typeof STATUS_BUTTONS)[number];

/** The stats tiles, in display order, by the sensor's translation key. */
export const STAT_KEYS = [
  "blade_used_time",
  "maintenance_distance",
  "maintenance_work_time",
  "gps_stars",
  "positioning_mode",
  "wifi_rssi",
] as const;
export type StatKey = (typeof STAT_KEYS)[number];

/** `lawn_mower` supported_features bits. */
export const FEATURE = { START: 1, PAUSE: 2, DOCK: 4 } as const;

/** What the status card shows for one mower, beyond what `readMower` already reads. */
export interface MowerStatus {
  /** In low-power sleep: its state reads unknown until Wake up rouses it. */
  readonly asleep: boolean;
  readonly charging: boolean;
  readonly raining: boolean;
  readonly updateAvailable: boolean;
  readonly progress?: number;
  readonly elapsedMin?: number;
  readonly leftMin?: number;
  /** The area the mower is in, as the integration names it. */
  readonly location?: string;
  readonly bladeHours?: number;
  /** When blades are due, in hours of use; unset when the warning is off. */
  readonly bladeWarnHours?: number;
  readonly errorMessage?: string;
  readonly features: number;
  /** The entity behind each stat the mower has. */
  readonly stats: Partial<Record<StatKey, HassEntity>>;
  readonly buttons: Partial<Record<StatusButton, string>>;
}

const usable = (entity?: HassEntity): entity is HassEntity =>
  entity !== undefined && !["unavailable", "unknown", ""].includes(entity.state);

function numberOf(entity?: HassEntity): number | undefined {
  const value = usable(entity) ? Number(entity.state) : Number.NaN;
  return Number.isFinite(value) ? value : undefined;
}

export function readStatus(hass: HomeAssistant, entityId: string): MowerStatus {
  const entities = siblings(hass, entityId);
  const find = (domain: string, test: (e: Sibling) => boolean) =>
    entities.find((e) => e.state.entity_id.startsWith(`${domain}.`) && test(e))?.state;
  const sensor = (key: string) => find("sensor", (e) => e.key === key);
  const charging = find("binary_sensor", (e) => e.state.attributes.device_class === "battery_charging");
  const bladeWarn = numberOf(sensor("blade_used_warn_time"));
  const location = sensor("work_area");
  const error = sensor("error_1_message");
  const features = Number(hass.states[entityId]?.attributes.supported_features);
  const stats = Object.fromEntries(
    STAT_KEYS.flatMap((key) => {
      const entity = sensor(key);
      return usable(entity) ? [[key, entity]] : [];
    }),
  );
  const buttons = Object.fromEntries(
    STATUS_BUTTONS.flatMap((key) => {
      const entity = find("button", (e) => e.key === key);
      return entity && entity.state !== "unavailable" ? [[key, entity.entity_id]] : [];
    }),
  );
  return {
    // Integrations before the enum sensors went lower case report MODE_SLEEPING.
    asleep: sensor("activity_mode")?.state.toLowerCase() === "mode_sleeping",
    charging: charging?.state === "on",
    raining: find("binary_sensor", (e) => e.key === "rain_detected")?.state === "on",
    updateAvailable: find("update", () => true)?.state === "on",
    ...optional("progress", numberOf(sensor("progress"))),
    ...optional("elapsedMin", numberOf(sensor("elapsed_time"))),
    ...optional("leftMin", numberOf(sensor("left_time"))),
    ...optional("location", usable(location) ? location.state : undefined),
    ...optional("bladeHours", numberOf(sensor("blade_used_time"))),
    ...optional("bladeWarnHours", bladeWarn && bladeWarn > 0 ? bladeWarn : undefined),
    ...optional("errorMessage", usable(error) ? error.state : undefined),
    features: Number.isInteger(features) ? features : 0,
    stats,
    buttons,
  };
}

const optional = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  value === undefined ? {} : ({ [key]: value } as Record<K, V>);
