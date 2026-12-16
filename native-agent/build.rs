fn main() {
    if std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("wasm32") {
        return;
    }
    for file in [
        "bridge.cpp",
        "../native/cpu.cpp",
        "../native/sampling.h",
        "../native/surface.h",
    ] {
        println!("cargo:rerun-if-changed={file}");
    }
    cc::Build::new()
        .cpp(true)
        .std("c++20")
        .flag_if_supported("/EHsc")
        .file("bridge.cpp")
        .compile("agentic3d_cpu");
}
