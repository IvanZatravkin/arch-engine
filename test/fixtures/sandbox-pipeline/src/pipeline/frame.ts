import { routeBatch as sendBatch, flushBus } from "@pipeline/bus";
import type { PublicFrameInput as PipelineInput } from "../bus/public";

export function processFrame(input: PipelineInput): number {
  const sent = sendBatch(String(input.samples.length));
  flushBus();
  return sent * input.gain;
}
