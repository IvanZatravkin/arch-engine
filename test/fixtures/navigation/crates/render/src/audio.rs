use crate::gpu::begin_render_pass;
use crate::missing::Thing;
use base_alias::Base;

// pub fn encode_spectrum(frames: &[f32]) -> usize {
pub fn encode_spectrum(
    frames: &[f32],
) -> usize {
    let label = "begin_render_pass";
    begin_render_pass(label) + frames.len()
}
