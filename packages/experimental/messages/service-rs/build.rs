fn main() {
    println!("cargo:rerun-if-changed=native/hevc.m");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        cc::Build::new()
            .file("native/hevc.m")
            .flag("-fobjc-arc")
            .compile("cantilune_hevc");
        for framework in [
            "Foundation",
            "VideoToolbox",
            "CoreMedia",
            "CoreVideo",
            "CoreImage",
            "CoreGraphics",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
}
