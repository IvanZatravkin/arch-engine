import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "@jest/globals";
import { Language, Parser } from "web-tree-sitter";

import { openEngine, rust } from "../../engine";
import { SnapshotFileSystem, captureDirectory } from "../../snapshot";
import { rustArchitectureFactsKey, rustParserWasmPath } from "../index";

let parser: Parser;

beforeAll(async () => {
  await Parser.init();
  parser = new Parser();
  parser.setLanguage(await Language.load(fs.readFileSync(rustParserWasmPath())));
});

const withRustFiles = (files: Readonly<Record<string, string>>, inspect: (snapshot: SnapshotFileSystem) => void): void => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "architecture-rust-u3b-"));
  try {
    for (const [filePath, source] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, filePath)), { recursive: true });
      fs.writeFileSync(path.join(root, filePath), source);
    }
    inspect(new SnapshotFileSystem(captureDirectory(root, "u3b-synthetic", { capture: () => true })));
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
};

describe("Rust architecture facts", () => {
  it("keeps syntactic call facts and fails closed on resolved call queries", () => {
    const source = [
      "const _: () = { module_call(); };",
      "fn send() {}",
      "fn shadowed() {}",
      "impl X {",
      "  fn sample(&self) {",
      "    for _ in iter() { send(); fn inner() { send(); } }",
      "    while pred() { let callback = || send(); }",
      "    let shadowed = || {}; shadowed();",
      "    let marker = \"🧪\"; self.obj.step::<u32>(); (v.f)(); <A as T>::m(); crate::x(); ::std::mem::drop(()); <Device as Api>::run(); <u8>::max_value(); (device).execute(); std /* path */ :: debug!(); make()(); println!(\"pretend()\"); <&str as Api>::run(); <[u8; 3] as Api>::run(); <&str>::is_empty(\"\"); (crate::CALLABLE.callback)(); ((x).callback)(); Marker::<u8>.method();",
      "  }",
      "}",
    ].join("\n");
    withRustFiles({ "src/lib.rs": source }, (snapshot) => {
      const engine = openEngine(snapshot, { cache: false, providers: [rust({ parser, parserKey: "synthetic-rust" })] });
      const calls = engine.graph.entities("site").filter(({ subkind }) => subkind === "call");
      const named = (text: string) => calls.filter((site) => site.text === text);
      expect(named("iter").map(({ attrs }) => attrs?.inLoop)).toEqual([false]);
      expect(named("send").map(({ attrs }) => attrs?.inLoop)).toEqual([true, false, true]);
      expect(named("pred").map(({ attrs }) => attrs?.inLoop)).toEqual([true]);
      expect(calls.filter(({ attrs }) => attrs?.callKind === "macro").map(({ text }) => text)).toEqual(["std::debug!", "println!"]);
      expect(calls.map(({ text }) => text)).toEqual(expect.arrayContaining([
        "self.obj.step", "v.f", "T::m", "crate::x", "::std::mem::drop", "Api::run", "::max_value", ".execute", "std::debug!", "<expr>", "::is_empty", "CALLABLE.callback", "callback", "Marker.method",
      ]));
      const method = calls.find(({ text }) => text === "self.obj.step")!;
      const methodLine = source.split("\n").findIndex((line) => line.includes("self.obj.step"));
      const expectedStart = source.split("\n")[methodLine]!.indexOf("self.obj.step") + 1;
      expect(method.location).toEqual({ column: expectedStart, endColumn: expectedStart + "self.obj.step::<u32>()".length,
        endLine: methodLine + 1, file: "src/lib.rs", line: methodLine + 1 });
      expect(engine.facts(rustArchitectureFactsKey).flatMap(({ sites }) => sites.filter(({ text }) => text === "self.obj.step").map(({ writtenOperand }) => writtenOperand)))
        .toEqual(["self.obj.step::<u32>"]);
      for (const [text, count] of [["crate::x", 1], ["::std::mem::drop", 1], ["Api::run", 3], ["::max_value", 1], [".execute", 1], ["std::debug!", 1], ["::is_empty", 1], ["CALLABLE.callback", 1], ["callback", 1], ["Marker.method", 1]] as const) {
        expect(engine.query().sites({ kind: "call", text }).expect(count).ok).toBe(true);
      }
      expect(engine.facts(rustArchitectureFactsKey).flatMap(({ sites }) => sites.filter(({ text }) =>
        ["::max_value", ".execute", "std::debug!", "Api::run", "::is_empty", "CALLABLE.callback", "callback", "Marker.method"].includes(text ?? ""))
        .map(({ text, writtenOperand }) => [text, writtenOperand]))).toEqual([
        ["Api::run", "<Device as Api>::run"], ["::max_value", "<u8>::max_value"], [".execute", "(device).execute"],
        ["std::debug!", "std /* path */ :: debug!"],
        ["Api::run", "<&str as Api>::run"], ["Api::run", "<[u8; 3] as Api>::run"], ["::is_empty", "<&str>::is_empty"],
        ["CALLABLE.callback", "(crate::CALLABLE.callback)"], ["callback", "((x).callback)"], ["Marker.method", "Marker::<u8>.method"],
      ]);
      expect(calls.find(({ text }) => text === "module_call")?.attrs?.enclosingFunction).toBe("<module>");
      const callRelations = engine.graph.relations(["calls"]);
      expect(callRelations).toHaveLength(calls.length);
      const sendRelations = callRelations.filter(({ from }) => named("send").some(({ id }) => id === from));
      expect(sendRelations).toHaveLength(3);
      expect(sendRelations.every(({ attrs, resolved }) => resolved && attrs?.targetName === "send")).toBe(true);
      const byText = engine.query().files("src/lib.rs").sites({ kind: "call", text: "send" }).expect(3);
      const byTarget = engine.query().files("src/lib.rs").sites({ kind: "call", target: { name: "send" } }).expect(3);
      const callers = engine.query().files("src/lib.rs").declarations({ name: "send" }).sources({ kind: "calls" }).expect(3);
      const callees = engine.query().files("src/lib.rs").sites({ kind: "call", text: "send" }).targets({ kind: "calls" }).expect(1);
      for (const [result, count, ok, kinds] of [[byText, 3, true, []], [byTarget, 3, false, ["unresolved-call"]],
        [callers, 3, false, ["unresolved-call"]], [callees, 1, true, []]] as const)
        expect([result.count, result.ok, result.limits.map(({ kind }) => kind)]).toEqual([count, ok, kinds]);
    });
  });

  it("anchors unsafe constructs and decodes lint and ignored-test reasons without treating plain test as cfg(test)", () => {
    const source = [
      "#![allow(clippy::x, dead_code, reason = r#\"why, yes\"#)]",
      "#[expect(clippy::needs_unsafe)]",
      "#[expect(clippy::unknown_reason, reason = make_reason())] fn unknown_reason() {}",
      "pub unsafe trait T { unsafe fn f(); }",
      "unsafe impl T for X { unsafe fn f() { unsafe { call(); } } }",
      "pub const unsafe fn unsafe_const() {}",
      "#[cfg(test)] pub unsafe fn attributed_unsafe() {}",
      String.raw`#[tokio::test] #[ignore = "hold, \"please\""] async fn ignored() { test_call(); }`,
      "#[cfg(all(test, feature = \"extra\"))] fn cfg_test() { cfg_call(); }",
      "#[cfg(not(test))] fn not_cfg_test() { release_call(); }",
      "#[test] fn plain_test() { plain_test_call(); }",
      "fn cfg_siblings() { #[cfg(test)] cfg_sibling(); ordinary_sibling(); }",
      "#[ignore] fn not_a_test() {}",
      "#[/* c */ allow(dead_code)] fn leading_attribute_comment() {}",
      "#[allow(/* note */ dead_code, reason = \"legacy note\")] fn commented_lint() {}",
      "#[allow(clippy\n    ::dead_code, reason = \"good\")] fn multiline_lint() {}",
      String.raw`#[allow(reason = r"ends\", dead_code)] fn raw_reason() {}`,
      "#[test] #[ignore = /* note */ \"hold\"] fn ignored_comment_reason() {}",
      "#[/* c */ cfg(test)] fn leading_comment_cfg() { leading_cfg_call(); }",
      "#[test] #[/* c */ ignore = \"head\"] fn ignored_leading_attribute() {}",
      "#[cfg(all(test, /* note, */ feature = \"extra\"))] fn comment_cfg() { comment_cfg_call(); }",
      "fn cst_calls() { let marker = \"🧪\"; make().step::<u8>(); (make()).step(); a.b().c(); foo /* ! */ !(); a. /* note */ step(); m /*a*/ :: S::<u8> /*b*/ :: /*c*/ act(); ( /* comment */ paths::f)(); run /* ! */ !(); }",
      "fn attributed_call() { #[cfg(test)] attributed_target(); }",
    ].join("\n");
    withRustFiles({ "src/lib.rs": source }, (snapshot) => {
      const engine = openEngine(snapshot, { cache: false, providers: [rust({ parser, parserKey: "synthetic-rust" })] });
      const sites = engine.graph.entities("site");
      expect(engine.query().sites({ kind: "unsafe" }).expect(7).ok).toBe(true);
      const lintResult = engine.query().sites({ kind: "lint-attribute" }).expect(8);
      expect([lintResult.count, lintResult.ok, lintResult.limits.map(({ kind }) => kind)]).toEqual([8, false, ["not-collected"]]);
      expect(engine.query().sites({ kind: "lint-attribute" }).where({ attrs: { lintName: "dead_code", inner: false } }).expect(3).count).toBe(3);
      expect(engine.query().sites({ kind: "ignored-test" }).expect(3).ok).toBe(true);
      const typePathQuery = engine.query().sites({ kind: "type-reference" });
      expect([typePathQuery.expect(3).ok, typePathQuery.all().items.map(({ text }) => text)]).toEqual([true, ["T", "X", "m::S"]]);
      const missingTarget = engine.query().sites({ kind: "type-reference", target: { name: "X" } }).expect(0);
      expect([missingTarget.ok, missingTarget.limits.map(({ kind }) => kind)]).toEqual([false, ["not-collected"]]);
      const unsafeSites = sites.filter(({ subkind }) => subkind === "unsafe");
      expect(unsafeSites.map(({ attrs }) => attrs?.unsafeKind)).toEqual(["trait", "fn", "impl", "fn", "block", "fn", "fn"]);
      const unsafeLines = source.split("\n");
      expect(unsafeSites.map(({ location }) => [location.line, location.column])).toEqual([
        [4, unsafeLines[3]!.indexOf("pub unsafe trait") + 1], [4, unsafeLines[3]!.indexOf("unsafe fn") + 1],
        [5, unsafeLines[4]!.indexOf("unsafe impl") + 1], [5, unsafeLines[4]!.indexOf("unsafe fn") + 1],
        [5, unsafeLines[4]!.lastIndexOf("unsafe {") + 1], [6, unsafeLines[5]!.indexOf("pub const unsafe fn") + 1], [7, 1],
      ]);
      expect(unsafeSites.at(-1)?.location).toMatchObject({ endLine: 7, endColumn: unsafeLines[6]!.length + 1 });
      const lints = sites.filter(({ subkind }) => subkind === "lint-attribute");
      expect(lints.map(({ attrs }) => [attrs?.attributeKind, attrs?.lintName, attrs?.inner, attrs?.reason])).toEqual([
        ["allow", "clippy::x", true, "why, yes"], ["allow", "dead_code", true, "why, yes"],
        ["expect", "clippy::needs_unsafe", false, undefined], ["expect", "clippy::unknown_reason", false, undefined],
        ["allow", "dead_code", false, undefined], ["allow", "dead_code", false, "legacy note"],
        ["allow", "clippy::dead_code", false, "good"], ["allow", "dead_code", false, "ends\\"],
      ]);
      const multilineLint = lints.find(({ attrs }) => attrs?.lintName === "clippy::dead_code")!;
      const multilineEndLine = source.split("\n").findIndex((line) => line.includes("::dead_code")) + 1;
      expect([multilineLint.location.line, multilineLint.location.endLine, multilineLint.location.endColumn]).toEqual([
        multilineEndLine - 1, multilineEndLine, source.split("\n")[multilineEndLine - 1]!.indexOf("::dead_code") + "::dead_code".length + 1,
      ]);
      const rawLints = engine.facts(rustArchitectureFactsKey).flatMap(({ sites }) => sites.filter(({ kind }) => kind === "lint-attribute"));
      expect(rawLints[0]).toMatchObject({ attributeSpan: { line: 1, column: 1 }, lintName: "clippy::x",
        lintNames: ["clippy::x", "dead_code"] });
      expect(engine.facts(rustArchitectureFactsKey).flatMap(({ limits }) => limits).map(({ families }) => families))
        .toContainEqual(["site:lint-attribute"]);
      const ignored = sites.filter(({ subkind }) => subkind === "ignored-test");
      expect(ignored.map(({ attrs }) => [attrs?.functionName, attrs?.reason, attrs?.inCfgTest])).toEqual([
        ["ignored", "hold, \"please\"", false], ["ignored_comment_reason", "hold", false], ["ignored_leading_attribute", "head", false],
      ]);
      expect(sites.filter(({ subkind, text }) => subkind === "call" && text === "test_call").map(({ attrs }) => attrs?.inCfgTest)).toEqual([false]);
      expect(sites.filter(({ subkind, text }) => subkind === "call" && text === "cfg_call").map(({ attrs }) => attrs?.inCfgTest)).toEqual([true]);
      expect(sites.filter(({ subkind, text }) => subkind === "call" && text === "release_call").map(({ attrs }) => attrs?.inCfgTest)).toEqual([false]);
      expect(sites.filter(({ subkind, text }) => subkind === "call" && text === "plain_test_call").map(({ attrs }) => attrs?.inCfgTest)).toEqual([false]);
      expect(sites.filter(({ subkind, text }) => subkind === "call" && text === "comment_cfg_call").map(({ attrs }) => attrs?.inCfgTest)).toEqual([true]);
      expect(sites.filter(({ subkind, text }) => subkind === "call" && text === "leading_cfg_call").map(({ attrs }) => attrs?.inCfgTest)).toEqual([true]);
      expect(sites.filter(({ subkind, text }) => subkind === "call" && ["cfg_sibling", "ordinary_sibling"].includes(text ?? ""))
        .map(({ text, attrs }) => [text, attrs?.inCfgTest])).toEqual([["cfg_sibling", true], ["ordinary_sibling", false]]);
      const attributedCallLine = source.split("\n").findIndex((line) => line.includes("attributed_target"));
      const attributedCall = sites.find(({ subkind, text }) => subkind === "call" && text === "attributed_target")!;
      const attributedCallSource = source.split("\n")[attributedCallLine]!;
      expect(attributedCall.location).toMatchObject({ line: attributedCallLine + 1, column: attributedCallSource.indexOf("#[cfg(test)]") + 1,
        endLine: attributedCallLine + 1, endColumn: attributedCallSource.indexOf("attributed_target()") + "attributed_target()".length + 1 });
      expect(sites.filter(({ subkind, text }) => subkind === "call" && [".step", ".c", "foo!", "a.step", "m::S::act", "paths::f", "run!"].includes(text ?? ""))
        .map(({ text }) => text)).toEqual([".step", ".step", ".c", "foo!", "a.step", "m::S::act", "paths::f", "run!"]);
      expect(engine.facts(rustArchitectureFactsKey).flatMap(({ sites }) => sites.filter(({ kind, ownerQualifiedName }) =>
        kind === "call" && ownerQualifiedName === "cst_calls").map(({ text, writtenOperand }) => [text, writtenOperand]))).toEqual([
        [".step", "make().step::<u8>"], ["make", "make"], [".step", "(make()).step"], ["make", "make"],
        [".c", "a.b().c"], ["a.b", "a.b"], ["foo!", "foo /* ! */ !"], ["a.step", "a. /* note */ step"],
        ["m::S::act", "m /*a*/ :: S::<u8> /*b*/ :: /*c*/ act"], ["paths::f", "( /* comment */ paths::f)"], ["run!", "run /* ! */ !"],
      ]);
    });
  });

  it("collects expression and statement macros without treating type or pattern macros as calls", () => {
    const source = "macro_rules! top_only { () => {}; } top_only!(); struct Struct { field: u8 } enum Enum { V = variant_macro!() } fn macro_kinds(value: bool) { let pat_macro!() = value; expr_macro!(); let result = expr_macro!(); consume(argument_macro!()); for for_pattern!() in iter_macro!() { body_macro!(); } match value { match_pattern!() => arm_macro!() }; let _ = cast_macro!() as u8; if let Some(_) = condition_macro!() {} if let Some(x) = value && chain_macro!() { let _ = x; } match value { true if guard_macro!() => (), _ => () }; let _ = Struct { field: field_macro!(), .. /* note */ base_macro!() }; let _: [u8; length_macro!()] = []; let closure = || -> return_type_macro!() { closure_body_macro!(); }; const C: () = const_macro!(); static S: () = static_macro!(); }";
    withRustFiles({ "src/lib.rs": source }, (snapshot) => {
      const engine = openEngine(snapshot, { cache: false, providers: [rust({ parser, parserKey: "synthetic-rust" })] });
      expect(engine.graph.entities("site").filter(({ subkind }) => subkind === "call").map(({ text, attrs }) => [text, attrs?.callKind]))
        .toEqual([
          ["variant_macro!", "macro"], ["expr_macro!", "macro"], ["expr_macro!", "macro"], ["consume", "function"], ["argument_macro!", "macro"],
          ["iter_macro!", "macro"], ["body_macro!", "macro"], ["arm_macro!", "macro"], ["cast_macro!", "macro"],
          ["condition_macro!", "macro"], ["chain_macro!", "macro"], ["guard_macro!", "macro"], ["field_macro!", "macro"], ["base_macro!", "macro"],
          ["length_macro!", "macro"], ["closure_body_macro!", "macro"], ["const_macro!", "macro"], ["static_macro!", "macro"],
        ]);
    });
  });

  it("keeps inline module declarations and owners in their lexical scope", () => {
    const source = [
      "mod first { fn helper() {} fn caller() { helper(); } }",
      "mod second { fn helper() {} fn caller() { helper(); } }",
    ].join("\n");
    withRustFiles({ "src/lib.rs": source }, (snapshot) => {
      const engine = openEngine(snapshot, { cache: false, providers: [rust({ parser, parserKey: "synthetic-rust" })] });
      const facts = engine.facts(rustArchitectureFactsKey);
      expect(facts.flatMap(({ declarations }) => declarations.filter(({ name }) => name === "helper").map(({ modulePath, qualifiedName }) => [modulePath, qualifiedName])))
        .toEqual([["first", "first.helper"], ["second", "second.helper"]]);
      expect(facts.flatMap(({ sites }) => sites.filter(({ text }) => text === "helper").map(({ ownerQualifiedName }) => ownerQualifiedName)))
        .toEqual(["first.caller", "second.caller"]);
      const declarations = engine.graph.entities("declaration");
      const helperCalls = engine.graph.entities("site").filter(({ text }) => text === "helper");
      const callerIds = new Map(declarations.filter(({ name }) => name === "caller").map(({ id, qualifiedName }) => [qualifiedName, id]));
      const ownerIds = new Map(engine.graph.relations(["contains"]).filter(({ to }) => helperCalls.some(({ id }) => id === to))
        .map(({ from, to }) => [helperCalls.find(({ id }) => id === to)?.id, from]));
      expect(new Set(declarations.filter(({ name }) => name === "helper").map(({ id }) => id)).size).toBe(2);
      expect(helperCalls.map(({ id }) => ownerIds.get(id))).toEqual([callerIds.get("first.caller"), callerIds.get("second.caller")]);
    });
  });

  it("keeps repeated declarations distinct and attaches their sites to lexical parents", () => {
    const source = [
      "#[cfg(unix)] fn duplicate() { unix_body(); }",
      "#[cfg(windows)] fn duplicate() { windows_body(); }",
      "fn outer() { { fn helper() { first_body(); } helper(); } { fn helper() { second_body(); } helper(); } }",
      "mod first { mod nested { fn helper() {} fn caller() { nested_body(); helper(); } } }",
    ].join("\n");
    withRustFiles({ "src/lib.rs": source }, (snapshot) => {
      const engine = openEngine(snapshot, { cache: false, providers: [rust({ parser, parserKey: "synthetic-rust" })] });
      const facts = engine.facts(rustArchitectureFactsKey);
      const duplicateFacts = facts.flatMap(({ declarations }) => declarations.filter(({ name }) => name === "duplicate"));
      expect(new Set(duplicateFacts.map(({ identity }) => identity)).size).toBe(2);
      const calls = engine.graph.entities("site").filter(({ subkind }) => subkind === "call");
      const owners = new Map(engine.graph.relations(["contains"]).filter(({ to }) => calls.some(({ id }) => id === to))
        .map(({ from, to }) => [calls.find(({ id }) => id === to)?.text, from]));
      const declarations = engine.graph.entities("declaration");
      const duplicateIds = declarations.filter(({ name }) => name === "duplicate").map(({ id }) => id);
      expect(duplicateIds).toHaveLength(2);
      expect([owners.get("unix_body"), owners.get("windows_body")]).toEqual(duplicateIds);
      const helpers = declarations.filter(({ name, qualifiedName }) => name === "helper" && qualifiedName === "outer.helper");
      expect(helpers).toHaveLength(2);
      expect([owners.get("first_body"), owners.get("second_body")]).toEqual(helpers.map(({ id }) => id));
      const nestedModules = declarations.filter(({ qualifiedName }) => qualifiedName === "first.nested");
      const nestedHelpers = declarations.filter(({ qualifiedName }) => qualifiedName === "first.nested.helper");
      const nestedCallers = declarations.filter(({ qualifiedName }) => qualifiedName === "first.nested.caller");
      const nestedCall = calls.find(({ text }) => text === "nested_body");
      expect(nestedModules).toHaveLength(1);
      expect(nestedHelpers).toHaveLength(1);
      expect(nestedCallers).toHaveLength(1);
      expect(engine.graph.relations(["contains"]).some(({ from, to }) => from === nestedModules[0]!.id && to === nestedHelpers[0]!.id)).toBe(true);
      expect(owners.get("nested_body")).toBe(nestedCallers[0]!.id);
      expect(nestedCall).toBeDefined();
    });
  });

  it("contains trait methods under their exact trait and ignores only free test functions", () => {
    const source = [
      "#[cfg(test)] mod tests {",
      "  #[cfg(unix)] trait Conditional { #[ignore] fn unix_method() { unix_call(); } }",
      "  #[cfg(windows)] trait Conditional { #[ignore] fn windows_method() { windows_call(); } }",
      "  trait Inline { fn provided() { provided_call(); } }",
      "  impl X { #[ignore] fn impl_method() {} }",
      "  #[test] #[ignore] fn free_test() {}",
      "}",
    ].join("\n");
    withRustFiles({ "src/lib.rs": source }, (snapshot) => {
      const engine = openEngine(snapshot, { cache: false, providers: [rust({ parser, parserKey: "synthetic-rust" })] });
      const declarations = engine.graph.entities("declaration");
      const traits = declarations.filter(({ name, subkind }) => name === "Conditional" && subkind === "interface");
      const inlineTrait = declarations.find(({ name, subkind }) => name === "Inline" && subkind === "interface");
      const methods = new Map(declarations.filter(({ name }) => ["unix_method", "windows_method", "provided"].includes(name ?? ""))
        .map(({ id, name }) => [name, id]));
      const parentByChild = new Map(engine.graph.relations(["contains"]).map(({ from, to }) => [to, from]));
      expect(traits).toHaveLength(2);
      expect(parentByChild.get(methods.get("unix_method")!)).toBe(traits[0]!.id);
      expect(parentByChild.get(methods.get("windows_method")!)).toBe(traits[1]!.id);
      expect(inlineTrait).toBeDefined();
      expect(parentByChild.get(methods.get("provided")!)).toBe(inlineTrait!.id);
      expect(engine.graph.entities("site").filter(({ subkind }) => subkind === "ignored-test").map(({ attrs }) => attrs?.functionName))
        .toEqual(["free_test"]);
    });
  });

  it("marks only a for body as in-loop while inheriting an enclosing loop for iterator expressions", () => {
    const source = [
      "fn iterator_context() {",
      "  for _ in { top_iterator_block(); } { for _ in nested_iterator() { nested_body(); } }",
      "  loop { for _ in { loop_iterator_block(); } { loop_body(); } }",
      "}",
    ].join("\n");
    withRustFiles({ "src/lib.rs": source }, (snapshot) => {
      const engine = openEngine(snapshot, { cache: false, providers: [rust({ parser, parserKey: "synthetic-rust" })] });
      const sites = engine.graph.entities("site").filter(({ subkind }) => subkind === "call");
      expect(sites.map(({ text, attrs }) => [text, attrs?.inLoop])).toEqual([
        ["top_iterator_block", false], ["nested_iterator", true], ["nested_body", true],
        ["loop_iterator_block", true], ["loop_body", true],
      ]);
    });
  });
});
