interface ExerciseLocation {
    readonly file: string;
    readonly line: number;
    readonly endLine?: number;
    readonly text?: string;
}
interface Snapshot {
    readonly files: Readonly<Record<string, string>>;
    readonly label: string;
}
interface ConfinedSolver {
    readonly kind: string;
    readonly solve: (...args: never[]) => unknown;
}
export interface SolverOutcome<TTaskId extends string = string> {
    readonly taskId: TTaskId;
    readonly actual?: ExerciseLocation;
    readonly queryCalls: readonly {
        readonly steps: readonly unknown[];
        readonly items: readonly ExerciseLocation[];
    }[];
    readonly reason?: string;
}
export declare const runSolverProcess: <TTaskId extends string>(solver: ConfinedSolver, snapshot: Snapshot, tasks: readonly TTaskId[], querySteps: Readonly<Record<string, readonly unknown[]>>) => readonly SolverOutcome<TTaskId>[];
export {};
