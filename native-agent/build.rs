fn main() {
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
