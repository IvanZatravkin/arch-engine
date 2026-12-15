/** Purpose: Read inert Rust string constants used as captured WGSL fragments. */
export type RustStringResult = {
    readonly text: string;
} | {
    readonly reason: string;
};
/** Extract exactly one literal `const NAME: &str = ...;` without evaluating Rust. */
export declare const extractRustStringConst: (source: string, name: string) => RustStringResult;
