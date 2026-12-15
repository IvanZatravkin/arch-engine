pub struct Device;

impl Device {
    pub fn create_pipeline(&self) {}
}

pub fn init_scene(device: &Device) {
    for _ in 0..2 {
        device.create_pipeline();
    }
}

pub fn draw_header(device: &Device) {
    device.create_pipeline();
}

pub fn draw_frame(device: &Device, passes: usize) {
    for _ in 0..passes {
        device.create_pipeline();
    }
}
