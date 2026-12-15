"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isScoped = void 0;
const isScoped = (rule) => "scope" in rule;
exports.isScoped = isScoped;
