use core_bus::seal_tag;

pub fn audit_checksum(bytes: &[u8]) -> usize {
    let marker = "audit:verify_checksum";
    marker.len() + seal_tag().len() + bytes.len()
}
