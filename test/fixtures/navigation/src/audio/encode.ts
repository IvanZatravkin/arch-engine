import { beginRenderPass as openPass, endRenderPass } from "../gpu/pass";
import { missingHelper } from "./not-there";

// export function encodeSpectrum(frames: number[]): number { beginRenderPass("x") }
export function encodeSpectrum(
  frames: readonly number[],
  gain: number,
): number {
  const label = "beginRenderPass(frames)";
  const pass = openPass(label);
  missingHelper(frames);
  endRenderPass();
  return pass * gain;
}
