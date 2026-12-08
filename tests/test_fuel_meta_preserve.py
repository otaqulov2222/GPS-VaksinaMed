# -*- coding: utf-8 -*-
"""fuel:meta — bo'sh/default overwrite va bo'limlar ajratilishi himoyasi."""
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


class FuelMetaPreserveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.office = vs.OfficeStore(
            vs.FilePersist(self.tmp), os.path.join(self.tmp, "none.json")
        )

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_empty_card_does_not_wipe(self):
        self.office.save_fuel_meta(
            {
                "vehicles": {
                    CAR: {
                        "name": "Test Driver",
                        "card": "1234567890123456",
                        "gasNorm": 9,
                        "gasPrice": 5300,
                        "kind": "truck",
                        "model": "isuzu",
                    }
                }
            }
        )
        self.office.save_fuel_meta(
            {
                "vehicles": {
                    CAR: {
                        "name": "Test Driver",
                        "card": "",
                        "gasNorm": 9,
                        "gasPrice": 5300,
                    }
                }
            }
        )
        rec = self.office.fuel_meta()["vehicles"][CAR]
        self.assertEqual(rec.get("card"), "1234567890123456")
        self.assertEqual(rec.get("kind"), "truck")
        self.assertEqual(rec.get("model"), "isuzu")

    def test_zero_norm_does_not_wipe(self):
        self.office.save_fuel_meta(
            {
                "vehicles": {
                    CAR: {
                        "name": "Test Driver",
                        "gasNorm": 11.5,
                        "benzinNorm": 7,
                        "gasPrice": 5400,
                        "benzinPrice": 12000,
                    }
                }
            }
        )
        self.office.save_fuel_meta(
            {
                "vehicles": {
                    CAR: {
                        "name": "Test Driver",
                        "gasNorm": 0,
                        "benzinNorm": "",
                        "gasPrice": 0,
                        "benzinPrice": None,
                    }
                }
            }
        )
        rec = self.office.fuel_meta()["vehicles"][CAR]
        self.assertEqual(rec.get("gasNorm"), 11.5)
        self.assertEqual(rec.get("benzinNorm"), 7)
        self.assertEqual(rec.get("gasPrice"), 5400)
        self.assertEqual(rec.get("benzinPrice"), 12000)

    def test_vehicles_only_save_keeps_docs(self):
        self.office.save_fuel_meta(
            {
                "docs": {
                    CAR: {
                        "insurance": {"due": "2027-01-15", "months": 12},
                        "tech": {"due": "2026-12-10", "months": 12},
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
                "vehicles": {
                    CAR: {"name": "Yangi Ism", "gasNorm": 10, "card": "9999"}
                }
            }
        )
        meta = self.office.fuel_meta()
        self.assertEqual(meta["docs"][CAR]["insurance"]["due"], "2027-01-15")
        self.assertEqual(meta["docs"][CAR]["tech"]["due"], "2026-12-10")
        self.assertEqual(meta["vehicles"][CAR]["name"], "Yangi Ism")

    def test_docs_clear_allowed_when_touched(self):
        self.office.save_fuel_meta(
            {
                "docs": {
                    CAR: {
                        "insurance": {"due": "2026-12-01", "months": 12},
                        "tech": {"due": "2026-12-05", "months": 12},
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
                        "tech": {"due": "2027-06-01", "months": 12},
                        "ads": {"due": "", "months": 12},
                        "cylinder": {"due": "", "months": 12},
                    }
                },
                "docsTouched": True,
                "allowEmptyDocs": True,
            }
        )
        docs = self.office.fuel_meta()["docs"][CAR]
        self.assertEqual(docs["insurance"]["due"], "")
        self.assertEqual(docs["tech"]["due"], "2027-06-01")

    def test_empty_stations_do_not_wipe(self):
        self.office.save_fuel_meta(
            {"stations": ["Station A", "Station B"], "stationsTouched": True}
        )
        self.office.save_fuel_meta({"stations": []})
        self.assertEqual(
            self.office.fuel_meta().get("stations"), ["Station A", "Station B"]
        )

    def test_stale_rev_skips_docs(self):
        self.office.save_fuel_meta(
            {
                "docs": {
                    CAR: {
                        "insurance": {"due": "2027-02-01", "months": 12},
                        "tech": {"due": "", "months": 12},
                        "ads": {"due": "", "months": 12},
                        "cylinder": {"due": "", "months": 12},
                    }
                },
                "docsTouched": True,
                "allowEmptyDocs": True,
            }
        )
        rev = int(self.office.fuel_meta().get("rev") or 0)
        self.office.save_fuel_meta(
            {
                "docs": {
                    CAR: {
                        "insurance": {"due": "2020-01-01", "months": 12},
                        "tech": {"due": "", "months": 12},
                        "ads": {"due": "", "months": 12},
                        "cylinder": {"due": "", "months": 12},
                    }
                },
                "docsTouched": True,
                "allowEmptyDocs": True,
                "baseRev": max(0, rev - 1),
            }
        )
        self.assertEqual(
            self.office.fuel_meta()["docs"][CAR]["insurance"]["due"], "2027-02-01"
        )

    def test_stale_rev_skips_vehicles(self):
        self.office.save_fuel_meta(
            {
                "vehicles": {
                    CAR: {"name": "Asosiy Ism", "card": "1111222233334444", "gasNorm": 10}
                }
            }
        )
        rev = int(self.office.fuel_meta().get("rev") or 0)
        self.office.save_fuel_meta(
            {
                "vehicles": {
                    CAR: {"name": "Eski Oyna", "card": "9999888877776666", "gasNorm": 99}
                },
                "baseRev": max(0, rev - 1),
            }
        )
        rec = self.office.fuel_meta()["vehicles"][CAR]
        self.assertEqual(rec.get("name"), "Asosiy Ism")
        self.assertEqual(rec.get("card"), "1111222233334444")
        self.assertEqual(rec.get("gasNorm"), 10)

    def test_empty_body_is_noop(self):
        self.office.save_fuel_meta(
            {"vehicles": {CAR: {"name": "Keep", "gasNorm": 8}}}
        )
        rev = int(self.office.fuel_meta().get("rev") or 0)
        out = self.office.save_fuel_meta({})
        self.assertEqual(int(out.get("rev") or 0), rev)
        self.assertEqual(out["vehicles"][CAR]["name"], "Keep")


if __name__ == "__main__":
    unittest.main()
