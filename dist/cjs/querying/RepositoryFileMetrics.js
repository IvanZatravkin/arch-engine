"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RepositoryFileMetrics = void 0;
class RepositoryFileMetrics {
    filePath;
    characterCount = 0;
    newlineCount = 0;
    lastCharacter = "";
    constructor(filePath) {
        this.filePath = filePath;
    }
    get fact() {
        return {
            characterCount: this.characterCount,
            filePath: this.filePath,
            lineCount: this.newlineCount + (this.lastCharacter !== "" && this.lastCharacter !== "\n" ? 1 : 0),
        };
    }
    write(content) {
        this.characterCount += [...content].length;
        this.newlineCount += content.match(/\n/gu)?.length ?? 0;
        this.lastCharacter = content.at(-1) ?? this.lastCharacter;
    }
}
exports.RepositoryFileMetrics = RepositoryFileMetrics;
