mod gpu;

use bus::{dispatch, Kind};

pub const BANNER: &str = "render ready";

pub fn submit() {
    dispatch(Kind::Frame);
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "needs a GPU"]
    fn submits_a_frame() {
        super::submit();
    }
}
