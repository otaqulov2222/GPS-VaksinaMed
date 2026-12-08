# -*- coding: utf-8 -*-
"""fuel:meta snapshot + vosstanovleniya."""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import vm_server as vs  # noqa: E402

CAR = "01 269 KMA"


class FuelMetaRestoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.office = vs.OfficeStore(
            vs.FilePersist(self.tmp), os.path.join(self.tmp, "none.json")
        )

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_snapshot_and_restore_docs(self):
        self.office.save_fuel_meta(
            {
                "docs": {
                    CAR: {
                        "insurance": {"due": "2027-01-01", "months": 12},
                        "tech": {"due": "2026-12-15", "months": 12},
                        "ads": {"due": "", "months": 12},
                        "cylinder": {"due": "", "months": 12},
                    }
                },
                "docsTouched": True,
                "allowEmptyDocs": True,
            }
        )
        self.office.save_fuel_meta(
            {
                "docs": {
                    CAR: {
                        "insurance": {"due": "", "months": 12},
                        "tech": {"due": "", "months": 12},
                        "ads": {"due": "", "months": 12},
                        "cylinder": {"due": "", "months": 12},
                    }
                },
                "docsTouched": True,
                "allowEmptyDocs": True,
            }
        )
        snaps = self.office.list_fuel_meta_snapshots()
        self.assertGreaterEqual(len(snaps), 1)
        # Eng yangi snapshot — o'chirishdan OLDINGI holat (save #2 oldidan)
        result, err = self.office.restore_fuel_meta_snapshot(0, ["docs"])
        self.assertIsNone(err)
        self.assertIn("docs", result["restored"])
        docs = self.office.fuel_meta()["docs"][CAR]
        # id=0 = oxirgi yozishdan oldingi (bo'sh qilinganidan oldingi to'liq)
        self.assertEqual(docs["insurance"]["due"], "2027-01-01")
        self.assertEqual(docs["tech"]["due"], "2026-12-15")

    def test_restore_vehicles_keeps_docs(self):
        self.office.save_fuel_meta(
            {
                "vehicles": {CAR: {"name": "Eski", "card": "1111", "gasNorm": 9}},
                "docs": {
                    CAR: {
                        "insurance": {"due": "2028-01-01", "months": 12},
                        "tech": {"due": "", "months": 12},
                        "ads": {"due": "", "months": 12},
                        "cylinder": {"due": "", "months": 12},
                    }
                },
                "docsTouched": True,
                "allowEmptyDocs": True,
            }
        )
        self.office.save_fuel_meta(
            {"vehicles": {CAR: {"name": "Yangi", "card": "", "gasNorm": 9}}}
        )
        result, err = self.office.restore_fuel_meta_snapshot(0, ["vehicles"])
        self.assertIsNone(err)
        meta = self.office.fuel_meta()
        self.assertEqual(meta["vehicles"][CAR]["name"], "Eski")
        self.assertEqual(meta["vehicles"][CAR]["card"], "1111")
        self.assertEqual(meta["docs"][CAR]["insurance"]["due"], "2028-01-01")


if __name__ == "__main__":
    unittest.main()
