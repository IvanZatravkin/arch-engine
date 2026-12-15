import { dispatchBatch } from "../bus/dispatch";

export function processFrame(samples: readonly number[]): number {
  return dispatchBatch("codec") + samples.length;
}
