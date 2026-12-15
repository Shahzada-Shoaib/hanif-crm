import csv
import io
import re
from datetime import date, datetime
from zipfile import BadZipFile, ZipFile

from defusedxml.common import DefusedXmlException
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from .campaign_templates import personalize, variable_id

MAX_UPLOAD = 2 * 1024 * 1024
MAX_COLUMNS = 100
PHONE_PATTERN = re.compile(r"[1-9][0-9]{6,14}")


def parse_sheet(data: bytes, extension: str) -> tuple[list[str], list[tuple[int, list]]]:
    try:
        if extension == "csv":
            reader = csv.reader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
            return _collect(reader)
        if extension == "xlsx":
            with ZipFile(io.BytesIO(data)) as archive:
                if sum(item.file_size for item in archive.infolist()) > 20 * 1024 * 1024:
                    raise ValueError("The expanded Excel file is too large.")
            workbook = load_workbook(io.BytesIO(data), read_only=True, keep_links=False)
            try:
                sheet = next((item for item in workbook.worksheets if item.sheet_state == "visible"), None)
                if sheet is None:
                    raise ValueError("The workbook needs a visible worksheet.")
                if sheet.max_column and sheet.max_column > MAX_COLUMNS:
                    raise ValueError(f"Use a maximum of {MAX_COLUMNS} columns.")
                sheet.reset_dimensions()
                return _collect(sheet.iter_rows(values_only=True))
            finally:
                workbook.close()
    except (BadZipFile, DefusedXmlException, InvalidFileException, UnicodeError, csv.Error,
            KeyError, OSError, TypeError, IndexError, RuntimeError, SyntaxError) as error:
        raise ValueError("Upload a readable .xlsx workbook or a UTF-8 CSV file.") from error
    raise ValueError("Upload an .xlsx or .csv file.")


def _collect(source) -> tuple[list[str], list[tuple[int, list]]]:
    rows = []
    headers = []
    for index, row in enumerate(source, 1):
        if len(row) > MAX_COLUMNS:
            raise ValueError(f"Use a maximum of {MAX_COLUMNS} columns.")
        if index == 1:
            headers = [_cell_text(value) for value in row]
        elif any(value is not None and str(value).strip() for value in row):
            if any(value is not None and str(value).strip() for value in row[len(headers):]):
                raise ValueError(f"Row {index} contains data beyond the header row.")
            rows.append((index, list(row)))
    if not any(headers) or not rows:
        raise ValueError("Put column names in the first row and recipients below them.")
    return headers, rows


def _cell_text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime) and value.time() == datetime.min.time():
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    return str(value).strip()


def prepare_rows(headers, rows, parts, mapping, opt_outs, seen_phones=None) -> tuple[list, list]:
    variables = [variable_id(part, key) for part in parts for key in part["keys"]]
    required = ["phone", "opt_in", *variables]
    if not isinstance(mapping, dict) or any(
        type(mapping.get(key)) is not int or not 0 <= mapping[key] < len(headers)
        for key in required
    ):
        raise ValueError("Map the phone, opt-in, and every template variable.")
    if mapping["phone"] == mapping["opt_in"]:
        raise ValueError("Use separate columns for phone and opt-in.")

    recipients, problems = [], []
    seen = seen_phones if seen_phones is not None else set()
    for number, row in rows:
        cells = {key: _cell_text(row[mapping[key]]) if mapping[key] < len(row) else "" for key in required}
        phone = re.sub(r"[\s().-]", "", cells["phone"]).removeprefix("+")
        reason = None
        if not PHONE_PATTERN.fullmatch(phone):
            reason = "Enter a phone number with its country code."
        elif cells["opt_in"].lower() not in ("yes", "true", "1"):
            reason = "No recorded WhatsApp opt-in."
        elif phone in opt_outs:
            reason = "Recipient opted out."
        elif phone in seen:
            reason = "Duplicate recipient."
        elif any(not cells[key] or len(cells[key]) > 1024 or cells[key].startswith("=") for key in variables):
            reason = "A variable is empty, too long, or contains a formula."
        if reason:
            problems.append({"row": number, "reason": reason})
            continue
        seen.add(phone)
        components, preview = personalize(parts, cells)
        recipients.append({"row": number, "phone": phone, "components": components, "message": preview})
    return recipients, problems
