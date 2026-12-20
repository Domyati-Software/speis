import unittest

from ensure_dev_db import local_dev_db_target


class EnsureDevDbTests(unittest.TestCase):
    def test_local_compose_database(self):
        self.assertEqual(
            local_dev_db_target(
                "postgresql+asyncpg://speis:speis@localhost:54329/speis_dev_angelfish"
            ),
            ("postgresql://speis:speis@localhost:54329/postgres", "speis_dev_angelfish"),
        )
        self.assertEqual(
            local_dev_db_target("postgresql+asyncpg://speis:speis@127.0.0.1:54329/speis"),
            ("postgresql://speis:speis@127.0.0.1:54329/postgres", "speis"),
        )

    def test_skips_non_local_or_other_port(self):
        self.assertIsNone(
            local_dev_db_target("postgresql+asyncpg://speis:secret@10.8.0.1:5432/speis")
        )
        self.assertIsNone(
            local_dev_db_target("postgresql+asyncpg://speis:speis@localhost:5432/speis")
        )

    def test_rejects_unsafe_db_name(self):
        with self.assertRaises(ValueError):
            local_dev_db_target("postgresql+asyncpg://speis:speis@localhost:54329/bad-name")


if __name__ == "__main__":
    unittest.main()
