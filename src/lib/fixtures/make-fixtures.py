#!/usr/bin/env python3
"""
Encrypted PDF fixtures for ../pdf-security.test.ts, made by software other than Tooli:

- qpdf (through pikepdf) writes every standard security handler revision: R2 (RC4 40-bit),
  R3 (RC4 128-bit), R4 (RC4 or AES-128), R5 and R6 (AES-256), each with and without object
  streams, plus an owner-password-only file, unencrypted-metadata files and non-ASCII passwords.
- LibreOffice writes its own password-protected export (RC4 128-bit, R3).
- qpdf can't write crypt filter combinations such as /StrF /Identity, per-stream /Crypt filters
  or a separate /EFF, so those three files are assembled below with pycryptodome, then read back
  with qpdf to check that another reader decrypts them the same way (qpdf ignores /EFF, so the
  attachment of the attachments-only file is checked by Tooli's tests alone).

Each fixture is a tiny one-page document whose page says "Encrypted with <label>", with an
encrypted document title, a text annotation and (from qpdf) an attached file. Unless noted, the
user password is "user-pass" and the owner password "owner-pass".

    python3 -m venv venv && venv/bin/pip install pikepdf pycryptodome
    venv/bin/python make-fixtures.py        # writes the PDFs next to this script
"""

import hashlib
import os
import struct
import subprocess
import tempfile
import zlib

import pikepdf
from Crypto.Cipher import AES, ARC4
from pikepdf import Array, Dictionary, Encryption, Name, Pdf, Permissions, String

HERE = os.path.dirname(os.path.abspath(__file__))
USER, OWNER = 'user-pass', 'owner-pass'

# Printing at low resolution and filling forms allowed; copying, editing, comments and
# page assembly not.
RESTRICTED = Permissions(
    accessibility=True,
    extract=False,
    modify_annotation=False,
    modify_assembly=False,
    modify_form=True,
    modify_other=False,
    print_lowres=True,
    print_highres=False,
)


def tiny(label, xmp=False):
    pdf = Pdf.new()
    font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica))
    page = pdf.add_blank_page(page_size=(612, 792))
    page.Resources = Dictionary(Font=Dictionary(F1=font))
    page.Contents = pdf.make_stream(f'BT /F1 18 Tf 72 720 Td (Encrypted with {label}) Tj ET'.encode())
    page.Annots = pdf.make_indirect(
        Array(
            [
                Dictionary(
                    Type=Name.Annot,
                    Subtype=Name.Text,
                    Rect=Array([72, 600, 92, 620]),
                    Contents=String(f'Note for {label}'),
                )
            ]
        )
    )
    pdf.docinfo['/Title'] = f'Tëst ✓ {label}'
    pdf.attachments['note.txt'] = pikepdf.AttachedFileSpec(pdf, f'Attachment for {label}'.encode(), mime_type='text/plain')
    if xmp:
        with pdf.open_metadata(set_pikepdf_as_editor=False, update_docinfo=False) as meta:
            meta['dc:title'] = f'XMP title for {label}'
    return pdf


def save(pdf, name, objstm=False, **encryption):
    path = os.path.join(HERE, name)
    mode = pikepdf.ObjectStreamMode.generate if objstm else pikepdf.ObjectStreamMode.disable
    pdf.save(path, encryption=Encryption(**encryption), object_stream_mode=mode, compress_streams=True)
    print(f'{name}: {os.path.getsize(path)} bytes')


def qpdf_fixtures():
    # pikepdf needs metadata=False for R2 and R3 (which always encrypt metadata) and for R4 with
    # RC4, where it then writes /EncryptMetadata false, which changes the R4 key derivation.
    variants = [
        ('r2-rc4-40', 'RC4 40-bit', dict(R=2, aes=False, metadata=False)),
        ('r3-rc4-128', 'RC4 128-bit', dict(R=3, aes=False, metadata=False)),
        ('r4-rc4-128', 'RC4 128-bit crypt filters', dict(R=4, aes=False, metadata=False)),
        ('r4-aes-128', 'AES-128', dict(R=4, aes=True)),
        ('r5-aes-256', 'AES-256 R5', dict(R=5)),
        ('r6-aes-256', 'AES-256 R6', dict(R=6)),
    ]
    for name, label, options in variants:
        for objstm in (False, True):
            suffix = '-objstm' if objstm else ''
            save(tiny(label + suffix), f'{name}{suffix}.pdf', objstm, user=USER, owner=OWNER, allow=RESTRICTED, **options)
    # Anyone can open these; the owner password only restricts printing, copying and editing.
    restricted = Permissions(
        accessibility=True,
        extract=False,
        modify_annotation=False,
        modify_assembly=False,
        modify_form=False,
        modify_other=False,
        print_lowres=False,
        print_highres=False,
    )
    save(tiny('owner password only'), 'r6-owner-only.pdf', True, user='', owner=OWNER, R=6, allow=restricted)
    save(tiny('RC4 owner password only'), 'r3-owner-only.pdf', False, user='', owner=OWNER, R=3, aes=False, metadata=False, allow=restricted)
    # /EncryptMetadata false: the document's XMP stream stays readable without the password.
    save(tiny('AES-128 plain metadata', xmp=True), 'r4-aes-128-plain-metadata.pdf', False, user=USER, owner=OWNER, R=4, aes=True, metadata=False)
    save(tiny('AES-256 plain metadata', xmp=True), 'r6-aes-256-plain-metadata.pdf', True, user=USER, owner=OWNER, R=6, metadata=False)
    # Non-ASCII passwords: PDFDocEncoding for R4, UTF-8 (SASLprep) for R6.
    save(tiny('a Latin-1 password'), 'r4-latin1-password.pdf', False, user='café', owner=OWNER, R=4, aes=True)
    save(tiny('a Unicode password'), 'r6-unicode-password.pdf', True, user='pässwörd ✓', owner=OWNER, R=6)


def libreoffice_fixture():
    with tempfile.TemporaryDirectory() as tmp:
        source = os.path.join(tmp, 'libreoffice.txt')
        with open(source, 'w') as f:
            f.write('LibreOffice\n')
        options = (
            '{"EncryptFile":{"type":"boolean","value":"true"},'
            '"DocumentOpenPassword":{"type":"string","value":"lo-user"},'
            '"RestrictPermissions":{"type":"boolean","value":"true"},'
            '"PermissionPassword":{"type":"string","value":"lo-owner"},'
            '"Changes":{"type":"long","value":"0"},'
            '"EnableCopyingOfContent":{"type":"boolean","value":"false"},'
            '"Printing":{"type":"long","value":"1"},'
            '"UseTaggedPDF":{"type":"boolean","value":"false"},'
            '"ExportBookmarks":{"type":"boolean","value":"false"}}'
        )
        subprocess.run(
            ['soffice', '--headless', '--convert-to', f'pdf:writer_pdf_Export:{options}', '--outdir', tmp, source],
            check=True,
            capture_output=True,
        )
        with open(os.path.join(tmp, 'libreoffice.pdf'), 'rb') as f:
            data = f.read()
    with open(os.path.join(HERE, 'libreoffice-rc4-128.pdf'), 'wb') as f:
        f.write(data)
    print(f'libreoffice-rc4-128.pdf: {len(data)} bytes')


# ----- Hand-made R4 files with crypt filters qpdf doesn't write -----

PAD = bytes.fromhex('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A')


def md5(data):
    return hashlib.md5(data).digest()


def rc4(key, data):
    return ARC4.new(key).encrypt(data)


def padded(password):
    return (password + PAD)[:32]


def r4_owner_entry(owner, user):
    h = md5(padded(owner))
    for _ in range(50):
        h = md5(h)
    x = rc4(h[:16], padded(user))
    for i in range(1, 20):
        x = rc4(bytes(b ^ i for b in h[:16]), x)
    return x


def r4_file_key(user, o, p, id0):
    h = md5(padded(user) + o + struct.pack('<i', p) + id0)
    for _ in range(50):
        h = md5(h[:16])
    return h[:16]


def r4_user_entry(key, id0):
    x = rc4(key, md5(PAD + id0))
    for i in range(1, 20):
        x = rc4(bytes(b ^ i for b in key), x)
    return x + bytes(16)


def object_key(key, num, aes):
    return md5(key + num.to_bytes(3, 'little') + b'\0\0' + (b'sAlT' if aes else b''))[:16]


def crypt(method, key, num, data):
    if method == 'Identity':
        return data
    if method == 'AESV2':
        iv = os.urandom(16)
        size = 16 - len(data) % 16
        return iv + AES.new(object_key(key, num, True), AES.MODE_CBC, iv).encrypt(data + bytes([size]) * size)
    return rc4(object_key(key, num, False), data)


def crypt_filter_fixture(name, label, stmf, strf, eff):
    """An R4 file with the given /StmF, /StrF and /EFF crypt filters (StdCF is AESV2, RC4CF is V2,
    128-bit). Besides one stream that uses /StmF, one content stream is stored unencrypted through
    an /Identity crypt filter and one is encrypted through the named RC4CF filter."""
    p = -3904 | 4  # printing only
    id0 = os.urandom(16)
    o = r4_owner_entry(OWNER.encode(), USER.encode())
    key = r4_file_key(USER.encode(), o, p, id0)
    u = r4_user_entry(key, id0)
    methods = {'StdCF': 'AESV2', 'RC4CF': 'V2', 'Identity': 'Identity'}

    def string(num, text):
        return b'<' + crypt(methods[strf], key, num, text.encode('latin-1')).hex().encode() + b'>'

    def stream(num, dict_entries, data, filter_name):
        body = crypt(methods[filter_name], key, num, data)
        return b'<<' + dict_entries + b' /Length %d>>\nstream\n' % len(body) + body + b'\nendstream'

    page1 = zlib.compress(f'BT /F1 18 Tf 72 720 Td (Encrypted with {label}) Tj ET\n'.encode())
    page2 = zlib.compress(b'BT /F1 12 Tf 72 690 Td (Second stream: identity crypt filter) Tj ET\n')
    page3 = b'BT /F1 12 Tf 72 670 Td (Third stream: named RC4 crypt filter) Tj ET\n'
    attachment = f'Attachment for {label}'.encode()
    objects = {
        1: b'<</Type /Catalog /Pages 2 0 R /Names <</EmbeddedFiles <</Names [' + string(1, 'note.txt') + b' 7 0 R]>>>>>>',
        2: b'<</Type /Pages /Kids [3 0 R] /Count 1>>',
        3: b'<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources <</Font <</F1 4 0 R>>>> '
        b'/Contents [5 0 R 6 0 R 9 0 R]>>',
        4: b'<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>',
        5: stream(5, b'/Filter /FlateDecode', page1, stmf),
        6: stream(
            6,
            b'/Filter [/Crypt /FlateDecode] /DecodeParms [<</Type /CryptFilterDecodeParms /Name /Identity>> null]',
            page2,
            'Identity',
        ),
        7: b'<</Type /Filespec /F ' + string(7, 'note.txt') + b' /EF <</F 8 0 R>>>>',
        8: stream(8, b'/Type /EmbeddedFile', attachment, eff),
        9: stream(9, b'/Filter /Crypt /DecodeParms <</Type /CryptFilterDecodeParms /Name /RC4CF>>', page3, 'RC4CF'),
        10: b'<</Title ' + string(10, f'Title for {label}') + b'>>',
        11: b'<</Filter /Standard /V 4 /R 4 /Length 128 /P %d /EncryptMetadata true '
        b'/CF <</StdCF <</CFM /AESV2 /AuthEvent /DocOpen /Length 16>> /RC4CF <</CFM /V2 /Length 16>>>> ' % p
        + b'/StmF /%s /StrF /%s /EFF /%s /O <%s> /U <%s>>>'
        % (stmf.encode(), strf.encode(), eff.encode(), o.hex().encode(), u.hex().encode()),
    }
    out = bytearray(b'%PDF-1.6\n%\xe2\xe3\xcf\xd3\n')
    offsets = {}
    for num, body in objects.items():
        offsets[num] = len(out)
        out += b'%d 0 obj\n' % num + body + b'\nendobj\n'
    xref = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objects) + 1)
    for num in sorted(objects):
        out += b'%010d 00000 n \n' % offsets[num]
    out += b'trailer\n<</Size %d /Root 1 0 R /Info 10 0 R /Encrypt 11 0 R /ID [<%s><%s>]>>\n' % (
        len(objects) + 1,
        id0.hex().encode(),
        id0.hex().encode(),
    )
    out += b'startxref\n%d\n%%%%EOF\n' % xref
    path = os.path.join(HERE, name)
    with open(path, 'wb') as f:
        f.write(out)
    print(f'{name}: {len(out)} bytes')

    # Check that qpdf reads it the same way. qpdf ignores /EFF (it decrypts attachments with
    # /StmF), so the attachment is only checked where the two are the same.
    with Pdf.open(path, password=USER) as pdf:
        contents = b''.join(part.read_bytes() for part in pdf.pages[0].Contents)
        assert f'(Encrypted with {label})'.encode() in contents, contents
        assert b'(Second stream: identity crypt filter)' in contents, contents
        assert b'(Third stream: named RC4 crypt filter)' in contents, contents
        assert str(pdf.docinfo.Title) == f'Title for {label}'
        if eff == stmf:
            assert pdf.attachments['note.txt'].get_file().read_bytes() == attachment


if __name__ == '__main__':
    qpdf_fixtures()
    libreoffice_fixture()
    crypt_filter_fixture('r4-crypt-filters.pdf', 'crypt filters', 'StdCF', 'StdCF', 'StdCF')
    crypt_filter_fixture('r4-identity-strings.pdf', 'plain strings', 'StdCF', 'Identity', 'StdCF')
    # Like Acrobat's "Encrypt only file attachments": only the attachment is encrypted.
    crypt_filter_fixture('r4-attachments-only.pdf', 'encrypted attachments', 'Identity', 'Identity', 'StdCF')
