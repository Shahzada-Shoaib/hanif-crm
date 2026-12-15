import unittest
from pathlib import Path

from app.services.campaign_import_worker import inspect_file, iter_sheet


class CampaignImportStreamingTests(unittest.TestCase):
    def test_large_csv_inspection_streams_headers_and_rows(self):
        path = Path(__file__).parent / "fixtures" / "campaign_recipients.csv"
        headers, count = inspect_file(path, "csv")
        self.assertEqual(headers, ["phone", "opt_in", "name"])
        self.assertEqual(count, 2)
        self.assertEqual(list(iter_sheet(path, "csv"))[1][0], 2)

    def test_inspection_rejects_data_outside_header_width(self):
        path = Path(__file__).parent / "fixtures" / "campaign_bad_width.csv"
        with self.assertRaisesRegex(ValueError, "beyond the header"):
            inspect_file(path, "csv")


if __name__ == "__main__":
    unittest.main()
