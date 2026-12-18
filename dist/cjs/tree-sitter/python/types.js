"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pySpanKey = void 0;
const pySpanKey = (startLine, startColumn, endLine, endColumn) => `${startLine}:${startColumn}:${endLine}:${endColumn}`;
exports.pySpanKey = pySpanKey;
