import { writeRecord } from "./store/db";
import { renderPanel } from "./ui/panel";

export function main(): number {
  return writeRecord(renderPanel());
}
