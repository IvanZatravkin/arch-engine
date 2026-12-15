import { Circle, totalArea } from "../shapes";

export function renderPanel(): string {
  return `panel:${totalArea([new Circle(1)])}`;
}

export function panelTitle(): string {
  return "Shape totals";
}
