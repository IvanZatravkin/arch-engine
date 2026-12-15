/** Purpose: Cut a census to a limit and render it as a short text table; the JSON form is the census itself. */
import type { Census } from "./census";
/** Rows that need a look come first, so the limit cuts the healthy ones. */
export declare const limitCensus: (census: Census, limit: number) => Census;
export declare const formatCensus: (census: Census) => string;
