//! How V8 names a captured function in profiles and coverage.

use arch_engine_types::EngineEntity;

// @topic source-map-runtime
/// V8 names a constructor after its class and prefixes accessors with `get` or `set`.
pub fn matches_v8_function_name(entity: &EngineEntity, name: &str) -> bool {
    if entity.name.as_deref() == Some(name) {
        return true;
    }
    if entity.kind != "member" {
        return false;
    }
    if entity.subkind.as_deref() == Some("constructor")
        || entity.name.as_deref() == Some("constructor")
    {
        return entity
            .qualified_name
            .as_deref()
            .and_then(|q| q.strip_suffix(".constructor"))
            .is_some_and(|owner| owner == name || owner.ends_with(&format!(".{name}")));
    }
    match entity.subkind.as_deref() {
        Some("getter") => name
            .strip_prefix("get ")
            .is_some_and(|prop| entity.name.as_deref() == Some(prop)),
        Some("setter") => name
            .strip_prefix("set ")
            .is_some_and(|prop| entity.name.as_deref() == Some(prop)),
        _ => false,
    }
}
