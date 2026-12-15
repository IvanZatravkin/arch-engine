import { beginRenderPass } from "../gpu/pass";

export function encodeSpectrum(frames: readonly number[]): number {
  return beginRenderPass("video") + frames.length;
}
