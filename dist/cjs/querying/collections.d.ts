/** Purpose: Provide small composable read-only collections for semantic facts. */
import { type ClassFact, type ConsumerEdgeFact, type SourceDirectoryFact, type SourceModuleFact } from "./index";
export declare class FactCollection<T> implements Iterable<T> {
    readonly items: readonly T[];
    constructor(items: readonly T[]);
    get length(): number;
    at(index: number): T | undefined;
    toArray(): T[];
    filter<S extends T>(predicate: (value: T) => value is S): FactCollection<S>;
    filter(predicate: (value: T) => boolean): FactCollection<T>;
    map<U>(mapper: (value: T) => U): FactCollection<U>;
    find(predicate: (value: T) => boolean): T | undefined;
    some(predicate: (value: T) => boolean): boolean;
    every(predicate: (value: T) => boolean): boolean;
    [Symbol.iterator](): Iterator<T>;
}
export declare class ModuleCollection extends FactCollection<SourceModuleFact> {
    production(): ModuleCollection;
    inDirectory(directory: string): ModuleCollection;
}
export declare class ClassCollection extends FactCollection<ClassFact> {
    concrete(): ClassCollection;
    exported(): ClassCollection;
    inDirectory(directory: string): ClassCollection;
}
export declare class EdgeCollection extends FactCollection<ConsumerEdgeFact> {
    runtime(): EdgeCollection;
    typeOnly(): EdgeCollection;
    from(filePath: string): EdgeCollection;
    to(filePath: string): EdgeCollection;
}
export declare class DirectoryCollection extends FactCollection<SourceDirectoryFact> {
    under(directory: string): DirectoryCollection;
}
