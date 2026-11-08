"""Synthetic page authentication tests; these do not claim client capture support."""
import contextlib
import hashlib
import hmac
import io
import pathlib
import struct
import tempfile
import unittest
from unittest.mock import patch
import authorize_wechat


class AuthorizationTests(unittest.TestCase):
    def page(self, phrase):
        salt = bytes(range(16))
        key = hashlib.pbkdf2_hmac('sha512', phrase, salt, 256000, 32)
        mac = hashlib.pbkdf2_hmac('sha512', key, bytes(b ^ 0x3a for b in salt), 2, 32)
        payload = bytes(4016)
        tag = hmac.new(mac, payload + struct.pack('<I', 1), hashlib.sha512).digest()
        return salt + payload + tag, key

    def test_authenticates_before_saving_and_never_prints_secret(self):
        phrase = b'a' * 32
        page, key = self.page(phrase)
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)
            (root / 'one.db').write_bytes(page)
            (root / 'two.db').write_bytes(page)
            output = io.StringIO()
            with patch.object(authorize_wechat, 'save_secret') as save, contextlib.redirect_stdout(output):
                authorize_wechat.verify(phrase, root)
            self.assertEqual(save.call_count, 1)
            self.assertEqual(save.call_args.args[1], key)
            self.assertEqual(output.getvalue(), 'authorized_database_salts=1\n')

    def test_wrong_phrase_and_corrupt_page_never_save_credentials(self):
        page, _ = self.page(b'a' * 32)
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)
            target = root / 'one.db'
            target.write_bytes(page)
            with patch.object(authorize_wechat, 'save_secret') as save:
                with self.assertRaisesRegex(RuntimeError, 'key_mismatch'):
                    authorize_wechat.verify(b'b' * 32, root)
                target.write_bytes(page[:-1] + bytes([page[-1] ^ 1]))
                with self.assertRaisesRegex(RuntimeError, 'key_mismatch'):
                    authorize_wechat.verify(b'a' * 32, root)
                save.assert_not_called()


if __name__ == '__main__':
    unittest.main()
