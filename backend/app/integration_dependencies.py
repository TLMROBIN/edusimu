"""Static courseware references. Never execute uploaded JavaScript."""

import codecs
import re
from html.parser import HTMLParser
from urllib.parse import unquote

from .integration_protocol import require

_LOAD = {
    "script": {"src"},
    "link": {"href"},
    "img": {"src", "srcset"},
    "source": {"src", "srcset"},
    "video": {"src", "poster"},
    "audio": {"src"},
    "iframe": {"src"},
    "embed": {"src"},
    "object": {"data"},
    "use": {"href", "xlink:href"},
    "image": {"href", "xlink:href"},
    "input": {"src"},
    "track": {"src"},
    "a": {"href"},
    "base": {"href"},
}
_NAMESPACES = {
    "http://www.w3.org/2000/svg",
    "http://www.w3.org/1999/xhtml",
    "http://www.w3.org/1999/xlink",
    "http://www.w3.org/1998/Math/MathML",
    "http://www.w3.org/XML/1998/namespace",
}
_STRING = r""""[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'"""
_JS = re.compile(r"//[^\r\n]*|/\*.*?\*/|" + _STRING + r"|`[^`\\]*(?:\\.[^`\\]*)*`", re.DOTALL)
_MODULE = re.compile(r"(?<![.\w$])(?:import\s*\(?|from)\s*$")
_END_LITERAL = re.compile(r"\s*[),]")
_XMLNS = re.compile(r"""['"](""" + "|".join(map(re.escape, _NAMESPACES)) + r""")(?=\\?['"])""")
_EXTERNAL = re.compile(r"https?://|^//[a-z0-9.-]+(?:/|:|$)", re.IGNORECASE)
_CSS = re.compile(
    r"""/\*.*?\*/|(?P<load>\burl\(\s*|@import(?:\s|/\*.*?\*/)*(?=["']))(?P<ref>"""
    + _STRING
    + r"""|[^\s'")]+)|"""
    + _STRING,
    re.IGNORECASE | re.DOTALL,
)


def _css(doc):
    for m in _CSS.finditer(doc):
        if m["load"]:
            yield m["ref"].strip("\"'")


def _javascript(doc):
    # Treat a literal module specifier as a file, never a JS variable or a property assignment.
    modules = "import" in doc or "export" in doc
    last = 0
    prefix = ""
    for m in _JS.finditer(doc):
        if modules:
            prefix += doc[last : m.start()]
            last = m.end()
        if doc[m.start()] == "/":
            continue
        value = m[0][1:-1].replace(r"\/", "/")
        if value not in _NAMESPACES and _EXTERNAL.search(value):
            require(not _EXTERNAL.search(_XMLNS.sub("", value)), "resource_withdrawn")
        if (
            ("from" in prefix or "import" in prefix)
            and _MODULE.search(prefix)
            and (not prefix.rstrip().endswith("(") or _END_LITERAL.match(doc, m.end()))
        ):
            yield value
        prefix = ""


def _srcset(value):
    # A data URI may contain commas. The descriptor ends at the next comma.
    while value:
        parts = value.lstrip(" ,\n\r\t").split(None, 1)
        if not parts:
            break
        yield parts[0].rstrip(",")
        value = parts[1] if len(parts) == 2 else ""
        if not parts[0].endswith(","):
            value = value.partition(",")[2]


class _HTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []

    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key == "style" and value:
                self.refs.extend(_css(value))
            elif key in _LOAD.get(tag, ()):
                ref = (value or "").strip()
                if tag == "a":
                    if ref == "/" or ref.lower().startswith("javascript:"):
                        continue
                    if ref.startswith("/edusimu/"):
                        path = unquote(ref.split("?")[0].split("#")[0])
                        require("\\" not in path and ".." not in path.split("/"), "resource_withdrawn")
                        continue
                if key == "srcset":
                    self.refs.extend(_srcset(ref))
                else:
                    self.refs.append(ref)

    def handle_data(self, data):
        if self.cdata_elem == "style":
            self.refs.extend(_css(data))
        elif self.cdata_elem == "script":
            self.refs.extend(_javascript(data))


def references(data, suffix, html):
    if suffix == ".css":
        return _css(data.decode("utf8"))
    if suffix in (".js", ".mjs"):
        return _javascript(data.decode("utf8"))
    if suffix not in (".html", ".htm", ".svg"):
        return ()
    from .routers.animations import ISOLATED_COURSEWARE_MARKER, _unpack_isolated_html

    parser = _HTML()
    if suffix != ".svg" and ISOLATED_COURSEWARE_MARKER.encode() in data:
        doc = _unpack_isolated_html(data.decode("utf8"))
        parser.feed(doc)
    else:
        # Reject early links without decoding a multi-megabyte embedded payload.
        decoder = codecs.getincrementaldecoder("utf8")()
        head = decoder.decode(data[:262144])
        parser.feed(head)
        tail = decoder.decode(data[262144:], final=True)
        parser.feed(tail)
        doc = head + tail
    parser.close()
    if suffix != ".svg":
        html.append(doc)
    return parser.refs
