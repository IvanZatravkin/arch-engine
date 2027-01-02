//! Loads input manifests and checks them against what was captured.

use arch_engine_capture::manifest::{
    LoadedInputsBundle, accepted_history_warnings, check_manifest_inputs_inside_folder,
    load_inputs_from_manifest,
};
use arch_engine_facts::connectors::checks::{
    CaptureContext, assert_registered_connectors_accepted,
};
use arch_engine_facts::connectors::model::ConnectorResult;
use arch_engine_facts::connectors::runtime::RuntimeInputFacts;
use arch_engine_facts::review_bundle::MeasuredInputs;
use arch_engine_types::Snapshot;

// @topic git-revision-capture
/// What an input read for one side of the comparison is checked against. The captured texts are
/// copied only for a run that has an input to check against them.
pub fn capture_context(
    snapshot: &Snapshot,
    side: Option<&str>,
    allow_revision_mismatch: bool,
    with_texts: bool,
) -> CaptureContext {
    CaptureContext {
        head_revision: snapshot.revision.clone().filter(|r| !r.is_empty()),
        revision_side: side.map(str::to_string),
        captured_files: with_texts.then(|| {
            snapshot
                .files
                .iter()
                .map(|(path, text)| (path.clone(), text.clone()))
                .collect()
        }),
        captured_paths: with_texts.then(|| snapshot.inventory.clone()).flatten(),
        allow_revision_mismatch,
        ..CaptureContext::default()
    }
}

// @topic external-input-connectors
pub fn check_external_inputs(
    allow: bool,
    inputs_path: Option<&str>,
    inputs_base_path: Option<&str>,
) -> Result<(), String> {
    if allow {
        return Ok(());
    }
    for path in [inputs_path, inputs_base_path].into_iter().flatten() {
        if !path.is_empty() {
            check_manifest_inputs_inside_folder(path)?;
        }
    }
    Ok(())
}

// @topic external-input-connectors
/// Loads a manifest and refuses one with an input that fails its checks. The caller decides with
/// [`check_external_inputs`] whether the manifest may name files outside its folder.
pub fn load_checked(
    manifest: &str,
    context: &CaptureContext,
) -> Result<LoadedInputsBundle, String> {
    let loaded = load_inputs_from_manifest(manifest, Some(context))?;
    assert_registered_connectors_accepted(&loaded.results)?;
    Ok(loaded)
}

// @topic external-input-connectors
/// Prints what an accepted history input still has to warn about.
pub fn warn_history(loaded: &LoadedInputsBundle) {
    for warning in accepted_history_warnings(loaded) {
        crate::print_error_line(&warning);
    }
}

// @topic external-input-connectors
/// The measurements of the head that a query reads.
pub struct HeadInputs {
    pub runtime: Option<ConnectorResult<RuntimeInputFacts>>,
    pub measured: MeasuredInputs,
}

// @topic external-input-connectors
/// Loads the `--inputs` manifest of a query, which may only name files inside its folder. Without
/// a path nothing is measured. The error is the message the command stops with.
pub fn load_head_inputs(
    path: Option<&str>,
    context: &CaptureContext,
) -> Result<HeadInputs, String> {
    let path = path.filter(|path| !path.is_empty());
    check_external_inputs(false, path, None)?;
    let mut head = path
        .map(|path| load_checked(path, context))
        .transpose()?
        .unwrap_or_default();
    warn_history(&head);
    let runtime = head.runtime.take();
    let (measured, _) = arch_engine_inputs::from_bundles(LoadedInputsBundle::default(), head);
    Ok(HeadInputs { runtime, measured })
}
