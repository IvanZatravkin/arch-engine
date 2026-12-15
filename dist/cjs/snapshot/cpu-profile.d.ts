export interface CpuProfileCapture {
    readonly revision: string;
    readonly revisionBinding: "manifest" | "asserted";
    readonly profile: string;
    readonly sourceRoot?: string;
    readonly maps: readonly {
        readonly script: string;
        readonly text?: string;
    }[];
}
export type CpuProfileInput = {
    readonly profile: string;
    readonly revision: string;
    readonly sourceRoot?: string;
} | {
    readonly manifest: string;
    readonly revision?: string;
};
export declare const captureCpuProfile: (input: CpuProfileInput) => CpuProfileCapture;
