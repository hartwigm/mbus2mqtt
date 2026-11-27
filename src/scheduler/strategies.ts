import { DeviceState } from '../types';

export function shouldPublishHA(state: DeviceState, valueChanged: boolean, attrsChanged = false): boolean {
  // Publish to HA on main-value change, or when a tracked attribute (e.g. flow/
  // return temperature) changed — the latter matters for control loops that need
  // fresh temps even while the energy total sits still (low flow / cooling mode).
  if (valueChanged || attrsChanged) return true;

  // Publish daily even without change
  if (!state.last_ha_publish) return true;
  const last = new Date(state.last_ha_publish);
  const now = new Date();
  return now.getTime() - last.getTime() > 24 * 60 * 60 * 1000;
}

export function shouldPublishHouseAiHourly(state: DeviceState): boolean {
  if (!state.last_houseai_hourly) return true;
  const last = new Date(state.last_houseai_hourly);
  const now = new Date();
  return now.getHours() !== last.getHours() || now.getTime() - last.getTime() > 60 * 60 * 1000;
}

export function shouldPublishHouseAiDaily(): boolean {
  const now = new Date();
  return now.getHours() === 23 && now.getMinutes() >= 55;
}

// Daily house.ai value: the window before local midnight must be at least as
// wide as the device's read interval, otherwise no read may land in it. A fixed
// 23:55–23:59 window missed for days whenever the 15-min read phase drifted past
// midnight (BT6 DG3 water meter, 19.–27.11.2026). Margin covers the 1-min tick
// and read duration; the caller's date check prevents a second send per day.
const DAILY_WINDOW_MARGIN_MIN = 3;

export function isDailyWindow(readIntervalMinutes = 5, now: Date = new Date()): boolean {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const minutesToMidnight = (midnight.getTime() - now.getTime()) / 60000;
  return minutesToMidnight <= Math.max(5, readIntervalMinutes + DAILY_WINDOW_MARGIN_MIN);
}
