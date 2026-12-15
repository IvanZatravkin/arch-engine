pub struct Device;

impl Device {
    pub fn create_pipeline(&self) {}
}

pub fn draw_aliased(device: &Device) {
    let build = Device::create_pipeline;
    for _ in 0..2 {
        build(device);
    }
}
