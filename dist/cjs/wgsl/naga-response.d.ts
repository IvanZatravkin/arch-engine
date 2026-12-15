/** Purpose: Validate the Naga function response shape while leaving optional capabilities independently decodable. */
import type { WgslIrResult } from "./bridge";
export declare const decodeNagaSuccess: (result: Record<string, unknown>, version: "30.0.2") => WgslIrResult;
