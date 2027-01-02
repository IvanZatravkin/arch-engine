'use strict';

function privateModules(mod, macro, expectedNames) {
    if (!mod || mod.generated?.macro !== macro || !mod.generated.names.length) return false;
    const names = expectedNames ?? mod.generated.names;
    return names.every((name) => mod.children.get(name)?.mountVisibility === 'private');
}

function languageMounts(state) {
    const prefix = state.prefix.replaceAll('-', '_');
    if (!state.lists.languages || !['types', 'lang-syntax'].includes(state.crate)) return;
    const root = state.rootModules[0];
    const languages = root?.children.get('languages');
    const callback = state.crate === 'types' ? 'languages' : 'grammar_tables';
    if (!languages || languages.generated?.registry !== 'languages' || !privateModules(languages, callback))
        state.fail(
            languages?.file ?? root?.file ?? state.lists.languages.file,
            state.crate === 'types'
                ? 'invoke with_languages!(languages) and mount private language modules from the shared list'
                : 'invoke ' +
                      prefix +
                      'types::with_languages!(grammar_tables) and generate the exhaustive grammar match',
        );
}

function checkFormatMounts(state) {
    const prefix = state.prefix.replaceAll('-', '_');
    const formats = state.rootModules[0]?.children.get('formats');
    const { modFile } = state.lists.formats;
    if (!privateModules(formats, 'register_formats') || formats.template.file !== modFile)
        state.fail(
            modFile,
            'invoke ' +
                prefix +
                'facts::with_input_formats!(registry register_formats) and generate private format modules',
        );
    if (
        !new RegExp('\\b' + prefix + 'facts::with_input_formats!\\s*\\(\\s*packing\\s+pack_inputs\\s*\\)').test(
            formats?.code ?? '',
        )
    )
        state.fail(modFile, 'derive from_bundles with ' + prefix + 'facts::with_input_formats!(packing pack_inputs)');
}

function checkStepMounts(state) {
    const steps = state.rootModules[0]?.children.get('query')?.children.get('steps');
    if (!privateModules(steps, 'steps'))
        state.fail(
            'query/src/query/steps/mod.rs',
            'mount steps! under query and generate private declarations with $(mod $module;)+',
        );
}

function checkRegistryMounts(state) {
    for (const rule of state.rules) rule.mounts?.(state);
    languageMounts(state);
    if (state.crate === 'inputs' && state.lists.formats) checkFormatMounts(state);
    if (state.crate === 'query' && state.lists.steps) checkStepMounts(state);
}

module.exports = { checkRegistryMounts, privateModules };
