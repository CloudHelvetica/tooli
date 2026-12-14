/**
 * Files encrypted by the age command-line tool (v1.1.1), to check this tool reads what age writes.
 * The key pair was made with age-keygen for these fixtures only.
 */

export const CLI_IDENTITY = 'AGE-SECRET-KEY-15KELPVGLFZJ977WAHL52PXNPJFECLXW8HHLAXXL7PVN5R0HZAZASLXPNS6';
export const CLI_RECIPIENT = 'age1ulp5ye7m79mak3a3m8lmavfsd09jwphfxrc24esn69zdkymyjd4q4cw8s3';
export const CLI_PASSPHRASE = 'correct horse battery staple';
export const CLI_PLAINTEXT = 'Hello from the age command-line tool.\n';

/** `age -r $CLI_RECIPIENT hello.txt` */
export const CLI_X25519 =
	'YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSB2YkNDZnVPNUVPODBacm9YaFdxT1JYdFlOMVNVVkk0c1dLUlFpQmZwcWpBClVFMVNDTGVOMktuWFZZam5nUmhaS1E2RkhRZnNWRXZkbG9MdTlsR1VkTVkKLS0tICtaUDBrK2g1MGh0U3crRHgvei9NeFN4cW1mQU1aUVVReC9wZnNPWjhZSEEKY/I+LYZq8CS2mQuTqiVsLbNObzkxG7F4baIZ9y+vDjY7MlSkWT3f9l+zv9VJ3IlSFb4S/MjdBiwJUJoB4bXiRGpdB83u+A==';

/** `age -a -r $CLI_RECIPIENT hello.txt` */
export const CLI_X25519_ARMORED = `-----BEGIN AGE ENCRYPTED FILE-----
YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSB6REt4elhzMWNBdlZKMGNn
MnRmZngyUlhIU2laVU1tZHpIK1NJMjBPOEZvCm96QStUd29la2lvZVFDVDBsek5v
QmhHUkFHYjBsWVN0aWRyOVVwT0ZTZkUKLS0tIHJTeTJvRHJaZVJkbG1VSzdxMEZK
dFdkWmJzUDVGcGRxaVFjb1FJMXR5NmsKYMqls/He+Bw0g8CMmW5NMIb1yTVqt+F+
3Bo94tAR3AarW1jgbQTSeKoDauS34zsf1Oob46HTqfn8PYrhX+DOeAdL2pL8iA==
-----END AGE ENCRYPTED FILE-----
`;

/** `age -p hello.txt` */
export const CLI_PASSPHRASE_FILE =
	'YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IHNjcnlwdCAxOGRpTmVjMTVLVWFLcHFNVk4vQlRnIDE4Ci9Rak5JTUFJNE1BTEFscWo4ZFdUMjhEWGYxMkExZnZGT3VqQlc1ODFEejgKLS0tIGtkam9QVDdGK3EvdlV1T1J3Y2lGd2M2ODJVajZWYnN1U29CY2ZEVlkva3cKCfp6PbTXt0zP58Yw9GVaUzbLXDKMrY/cElzt+b8pdbo+Z+//G9Gr6fkBdNcFySvCQRBVjMbrLtkL8X4QNHxZaR4x+H+AMA==';

/** `age -p -a hello.txt` */
export const CLI_PASSPHRASE_ARMORED = `-----BEGIN AGE ENCRYPTED FILE-----
YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IHNjcnlwdCByZGdZbWZiUy9ldUIrOHZC
aEtxMUxBIDE4ClZQQjhZNlVrdXJTTVdTczNkOGRRVDBOVE93QXpUay9ZZ0lVNlpS
QmxwUTgKLS0tIEJOOXdxZnJkRDVHN0tJS2o1ek03NmZON3NWd3QySFRKWnhFQVh6
N2htZzAK0qgMa1L1h8G8u8EPTHfEQ2Hk/eEG8drJtLYFzMla7bPDHYyOwrZgJyYX
CkVtXoDaisvzvwfRtkOI4hI9wDfruwZFNmBKlQ==
-----END AGE ENCRYPTED FILE-----
`;
