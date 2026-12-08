# -*- coding: utf-8 -*-
"""fuel:month — rev/OCC, litr himoya, oy zaxirasi."""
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
BASE = {"gasNorm": 8, "odoStart": 61129.91}


class FuelMonthOccTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.office = vs.OfficeStore(
            vs.FilePersist(self.tmp), os.path.join(self.tmp, "none.json")
        )

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def save(self, days, **extra):
        body = {"cars": {CAR: dict(BASE, days=days)}}
        body.update(extra)
        payload, err = self.office.save_fuel_month("2026-10", body)
        self.assertIsNone(err)
        return payload

    def test_rev_increments(self):
        p1 = self.save({"1": {"km": 10, "gasIn": 5}})
        p2 = self.save({"1": {"km": 12, "gasIn": 5}})
        self.assertEqual(int(p1.get("rev") or 0), 1)
        self.assertEqual(int(p2.get("rev") or 0), 2)

    def test_stale_replace_days_ignored(self):
        self.save({"1": {"km": 40, "gasIn": 20, "odo": 100}})
        rev = int(self.office.fuel_month("2026-10").get("rev") or 0)
        self.save({"1": {"km": 40, "gasIn": 20, "odo": 100, "station": "A"}})
        # Eski oyna replaceDays bilan tozalashga urinib ko'radi
        self.office.save_fuel_month(
            "2026-10",
            {
                "cars": {
                    CAR: dict(
                        BASE,
                        replaceDays=True,
                        days={"1": {"km": 1, "gasIn": 0}},
                    )
                },
                "baseRev": max(0, rev - 1),
            },
        )
        d = self.office.fuel_month("2026-10")["cars"][CAR]["days"]["1"]
        self.assertGreaterEqual(float(d.get("km") or 0), 40)
        self.assertGreaterEqual(float(d.get("gasIn") or 0), 20)

    def test_ui_zero_does_not_wipe_chek_liters(self):
        self.save({"1": {"km": 10, "gasIn": 25, "odo": 50}})
        # UI yangi km bilan keladi, gasIn=0 (eski oyna)
        self.save({"1": {"km": 55, "gasIn": 0, "odo": 95, "kmSrc": "gps"}})
        d = self.office.fuel_month("2026-10")["cars"][CAR]["days"]["1"]
        self.assertEqual(float(d.get("km") or 0), 55)
        self.assertEqual(float(d.get("gasIn") or 0), 25)

    def test_month_snapshot_restore(self):
        self.save({"1": {"km": 30, "gasIn": 12}})
        self.save({"1": {"km": 0, "gasIn": 0}})  # merge saqlaydi, lekin snapshot bor
        snaps = self.office.list_fuel_month_snapshots("2026-10")
        self.assertGreaterEqual(len(snaps), 1)
        # Boshqa yozuv bilan aniq farq
        self.save({"1": {"km": 99, "gasIn": 40, "odo": 200, "kmSrc": "user"}})
        before = self.office.fuel_month("2026-10")["cars"][CAR]["days"]["1"]
        self.assertEqual(float(before.get("km") or 0), 99)
        result, err = self.office.restore_fuel_month_snapshot("2026-10", 0)
        self.assertIsNone(err)
        after = self.office.fuel_month("2026-10")["cars"][CAR]["days"]["1"]
        # id=0 = oxirgi yozuvdan OLDINGI (99 dan oldingi)
        self.assertNotEqual(float(after.get("km") or 0), 99)


if __name__ == "__main__":
    unittest.main()
