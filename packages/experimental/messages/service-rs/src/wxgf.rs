//! Bounded WXGF conversion for single pictures in one or dominant partitions.
use crate::Error;

fn partition(data: &[u8]) -> Result<&[u8], Error> {
    if data.len() < 15 || !data.starts_with(b"wxgf") {
        return Err(Error::Record);
    }
    let header = data[4] as usize;
    if header < 4 || header >= data.len() {
        return Err(Error::Record);
    }
    for marker in [&b"\0\0\0\x01"[..], &b"\0\0\x01"[..]] {
        let mut at = header;
        let mut count = 0;
        let mut largest: &[u8] = &[];
        while at + marker.len() <= data.len() {
            if !data[at..].starts_with(marker) {
                at += 1;
                continue;
            }
            let size = u32::from_be_bytes(data[at - 4..at].try_into().map_err(|_| Error::Record)?)
                as usize;
            if size < marker.len() + 2 || size > data.len() - at {
                at += 1;
                continue;
            }
            let part = &data[at..at + size];
            count += 1;
            if part.len() > largest.len() {
                largest = part;
            }
            at += size;
        }
        // Static containers may include a smaller alternate representation.
        // Balanced partitions can be animation tracks and must not be flattened.
        if count == 1 || (largest.len() as u128) * 5 >= (data.len() as u128) * 3 {
            return Ok(largest);
        }
        if count > 0 {
            return Err(Error::Record);
        }
    }
    Err(Error::Record)
}
fn nalus(data: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut at = 0;
    while at + 3 <= data.len() {
        let length = if data[at..].starts_with(b"\0\0\0\x01") {
            4
        } else if data[at..].starts_with(b"\0\0\x01") {
            3
        } else {
            at += 1;
            continue;
        };
        starts.push((at, at + length));
        at += length;
    }
    starts
        .iter()
        .enumerate()
        .filter_map(|(i, (_, start))| {
            let end = starts.get(i + 1).map_or(data.len(), |v| v.0);
            (end >= start + 2).then_some(&data[*start..end])
        })
        .collect()
}
/// Converts one static image with explicit decoded-pixel and output-byte limits.
/// Unsupported platforms and ambiguous or multi-picture streams fail without returning a preview.
pub fn decode(data: &[u8], max_pixels: usize, max_bytes: usize) -> Result<Vec<u8>, Error> {
    let parts = nalus(partition(data)?);
    let parameter = |kind| {
        parts
            .iter()
            .find(|n| (n[0] >> 1) & 63 == kind)
            .copied()
            .ok_or(Error::Record)
    };
    let (vps, sps, pps) = (parameter(32)?, parameter(33)?, parameter(34)?);
    let mut sample = Vec::new();
    let mut pictures = 0;
    for n in &parts {
        if (n[0] >> 1) & 63 <= 31 {
            let first_slice = n.get(2).ok_or(Error::Record)? & 0x80 != 0;
            pictures += usize::from(first_slice);
            sample.extend(
                u32::try_from(n.len())
                    .map_err(|_| Error::Record)?
                    .to_be_bytes(),
            );
            sample.extend_from_slice(n);
        }
    }
    if pictures != 1
        || max_pixels == 0
        || max_pixels > 64000000
        || max_bytes == 0
        || max_bytes > 268435456
    {
        return Err(Error::Record);
    }
    #[cfg(target_os = "macos")]
    {
        unsafe extern "C" {
            fn cantilune_hevc_png(
                vps: *const u8,
                vl: usize,
                sps: *const u8,
                sl: usize,
                pps: *const u8,
                pl: usize,
                data: *const u8,
                length: usize,
                max_pixels: usize,
                max_bytes: usize,
                output: *mut *mut u8,
                output_length: *mut usize,
            ) -> i32;
            fn cantilune_media_free(buffer: *mut std::ffi::c_void);
        }
        let mut pointer = std::ptr::null_mut();
        let mut length = 0;
        // The native call borrows live slices synchronously and returns a malloc-owned buffer only on success.
        let status = unsafe {
            cantilune_hevc_png(
                vps.as_ptr(),
                vps.len(),
                sps.as_ptr(),
                sps.len(),
                pps.as_ptr(),
                pps.len(),
                sample.as_ptr(),
                sample.len(),
                max_pixels,
                max_bytes,
                &mut pointer,
                &mut length,
            )
        };
        if status != 0 || pointer.is_null() {
            return Err(Error::Record);
        }
        let bytes = unsafe { std::slice::from_raw_parts(pointer, length) }.to_vec();
        unsafe { cantilune_media_free(pointer.cast()) };
        Ok(bytes)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (vps, sps, pps);
        Err(Error::Record)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_truncated_and_ambiguous_containers() {
        for input in [&b""[..], &b"wxgf"[..], &[0; 16][..]] {
            assert!(decode(input, 1000, 1000).is_err());
        }
        let payload = b"\0\0\0\x01\x40\x01";
        let mut data = b"wxgf\x0f0000000000".to_vec();
        data.extend((payload.len() as u32).to_be_bytes());
        data.extend(payload);
        assert_eq!(partition(&data).unwrap(), payload);
        data.extend((payload.len() as u32).to_be_bytes());
        data.extend(payload);
        assert!(partition(&data).is_err());
    }

    #[test]
    fn selects_the_dominant_representation_without_accepting_balanced_tracks() {
        let preview = b"\0\0\0\x01\x40\x01";
        let mut original = preview.to_vec();
        original.extend([0x55; 64]);
        let mut data = b"wxgf\x0f0000000000".to_vec();
        for part in [preview.as_slice(), original.as_slice()] {
            data.extend((part.len() as u32).to_be_bytes());
            data.extend(part);
        }
        assert_eq!(partition(&data).unwrap(), original);
        data.extend((original.len() as u32).to_be_bytes());
        data.extend(&original);
        assert!(partition(&data).is_err());
    }
}
