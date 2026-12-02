use std::{env, path::PathBuf, process::Command};
fn main() {
    println!("cargo:rerun-if-changed=native/Recorder.swift");
    println!("cargo:rerun-if-changed=native/Info.plist");
    println!("cargo:rerun-if-changed=native/CloudBridge.swift");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        // shortcut: use a development helper path until native non-macOS helpers ship.
        println!("cargo:rustc-env=N2_CLOUD_HELPER=native/bin/n2-cloud");
        return;
    }
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let bundle = out.join("N2Capture.app/Contents");
    std::fs::create_dir_all(bundle.join("MacOS")).unwrap();
    std::fs::copy("native/Info.plist", bundle.join("Info.plist")).unwrap();
    let arch = if env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64") { "x86_64" } else { "arm64" };
    let status = Command::new("xcrun").args(["swiftc", "-swift-version", "5", "-O", "-parse-as-library", "-target", &format!("{arch}-apple-macosx15.0"), "-module-cache-path"])
        .arg(out.join("swift-cache")).arg("native/Recorder.swift").arg("-o").arg(bundle.join("MacOS/n2-capture")).status().expect("Xcode Command Line Tools is required");
    assert!(status.success(), "Native recording helper failed to compile");
    println!("cargo:rerun-if-changed=native/Sidebar.m");
    let sidebar=out.join("Sidebar.o");
    let compiled=Command::new("xcrun").args(["clang","-fobjc-arc","-mmacosx-version-min=15.0","-c","native/Sidebar.m","-o"]).arg(&sidebar).status().unwrap();
    assert!(compiled.success(),"Sidebar bridge failed to compile");
    assert!(Command::new("ar").arg("rcs").arg(out.join("libn2sidebar.a")).arg(&sidebar).status().unwrap().success());
    println!("cargo:rustc-link-search=native={}",out.display());
    println!("cargo:rustc-link-lib=static=n2sidebar");
    println!("cargo:rustc-link-lib=framework=AppKit");
    for framework in ["AVKit","AVFoundation","CoreMedia"] {println!("cargo:rustc-link-lib=framework={framework}");}
    let cloud=out.join("n2-cloud");
    let status=Command::new("xcrun").args(["swiftc","-swift-version","5","-O","-parse-as-library","-target",&format!("{arch}-apple-macosx15.0"),"-module-cache-path"]).arg(out.join("swift-cache")).arg("native/CloudBridge.swift").arg("-o").arg(&cloud).status().expect("Swift compiler is required");
    assert!(status.success(),"Native cloud helper failed to compile");
    if env::var_os("CARGO_FEATURE_DISTRIBUTION").is_none() {
        println!("cargo:rustc-env=N2_CLOUD_HELPER={}",cloud.display());
    }
    // Finder metadata on a regenerated bundle prevents codesign from signing it.
    for attribute in ["com.apple.ResourceFork", "com.apple.FinderInfo"] {
        // Missing attributes are harmless; codesign below still rejects dirty metadata.
        Command::new("xattr").args(["-drs", attribute]).arg(out.join("N2Capture.app")).output().expect("xattr is required");
    }
    let signed = Command::new("codesign").args(["--force", "--sign", "-"]).arg(out.join("N2Capture.app")).status().expect("codesign is required");
    assert!(signed.success(), "Could not sign capture helper");
    if env::var_os("CARGO_FEATURE_DISTRIBUTION").is_none() {
        println!("cargo:rustc-env=N2_CAPTURE_HELPER={}", bundle.join("MacOS/n2-capture").display());
    }
}
