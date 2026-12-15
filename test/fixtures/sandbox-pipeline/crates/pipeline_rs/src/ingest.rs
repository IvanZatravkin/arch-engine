use crate::stage::audit::audit_checksum as verify_checksum;

pub fn run_ingest(bytes: &[u8]) -> usize {
    verify_checksum(bytes)
}
