//! macOS DAT decoding from same-account cache metadata; no debugger or plaintext key files.
use crate::Error;
use aes::{
    cipher::{BlockDecrypt, KeyInit},
    Aes128,
};
use std::{io::Read, path::Path};
use zeroize::Zeroizing;

fn image_header(bytes: &[u8]) -> bool {
    bytes.starts_with(&[255, 216, 255])
        || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"GIF8")
        || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
        || bytes.starts_with(b"wxgf")
        || bytes.starts_with(b"wxam")
}
fn decode(data: &[u8], key: &[u8], xor: u8) -> Result<Vec<u8>, Error> {
    if data.len() < 31 {
        return Err(Error::Record);
    }
    let aes_size = u32::from_le_bytes(data[6..10].try_into().map_err(|_| Error::Record)?) as usize;
    let xor_size = u32::from_le_bytes(data[10..14].try_into().map_err(|_| Error::Record)?) as usize;
    let padded = (aes_size / 16 + 1).checked_mul(16).ok_or(Error::Record)?;
    let end = 15usize.checked_add(padded).ok_or(Error::Record)?;
    if end > data.len() || xor_size > data.len() - end {
        return Err(Error::Record);
    }
    let cipher = Aes128::new_from_slice(key).map_err(|_| Error::Record)?;
    let mut prefix = data[15..end].to_vec();
    for block in prefix.as_chunks_mut::<16>().0 {
        cipher.decrypt_block(block.into());
    }
    let padding = *prefix.last().ok_or(Error::Record)? as usize;
    if padding == 0
        || padding > 16
        || prefix[prefix.len() - padding..]
            .iter()
            .any(|b| *b as usize != padding)
        || prefix.len() - padding != aes_size
    {
        return Err(Error::Record);
    }
    prefix.truncate(aes_size);
    prefix.extend_from_slice(&data[end..data.len() - xor_size]);
    prefix.extend(data[data.len() - xor_size..].iter().map(|b| b ^ xor));
    if !image_header(&prefix) {
        return Err(Error::Record);
    }
    Ok(prefix)
}
/// Decodes a bounded DAT file using only candidates from the account's adjacent kvcomm directory.
/// Derived key buffers are zeroized; the original file is never modified or copied to disk.
pub fn read_dat(path: &Path, account_root: &Path, max_bytes: usize) -> Result<Vec<u8>, Error> {
    if max_bytes == 0 || max_bytes > 268435456 {
        return Err(Error::Record);
    }
    let mut data = Vec::new();
    std::fs::File::open(path)?
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut data)?;
    if data.len() > max_bytes {
        return Err(Error::Record);
    }
    if data.starts_with(b"\x07\x08V1\x08\x07") {
        return decode(&data, b"cfcd208495d565ef", 0x88);
    }
    if !data.starts_with(b"\x07\x08V2\x08\x07") {
        return Err(Error::Record);
    }
    let account = account_root
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or(Error::Record)?;
    let documents = account_root
        .parent()
        .and_then(Path::parent)
        .ok_or(Error::Record)?;
    let kvcomm = documents.join("app_data/net/kvcomm");
    let mut candidates = vec![account];
    if let Some((base, suffix)) = account.rsplit_once('_') {
        if suffix.len() == 4 && suffix.bytes().all(|b| b.is_ascii_hexdigit()) {
            candidates.push(base);
        }
    }
    for entry in std::fs::read_dir(kvcomm)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        let Some(rest) = name.strip_prefix("key_") else {
            continue;
        };
        let Some((number, _)) = rest.split_once('_') else {
            continue;
        };
        let Ok(uin) = number.parse::<u32>() else {
            continue;
        };
        for candidate in &candidates {
            let input = Zeroizing::new(format!("{uin}{candidate}"));
            let hex = Zeroizing::new(format!("{:x}", md5::compute(input.as_bytes())));
            let key = Zeroizing::new(hex.as_bytes()[..16].to_vec());
            if let Ok(image) = decode(&data, &key, (uin & 255) as u8) {
                return Ok(image);
            }
        }
    }
    Err(Error::Credential)
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes::cipher::BlockEncrypt;
    #[test]
    fn decrypts_v2_with_raw_middle_and_xor_tail_and_rejects_bad_lengths() {
        let key = b"0123456789abcdef";
        let plain = b"\x89PNG\r\n\x1a\nfixture-middle-tail";
        let size = 8usize;
        let mut prefix = plain[..size].to_vec();
        prefix.extend(vec![8; 8]);
        let cipher = Aes128::new_from_slice(key).unwrap();
        for b in prefix.as_chunks_mut::<16>().0 {
            cipher.encrypt_block(b.into());
        }
        let mut data = b"\x07\x08V2\x08\x07".to_vec();
        data.extend((size as u32).to_le_bytes());
        data.extend(4u32.to_le_bytes());
        data.push(0);
        data.extend(prefix);
        data.extend(&plain[size..plain.len() - 4]);
        data.extend(plain[plain.len() - 4..].iter().map(|b| b ^ 42));
        assert_eq!(decode(&data, key, 42).unwrap(), plain);
        assert!(decode(&data, b"fedcba9876543210", 42).is_err());
        data[6..10].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(decode(&data, key, 42).is_err());
    }
}
