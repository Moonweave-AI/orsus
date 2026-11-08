//! Runs the reader in an existing authorized macOS host process.

/// Runs one framed scan. Returns zero on delivery of a complete or failed scan frame.
///
/// # Safety
/// The host must supply a readable buffer of `length` bytes for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn cantilune_wechat_stream(config: *const u8, length: usize) -> i32 {
    if config.is_null() || !(1..=65_536).contains(&length) {
        return 1;
    }
    let result = std::panic::catch_unwind(|| {
        let config = unsafe { std::slice::from_raw_parts(config, length) };
        super::wechat::stream(config, &mut std::io::stdout().lock())
    });
    if matches!(result, Ok(Ok(()))) {
        0
    } else {
        1
    }
}
