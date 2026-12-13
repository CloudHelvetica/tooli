// The site's JWT verifier (../src/tools/jwt/verify.ts) is typed against the browser's WebCrypto
// globals. Node has the same API; these aliases give its types the browser names.
import type { webcrypto } from 'node:crypto';

declare global {
	type AlgorithmIdentifier = webcrypto.AlgorithmIdentifier;
	type BufferSource = webcrypto.BufferSource;
	type CryptoKey = webcrypto.CryptoKey;
	type EcdsaParams = webcrypto.EcdsaParams;
	type EcKeyImportParams = webcrypto.EcKeyImportParams;
	type HmacImportParams = webcrypto.HmacImportParams;
	type JsonWebKey = webcrypto.JsonWebKey;
	type RsaHashedImportParams = webcrypto.RsaHashedImportParams;
	type RsaPssParams = webcrypto.RsaPssParams;
}
