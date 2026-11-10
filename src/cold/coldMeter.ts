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
//
// The sign of ΔT alone is not enough: in heating operation the return can sit
// slightly above the flow for minutes at a time (heat-pump defrost, valves
// closing, circulation of already-warm water — seen on wls7 with flow 30.8 °C /
// return 31.8 °C), which was integrated as "cooling" at ~250 W. Real cooling
// water is cold, so we additionally require the flow temperature to stay at or
// below a ceiling (cold_max_flow_temp_c, default 24 °C).

export const WATER_CP_KJ_KGK = 4.186;
export const WATER_DENSITY_KG_M3 = 1000;
// Flow temperature above which a negative spread is never counted as cooling.
export const COLD_MAX_FLOW_TEMP_C = 24;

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
// (ΔT > 0), the pump is running (flow > 0) and the flow is cold enough to be
// cooling water at all (flow_temp_c <= maxFlowTempC).
export function coolingPowerW(
  inp: ColdInputs,
  cp_kJ: number = WATER_CP_KJ_KGK,
  density: number = WATER_DENSITY_KG_M3,
  maxFlowTempC: number = COLD_MAX_FLOW_TEMP_C,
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
  if (flow_temp_c > maxFlowTempC) return 0; // warm water ⇒ heating circuit, not cooling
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
  maxFlowTempC?: number,
): ColdResult {
  const powerW = coolingPowerW(inp, cp_kJ, density, maxFlowTempC);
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
