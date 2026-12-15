/** Purpose: Count decoded text chunks without retaining the whole repository file. */
import type { RepositoryFileFact } from "./repository-files";

export class RepositoryFileMetrics {
  private characterCount = 0;
  private newlineCount = 0;
  private lastCharacter = "";

  constructor(private readonly filePath: string) {}

  get fact(): RepositoryFileFact {
    return {
      characterCount: this.characterCount,
      filePath: this.filePath,
      lineCount: this.newlineCount + (this.lastCharacter !== "" && this.lastCharacter !== "\n" ? 1 : 0),
    };
  }

  write(content: string): void {
    this.characterCount += [...content].length;
    this.newlineCount += content.match(/\n/gu)?.length ?? 0;
    this.lastCharacter = content.at(-1) ?? this.lastCharacter;
  }
}
