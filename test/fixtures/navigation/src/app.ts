import { encodeSpectrum } from "./video/encode";
import { H264 } from "./video/h264";

export const spectrum = encodeSpectrum([1, 2]);
export const codec = new H264();
