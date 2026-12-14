/**
 * Keys made with OpenSSH's ssh-keygen 9.6 for the tests (throwaway test keys, never used anywhere).
 * Fingerprints and randomart are ssh-keygen -lv output.
 */
export const ED25519_ENCRYPTED = {
	// ssh-keygen -N '…' -a 16 (the default)
	passphrase: 'correct horse battery staple',
	privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHIAAAAGYmNyeXB0AAAAGAAAABDVR7ZQVK
Sw2GORjZf+YNJ6AAAAGAAAAAEAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIDF26I4ACNB6N/0u
ET5yMtMgqpYEq3u3gPJx95pmTdJ0AAAAkD8y7szgTPgimKggKpmrL193ZGbBLVWZwksEXN
BhE2qiEmKkRdAdThj14PxJaKrTn2xSguOnpnK1bMlEA0+pULeEVjgbUxysNVC8BEhjnGNo
7Ti7dE1VLBaWLyVZa8f3tfLlC+5seLT1ccbeL6z+WYyMiXiGsOeJpaDSrVUG1+ICOLlTtf
sZPbQi7lsyteN8Ig==
-----END OPENSSH PRIVATE KEY-----
`,
	publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDF26I4ACNB6N/0uET5yMtMgqpYEq3u3gPJx95pmTdJ0 alice@laptop',
	fingerprint: 'SHA256:5PygWF0AllPAQW+krqf6ScUXcz/DCgtVlt8SyHoqLMk',
	randomart: `+--[ED25519 256]--+
|     o**+.oo     |
|     .++ ++ .    |
|      ..B.o. o   |
|     o B.=.oo .  |
|   . o* So  =.   |
|    E=o+.= . o   |
|    +.o.. o      |
|   . +           |
|  .o+            |
+----[SHA256]-----+`,
};

export const ED25519_PLAIN = {
	passphrase: '',
	privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW
QyNTUxOQAAACCd50k1cb2FFhFTOIm5eQgop9gQWrn9o0uEbQdo3tcfBAAAAJD5pTjj+aU4
4wAAAAtzc2gtZWQyNTUxOQAAACCd50k1cb2FFhFTOIm5eQgop9gQWrn9o0uEbQdo3tcfBA
AAAECvSe1cTxasrJOzHdgIG9oeoWW07yy7mJU5MSRSIhG3dp3nSTVxvYUWEVM4ibl5CCin
2BBauf2jS4RtB2je1x8EAAAACXBsYWluIGtleQECAwQ=
-----END OPENSSH PRIVATE KEY-----
`,
	publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJ3nSTVxvYUWEVM4ibl5CCin2BBauf2jS4RtB2je1x8E plain key',
	fingerprint: 'SHA256:Tps+DWD+DijqG6aUYrMnICCYXVtoPb+SY4RgIpoA9VQ',
	randomart: `+--[ED25519 256]--+
|o.. .+E          |
|+ oo+ +          |
|=* +.+ o         |
|B . o + .        |
|o    + oS.       |
|o .  .*ooo       |
|+B. ...++o       |
|*o+o   oo .      |
|+++    .o.       |
+----[SHA256]-----+`,
};

export const RSA_ENCRYPTED = {
	// ssh-keygen -N '…' -a 4
	passphrase: 'pässwörd ✓',
	privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHIAAAAGYmNyeXB0AAAAGAAAABBAFczfYB
2k3lsr8+MAu6jYAAAABAAAAAEAAAEXAAAAB3NzaC1yc2EAAAADAQABAAABAQCweRpArLW+
S2TNmfMaa3D2RMrx04ZnNLUYx5Lv2jNv5HSULEu6X64a2YuOwHCyb8O2hA6VN75Qt0uzmA
GStqzjSBZQfI0LfILgB+0x+Yv1SIzYFOsMfd0Vxhz/R/L96n8ce2Ro7EUls+XM4V6Np/xy
F7nRcqeoZX0dUyAOtRKbZF1rOV3H7eL2z9fxQUjVIV1PsquRe5K/4yeh1Bpr6sNvsFdSBj
WVSSg7rCq+ycY6urLzqUJDP/DluH/rGc46W6r4EhlcqAYw1LITJFgAyMNzBkvF1gKJGhv1
K7CFhHUDnoucuEUfpC8+n915MywHiqiVa+WwhstjT3oEzfOqfS9rAAADwIsF1dXa8b2S6z
7iFFSYX005YjONPgzGOjf8TjdjosoqVviOTzRUxmslTsYT3q9jTo0lccILWwbHKR0Mpno0
+25dlwUv0ecFhrXfzH/FDlfsyQ6LVISR71GHzokS18OSkfpjKRt8S92oISJEKKdfbeFMPX
7RE+CWk/DZz/o1g3xXMjlZMy94IHzlGWjc1NoruDf14bncIW2wj3htpPK0VfBWa6ACLBPQ
Q75295yGlQVpM3o/ABjxFcaHisSjgKyVeZ+BdLUh/LD2vATjuhozs7r/XucAyj46HRtjKa
h0F1lWE5CmTqnmgp9Zb+pkNKLZWYzmTlSsCWjZ+Ly641pKqlZELWpeJ9Y6ShIzGNaEasIQ
r3qcO6+37gaWAXNJ5+CPhijoCjiXzVNMcSXB8J7DW2ZLyWLBB++NUlGmMYgGJsmors4bAZ
VDMDTNHHl5K/0WSmOSXbVf6kZ3FJG8dnLx8/w+y4ztkjBl7//AE3LsX1LE71O1HxHdHIlY
CDwCBx+JOXuZcOaPgM/10R92Cg2AHjs7gc6w7ItPspafhX83asftGgEQc2HN/Ajzjmv9vb
ExC0NdMdUAm1C1IIN2JfRmzQIRHuGSLL9uzaRKxkSeBlEUYrgM/ZCKwDXrpUgTJ/rXyNg7
/Pb1hqR+LDiIv2mtUMQ++UGQsymqPafXU/MXnpe1FTy1bAsVL7YqyKbhefiz2Gh/9+7O1t
R7EEzVLfmA/DR/DnFcedlQqjISATpG3r0dsWqjowZiDSJ6zXczmT3MCxQ+/Qs4l29XAQR8
1fPsKsWxJIJj/fTI0JfDE2wDAIDQ91RBtIyhW5zUQsnywDQc9Yrt2lhNPJBfmkZADz0FAI
+dwecR5QlBvHhO8jrh8s5jn4y5XruKq7AQXb/x4xk6ke/8euFWrbutrB48vmgBdCnsPKIo
MF/8DBbnXwb6DJFrMb5muqaSYEH6Ect4p+FADxZ/NECGco7zZhj+rh9c52AZgUr15IbtDv
7dIp2wadyUbUnTJrT2nHJO4r8s+2ja68PohfGE3dgYXsnxcutTK02JhhbyVz2FwV9qK38T
TPZBAfTxlRs8WxOv6l5uUpOcloLfbQdEb8q0+ckGzH9a54kBujW+EYVYHsgIc1+CpkE2df
8GyFZUqQzT2gy+r3hL6vbAWLQ+oRhr5+Vv/8VJ7+yEdjjxTY+2l7vAPQHUA78nB/jY/ZBK
5VQ0bczPvtm8usPjrN/Sgw+3UtmdpZbdnGKWW294VGVye5R6DsyQB4+zJUn7l9WzZbibyN
dg2mUoLw==
-----END OPENSSH PRIVATE KEY-----
`,
	publicKey:
		'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQCweRpArLW+S2TNmfMaa3D2RMrx04ZnNLUYx5Lv2jNv5HSULEu6X64a2YuOwHCyb8O2hA6VN75Qt0uzmAGStqzjSBZQfI0LfILgB+0x+Yv1SIzYFOsMfd0Vxhz/R/L96n8ce2Ro7EUls+XM4V6Np/xyF7nRcqeoZX0dUyAOtRKbZF1rOV3H7eL2z9fxQUjVIV1PsquRe5K/4yeh1Bpr6sNvsFdSBjWVSSg7rCq+ycY6urLzqUJDP/DluH/rGc46W6r4EhlcqAYw1LITJFgAyMNzBkvF1gKJGhv1K7CFhHUDnoucuEUfpC8+n915MywHiqiVa+WwhstjT3oEzfOqfS9r rsa test',
	fingerprint: 'SHA256:YOTHj4bWeFzfj4rl+jDAzdsCthbld4UjJW8LqO8uZFQ',
	randomart: `+---[RSA 2048]----+
|      .     . .  |
|     o .  E. + . |
|      + o.+ o = .|
|     . O.X . = + |
|      +.S = o +  |
|     . +o* + . o |
|       oo * o . .|
|       ... B .   |
|         o=o+    |
+----[SHA256]-----+`,
};

export const RSA_PLAIN = {
	passphrase: '',
	privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAlwAAAAdzc2gtcn
NhAAAAAwEAAQAAAIEAw2JC+lPZjUtaqH/VHBR/kOTPlEduptIksBs4J3tn86mJYyzt2Mp3
Fo3RgQTcOGEhVjkOS4JsL3mGJO6+ocD7WVf/G8B6JTa6QmiYDGjtmpfVMX5CgGQipV9iDy
Ia3E5ch1aql02AZABcfiU4jiyNbyrF7gjjNpZJ66Lg0kdvOBkAAAH4LzJsni8ybJ4AAAAH
c3NoLXJzYQAAAIEAw2JC+lPZjUtaqH/VHBR/kOTPlEduptIksBs4J3tn86mJYyzt2Mp3Fo
3RgQTcOGEhVjkOS4JsL3mGJO6+ocD7WVf/G8B6JTa6QmiYDGjtmpfVMX5CgGQipV9iDyIa
3E5ch1aql02AZABcfiU4jiyNbyrF7gjjNpZJ66Lg0kdvOBkAAAADAQABAAAAgQCnCziWSu
AB9D3jN7+czU2vNGDgth29VIb3ZZ4h61kZsoX6m6wSIC+mwcMvmlcpgKl+zTMSjcQu5qgw
pUmog5Sf9LJ1z7ijJhus6uQL9zHYCePtDnVP25o52orkB+3kdQGbMRfFWBkjU9dGO+5hHv
Ai+uZ5mXXVTHKxF6IO55vDXQAAAEEA0LkGHYxwgPakzBkx2bI11S8m0BEA8oWK4HdqvcLZ
9Uovp5O8fC1onaFLp+zIl4Cu7ddpIeQhoK/Crhs32eWpSAAAAEEA4cvlVZp3bHuDDmPUGu
Fd+h30MCd2wMyVF2j4qY1K4vZTSrlgAlO+MWesSF5Ka7iYpuHX0TDt8GlAaOhbLZt3GwAA
AEEA3YTszXNExBGaIH+7FX2CA6lrNi5hhEIWFtqbJLf3NeNThxoHKTBQh67t0aDqZKzu/Z
mMJ6TWr0Md9YvJdPI82wAAAAAB
-----END OPENSSH PRIVATE KEY-----
`,
	publicKey:
		'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAgQDDYkL6U9mNS1qof9UcFH+Q5M+UR26m0iSwGzgne2fzqYljLO3YyncWjdGBBNw4YSFWOQ5LgmwveYYk7r6hwPtZV/8bwHolNrpCaJgMaO2al9UxfkKAZCKlX2IPIhrcTlyHVqqXTYBkAFx+JTiOLI1vKsXuCOM2lknrouDSR284GQ==',
	fingerprint: 'SHA256:nymIVSsEWknmyX7vGEHlcNcg1UAHTqojvKYnpXEG9Pg',
	randomart: `+---[RSA 1024]----+
|   .=.. +oO*.    |
|  .*.o = * .o    |
| ..o+ o + .      |
|  oo.o o .       |
|   o+ B S        |
|  . E* * . o     |
|   *+ o o +      |
|  oo.  + .       |
|  .o  . .        |
+----[SHA256]-----+`,
};
