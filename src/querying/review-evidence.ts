/** Purpose: Compose serializable TypeScript review and source-tree facts from one captured program. */
import type { QueryContext, SourceModuleFact } from "./index";
import { contentIndex } from "./ts7-evidence/content";
import { collectIndex } from "./ts7-evidence/declarations";
import { collectDeclarations } from "./ts7-evidence/exports";
import { collectModules } from "./ts7-evidence/modules";
import { collectRelations } from "./ts7-evidence/relations";
import { querySites } from "./ts7-evidence/semantics";
import { planSites } from "./ts7-evidence/sites";
import { hostForSession, requireQuerySession, type QuerySession } from "./ts7-session";
import type { TypeScriptEvidence } from "./typescript-evidence";

export const collectSessionDeclarations = (session: QuerySession, files: readonly string[]) =>
  collectIndex(session, files).declarationAt;

export function collectReviewTree(context: QueryContext, modules: readonly SourceModuleFact[]) {
  const session = requireQuerySession(context);
  const host = hostForSession(session);
  const index = collectIndex(session, modules.map(({ filePath }) => filePath));
  const fingerprint = contentIndex(index);
  const sites = planSites(index.nodes);
  const answers = querySites(session, index, sites);
  const moduleResult = collectModules(session, context, index, answers, fingerprint);
  const { components, symbolSites, dynamicBoundaries, symbolRelations, dynamic } =
    collectRelations(session, index, sites, answers, moduleResult, fingerprint, context);
  const typescriptEvidence: TypeScriptEvidence = {
    ...collectDeclarations(session, index, answers, components, fingerprint),
    moduleSites: moduleResult.observations, symbolSites, dynamicBoundaries,
    diagnostics: host.diagnostics,
    ...(host.baseUrlCompatibility ? { baseUrlCompatibility: host.baseUrlCompatibility } : {}),
  };
  return {
    ...moduleResult, typescriptEvidence, symbolRelations,
    index, sites, answers, dynamic, nodes: index.nodes, declarationAt: index.declarationAt,
  };
}
