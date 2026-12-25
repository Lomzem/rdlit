use rdlfmt::FormatError;

const SYNTAX: u64 = 0;
const UNSAFE: u64 = 1;

#[unsafe(no_mangle)]
pub extern "C" fn allocate(length: usize) -> *mut u8 {
    Box::leak(vec![0; length].into_boxed_slice()).as_mut_ptr()
}

/// Takes the bytes that `allocate` gave. Returns the address of the formatted text in the high half
/// and its length in the low half, or the code of a failure.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn format(text: *mut u8, length: usize) -> u64 {
    let bytes = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(text, length)) };
    let source = String::from_utf8(bytes.into_vec()).expect("UTF-8");
    match rdlfmt::format(&source) {
        Ok(formatted) => {
            let formatted: &'static str = Box::leak(formatted.into_boxed_str());
            ((formatted.as_ptr() as u64) << 32) | formatted.len() as u64
        }
        Err(FormatError::Parse(_)) => SYNTAX,
        Err(FormatError::Corrupted(_)) => UNSAFE,
    }
}
