"""Untrusted page HTML → bounded, markdown-like plain text with section offsets.

Build time only: the server never parses HTML. Pages are parsed by Lexbor, an HTML5-conformant
parser, so markup is read the way a browser reads it.
"""

import re
import unicodedata
from dataclasses import dataclass, field

from selectolax.lexbor import LexborHTMLParser, LexborNode

from kb_mcp.domain import Section

MAX_TEXT_LENGTH = 500_000
MAX_TITLE_LENGTH = 200
MAX_DESCRIPTION_LENGTH = 300
MIN_DESCRIPTION_LENGTH = 40
MAX_NESTING = 100
"""Elements deeper than this are read as plain text: rendering recurses, and nothing bounds an HTML tree's depth."""

DROPPED = frozenset(
    [
        "script",
        "style",
        "noscript",
        "template",
        "svg",
        "canvas",
        "iframe",
        "object",
        "embed",
        "nav",
        "form",
        "button",
        "input",
        "select",
        "textarea",
        "dialog",
        "link",
        "meta",
    ]
)
"""Never rendered, nor anything inside them."""

BLOCK_LEVEL = frozenset(
    [
        "address",
        "article",
        "aside",
        "blockquote",
        "dd",
        "details",
        "dialog",
        "div",
        "dl",
        "dt",
        "fieldset",
        "figcaption",
        "figure",
        "footer",
        "form",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "header",
        "hgroup",
        "hr",
        "li",
        "main",
        "nav",
        "ol",
        "p",
        "pre",
        "section",
        "summary",
        "table",
        "tbody",
        "td",
        "tfoot",
        "th",
        "thead",
        "tr",
        "ul",
    ]
)
"""Elements that end an inline run; everything else joins the run around it."""

HIDDEN_CLASSES = frozenset(["kb-shell", "kb-anchor", "headerlink", "md-sidebar", "sidebar", "toc"])
"""Chrome marked by class: the knowledge base's own masthead, and docs generators' anchors and sidebars."""

LANDMARKS = frozenset(["header", "footer", "aside"])
"""The page's banner, footer and sidebar, unless inside sectioning content: there they belong to it."""
SECTIONING = frozenset(["article", "aside", "main", "nav", "section"])

_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]")
"""C0 controls, DEL, zero-width characters and bidi overrides/isolates."""
_SAFE_ANCHOR = re.compile(r"^[A-Za-z][\w:.-]{0,127}$")
_CODE_LANGUAGE = re.compile(r"(?:^|\s)language-([a-z0-9+#-]{1,20})(?:\s|$)", re.IGNORECASE)
_HEADING = re.compile(r"^h([1-6])$")
_HIDING_STYLE = re.compile(
    r"(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!\s*important\s*)?(?:;|$)", re.I
)
"""Only an inline style is seen: the extractor applies no stylesheet."""
_TEXT = "-text"
_SAFE_HREF = re.compile(r"^(https?://|mailto:)", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class ExtractedDocument:
    title: str
    description: str
    text: str
    sections: tuple[Section, ...]
    truncated: bool


def _is_checkbox(node: LexborNode) -> bool:
    """A task-list checkbox is content: its state is the only record of what is done."""
    return node.tag == "input" and (node.attributes.get("type") or "").lower() == "checkbox"


def _safe_href(href: str | None) -> str | None:
    """An absolute web or mail link, flattened to one token; anything else (relative, javascript:, data:) is dropped."""
    if not href:
        return None
    href = "".join(href.split())
    return href if _SAFE_HREF.match(href) and ")" not in href else None


def clean(value: str) -> str:
    value = _CONTROL.sub("", unicodedata.normalize("NFC", value))
    value = re.sub(r"[\t \f\v]+", " ", value)
    value = re.sub(r" *\n *", "\n", value)
    return re.sub(r"\n{3,}", "\n\n", value).strip()


def one_line(value: str) -> str:
    return re.sub(r"\n+", " ", clean(value))


def _classes(node: LexborNode) -> set[str]:
    return set((node.attributes.get("class") or "").split())


def _quote(text: str) -> tuple[str, dict[int, int]]:
    """Prefix every line with "> ", and map each line's start offset to where the prefixed line starts."""
    lines, moved, original, prefixed = [], {}, 0, 0
    for line in text.split("\n"):
        moved[original] = prefixed
        quoted = f"> {line}" if line else ">"
        lines.append(quoted)
        original += len(line) + 1
        prefixed += len(quoted) + 1
    return "\n".join(lines), moved


def _hidden_by_style(node: LexborNode) -> bool:
    return bool(_HIDING_STYLE.search(node.attributes.get("style") or ""))


def _is_page_landmark(node: LexborNode) -> bool:
    """ARIA's rule: a header, footer or aside is a page landmark unless it sits inside sectioning content.

    That keeps an article's own header (often its <h1>) and a callout box (Starlight's <aside>).
    """
    ancestor = node.parent
    while ancestor is not None:
        if ancestor.tag in SECTIONING or ancestor.attributes.get("role") == "main":
            return False
        ancestor = ancestor.parent
    return True


def _content_root(tree: LexborHTMLParser) -> LexborNode:
    """The page's main content: <main>, role=main, <article>, else <body> (which Lexbor always creates)."""
    for selector in ("main", '[role="main"]', "article", "body"):
        if (node := tree.css_first(selector)) is not None:
            return node
    raise ValueError("Lexbor produced a document without a body")


@dataclass
class _Extractor:
    root: LexborNode
    parts: list[str] = field(default_factory=list)
    """The text so far, joined once at the end: appending to one string is quadratic."""
    length: int = 0
    nesting: int = 0
    paragraphs: list[str] = field(default_factory=list)
    headings: list[tuple[str, str | None, int, int]] = field(default_factory=list)

    @property
    def text(self) -> str:
        return "".join(self.parts)

    def write(self, value: str) -> None:
        self.parts.append(value)
        self.length += len(value)

    def hidden(self, node: LexborNode) -> bool:
        tag = node.tag
        return (
            (tag in DROPPED and not _is_checkbox(node))
            or (tag in LANDMARKS and node.mem_id != self.root.mem_id and _is_page_landmark(node))
            or "hidden" in node.attributes
            or node.attributes.get("aria-hidden") == "true"
            or node.attributes.get("role") == "navigation"
            or _hidden_by_style(node)
            or bool(_classes(node) & HIDDEN_CLASSES)
        )

    def render(self, node: LexborNode, depth: int = 0) -> None:
        # Past the limit the text is cut anyway, so the rest of the page is not rendered.
        if self.hidden(node) or self.length > MAX_TEXT_LENGTH:
            return
        if self.nesting >= MAX_NESTING:
            self.flush([self.visible_text(node)])
            return
        self.nesting += 1
        try:
            self.render_element(node, depth)
        finally:
            self.nesting -= 1

    def render_element(self, node: LexborNode, depth: int) -> None:
        tag = node.tag or ""
        if heading := _HEADING.match(tag):
            self.render_heading(node, int(heading[1]))
        elif tag == "pre":
            self.render_code(node)
        elif tag == "table":
            self.render_table(node)
        elif tag in ("ul", "ol"):
            self.render_list(node, depth)
        elif tag == "blockquote":
            self.render_quote(node, depth)
        elif tag != "hr":
            self.render_children(node, depth)

    def visible_text(self, node: LexborNode) -> str:
        """The text beneath `node` in document order, skipping hidden subtrees, without recursion."""
        parts: list[str] = []
        total = 0
        stack = [node]
        while stack and total <= MAX_TEXT_LENGTH:
            current = stack.pop()
            if current.tag == _TEXT:
                value = current.text_content or ""
                parts.append(value)
                total += len(value)
            elif (current.tag or "-").startswith("-") or self.hidden(current):
                continue
            else:
                stack.extend(reversed(list(current.iter(include_text=True))))
        return "".join(parts)

    def inline(self, node: LexborNode) -> str:
        if node.tag == _TEXT:
            return node.text_content or ""
        if (node.tag or "-").startswith("-") or self.hidden(node):  # comments and other non-elements
            return ""
        if node.tag in ("br", "input", "img"):
            return self.inline_control(node)
        value = self.inline_children(node)
        if node.tag == "code":
            return f"`{value}`"
        if node.tag == "a" and value.strip() and (href := _safe_href(node.attributes.get("href"))):
            return f"[{value.strip()}]({href})"
        # A block nested where only inline text is wanted (a <p> in a list item or a cell) still separates words.
        return f" {value} " if node.tag in BLOCK_LEVEL else value

    def inline_control(self, node: LexborNode) -> str:
        if node.tag == "br":
            return "\n"
        if node.tag == "input":
            return "[x] " if "checked" in node.attributes else "[ ] "
        alt = node.attributes.get("alt")
        return f"[{alt}]" if alt else ""

    def inline_children(self, node: LexborNode) -> str:
        if self.nesting >= MAX_NESTING:
            return self.visible_text(node)
        self.nesting += 1
        try:
            return "".join(self.inline(child) for child in node.iter(include_text=True))
        finally:
            self.nesting -= 1

    def render_children(self, node: LexborNode, depth: int) -> None:
        """Join each run of adjacent inline nodes into one paragraph."""
        run: list[str] = []
        for child in node.iter(include_text=True):
            if child.tag in BLOCK_LEVEL:
                self.flush(run)
                run = []
                self.render(child, depth)
            else:
                run.append(self.inline(child))
        self.flush(run)

    def flush(self, run: list[str]) -> None:
        if value := clean("".join(run)):
            self.paragraphs.append(value)
            self.append_block(value)

    def append_block(self, value: str) -> None:
        if self.length:
            self.write("\n\n")
        self.write(value)

    def render_heading(self, node: LexborNode, level: int) -> None:
        heading = one_line(self.inline(node))
        if not heading:
            return
        if self.length:
            self.write("\n\n")
        anchor = node.attributes.get("id") or ""
        self.headings.append(
            (heading[:MAX_TITLE_LENGTH], anchor if _SAFE_ANCHOR.match(anchor) else None, level, self.length)
        )
        self.write(f"{'#' * level} {heading}")

    def render_code(self, node: LexborNode) -> None:
        """Code keeps its whitespace: highlighter token spans join as they are and indentation survives."""
        classes = " ".join(
            filter(None, [node.attributes.get("class"), *(c.attributes.get("class") for c in node.css("code"))])
        )
        language = "mermaid" if "mermaid" in classes else (m[1] if (m := _CODE_LANGUAGE.search(classes)) else "")
        code = _CONTROL.sub("", unicodedata.normalize("NFC", self.visible_text(node)).replace("\r\n", "\n"))
        code = code.lstrip("\n").rstrip()
        if code:
            self.append_block(f"```{language}\n{code}\n```")

    def render_table(self, node: LexborNode) -> None:
        lines = []
        for row in self.table_rows(node):
            cells = [one_line(self.inline(cell)).replace("|", "\\|") for cell in row.iter() if cell.tag in ("td", "th")]
            lines.append(f"| {' | '.join(cells)} |")
            if len(lines) == 1:
                # GFM reads a table only after a delimiter row, and always takes the first row as the header.
                lines.append(f"|{' --- |' * len(cells)}")
        if lines:
            self.append_block("\n".join(lines))

    def table_rows(self, table: LexborNode) -> list[LexborNode]:
        """The table's own visible rows: not those of a nested table, nor of a hidden row group."""
        rows: list[LexborNode] = []
        for child in table.iter():
            if self.hidden(child):
                continue
            if child.tag == "tr":
                rows.append(child)
            elif child.tag in ("thead", "tbody", "tfoot"):
                rows.extend(row for row in child.iter() if row.tag == "tr" and not self.hidden(row))
        return rows

    def render_quote(self, node: LexborNode, depth: int) -> None:
        """Render the quote like any block, then prefix its lines; a heading inside moves with its line."""
        first_part, start, first_heading = len(self.parts), self.length, len(self.headings)
        self.render_children(node, depth)
        rendered = "".join(self.parts[first_part:])
        body = rendered.lstrip("\n")
        if not body:
            return
        body_start = start + len(rendered) - len(body)
        quoted, moved = _quote(body)
        del self.parts[first_part:]
        self.parts.append(rendered[: len(rendered) - len(body)] + quoted)
        self.length = body_start + len(quoted)
        for i in range(first_heading, len(self.headings)):
            heading, anchor, level, at = self.headings[i]
            self.headings[i] = (heading, anchor, level, body_start + moved[at - body_start])

    def render_list(self, node: LexborNode, depth: int) -> None:
        ordered = node.tag == "ol"
        number = 0
        for item in node.iter():
            if item.tag != "li" or self.hidden(item):
                continue
            number += 1
            nested = [child for child in item.iter() if child.tag in ("ul", "ol", "pre", "table")]
            nested_ids = {child.mem_id for child in nested}
            label = one_line(
                "".join(self.inline(child) for child in item.iter(include_text=True) if child.mem_id not in nested_ids)
            )
            if label:
                if self.length:
                    self.write("\n\n" if number == 1 and depth == 0 else "\n")
                marker = f"{number}. " if ordered else "- "
                self.write(f"{'  ' * depth}{marker}{label}")
            for child in nested:
                self.render(child, depth + 1)


def extract_document(html: str, *, page_title: str | None = None, fallback_title: str = "") -> ExtractedDocument:
    """Turn untrusted page HTML into bounded markdown-like text.

    The title is the manifest's page title, else the content's first <h1> (without its anchor link),
    else <title>, else the fallback. The description is the first paragraph long enough to describe the page.
    """
    tree = LexborHTMLParser(html)
    root = _content_root(tree)
    extractor = _Extractor(root)
    extractor.render(root)
    truncated = extractor.length > MAX_TEXT_LENGTH
    text = extractor.text[:MAX_TEXT_LENGTH]

    # Each section runs to the next heading, or to the end of the (possibly truncated) text.
    starts = [start for *_, start in extractor.headings] + [len(text)]
    sections = tuple(
        Section(heading, anchor, level, start, min(len(text), starts[i + 1]))
        for i, (heading, anchor, level, start) in enumerate(extractor.headings)
        if start < len(text)
    )

    h1 = next((heading for heading, _, level, _ in extractor.headings if level == 1), "")
    title_node = tree.css_first("title")
    title = clean(page_title or h1 or (title_node.text(deep=True) if title_node else "") or fallback_title)
    title = title[:MAX_TITLE_LENGTH]
    description = next((p for p in extractor.paragraphs if len(p) >= MIN_DESCRIPTION_LENGTH), "")
    return ExtractedDocument(
        title=title,
        description=one_line(description)[:MAX_DESCRIPTION_LENGTH],
        text=text,
        sections=tuple(section for section in sections if section.start < section.end),
        truncated=truncated,
    )
