//! Wraps the key of Helm's saved logins on Windows, as native/seal/seal.swift does on the Mac with its Secure Enclave.
//!
//!   helm-tools seal wrap     stdin: the secret (1...64 bytes)   stdout: the wrapped secret
//!   helm-tools seal unwrap   stdin: the wrapped secret          stdout: the secret
//!
//! Two locks, one inside the other. The inner one is a key in this PC's security chip (TPM): it cannot leave the chip,
//! so the file is useless on any other PC, also to someone who has the disk and the Windows password. The outer one is
//! Windows' own protection for the signed-in user (DPAPI, what Electron's safeStorage uses): another account on the same
//! PC cannot open it. No chip = exit 3, and Helm saves nothing. There is no weaker way in here on purpose.
//! Secrets only travel through the pipes, never in arguments. Exit 1 = anything else.

use std::io::{Read, Write};
use windows::core::{w, HRESULT, PCWSTR};
use windows::Win32::Foundation::{LocalFree, HLOCAL, NTE_EXISTS};
use windows::Win32::Security::Cryptography::*;

#[cfg(not(feature = "test-key-in-software"))]
const HOLDER: (PCWSTR, PCWSTR) = (MS_PLATFORM_CRYPTO_PROVIDER, w!("helm-logins-v1"));
#[cfg(feature = "test-key-in-software")]
const HOLDER: (PCWSTR, PCWSTR) = (MS_KEY_STORAGE_PROVIDER, w!("helm-logins-test"));
const LABEL: &[u8] = b"helm-logins-v1";
const VERSION: u8 = 1;

struct Chip {
    provider: NCRYPT_PROV_HANDLE,
    key: NCRYPT_KEY_HANDLE,
}

impl Drop for Chip {
    fn drop(&mut self) {
        unsafe {
            if self.key.0 != 0 {
                let _ = NCryptFreeObject(NCRYPT_HANDLE(self.key.0));
            }
            let _ = NCryptFreeObject(NCRYPT_HANDLE(self.provider.0));
        }
    }
}

impl Chip {
    /// `make`: a first save may create the key. Opening never does.
    fn open(make: bool) -> windows::core::Result<Chip> {
        unsafe {
            let mut chip = Chip { provider: NCRYPT_PROV_HANDLE(0), key: NCRYPT_KEY_HANDLE(0) };
            NCryptOpenStorageProvider(&mut chip.provider, HOLDER.0, 0)?;
            let find = |chip: &mut Chip| NCryptOpenKey(chip.provider, &mut chip.key, HOLDER.1, CERT_KEY_SPEC(0), NCRYPT_SILENT_FLAG);
            match find(&mut chip) {
                Ok(()) => return Ok(chip),
                Err(e) if !make => return Err(e),
                // Not there (chips word that differently). Making one never replaces a key that is.
                Err(_) => {}
            }
            let mut key = NCRYPT_KEY_HANDLE(0);
            let made = NCryptCreatePersistedKey(chip.provider, &mut key, BCRYPT_RSA_ALGORITHM, HOLDER.1, CERT_KEY_SPEC(0), NCRYPT_FLAGS(0)).and_then(|()| {
                NCryptSetProperty(NCRYPT_HANDLE(key.0), NCRYPT_LENGTH_PROPERTY, &2048u32.to_le_bytes(), NCRYPT_FLAGS(0))?;
                NCryptSetProperty(NCRYPT_HANDLE(key.0), NCRYPT_KEY_USAGE_PROPERTY, &NCRYPT_ALLOW_DECRYPT_FLAG.to_le_bytes(), NCRYPT_FLAGS(0))?;
                NCryptFinalizeKey(key, NCRYPT_SILENT_FLAG)
            });
            match made {
                Ok(()) => {
                    chip.key = key;
                    Ok(chip)
                }
                Err(e) => {
                    if key.0 != 0 {
                        let _ = NCryptFreeObject(NCRYPT_HANDLE(key.0));
                    }
                    // Another Helm program made it a moment ago. An existing key is never replaced.
                    if e.code() == NTE_EXISTS {
                        find(&mut chip).map(|()| chip)
                    } else {
                        Err(e)
                    }
                }
            }
        }
    }

    fn run(&self, input: &[u8], lock: bool) -> windows::core::Result<Vec<u8>> {
        let pad = BCRYPT_OAEP_PADDING_INFO { pszAlgId: BCRYPT_SHA256_ALGORITHM, pbLabel: std::ptr::null_mut(), cbLabel: 0 };
        let pad = Some(&pad as *const BCRYPT_OAEP_PADDING_INFO as *const core::ffi::c_void);
        let flags = NCRYPT_PAD_OAEP_FLAG | NCRYPT_SILENT_FLAG;
        let mut out = vec![0u8; 512];
        let mut n = 0u32;
        unsafe {
            if lock {
                NCryptEncrypt(self.key, Some(input), pad, Some(&mut out), &mut n, flags)?;
            } else {
                NCryptDecrypt(self.key, Some(input), pad, Some(&mut out), &mut n, flags)?;
            }
        }
        out.truncate(n as usize);
        Ok(out)
    }
}

fn blob(bytes: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_ptr() as *mut u8 }
}

/// Windows' protection for the signed-in user.
fn account(input: &[u8], lock: bool) -> windows::core::Result<Vec<u8>> {
    let (data, label) = (blob(input), blob(LABEL));
    let mut out = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if lock {
            CryptProtectData(&data, PCWSTR::null(), Some(&label), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out)?;
        } else {
            CryptUnprotectData(&data, None, Some(&label), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out)?;
        }
        let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        std::ptr::write_bytes(out.pbData, 0, out.cbData as usize);
        let _ = LocalFree(Some(HLOCAL(out.pbData.cast())));
        Ok(bytes)
    }
}

/// The step that failed and Windows' own code for it. Never anything of the data.
type Why = (&'static str, HRESULT, i32);

fn wrap(secret: &[u8]) -> Result<Vec<u8>, Why> {
    let chip = Chip::open(true).map_err(|e| ("chip", e.code(), 3))?;
    let mut inner = vec![VERSION];
    inner.extend(chip.run(secret, true).map_err(|e| ("lock", e.code(), 1))?);
    account(&inner, true).map_err(|e| ("account", e.code(), 1))
}

fn unwrap(wrapped: &[u8]) -> Result<Vec<u8>, Why> {
    let inner = account(wrapped, false).map_err(|e| ("account", e.code(), 1))?;
    let chip = Chip::open(false).map_err(|e| ("chip", e.code(), 3))?;
    match inner.split_first() {
        Some((&VERSION, sealed)) => chip.run(sealed, false).map_err(|e| ("open", e.code(), 1)),
        _ => Err(("version", HRESULT(0), 1)),
    }
}

pub fn main(args: &[String]) -> i32 {
    let mut input = Vec::new();
    if std::io::stdin().lock().take(4096).read_to_end(&mut input).is_err() {
        return 1;
    }
    let done = match args.first().map(String::as_str) {
        Some("wrap") if (1..=64).contains(&input.len()) => wrap(&input),
        Some("unwrap") if !input.is_empty() && input.len() < 4096 => unwrap(&input),
        _ => return 1,
    };
    match done {
        Ok(out) => i32::from(std::io::stdout().lock().write_all(&out).is_err()),
        Err((step, code, exit)) => {
            eprintln!("{step}: 0x{:08X}", code.0);
            exit
        }
    }
}
