/** Purpose: Distinguish bare loader calls from local bindings without changing compiler inputs. */
import { type Identifier } from "ts-morph";
export declare const requireIsShadowed: (name: Identifier) => boolean;
