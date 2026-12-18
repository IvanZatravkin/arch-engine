import { loadTomlParser } from "../core/toml";
import type { SnapshotFileSystem } from "../snapshot";
import type { CargoLimitEntry, CargoManifestLike } from "./cargo-lints";
export type DependencyKind = "normal" | "dev" | "build";
export type RustCrateTargetKind = "lib" | "bin" | "test" | "example" | "bench";
export interface RustCrateTarget {
    readonly kind: RustCrateTargetKind;
    readonly path: string;
}
export type Table = Record<string, unknown>;
export type Manifest = CargoManifestLike;
export declare const table: (value: unknown) => value is Table;
export declare const dirOf: (file: string) => string;
export declare const join: (dir: string, rel: string) => string;
/** Resolve declared `[lib]`, `[[bin]]`, `[[test]]`, `[[example]]`, and `[[bench]]` target files. */
export declare const crateTargets: (manifest: Manifest, dir: string, pkgName: string, libRoot: string | undefined, presentFiles: ReadonlySet<string>) => {
    readonly targetRoots: readonly string[];
    readonly targets: readonly RustCrateTarget[];
};
/** First declaration line for each dotted TOML key, including keys inside inline tables. */
export declare const keyLines: (ast: import("toml-eslint-parser").AST.TOMLProgram) => Manifest["lineOf"];
export declare const parseManifest: (parser: NonNullable<ReturnType<typeof loadTomlParser>>, file: string, text: string, limits: CargoLimitEntry[]) => Manifest | undefined;
/** True when the manifest was captured and parses, whether or not it declares a package. */
export declare const isReadableManifest: (files: SnapshotFileSystem, file: string) => boolean;
