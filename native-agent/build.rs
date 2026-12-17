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

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos")
        && std::env::var_os("CARGO_FEATURE_METAL").is_some()
    {
        build_metal();
    }
}

fn build_metal() {
    use std::{env, path::PathBuf, process::Command};

    println!("cargo:rerun-if-changed=../native/host.swift");
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        arch => panic!("Unsupported macOS architecture: {arch}"),
    };
    let version = env::var("MACOSX_DEPLOYMENT_TARGET").unwrap_or_else(|_| "11.0".into());
    let lookup = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .expect("Cannot locate swiftc via xcrun");
    assert!(lookup.status.success(), "xcrun could not find swiftc");
    let swiftc = PathBuf::from(String::from_utf8(lookup.stdout).unwrap().trim());
    let status = Command::new("xcrun")
        .args(["--sdk", "macosx", "swiftc"])
        .args(["-O", "-parse-as-library", "-emit-library", "-static"])
        .args(["-D", "METAL_BRIDGE", "-module-name", "AgenticMetal"])
        .arg("-target")
        .arg(format!("{arch}-apple-macosx{version}"))
        .args(["../native/host.swift", "-o"])
        .arg(out.join("libagentic_metal.a"))
        .status()
        .expect("Cannot run swiftc");
    assert!(status.success(), "Swift Metal bridge compilation failed");

    // Rust's linker needs the Swift runtime and compatibility library search paths.
    let runtime = swiftc.parent().unwrap().join("../lib/swift/macosx");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-search=native={}", runtime.display());
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-lib=static=agentic_metal");
    println!("cargo:rustc-link-lib=framework=Metal");
    println!("cargo:rustc-link-lib=framework=Foundation");
}
