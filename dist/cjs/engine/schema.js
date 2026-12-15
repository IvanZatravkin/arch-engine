"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.placeOf = exports.siteIdOf = exports.idOf = exports.relationKey = exports.MAX_PLACES = void 0;
exports.MAX_PLACES = 10;
/** Relations carry no id; aliases, roles and import sites give shared-location edges separate identities. */
const relationKey = ({ kind, from, to, toText, site, location, attrs }) => `${kind}:${from}>${to ?? toText ?? ""}@${location.file}:${location.line}:${location.column}` +
    (kind === "exposes" && typeof attrs?.exportedAs === "string" ? `:${attrs.exportedAs}` :
        kind === "extension-link" && typeof attrs?.role === "string" ? `:${attrs.role}` :
            (kind === "imports" || kind === "re-exports") && site !== undefined ? `:${site}` : "");
exports.relationKey = relationKey;
const idOf = (provider, kind, file, qualifiedName, line, column) => `${provider}:${kind}:${file}#${qualifiedName}@${line}:${column}`;
exports.idOf = idOf;
/** A site has no qualified name; its kind is part of the id because a call and the reference inside it can start at the same place. */
const siteIdOf = (provider, subkind, file, line, column, endLine, endColumn) => `${provider}:site.${subkind}:${file}#${line}:${column}:${endLine ?? line}:${endColumn ?? column}`;
exports.siteIdOf = siteIdOf;
const placeOf = ({ file, line }) => `${file}:${line}`;
exports.placeOf = placeOf;
