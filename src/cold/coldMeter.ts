// Cooling-energy meter: heat meters (WMZ) do not count in cooling mode, where
// the return is warmer than the flow (Vorlauf < Rücklauf). We integrate the
// cooling power ourselves via a Riemann sum across reads and expose it as a
// monotonically increasing kWh counter, plus the instantaneous power in W.
//
// Physics:  P = V̇ · ρ · c_p · ΔT
//   V̇  volume flow [m³/s] = flow_m3h / 3600
//   ρ   density [kg/m³]        (water ≈ 1000)
//   c_p specific heat [J/(kg·K)] = cold_cp_kJ * 1000   (water ≈ 4186)
//   ΔT  = return_temp_c − flow_temp_c  (cooling ⇒ ΔT > 0)
// Cooling direction is detected autonomously from the sign of ΔT, so the HA
// operating mode (Heizen/Kühlen) is not required here.

export const WATER_CP_KJ_KGK = 4.186;
export const WATER_DENSITY_KG_M3 = 1000;

export interface ColdInputs {
  flow_temp_c?: number;
  return_temp_c?: number;
  flow_m3h?: number;
}

export interface ColdResult {
  cold_kwh: number;      // accumulated counter after this step
  cold_power_w: number;  // instantaneous cooling power (0 when not cooling)
}

// Instantaneous cooling power in watts. Returns 0 unless we are actually cooling
// (ΔT > 0) and the pump is running (flow > 0).
export function coolingPowerW(
  inp: ColdInputs,
  cp_kJ: number = WATER_CP_KJ_KGK,
  density: number = WATER_DENSITY_KG_M3,
): number {
  const { flow_temp_c, return_temp_c, flow_m3h } = inp;
  if (
    flow_temp_c === undefined ||
    return_temp_c === undefined ||
    flow_m3h === undefined ||
    !(flow_m3h > 0)
  ) {
    return 0;
  }
  const dT = return_temp_c - flow_temp_c; // cooling: return warmer than flow
  if (!(dT > 0)) return 0;
  return (flow_m3h / 3600) * density * (cp_kJ * 1000) * dT;
}

// Advance the cooling counter by one Riemann step. `prevKwh` is the stored
// counter, `prevTs`/`now` bound the interval (ISO strings). On the first step
// (no prevTs) we cannot integrate, so we only seed the timestamp and return the
// counter unchanged. Guards against clock jumps / absurd gaps.
const MAX_STEP_MS = 6 * 60 * 60 * 1000; // ignore gaps > 6h (restart/backfill)

export function accumulateCold(
  prevKwh: number,
  prevTs: string | null | undefined,
  now: string,
  inp: ColdInputs,
  cp_kJ?: number,
  density?: number,
): ColdResult {
  const powerW = coolingPowerW(inp, cp_kJ, density);
  const base = Number.isFinite(prevKwh) ? prevKwh : 0;

  if (!prevTs) {
    return { cold_kwh: round3(base), cold_power_w: round1(powerW) };
  }
  const dtMs = new Date(now).getTime() - new Date(prevTs).getTime();
  if (!(dtMs > 0) || dtMs > MAX_STEP_MS) {
    return { cold_kwh: round3(base), cold_power_w: round1(powerW) };
  }
  const dtH = dtMs / 3_600_000;
  const kwh = base + (powerW / 1000) * dtH; // W→kW, times hours
  return { cold_kwh: round3(kwh), cold_power_w: round1(powerW) };
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
