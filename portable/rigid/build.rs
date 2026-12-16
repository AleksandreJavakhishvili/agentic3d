fn main() {
    #[cfg(feature = "node")]
    if std::env::var("CARGO_CFG_TARGET_ARCH").unwrap() != "wasm32" {
        napi_build::setup();
    }
}
