// helm-seal: wraps the key of Helm's saved logins with this Mac's Secure Enclave.
//
// Why not the Keychain (Electron's safeStorage): macOS ties a keychain item to the exact build that made it
// (partition "cdhash:..."), also when every build has the same certificate. After each update it would ask for
// the keychain password. A Secure Enclave key belongs to the chip, not to a build, so it never asks. The key
// blob in the file is useless on any other Mac.
//
//   helm-seal wrap     stdin: the secret (1...64 bytes)   stdout: the wrapped secret
//   helm-seal unwrap   stdin: the wrapped secret          stdout: the secret
// Secrets only ever travel through the pipes, never in arguments. Exit 3 = no Secure Enclave, 1 = anything else.
import CryptoKit
import Foundation

private let label = Data("helm-logins-v1".utf8)

private func secret(_ key: SecureEnclave.P256.KeyAgreement.PrivateKey, _ pub: P256.KeyAgreement.PublicKey) throws -> SymmetricKey {
  try key.sharedSecretFromKeyAgreement(with: pub)
    .hkdfDerivedSymmetricKey(using: SHA256.self, salt: label, sharedInfo: pub.x963Representation, outputByteCount: 32)
}

// [2-byte length][Enclave key blob][65-byte one-time public key][nonce, ciphertext, tag]
func wrap(_ data: Data) throws -> Data {
  let key = try SecureEnclave.P256.KeyAgreement.PrivateKey()
  let once = P256.KeyAgreement.PrivateKey()
  let box = try AES.GCM.seal(data, using: try secret(key, once.publicKey), authenticating: label)
  let blob = key.dataRepresentation
  guard blob.count <= Int(UInt16.max), let sealed = box.combined else { throw CryptoKitError.incorrectParameterSize }
  return Data([UInt8(blob.count >> 8), UInt8(blob.count & 255)]) + blob + once.publicKey.x963Representation + sealed
}

func unwrap(_ data: Data) throws -> Data {
  let bytes = Data(data)
  guard bytes.count > 2 else { throw CryptoKitError.incorrectParameterSize }
  let end = 2 + Int(bytes[0]) << 8 + Int(bytes[1])
  guard bytes.count > end + 65 else { throw CryptoKitError.incorrectParameterSize }
  let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: bytes[2..<end])
  let pub = try P256.KeyAgreement.PublicKey(x963Representation: bytes[end..<end + 65])
  return try AES.GCM.open(AES.GCM.SealedBox(combined: bytes[(end + 65)...]), using: try secret(key, pub), authenticating: label)
}

guard SecureEnclave.isAvailable else { exit(3) }
let input = FileHandle.standardInput.readDataToEndOfFile()
do {
  switch CommandLine.arguments.dropFirst().first {
  case "wrap" where (1...64).contains(input.count): FileHandle.standardOutput.write(try wrap(input))
  case "unwrap" where input.count < 4096: FileHandle.standardOutput.write(try unwrap(input))
  default: exit(1)
  }
} catch { exit(1) }
