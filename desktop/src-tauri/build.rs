fn main() {
    println!("cargo:rerun-if-env-changed=OPENFOLIO_BUILD");
    let rev = std::env::var("OPENFOLIO_BUILD").unwrap_or_else(|_| "development".into());
    assert!(
        rev == "development" || (rev.len() == 40 && rev.bytes().all(|b| b.is_ascii_hexdigit()))
    );
    println!("cargo:rustc-env=OPENFOLIO_BUILD={rev}");
    tauri_build::build()
}
