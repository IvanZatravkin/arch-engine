fn passthrough(value: f32) -> f32 {
  return value;
}

fn scale_alpha(x: f32) -> f32 {
  let doubled = x * 2.0;
  return doubled + 1.0;
}

fn double_bias(input_val: f32) -> f32 {
  // Different parameter and local names, identical Naga IR.
  let tmp = input_val * 2.0;
  return tmp + 1.0;
}

fn soften(x: f32) -> f32 {
  return clamp(x * 0.5, 0.0, 1.0);
}
