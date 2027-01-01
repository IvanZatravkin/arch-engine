"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.legacyPosition = void 0;
const starts = new WeakMap();
/** A CR resets the column, only LF advances the line. Unicode separators count toward the column. */
const legacyPosition = (node) => {
    const source = node.getSourceFile();
    const start = node.getStart(source);
    let index = starts.get(source);
    if (index === undefined) {
        let line = 1;
        index = [{ offset: 0, line }];
        for (const match of source.text.matchAll(/\r\n?|\n/gu)) {
            if (match[0].endsWith("\n"))
                line++;
            index.push({ offset: match.index + match[0].length, line });
        }
        starts.set(source, index);
    }
    let low = 0;
    let high = index.length;
    while (low + 1 < high) {
        const middle = Math.floor((low + high) / 2);
        if (index[middle].offset <= start)
            low = middle;
        else
            high = middle;
    }
    return { line: index[low].line, column: start - index[low].offset + 1 };
};
exports.legacyPosition = legacyPosition;
