/** Purpose: Provide small composable read-only collections for semantic facts. */
import {
  isRuntimeModule,
  type ClassFact,
  type ConsumerEdgeFact,
  type SourceDirectoryFact,
  type SourceModuleFact,
} from "./index";

export class FactCollection<T> implements Iterable<T> {
  constructor(readonly items: readonly T[]) {}

  get length(): number {
    return this.items.length;
  }

  at(index: number): T | undefined {
    return this.items[index];
  }

  toArray(): T[] {
    return [...this.items];
  }

  filter<S extends T>(predicate: (value: T) => value is S): FactCollection<S>;

  filter(predicate: (value: T) => boolean): FactCollection<T>;

  filter(predicate: (value: T) => boolean): FactCollection<T> {
    return new FactCollection(this.items.filter(predicate));
  }

  map<U>(mapper: (value: T) => U): FactCollection<U> {
    return new FactCollection(this.items.map(mapper));
  }

  find(predicate: (value: T) => boolean): T | undefined {
    return this.items.find(predicate);
  }

  some(predicate: (value: T) => boolean): boolean {
    return this.items.some(predicate);
  }

  every(predicate: (value: T) => boolean): boolean {
    return this.items.every(predicate);
  }

  [Symbol.iterator](): Iterator<T> {
    return this.items[Symbol.iterator]();
  }
}

export class ModuleCollection extends FactCollection<SourceModuleFact> {
  production(): ModuleCollection {
    return new ModuleCollection(this.items.filter(({ kind }) => isRuntimeModule(kind)));
  }

  inDirectory(directory: string): ModuleCollection {
    return new ModuleCollection(
      this.items.filter(({ filePath }) => filePath === directory || filePath.startsWith(`${directory}/`)),
    );
  }
}

export class ClassCollection extends FactCollection<ClassFact> {
  concrete(): ClassCollection {
    return new ClassCollection(this.items.filter(({ abstract }) => !abstract));
  }

  exported(): ClassCollection {
    return new ClassCollection(this.items.filter(({ exported }) => exported));
  }

  inDirectory(directory: string): ClassCollection {
    return new ClassCollection(
      this.items.filter(({ filePath }) => filePath === directory || filePath.startsWith(`${directory}/`)),
    );
  }
}

export class EdgeCollection extends FactCollection<ConsumerEdgeFact> {
  runtime(): EdgeCollection {
    return new EdgeCollection(this.items.filter(({ typeOnly }) => !typeOnly));
  }

  typeOnly(): EdgeCollection {
    return new EdgeCollection(this.items.filter(({ typeOnly }) => typeOnly));
  }

  from(filePath: string): EdgeCollection {
    return new EdgeCollection(this.items.filter(({ consumer }) => consumer === filePath));
  }

  to(filePath: string): EdgeCollection {
    return new EdgeCollection(this.items.filter(({ target }) => target === filePath));
  }
}

export class DirectoryCollection extends FactCollection<SourceDirectoryFact> {
  under(directory: string): DirectoryCollection {
    return new DirectoryCollection(
      this.items.filter(({ directoryPath }) =>
        directoryPath === directory || directoryPath.startsWith(`${directory}/`),
      ),
    );
  }
}
