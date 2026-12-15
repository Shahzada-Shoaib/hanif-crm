import hashlib
import json
import re
from typing import Literal
from urllib.parse import urlencode, urlsplit

from pydantic import BaseModel, Field

from .campaign_media import MEDIA_LIMITS, template_image_url
from .meta import graph

FIELDS = "id,name,language,category,status,components,parameter_format,rejected_reason,library_template_name"
PLACEHOLDER = re.compile(r"\{\{([a-z0-9_]+)\}\}")
BUTTON_TYPES = ("URL", "PHONE_NUMBER", "QUICK_REPLY")


class TemplateButton(BaseModel):
    type: Literal["URL", "PHONE_NUMBER", "QUICK_REPLY"]
    text: str = Field(min_length=1, max_length=25)
    url: str = Field(default="", max_length=2000)
    urlExample: str = Field(default="", max_length=2000)
    phoneNumber: str = Field(default="", max_length=20)

    def meta_component(self) -> dict:
        label = self.text.strip()
        if not label:
            raise ValueError("Enter a label for each button.")
        button = {"type": self.type, "text": label}
        if self.type == "PHONE_NUMBER":
            number = re.sub(r"[\s().-]", "", self.phoneNumber)
            if not re.fullmatch(r"\+?[1-9][0-9]{6,14}", number):
                raise ValueError("Enter a call button number with its country code.")
            button["phone_number"] = number
        elif self.type == "URL":
            url = self.url.strip()
            count = url.count("{{1}}")
            prefix = url.removesuffix("{{1}}")
            if count > 1 or "{{" in prefix or "}}" in prefix:
                raise ValueError("A link can have one variable, {{1}}, at the end.")
            if not url.startswith(("https://", "http://")) or not urlsplit(prefix).hostname or any(char.isspace() for char in url):
                raise ValueError("Enter a valid website URL starting with https:// or http://.")
            button["url"] = url
            if count:
                suffix = self.urlExample.strip()
                if not suffix or len(prefix + suffix) > 2000 or any(char.isspace() for char in suffix):
                    raise ValueError("Enter a sample link suffix without spaces for the URL variable.")
                button["example"] = [prefix + suffix]
        return button


class TemplateForm(BaseModel):
    phoneNumberId: str = Field(pattern=r"^[0-9]+$")
    name: str = Field(pattern=r"^[a-z0-9_]{1,512}$")
    language: str = Field(pattern=r"^[a-z]{2,3}(?:_[A-Z]{2})?$")
    category: str = Field(pattern=r"^(UTILITY|MARKETING)$")
    body: str = Field(default="", max_length=1024)
    examples: list[str] = Field(default_factory=list, max_length=30)
    libraryName: str | None = Field(default=None, pattern=r"^[a-z0-9_]{1,512}$")
    headerFormat: Literal["NONE", "TEXT", "IMAGE", "VIDEO"] = "NONE"
    headerText: str = Field(default="", max_length=60)
    footer: str = Field(default="", max_length=60)
    buttons: list[TemplateButton] = Field(default_factory=list, max_length=10)

    def meta_payload(self) -> dict:
        if self.libraryName:
            return {
                "name": self.name, "language": self.language, "category": "UTILITY",
                "library_template_name": self.libraryName,
            }
        body = self.body.strip()
        keys = placeholders(body)
        if not body or [str(i) for i in range(1, len(keys) + 1)] != keys:
            raise ValueError("Enter a message and number variables in order, starting with {{1}}.")
        if keys:
            parts = PLACEHOLDER.split(body)
            if not all(any(char.isalnum() for char in text) for text in (parts[0], parts[-1])):
                raise ValueError("Add text before the first variable and after the last variable.")
        examples = [item.strip() for item in self.examples]
        if len(examples) != len(keys) or any(not item for item in examples):
            raise ValueError("Provide one example value for each variable.")
        components = []
        if self.headerFormat == "TEXT":
            text = self.headerText.strip()
            if not text or "{{" in text or "}}" in text:
                raise ValueError("Enter a text header without variables.")
            components.append({"type": "HEADER", "format": "TEXT", "text": text})
        elif self.headerFormat in MEDIA_LIMITS:
            components.append({"type": "HEADER", "format": self.headerFormat})
        component = {"type": "BODY", "text": body}
        if examples:
            component["example"] = {"body_text": [examples]}
        components.append(component)
        if footer := self.footer.strip():
            if "{{" in footer or "}}" in footer:
                raise ValueError("The footer cannot contain variables.")
            components.append({"type": "FOOTER", "text": footer})
        if self.buttons:
            types = [button.type for button in self.buttons]
            if types.count("URL") > 2 or types.count("PHONE_NUMBER") > 1:
                raise ValueError("Use up to two website buttons and one call button.")
            quick = [kind == "QUICK_REPLY" for kind in types]
            if sum(a != b for a, b in zip(quick, quick[1:])) > 1:
                raise ValueError("Group the quick reply buttons together before or after the other buttons.")
            components.append({"type": "BUTTONS", "buttons": [button.meta_component() for button in self.buttons]})
        return {
            "name": self.name, "language": self.language, "category": self.category,
            "parameter_format": "POSITIONAL", "components": components,
        }


def placeholders(value: str) -> list[str]:
    keys = list(dict.fromkeys(PLACEHOLDER.findall(value)))
    remainder = PLACEHOLDER.sub("", value)
    if "{{" in remainder or "}}" in remainder:
        raise ValueError("Template contains an invalid variable.")
    return keys


async def list_templates(connection: dict) -> list[dict]:
    templates, after, seen = [], "", set()
    while True:
        query = {"fields": FIELDS, "limit": 100}
        if after:
            query["after"] = after
        result = await graph(f"{connection['wabaId']}/message_templates?{urlencode(query)}", connection["accessToken"])
        templates.extend(result.get("data", []))
        paging = result.get("paging") or {}
        after = (paging.get("cursors") or {}).get("after") if paging.get("next") else None
        if not after:
            return templates
        if after in seen:
            raise ValueError("Meta returned a repeated template page.")
        seen.add(after)


async def template_by_id(connection: dict, template_id: str) -> dict:
    for template in await list_templates(connection):
        if str(template.get("id")) == template_id:
            return template
    raise ValueError("This template does not belong to the selected WhatsApp account.")


def template_version(template: dict, *, legacy: bool = False) -> str:
    components = template.get("components")
    if components and not legacy:
        # Meta can return a different signed URL for the same image sample.
        components = [
            {key: value for key, value in component.items() if key != "example"}
            if (component.get("type") or "").upper() == "HEADER" and (component.get("format") or "").upper() == "IMAGE"
            else component
            for component in components
        ]
    fields = [template.get(key) for key in ("name", "language", "category", "parameter_format")]
    fields.append(components)
    return hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()


def accepted_template_versions(template: dict) -> set[str]:
    return {template_version(template), template_version(template, legacy=True)}


def template_component(template: dict, kind: str) -> dict:
    return next((item for item in template.get("components") or [] if item.get("type", "").upper() == kind), {})


def template_parts(template: dict) -> list[dict]:
    if template.get("category") == "AUTHENTICATION":
        raise ValueError("Authentication templates are for individual verification messages.")
    parts = []
    parameter_format = template.get("parameter_format")
    for component in template.get("components") or []:
        kind = component.get("type", "").lower()
        text = component.get("text") or ""
        if kind in ("body", "header", "footer"):
            if kind == "header":
                header_format = (component.get("format") or "").upper()
                if header_format in MEDIA_LIMITS:
                    continue
                if header_format != "TEXT":
                    raise ValueError("This header format is unavailable for spreadsheet sends.")
            keys = placeholders(text)
            named = parameter_format == "NAMED" or any(not key.isdigit() for key in keys)
            if not named:
                keys = sorted(keys, key=int)
            if kind == "footer" and keys:
                raise ValueError("This footer format is unsupported.")
            parts.append({"type": kind, "text": text, "keys": keys, "named": named})
        elif kind == "buttons":
            for index, button in enumerate(component.get("buttons") or []):
                button_type = button.get("type", "").upper()
                if button_type not in BUTTON_TYPES:
                    raise ValueError("This template uses a button type unavailable for spreadsheet sends.")
                url = button.get("url") or ""
                if button_type == "URL" and not isinstance(url, str):
                    raise ValueError("This link button uses an unsupported URL format.")
                keys = placeholders(url) if button_type == "URL" else []
                if len(keys) > 1:
                    raise ValueError("This link button uses an unsupported variable format.")
                parts.append({"type": "button", "text": button.get("text", ""), "keys": keys, "index": index,
                              "named": False, "buttonType": button_type})
        else:
            raise ValueError("This template format is unavailable for spreadsheet sends.")
    if not any(part["type"] == "body" for part in parts):
        raise ValueError("This template has no message body.")
    return parts


def variable_id(part: dict, key: str) -> str:
    prefix = f"button_{part['index'] + 1}" if part["type"] == "button" else part["type"]
    return f"{prefix}_{key}"


def personalize(parts: list[dict], values: dict[str, str]) -> tuple[list[dict], str]:
    components, lines = [], []
    for part in parts:
        kind = part["type"]
        keys = part["keys"]
        parameters = [
            {"type": "text", "text": values[variable_id(part, key)],
             **({"parameter_name": key} if part["named"] else {})}
            for key in keys
        ]
        if kind == "button" and part["buttonType"] == "QUICK_REPLY":
            components.append({
                "type": "button", "sub_type": "quick_reply", "index": str(part["index"]),
                "parameters": [{"type": "payload", "payload": f"reply_{part['index']}"}],
            })
        elif kind == "button" and parameters:
            components.append({"type": "button", "sub_type": "url", "index": str(part["index"]), "parameters": parameters})
        elif parameters:
            components.append({"type": kind, "parameters": parameters})
        line = part["text"] if kind == "button" else PLACEHOLDER.sub(
            lambda match: values[variable_id(part, match[1])], part["text"]
        )
        if line:
            lines.append(line)
    return components, "\n".join(lines)


def public_template(template: dict) -> dict:
    try:
        parts = template_parts(template)
        issue = None
    except ValueError as error:
        parts, issue = [], str(error)
    header = template_component(template, "HEADER")
    header_format = (header.get("format") or "NONE").upper()
    header_text = header.get("text") or ""
    editable = (
        template.get("category") in ("UTILITY", "MARKETING")
        and template.get("parameter_format") != "NAMED" and not issue
        and not any(part["named"] for part in parts)
        and "{{" not in header_text and not template.get("library_template_name")
    )
    body = template_component(template, "BODY")
    examples = (body.get("example") or {}).get("body_text") or []
    if isinstance(examples, str):
        examples = [examples]
    elif examples and isinstance(examples[0], list):
        examples = examples[0]
    buttons = []
    for item in template_component(template, "BUTTONS").get("buttons") or []:
        kind = item.get("type", "").upper()
        url = item["url"] if isinstance(item.get("url"), str) else ""
        sample = item.get("example") or ""
        if isinstance(sample, list):
            sample = sample[0]
        buttons.append({"type": kind, "text": item.get("text") or "", "url": url,
                        "urlExample": str(sample).removeprefix(url.removesuffix("{{1}}")) if kind == "URL" else "",
                        "phoneNumber": item.get("phone_number") or ""})
    return {
        "id": str(template["id"]), "name": template["name"], "language": template["language"],
        "category": template["category"], "status": template["status"],
        "rejectedReason": template.get("rejected_reason"), "body": body.get("text", ""),
        "examples": examples, "issue": issue, "library": bool(template.get("library_template_name")),
        "headerText": header_text, "headerFormat": header_format, "headerImageUrl": template_image_url(header),
        "footer": template_component(template, "FOOTER").get("text") or "", "buttons": buttons,
        "editable": editable and template.get("status") in ("APPROVED", "REJECTED") and template["name"] != "hello_world",
        "duplicable": editable,
        "variables": [variable_id(part, key) for part in parts for key in part["keys"]],
    }
